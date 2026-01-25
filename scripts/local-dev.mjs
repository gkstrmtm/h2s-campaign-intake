import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const rootDir = process.cwd();
const publicDir = path.join(rootDir, 'public');
const apiDir = path.join(rootDir, 'api');

async function loadDotEnvFile(filePath, { override = false } = {}) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    // Normalize line endings and handle stray carriage returns.
    const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.split('\n');
    for (const line of lines) {
      const trimmed = String(line || '').trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      let value = trimmed.slice(idx + 1).trim();
      if (!key) continue;

      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

      // Guard against accidental copy/paste of hidden newlines.
      // Also strip literal "\\r"/"\\n" sequences which sometimes get pasted.
      value = value
        .replace(/[\r\n]+/g, '')
        .replace(/\\r\\n/g, '')
        .replace(/\\r/g, '')
        .replace(/\\n/g, '')
        .trim();

      if (override || process.env[key] == null || process.env[key] === '') {
        process.env[key] = value;
      }
    }
  } catch {
    // ignore missing file
  }
}

// Best-effort env loading for local development.
// Vercel will provide env vars in deployments; this is only for local-dev.
// Typical precedence: .env then .env.local overrides.
await loadDotEnvFile(path.join(rootDir, '.env'), { override: false });
await loadDotEnvFile(path.join(rootDir, '.env.local'), { override: true });

// Local dev default: disable app-level auth unless explicitly enabled.
// This avoids confusing token mismatches when running on localhost.
if (process.env.CRM_DISABLE_APP_AUTH == null || String(process.env.CRM_DISABLE_APP_AUTH).trim() === '') {
  process.env.CRM_DISABLE_APP_AUTH = 'true';
}

const preferredPort = Number(process.env.PORT || 3000);

const moduleCache = new Map();

function mimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.js') return 'text/javascript; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.ico') return 'image/x-icon';
  if (ext === '.txt') return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

function send(res, statusCode, body, headers = {}) {
  res.statusCode = statusCode;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(body);
}

function sendJson(res, statusCode, obj) {
  const body = JSON.stringify(obj);
  send(res, statusCode, body, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
}

function normalizePathname(urlStr) {
  const u = new URL(urlStr, 'http://localhost');
  let p = u.pathname || '/';

  // Support accessing static files via /public/* (common when people point a server at repo root)
  // while still serving from the actual publicDir.
  if (p.startsWith('/public/')) p = p.slice('/public'.length);

  // Basic rewrites to match vercel.json
  if (p === '/') p = '/index.html';
  if (p === '/guide') p = '/guide.html';
  if (p === '/crm') p = '/crm.html';
  if (p === '/resume') p = '/api/resume';
  return { pathname: p, query: Object.fromEntries(u.searchParams.entries()) };
}

async function readBody(req) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return null;

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return null;

  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('application/json')) {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  return raw;
}

function makeVercelStyleReqRes(nodeReq, nodeRes, query, body) {
  const vercelReq = nodeReq;
  vercelReq.query = query || {};
  vercelReq.body = body;

  const vercelRes = nodeRes;
  vercelRes.status = function status(code) {
    nodeRes.statusCode = code;
    return vercelRes;
  };
  vercelRes.json = function json(obj) {
    sendJson(nodeRes, nodeRes.statusCode || 200, obj);
    return vercelRes;
  };
  vercelRes.send = function sendBody(bodyStr) {
    send(nodeRes, nodeRes.statusCode || 200, bodyStr);
    return vercelRes;
  };

  return { vercelReq, vercelRes };
}

async function loadApiHandler(routeName) {
  const safeName = routeName.replace(/[^a-zA-Z0-9-_]/g, '');
  const filePath = path.join(apiDir, `${safeName}.js`);

  if (!filePath.startsWith(apiDir)) throw new Error('Invalid route');

  try {
    await fs.stat(filePath);
  } catch {
    return null;
  }

  if (moduleCache.has(filePath)) return moduleCache.get(filePath);

  const mod = await import(pathToFileURL(filePath).href + `?t=${Date.now()}`);
  const handler = mod?.default;
  if (typeof handler !== 'function') throw new Error('API module missing default export');
  moduleCache.set(filePath, handler);
  return handler;
}

async function serveStatic(nodeRes, pathname) {
  const rel = pathname.startsWith('/') ? pathname.slice(1) : pathname;
  const filePath = path.join(publicDir, rel);

  if (!filePath.startsWith(publicDir)) return false;

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return false;

    const body = await fs.readFile(filePath);
    send(nodeRes, 200, body, {
      'Content-Type': mimeType(filePath),
      'Cache-Control': 'no-store'
    });
    return true;
  } catch {
    return false;
  }
}

function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const { pathname, query } = normalizePathname(req.url || '/');

      if (pathname.startsWith('/api/')) {
        if (pathname === '/api/health') {
          const sendgridEnabled = process.env.SENDGRID_ENABLED !== 'false';
          const sendgridApiKeyPresent = !!process.env.SENDGRID_API_KEY;
          const sendgridFromEmail = process.env.SENDGRID_FROM_EMAIL || null;

          const smsEnabled = String(process.env.SMS_ENABLED || '').toLowerCase() === 'true';
          const useTwilio = String(process.env.USE_TWILIO || '').toLowerCase() === 'true';
          const twilioAccountSidPresent = !!process.env.TWILIO_ACCOUNT_SID;
          const twilioAuthTokenPresent = !!process.env.TWILIO_AUTH_TOKEN;
          const twilioFromPresent = !!(
            process.env.TWILIO_PHONE_NUMBER ||
            process.env.TWILIO_FROM_NUMBER ||
            process.env.TWILIO_MESSAGING_SERVICE_SID
          );
          const twilioReady = useTwilio && twilioAccountSidPresent && twilioAuthTokenPresent && twilioFromPresent;

          return sendJson(res, 200, {
            ok: true,
            service: 'local-dev',
            cwd: rootDir,
            now: new Date().toISOString(),
            crm_disable_app_auth: String(process.env.CRM_DISABLE_APP_AUTH || ''),
            env: {
              SENDGRID_ENABLED: process.env.SENDGRID_ENABLED ?? null,
              SENDGRID_FROM_EMAIL: sendgridFromEmail,
              SMS_ENABLED: process.env.SMS_ENABLED ?? null,
              USE_TWILIO: process.env.USE_TWILIO ?? null
            },
            sendgrid: {
              enabled: sendgridEnabled,
              api_key_present: sendgridApiKeyPresent,
              from_email_present: !!sendgridFromEmail,
              from_email: sendgridFromEmail
            },
            sms: {
              enabled: smsEnabled,
              use_twilio: useTwilio,
              twilio_ready: twilioReady,
              twilio_account_sid_present: twilioAccountSidPresent,
              twilio_auth_token_present: twilioAuthTokenPresent,
              twilio_from_present: twilioFromPresent
            }
          });
        }

        const routeName = pathname.replace('/api/', '').replace(/\/(.*)$/g, '').trim();
        const handler = await loadApiHandler(routeName);
        if (!handler) {
          return sendJson(res, 404, { ok: false, error: 'Not found' });
        }

        const body = await readBody(req);
        const { vercelReq, vercelRes } = makeVercelStyleReqRes(req, res, query, body);
        await handler(vercelReq, vercelRes);
        return;
      }

      const ok = await serveStatic(res, pathname);
      if (ok) return;

      return send(res, 404, 'Not Found', { 'Content-Type': 'text/plain; charset=utf-8' });
    } catch (e) {
      console.error('[local-dev] error', e);
      return sendJson(res, 500, { ok: false, error: e?.message || 'Internal error' });
    }
  });
}

async function listenWithFallback(startPort) {
  const maxAttempts = 25;
  for (let i = 0; i <= maxAttempts; i += 1) {
    const port = startPort + i;
    const server = createServer();

    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => reject(err);
        server.once('error', onError);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', onError);
          resolve();
        });
      });

      return { port, server };
    } catch (e) {
      try { server.close(); } catch {}
      if (e && e.code === 'EADDRINUSE') continue;
      throw e;
    }
  }

  throw new Error(`No free port found starting at ${startPort}`);
}

listenWithFallback(preferredPort)
  .then(({ port, server }) => {
    // Keep a strong reference so the process stays alive.
    globalThis.__h2s_local_dev_server = server;
    console.log(`[local-dev] listening on http://127.0.0.1:${port}`);
    console.log('[local-dev] routes: /crm , /api/*');
    console.log(`[local-dev] health: http://127.0.0.1:${port}/api/health`);
  })
  .catch((e) => {
    console.error('[local-dev] failed to listen', e);
    process.exitCode = 1;
  });
