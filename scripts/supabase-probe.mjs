import fs from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';

function parseDotEnv(text) {
  const out = {};
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    val = val
      .replace(/[\r\n]+/g, '')
      .replace(/\\r\\n/g, '')
      .replace(/\\r/g, '')
      .replace(/\\n/g, '')
      .trim();
    out[key] = val;
  }
  return out;
}

function decodeJwtPayload(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  try {
    return JSON.parse(Buffer.from(pad, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function getProjectRefFromUrl(supabaseUrl) {
  const m = String(supabaseUrl || '').match(/https:\/\/([a-z0-9-]+)\.supabase\.co/i);
  return m?.[1] || null;
}

async function main() {
  const envText = await fs.readFile('.env.local', 'utf8');
  const env = parseDotEnv(envText);

  const supabaseUrl = env.SUPABASE_URL || '';
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY || env.SUPABASE_ANON_KEY || '';

  const payload = decodeJwtPayload(supabaseKey);
  const meta = {
    hasUrl: Boolean(supabaseUrl),
    hasKey: Boolean(supabaseKey),
    tokenLooksJwt: String(supabaseKey).startsWith('eyJ'),
    urlHost: supabaseUrl ? new URL(supabaseUrl).host : null,
    refFromUrl: getProjectRefFromUrl(supabaseUrl),
    jwt: payload
      ? {
          iss: payload.iss ?? null,
          role: payload.role ?? payload.user_role ?? null,
          ref: payload.ref ?? payload.project_ref ?? null
        }
      : null
  };

  const out = { meta, probe: null, httpProbe: null };

  if (!supabaseUrl || !supabaseKey) {
    out.probe = { ok: false, error: 'Missing SUPABASE_URL or key in .env.local' };
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const { error } = await supabase.from('leads').select('lead_id').limit(1);
  out.probe = { ok: error == null, error: error?.message ?? null, code: error?.code ?? null };

  // Also check the raw PostgREST endpoint directly to remove any client-library ambiguity.
  try {
    const endpoint = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/leads?select=lead_id&limit=1`;
    const resp = await fetch(endpoint, {
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`
      }
    });
    const body = await resp.text();
    out.httpProbe = {
      endpoint,
      status: resp.status,
      statusText: resp.statusText,
      bodyPreview: body.slice(0, 200)
    };
  } catch (e) {
    out.httpProbe = { ok: false, error: e?.message || String(e) };
  }

  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(JSON.stringify({ ok: false, error: e?.message || String(e) }));
  process.exitCode = 1;
});
