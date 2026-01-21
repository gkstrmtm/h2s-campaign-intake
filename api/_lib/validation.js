export function normalizeEmail(email) {
  const value = String(email || '').trim().toLowerCase();
  return value || null;
}

export function isLikelyValidEmail(email) {
  if (!email) return false;
  // Basic sanity check (not RFC-complete)
  if (email.length < 6 || email.length > 254) return false;
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@')) return false;
  const domain = email.slice(at + 1);
  if (!domain || !domain.includes('.')) return false;
  return true;
}

export function normalizeUsPhoneToE164(phoneRaw) {
  // US default: if 10 digits => +1, if 11 digits starting with 1 => +1
  const raw = String(phoneRaw || '').trim();
  const digits = raw.replace(/\D/g, '');

  if (!digits) return null;

  // If user provided + and enough digits, trust it as E.164-ish
  if (raw.startsWith('+') && digits.length >= 11 && digits.length <= 15) {
    return `+${digits}`;
  }

  // US defaults
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;

  return null;
}

export function isLikelyValidZip(zip) {
  if (!zip) return true;
  const z = String(zip).trim();
  return /^\d{5}(-\d{4})?$/.test(z);
}

export function normalizeZip(zip) {
  const z = String(zip || '').trim();
  return z || null;
}

export function normalizeFirstName(firstName) {
  const v = String(firstName || '').trim();
  return v || null;
}

export function normalizeIntent(intent) {
  const allowed = new Set(['tv', 'cameras', 'doorbell', 'wifi', 'bundle_unsure']);
  const v = String(intent || '').trim().toLowerCase();
  return allowed.has(v) ? v : null;
}
