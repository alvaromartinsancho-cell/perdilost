import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { serviceOrigin } from './_config.js';

const limits = {
  register: { ip: 20, code: 6 },
  found: { ip: 30, code: 12 },
  recovery: { ip: 40, code: 12 }
};

export async function reservePublicQuota(req, route, code, requestId = null, payload = null) {
  // Local simulations may run without Vercel configuration. A deployed public
  // endpoint must never become unmetered because a flag was omitted.
  if (process.env.PERDILOST_ABUSE_ENABLED !== '1') {
    return process.env.VERCEL_ENV
      ? { allowed: false, unavailable: true }
      : { allowed: true };
  }
  const secret = process.env.PERDILOST_ABUSE_SECRET;
  const origin = serviceOrigin('SUPABASE_URL');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!limits[route] || !secret || secret.length < 32 || !origin || !key) {
    return { allowed: false, unavailable: true };
  }
  // Vercel supplies x-vercel-forwarded-for. Accept the ordinary header only
  // during local simulations; a remote fallback could let a proxy change IPs.
  const header = process.env.VERCEL_ENV
    ? req.headers?.['x-vercel-forwarded-for']
    : req.headers?.['x-vercel-forwarded-for'] || req.headers?.['x-forwarded-for'];
  const ip = typeof header === 'string' ? header.split(',')[0].trim() : '';
  if (!isIP(ip)) return { allowed: false, unavailable: true };
  const hmac = value => `\\x${createHmac('sha256', secret).update(value).digest('hex')}`;
  const requestHash = requestId && payload ? hmac(`request:${route}:${requestId}:${payload}`) : null;
  try {
    for (const [bucketType, value] of [['ip', ip], ['code', code]]) {
      if (!value) continue;
      const name = requestHash ? 'reserve_perdilost_quota_idempotent' : 'reserve_perdilost_quota';
      const body = {
        p_route: route, p_bucket_type: bucketType,
        p_key_hash: hmac(`${route}:${bucketType}:${value}`),
        p_at: new Date().toISOString(), p_window_seconds: 3600,
        p_limit: limits[route][bucketType]
      };
      if (requestHash) body.p_request_hash = requestHash;
      const response = await fetch(`${origin}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { apikey: key, Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!response.ok) return { allowed: false, unavailable: true };
      const rows = await response.json();
      if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0].allowed !== 'boolean') {
        return { allowed: false, unavailable: true };
      }
      if (!rows[0].allowed) return { allowed: false, limited: true };
    }
    return { allowed: true };
  } catch {
    return { allowed: false, unavailable: true };
  }
}

export function quotaError(res, language, quota) {
  res.setHeader?.('Cache-Control', 'no-store');
  if (quota.limited) {
    res.setHeader?.('Retry-After', '3600');
    return res.status(429).json({ error: language === 'en'
      ? 'Too many attempts. Please try again later.'
      : 'Demasiados intentos. Inténtalo más tarde.' });
  }
  return res.status(503).json({ error: language === 'en'
    ? 'Service temporarily unavailable.' : 'Servicio temporalmente no disponible.' });
}
