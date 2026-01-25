import { applyCors } from './_lib/cors.js';
import { isTwilioEnabled } from './_lib/flags.js';

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const sendgrid_enabled = process.env.SENDGRID_ENABLED !== 'false';
  const sendgrid_api_key_present = !!process.env.SENDGRID_API_KEY;
  const sendgrid_from_email = process.env.SENDGRID_FROM_EMAIL || null;

  const sms_enabled = String(process.env.SMS_ENABLED || '').toLowerCase() === 'true';
  const use_twilio = isTwilioEnabled(process.env);
  const twilio_account_sid_present = !!process.env.TWILIO_ACCOUNT_SID;
  const twilio_auth_token_present = !!process.env.TWILIO_AUTH_TOKEN;
  const twilio_from_present = !!(process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_FROM_NUMBER || process.env.TWILIO_MESSAGING_SERVICE_SID);
  const twilio_ready = use_twilio && twilio_account_sid_present && twilio_auth_token_present && twilio_from_present;

  return res.status(200).json({
    ok: true,
    now: new Date().toISOString(),
    vercel_env: process.env.VERCEL_ENV || null,
    node_env: process.env.NODE_ENV || null,
    sendgrid: {
      enabled: sendgrid_enabled,
      api_key_present: sendgrid_api_key_present,
      from_email_present: !!sendgrid_from_email,
      from_email: sendgrid_from_email
    },
    sms: {
      enabled: sms_enabled,
      use_twilio,
      twilio_ready,
      twilio_account_sid_present,
      twilio_auth_token_present,
      twilio_from_present
    }
  });
}
