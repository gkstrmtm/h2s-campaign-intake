import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

function parseDotEnv(text) {
  const out = new Map();
  const lines = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  for (const line of lines) {
    const trimmed = String(line || '').trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const idx = line.indexOf('=');
    if (idx === -1) continue;

    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();

    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    value = value
      .replace(/[\r\n]+/g, '')
      .replace(/\\r\\n/g, '')
      .replace(/\\r/g, '')
      .replace(/\\n/g, '')
      .trim();

    out.set(key, value);
  }

  return out;
}

function readLocalEnv(filePath = '.env.local') {
  if (!fs.existsSync(filePath)) throw new Error(`Missing ${filePath}`);
  return parseDotEnv(fs.readFileSync(filePath, 'utf8'));
}

function vercelEnvAdd({ name, targetEnv, value }) {
  const args = ['vercel', 'env', 'add', name, targetEnv, '--sensitive', '--force', '--yes'];
  const res = spawnSync('npx', args, {
    input: value,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  });

  if (res.status !== 0) {
    const stderr = String(res.stderr || '').trim();
    const stdout = String(res.stdout || '').trim();
    throw new Error(`vercel env add failed for ${name} ${targetEnv}: ${stderr || stdout || `exit ${res.status}`}`);
  }
}

function main() {
  const envLocal = readLocalEnv('.env.local');

  const keys = [
    'SENDGRID_ENABLED',
    'SENDGRID_FROM_EMAIL',
    'SMS_ENABLED',
    'USE_TWILIO',
    'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN',
    'TWILIO_PHONE_NUMBER',
    'TWILIO_FROM_NUMBER',
    'TWILIO_MESSAGING_SERVICE_SID'
  ];

  const targetEnvs = ['production', 'preview'];

  for (const targetEnv of targetEnvs) {
    console.log(`[vercel] syncing -> ${targetEnv}`);
    for (const key of keys) {
      const value = envLocal.get(key);
      if (!value) continue;
      vercelEnvAdd({ name: key, targetEnv, value });
      console.log(`  set ${key}`);
    }
  }

  console.log('[vercel] env sync complete');
}

main();
