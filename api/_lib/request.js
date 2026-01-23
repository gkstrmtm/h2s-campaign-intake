export function getClientIp(req) {
  const xfwd = req.headers['x-forwarded-for'];
  if (typeof xfwd === 'string' && xfwd.length > 0) {
    return xfwd.split(',')[0].trim();
  }
  return (
    req.headers['x-real-ip'] ||
    req.connection?.remoteAddress ||
    req.socket?.remoteAddress ||
    'unknown'
  );
}

export function getBaseUrl(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;

  let proto = req.headers['x-forwarded-proto'] || null;
  if (Array.isArray(proto)) proto = proto[0];
  if (typeof proto === 'string') proto = proto.split(',')[0].trim();
  if (!proto) proto = 'http';

  if (host) {
    const hostname = String(host).split(':')[0].trim().toLowerCase();
    const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
    if (isLocalHost) proto = 'http';
    return `${proto}://${host}`;
  }

  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;

  return process.env.PUBLIC_BASE_URL || 'http://localhost:3000';
}
