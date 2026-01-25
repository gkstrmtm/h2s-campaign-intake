export function isTrueEnv(value) {
  return String(value || '').trim().toLowerCase() === 'true';
}

// Twilio is considered enabled if either legacy or newer flags are set.
// - h2s-backend uses USE_TWILIO and TWILIO_ENABLED
// - this repo also uses SMS_ENABLED for CRM dispatch
export function isTwilioEnabled(env = process.env) {
  return (
    isTrueEnv(env.USE_TWILIO) ||
    isTrueEnv(env.TWILIO_ENABLED) ||
    isTrueEnv(env.SMS_ENABLED)
  );
}
