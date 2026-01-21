// Best-effort in-memory rate limiter (per serverless instance)
// This is intentionally lightweight; combine with DB-level dedupe to prevent abuse.

const buckets = new Map();

export function checkRateLimit({ key, limit, windowMs }) {
  const now = Date.now();
  const entry = buckets.get(key);

  if (!entry || now - entry.start > windowMs) {
    buckets.set(key, { start: now, count: 1 });
    return { ok: true, remaining: limit - 1, resetMs: windowMs };
  }

  entry.count += 1;
  buckets.set(key, entry);

  if (entry.count > limit) {
    return { ok: false, remaining: 0, resetMs: windowMs - (now - entry.start) };
  }

  return { ok: true, remaining: limit - entry.count, resetMs: windowMs - (now - entry.start) };
}
