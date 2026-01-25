import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.cwd();

async function readDotEnv(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return parseDotEnv(raw);
  } catch {
    return {};
  }
}

function parseDotEnv(text) {
  const out = {};
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = String(line || '').trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (!key) continue;
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function truthy(v) {
  return String(v || '').toLowerCase() === 'true';
}

function enabledUnlessFalse(v) {
  return String(v || '').toLowerCase() !== 'false';
}

function pickEnvValue(env, keys) {
  for (const k of keys) {
    const v = env[k];
    if (v != null && String(v).trim() !== '') return v;
  }
  return null;
}

function hasEnv(env, key) {
  return env[key] != null && String(env[key]).trim() !== '';
}

function maskPhone(phone) {
  const p = String(phone || '').trim();
  if (!p) return '';
  const digits = p.replace(/\D/g, '');
  if (digits.length <= 4) return `...${digits}`;
  return `...${digits.slice(-4)}`;
}

function maskSid(sid) {
  const s = String(sid || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}...`;
  return `${s.slice(0, 2)}...${s.slice(-4)}`;
}

async function twilioAccountHasNumber({ accountSid, authToken, phone }) {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/IncomingPhoneNumbers.json?PageSize=200`;
  const auth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const res = await fetch(url, {
    headers: {
      Authorization: `Basic ${auth}`
    }
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Twilio ${res.status}: ${text || res.statusText}`);
  }
  const data = await res.json();
  const needle = String(phone || '').trim();
  const list = Array.isArray(data?.incoming_phone_numbers) ? data.incoming_phone_numbers : [];
  return list.some((n) => String(n?.phone_number || '').trim() === needle);
}

function summarizeKey(k) {
  return k;
}

async function main() {
  // Best-effort load local files, but process.env wins.
  const fileEnv = {
    ...(await readDotEnv(path.join(ROOT, '.env'))),
    ...(await readDotEnv(path.join(ROOT, '.env.local')))
  };

  const env = { ...fileEnv, ...process.env };

  const missingRequired = [];
  const warnings = [];

  // Core persistence (required for basically everything)
  if (!hasEnv(env, 'SUPABASE_URL')) missingRequired.push('SUPABASE_URL');

  const supabaseKey = pickEnvValue(env, [
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_SERVICE_KEY',
    'SUPABASE_ANON_KEY'
  ]);
  if (!supabaseKey) {
    missingRequired.push('SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY / SUPABASE_ANON_KEY)');
  }

  // Internal auth (needed for CRM/internal APIs)
  if (!hasEnv(env, 'INTERNAL_API_KEY')) {
    warnings.push('INTERNAL_API_KEY missing (CRM/internal endpoints will reject requests)');
  }
  if (!hasEnv(env, 'RESOURCE_OPS_TOKEN')) {
    warnings.push('RESOURCE_OPS_TOKEN missing (/api/publish-journey requires it)');
  }

  // Email (SendGrid)
  const sendgridEnabled = enabledUnlessFalse(env.SENDGRID_ENABLED);
  if (sendgridEnabled && !hasEnv(env, 'SENDGRID_API_KEY')) {
    warnings.push('SENDGRID_ENABLED is not false but SENDGRID_API_KEY is missing (email sends will be skipped)');
  }

  // SMS (Twilio)
  const useTwilio = truthy(env.USE_TWILIO);
  const liveTwilioCheck = truthy(env.ENV_CHECK_LIVE_TWILIO);
  if (useTwilio) {
    const hasFrom =
      hasEnv(env, 'TWILIO_PHONE_NUMBER') ||
      hasEnv(env, 'TWILIO_FROM_NUMBER') ||
      hasEnv(env, 'TWILIO_MESSAGING_SERVICE_SID');

    const missingTwilio = [];
    if (!hasEnv(env, 'TWILIO_ACCOUNT_SID')) missingTwilio.push('TWILIO_ACCOUNT_SID');
    if (!hasEnv(env, 'TWILIO_AUTH_TOKEN')) missingTwilio.push('TWILIO_AUTH_TOKEN');
    if (!hasFrom) missingTwilio.push('TWILIO_PHONE_NUMBER (or TWILIO_FROM_NUMBER / TWILIO_MESSAGING_SERVICE_SID)');

    if (missingTwilio.length) {
      warnings.push(`USE_TWILIO=true but missing: ${missingTwilio.join(', ')}`);
    } else if (liveTwilioCheck) {
      const fromPhone = pickEnvValue(env, ['TWILIO_PHONE_NUMBER', 'TWILIO_FROM_NUMBER']);
      const usingMsgService = hasEnv(env, 'TWILIO_MESSAGING_SERVICE_SID');

      if (fromPhone && !usingMsgService) {
        try {
          const ok = await twilioAccountHasNumber({
            accountSid: String(env.TWILIO_ACCOUNT_SID || '').trim(),
            authToken: String(env.TWILIO_AUTH_TOKEN || '').trim(),
            phone: fromPhone
          });
          if (!ok) {
            warnings.push(
              `Twilio live-check: from=${maskPhone(fromPhone)} is NOT an IncomingPhoneNumber on account ${maskSid(env.TWILIO_ACCOUNT_SID)} (credentials likely from a different project/account)`
            );
          }
        } catch (e) {
          warnings.push(
            `Twilio live-check failed: ${e?.message || e}`
          );
        }
      }
    }
  }

  // CRM outbox SMS toggle
  const smsDispatchEnabled = truthy(env.SMS_ENABLED);
  if (smsDispatchEnabled) {
    if (!useTwilio) {
      warnings.push('SMS_ENABLED=true but USE_TWILIO is not true (CRM SMS dispatch will fail)');
    }
    const hasFrom =
      hasEnv(env, 'TWILIO_PHONE_NUMBER') ||
      hasEnv(env, 'TWILIO_FROM_NUMBER') ||
      hasEnv(env, 'TWILIO_MESSAGING_SERVICE_SID');
    const missingTwilio = [];
    if (!hasEnv(env, 'TWILIO_ACCOUNT_SID')) missingTwilio.push('TWILIO_ACCOUNT_SID');
    if (!hasEnv(env, 'TWILIO_AUTH_TOKEN')) missingTwilio.push('TWILIO_AUTH_TOKEN');
    if (!hasFrom) missingTwilio.push('TWILIO_PHONE_NUMBER (or TWILIO_FROM_NUMBER / TWILIO_MESSAGING_SERVICE_SID)');
    if (missingTwilio.length) {
      warnings.push(`SMS_ENABLED=true but missing Twilio config: ${missingTwilio.join(', ')}`);
    }
  }

  // AI (OpenAI)
  if (!hasEnv(env, 'OPENAI_API_KEY')) {
    warnings.push('OPENAI_API_KEY missing (AI endpoints will fail)');
  }

  // Optional but common
  if (!hasEnv(env, 'PUBLIC_BASE_URL') && !hasEnv(env, 'VERCEL_URL')) {
    warnings.push('PUBLIC_BASE_URL not set (resume links will fall back to http://localhost:3000 in some cases)');
  }

  const ok = missingRequired.length === 0;

  // Output
  console.log('[env:check] h2s-campaign-intake');
  console.log(`[env:check] cwd: ${ROOT}`);
  console.log(`[env:check] files: ${Object.keys(fileEnv).length ? '.env/.env.local loaded' : 'no .env/.env.local found (using process.env only)'}`);

  if (ok) {
    console.log('[env:check] OK: required env vars present');
  } else {
    console.log('[env:check] FAIL: missing required env vars:');
    for (const k of missingRequired) console.log(`  - ${summarizeKey(k)}`);
  }

  if (warnings.length) {
    console.log('[env:check] Warnings:');
    for (const w of warnings) console.log(`  - ${w}`);
  }

  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => {
  console.error('[env:check] Error:', e?.message || e);
  process.exitCode = 1;
});
