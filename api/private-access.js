import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serviceOrigin } from './_config.js';

const COOKIE = '__Secure-perdilost-owner';
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const root = process.cwd();
const FILES = {
  '': { url: join(root, 'index.html'), type: 'text/html; charset=utf-8' },
  'index.html': { url: join(root, 'index.html'), type: 'text/html; charset=utf-8' },
  'styles.css': { url: join(root, 'styles.css'), type: 'text/css; charset=utf-8' },
  'privacidad.html': { url: join(root, 'privacidad.html'), type: 'text/html; charset=utf-8' },
  'recuperado.html': { url: join(root, 'recuperado.html'), type: 'text/html; charset=utf-8' }
};
const MAINTENANCE = join(root, 'maintenance.html');

function commonHeaders(res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function send(res, status, type, body, method = 'GET') {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  return method === 'HEAD' ? res.end() : res.end(body);
}

function redirect(res, destination, cookie) {
  res.statusCode = 303;
  res.setHeader('Location', destination);
  if (cookie) res.setHeader('Set-Cookie', cookie);
  return res.end();
}

function loginPage(error = '') {
  const message = error === 'limited'
    ? '<p role="alert">Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.</p>'
    : error ? '<p role="alert">No se ha podido iniciar sesión.</p>' : '';
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>Acceso privado · Perdilost</title><style>body{box-sizing:border-box;font-family:system-ui,sans-serif;background:#f7f8f7;color:#15231b;min-height:100vh;display:flex;align-items:center;justify-content:center;margin:0;padding:1rem}main{box-sizing:border-box;width:100%;max-width:26rem;min-width:0;background:white;border:1px solid #dce5df;border-radius:1rem;padding:2rem;box-shadow:0 12px 32px #0001}h1{font-size:1.55rem;margin:0 0 .4rem}p{line-height:1.5}label{display:block;font-weight:600;margin:1.5rem 0 .5rem}input,button{box-sizing:border-box;width:100%;font:inherit;padding:.75rem;border-radius:.5rem}input{border:1px solid #9db3a5}button{margin-top:1rem;border:0;background:#12663b;color:white;font-weight:700;cursor:pointer}button:focus-visible,input:focus-visible{outline:3px solid #57a87c;outline-offset:2px}</style></head><body><main><h1>Acceso privado</h1><p>Solo para el propietario. La web pública continúa en mantenimiento.</p>${message}<form method="post" action="/acceso-privado/login" autocomplete="on"><label for="password">Contraseña</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="200"><button type="submit">Entrar</button></form></main></body></html>`;
}

function privateControls(html) {
  const controls = '<nav aria-label="Acceso privado" style="position:fixed;z-index:2147483647;top:.5rem;right:.5rem;display:flex;gap:.35rem;align-items:center;padding:.3rem .45rem;border-radius:.5rem;background:#fff;color:#123;box-shadow:0 2px 12px #0003;font:14px system-ui"><a href="/acceso-privado/">Inicio</a><a href="/acceso-privado/privacidad.html">Privacidad</a><form method="post" action="/acceso-privado/logout" style="margin:0"><button type="submit" style="font:inherit;cursor:pointer">Cerrar sesión</button></form></nav>';
  return html.replace(/<head>/i, '<head><base href="/acceso-privado/"><meta name="robots" content="noindex,nofollow,noarchive">')
    .replace(/<\/body>/i, `${controls}</body>`);
}

function cookieValue(req) {
  const raw = typeof req.headers?.cookie === 'string' ? req.headers.cookie : '';
  const match = raw.match(/(?:^|;\s*)__Secure-perdilost-owner=([A-Za-z0-9_-]{43})/);
  return match?.[1] || null;
}

function makeCookie(value, maxAge) {
  return `${COOKIE}=${value}; Path=/acceso-privado; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

function backend() {
  const url = serviceOrigin('SUPABASE_URL');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || (process.env.VERCEL_ENV === 'preview' &&
      process.env.PERDILOST_PREVIEW_ISOLATED !== 'true')) {
    throw new Error('Private access backend unavailable');
  }
  return { url, key };
}

async function database(path, { method = 'GET', body } = {}) {
  const { url, key } = backend();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(method === 'GET' ? {} : { Prefer: 'return=minimal' })
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  });
  if (!response.ok) throw new Error('Private access database request failed');
  return method === 'GET' ? response.json() : null;
}

async function enabled() {
  if (process.env.PERDILOST_PRIVATE_ACCESS_ENABLED !== 'on') return false;
  const rows = await database('private_access_control?id=eq.true&select=enabled&limit=1');
  return Array.isArray(rows) && rows.length === 1 && rows[0].enabled === true;
}

async function session(req) {
  const token = cookieValue(req);
  if (!token) return null;
  const hash = createHash('sha256').update(token).digest('hex');
  const now = encodeURIComponent(new Date().toISOString());
  const rows = await database(`private_access_sessions?token_hash=eq.${hash}&expires_at=gt.${now}&revoked_at=is.null&select=token_hash&limit=1`);
  return Array.isArray(rows) && rows.length === 1 ? { token, hash } : null;
}

function passwordMatches(input) {
  const setting = process.env.PERDILOST_PRIVATE_PASSWORD_HASH || '';
  const parts = setting.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt' || parts[1] !== '16384' ||
      parts[2] !== '8' || parts[3] !== '1') throw new Error('Password verifier unavailable');
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (salt.length !== 24 || expected.length !== 64) throw new Error('Password verifier unavailable');
  const derived = scryptSync(input, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(derived, expected);
}

function sameOrigin(req) {
  const origin = req.headers?.origin;
  const host = req.headers?.host;
  return typeof origin === 'string' && typeof host === 'string' &&
    origin === `https://${host}`;
}

function formPassword(req) {
  const type = String(req.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return null;
  const raw = typeof req.body === 'string' ? req.body
    : Buffer.isBuffer(req.body) ? req.body.toString('utf8')
    : req.body && typeof req.body === 'object' ? new URLSearchParams(req.body).toString() : '';
  if (Buffer.byteLength(raw, 'utf8') > 1024) return null;
  const value = new URLSearchParams(raw).get('password');
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null;
}

async function takeAttempt(req) {
  const ip = String(req.headers?.['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  const verifier = process.env.PERDILOST_PRIVATE_PASSWORD_HASH || '';
  if (!verifier) throw new Error('Password verifier unavailable');
  const clientKey = createHmac('sha256', verifier).update(ip).digest('hex');
  const { url, key } = backend();
  const response = await fetch(`${url}/rest/v1/rpc/private_access_take_attempt`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_client_key: clientKey }),
    cache: 'no-store'
  });
  if (!response.ok) throw new Error('Private access rate limit unavailable');
  return await response.json() === true;
}

export default async function handler(req, res) {
  commonHeaders(res);
  const method = req.method || 'GET';
  const path = typeof req.query?.path === 'string' ? req.query.path.replace(/^\/+|\/+$/g, '') : '';
  try {
    if (!await enabled()) {
      if (method !== 'GET' && method !== 'HEAD') return send(res, 503, 'text/plain; charset=utf-8', 'Acceso privado desactivado.');
      const page = await readFile(MAINTENANCE);
      return send(res, 200, 'text/html; charset=utf-8', page, method);
    }

    if (method === 'POST' && path === 'login') {
      if (!sameOrigin(req)) return send(res, 403, 'text/plain; charset=utf-8', 'Acceso denegado.');
      if (!await takeAttempt(req)) {
        res.setHeader('Retry-After', '900');
        return send(res, 429, 'text/html; charset=utf-8', loginPage('limited'));
      }
      const password = formPassword(req);
      if (!password || !passwordMatches(password)) {
        return send(res, 401, 'text/html; charset=utf-8', loginPage('invalid'));
      }
      const token = randomBytes(32).toString('base64url');
      const hash = createHash('sha256').update(token).digest('hex');
      await database('private_access_sessions', {
        method: 'POST',
        body: { token_hash: hash, expires_at: new Date(Date.now() + SESSION_SECONDS * 1000).toISOString() }
      });
      return redirect(res, '/acceso-privado/', makeCookie(token, SESSION_SECONDS));
    }

    if (method === 'POST' && path === 'logout') {
      if (!sameOrigin(req)) return send(res, 403, 'text/plain; charset=utf-8', 'Acceso denegado.');
      const active = await session(req);
      if (active) await database(`private_access_sessions?token_hash=eq.${active.hash}`, { method: 'DELETE' });
      return redirect(res, '/acceso-privado', makeCookie('', 0));
    }

    if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'text/plain; charset=utf-8', 'Método no permitido.');
    const active = await session(req);
    if (!active) {
      if (path === '' || path === 'login') return send(res, 200, 'text/html; charset=utf-8', loginPage(), method);
      return send(res, 401, 'text/plain; charset=utf-8', 'Inicia sesión.', method);
    }
    if (path === 'login' || (path === '' && req.url?.split('?')[0] === '/acceso-privado')) {
      return redirect(res, '/acceso-privado/');
    }
    const file = FILES[path];
    if (!file) return send(res, 404, 'text/plain; charset=utf-8', 'No encontrado.', method);
    let content = await readFile(file.url);
    if (file.type.startsWith('text/html')) content = privateControls(content.toString('utf8'));
    return send(res, 200, file.type, content, method);
  } catch {
    return send(res, 503, 'text/plain; charset=utf-8', 'Acceso privado temporalmente no disponible.', method);
  }
}
