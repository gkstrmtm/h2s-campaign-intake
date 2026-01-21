import crypto from 'crypto';

function getProvidedApiKey(req) {
  return (
    req.headers['x-internal-api-key'] ||
    req.headers['x-resource-ops-token'] ||
    req.headers['x-api-key'] ||
    (req.headers.authorization && String(req.headers.authorization).startsWith('Bearer ')
      ? String(req.headers.authorization).slice('Bearer '.length)
      : null)
  );
}

function timingSafeEqual(a, b) {
  const aa = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (aa.length !== bb.length) return false;
  return crypto.timingSafeEqual(aa, bb);
}

export function requireInternalApiKey(req) {
  const expected = process.env.INTERNAL_API_KEY;
  if (!expected) {
    return { ok: false, status: 500, error: 'Server misconfigured: INTERNAL_API_KEY is not set' };
  }

  const provided = getProvidedApiKey(req);

  if (!provided) return { ok: false, status: 401, error: 'Missing API key' };

  // Avoid leaking timing information.
  if (!timingSafeEqual(provided, expected)) {
    return { ok: false, status: 403, error: 'Invalid API key' };
  }

  return { ok: true };
}

export function requireResourceOpsToken(req) {
  const expected = process.env.RESOURCE_OPS_TOKEN;
  if (!expected) {
    return { ok: false, status: 500, error: 'Server misconfigured: RESOURCE_OPS_TOKEN is not set' };
  }

  const provided = getProvidedApiKey(req);

  if (!provided) return { ok: false, status: 401, error: 'Missing API key' };

  if (!timingSafeEqual(provided, expected)) {
    return { ok: false, status: 403, error: 'Invalid API key' };
  }

  return { ok: true };
}

// Development helper: accept either INTERNAL_API_KEY or RESOURCE_OPS_TOKEN.
// Intended for full-functionality development mode.
export function requireCrmDevAuth(req) {
  // Internal/testing mode: rely on upstream protection (e.g., Vercel Deployment Protection)
  // and disable app-level API keys entirely.
  if (String(process.env.CRM_DISABLE_APP_AUTH || '').toLowerCase() === 'true') {
    return { ok: true, mode: 'disabled' };
  }

  const expectedInternal = process.env.INTERNAL_API_KEY || null;
  const expectedResource = process.env.RESOURCE_OPS_TOKEN || null;

  if (!expectedInternal && !expectedResource) {
    return { ok: false, status: 500, error: 'Server misconfigured: INTERNAL_API_KEY and RESOURCE_OPS_TOKEN are not set' };
  }

  const provided = getProvidedApiKey(req);
  if (!provided) return { ok: false, status: 401, error: 'Missing API key' };

  if (expectedInternal && timingSafeEqual(provided, expectedInternal)) return { ok: true, mode: 'internal' };
  if (expectedResource && timingSafeEqual(provided, expectedResource)) return { ok: true, mode: 'resource_ops' };

  return { ok: false, status: 403, error: 'Invalid API key' };
}
