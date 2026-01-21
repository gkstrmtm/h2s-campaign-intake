import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const ROOT = process.cwd();
const SOURCE_ENV_PATHS = [
  path.join(ROOT, '.vercel', 'source-backend.env'),
  path.join(ROOT, '.vercel', 'source-internal.env'),
  path.join(ROOT, '.vercel', 'source-bundles.env')
];

// Map “source key” -> “target key”.
// Using the repo’s naming (most API code expects SUPABASE_SERVICE_ROLE_KEY).
const KEY_MAP = {
  SUPABASE_URL: 'SUPABASE_URL',
  SUPABASE_SERVICE_KEY: 'SUPABASE_SERVICE_ROLE_KEY',
  SUPABASE_SERVICE_ROLE_KEY: 'SUPABASE_SERVICE_ROLE_KEY',

  // Keep these as-is if present in source env.
  RESOURCE_OPS_TOKEN: 'RESOURCE_OPS_TOKEN',
  SENDGRID_API_KEY: 'SENDGRID_API_KEY',
  TWILIO_ACCOUNT_SID: 'TWILIO_ACCOUNT_SID',
  TWILIO_AUTH_TOKEN: 'TWILIO_AUTH_TOKEN',
  OPENAI_API_KEY: 'OPENAI_API_KEY'
};

const TARGET_ENVS = ['production', 'preview', 'development'];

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
    out[key] = val;
  }
  return out;
}

function runVercelEnvAdd(name, env, value) {
  return new Promise((resolve, reject) => {
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const child = spawn(npxCmd, ['vercel', 'env', 'add', name, env], {
      cwd: ROOT,
      stdio: ['pipe', 'inherit', 'inherit'],
      shell: false
    });

    child.stdin.write(String(value ?? ''));
    child.stdin.write('\n');
    child.stdin.end();

    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) return resolve();
      reject(new Error(`vercel env add failed for ${name} (${env}) with code ${code}`));
    });
  });
}

async function main() {
  const src = {};
  for (const p of SOURCE_ENV_PATHS) {
    try {
      const raw = await fs.readFile(p, 'utf8');
      const parsed = parseDotEnv(raw);
      // Only fill missing keys so earlier files win.
      for (const [k, v] of Object.entries(parsed)) {
        if (src[k]) continue;
        if (!v) continue;
        src[k] = v;
      }
    } catch {
      // ignore missing source file
    }
  }

  const toSet = [];
  for (const [srcKey, targetKey] of Object.entries(KEY_MAP)) {
    const val = src[srcKey];
    if (!val) continue;
    toSet.push({ key: targetKey, value: val });
  }

  if (toSet.length === 0) {
    console.error('[copy-vercel-env] No matching keys found in any .vercel/source-*.env');
    process.exitCode = 1;
    return;
  }

  console.log(`[copy-vercel-env] Found ${toSet.length} keys in source; applying to ${TARGET_ENVS.join(', ')}...`);

  for (const { key, value } of toSet) {
    for (const env of TARGET_ENVS) {
      // Do not print values.
      console.log(`[copy-vercel-env] Setting ${key} (${env})`);
      await runVercelEnvAdd(key, env, value);
    }
  }

  console.log('[copy-vercel-env] Done');
}

main().catch((e) => {
  console.error('[copy-vercel-env] Error:', e?.message || e);
  process.exitCode = 1;
});
