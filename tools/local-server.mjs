import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRecoveryToken } from '../api/_recovery-token.js';
import registerCode from '../api/register-code.js';
import reportFoundItem from '../api/report-found-item.js';
import resolveRecoveryToken from '../api/resolve-recovery-token.js';
import getRecoveryItem from '../api/get-recovery-item.js';
import confirmRecovery from '../api/confirm-recovery.js';
import sendRecoveryReminders from '../api/send-recovery-reminders.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testHost = 'https://supabase.perdilost-test.invalid';
const emailHost = 'https://api.resend.com';
const fixtureCodes = {
  '10000000000001': 'active',
  '10000000000002': 'registered',
  '10000000000003': 'available',
  '10000000000004': 'ready_to_print',
  '10000000000005': 'deactivated',
  '10000000000006': 'retired'
};

function initialState() {
  return {
    codes: structuredClone(fixtureCodes),
    items: {
      '10000000000002': {
        code: '10000000000002', owner_name: 'Persona ficticia',
        contact_info: 'owner@example.invalid', description: 'Objeto ficticio',
        preferred_language: 'es', is_recovered: null,
        recovery_reminder_sent: false
      }
    },
    found_reports: [], emails: [], outbox: [], fail: null
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'Content-Type': 'application/json' }
  });
}

function matchCode(search) {
  const raw = search.get('code');
  return raw?.startsWith('eq.') ? raw.slice(3) : null;
}

function matchCodeSet(search) {
  const raw = search.get('code');
  if (!raw?.startsWith('in.(') || !raw.endsWith(')')) return null;
  return new Set([...raw.matchAll(/"([1-9][0-9]{13})"/g)].map(match => match[1]));
}

export function createLocalApp({ mode = 'maintenance' } = {}) {
  if (!['maintenance', 'open'].includes(mode)) throw new Error('Invalid local mode');
  if (process.env.VERCEL_ENV) throw new Error('Refusing to run under a Vercel environment');
  const allowedInherited = {
    SUPABASE_URL: value => value === testHost,
    SUPABASE_SERVICE_ROLE_KEY: value => value === 'LOCAL_FAKE_SERVICE_ROLE_KEY',
    RESEND_API_KEY: value => value === 'LOCAL_FAKE_RESEND_KEY',
    RECOVERY_TOKEN_SECRET: value => value === 'LOCAL_FAKE_RECOVERY_SECRET',
    CRON_SECRET: value => value === 'LOCAL_FAKE_CRON_SECRET',
    APP_BASE_URL: value => /^http:\/\/127\.0\.0\.1:\d+$/.test(value) ||
      value === 'https://preview.perdilost-test.invalid'
  };
  for (const [key, allowed] of Object.entries(allowedInherited)) {
    if (process.env[key] && !allowed(process.env[key])) {
      throw new Error(`Refusing inherited non-test configuration: ${key}`);
    }
  }
  process.env.SUPABASE_URL = testHost;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'LOCAL_FAKE_SERVICE_ROLE_KEY';
  process.env.RESEND_API_KEY = 'LOCAL_FAKE_RESEND_KEY';
  // The fake transport below intercepts every mail request; this exercises
  // the explicit local delivery gate without contacting Resend.
  process.env.PERDILOST_EMAIL_DELIVERY_ENABLED = '1';
  process.env.RECOVERY_TOKEN_SECRET = 'LOCAL_FAKE_RECOVERY_SECRET';
  process.env.CRON_SECRET = 'LOCAL_FAKE_CRON_SECRET';
  process.env.APP_BASE_URL = 'https://preview.perdilost-test.invalid';
  process.env.PERDILOST_REGISTER_MODE = 'rpc';
  process.env.PERDILOST_FOUND_MODE = 'legacy';
  process.env.PERDILOST_MAINTENANCE_MODE = mode === 'open' ? 'off' : 'on';
  delete process.env.PERDILOST_PREVIEW_ISOLATED;
  for (const key of ['REGISTER', 'FOUND', 'RECOVERY', 'REMINDERS']) {
    delete process.env[`PERDILOST_ALLOW_${key}`];
  }

  let state = initialState();
  const handlers = {
    '/api/register-code': registerCode,
    '/api/report-found-item': reportFoundItem,
    '/api/resolve-recovery-token': resolveRecoveryToken,
    '/api/get-recovery-item': getRecoveryItem,
    '/api/confirm-recovery': confirmRecovery,
    '/api/send-recovery-reminders': sendRecoveryReminders
  };

  // Every server-side fetch is intercepted. Any unrecognised destination fails.
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const method = options.method || 'GET';
    if (url.origin === emailHost && url.pathname === '/emails' && method === 'POST') {
      if (state.fail === 'email') return json({ message: 'Simulated failure' }, 503);
      const email = JSON.parse(options.body);
      state.emails.push({ id: `local-email-${state.emails.length + 1}`, ...email });
      return json({ id: `local-email-${state.emails.length}` });
    }
    if (url.origin !== testHost || !url.pathname.startsWith('/rest/v1/')) {
      throw new Error(`Blocked external fetch: ${url.origin}`);
    }
    if (state.fail === 'database') return json({ message: 'Simulated failure' }, 503);

    if (['/rest/v1/rpc/register_perdilost_code',
      '/rest/v1/rpc/register_perdilost_code_outbox'].includes(url.pathname) && method === 'POST') {
      if (state.fail === 'rpc_malformed') return json({ unexpected: true });
      const input = JSON.parse(options.body);
      const status = state.codes[input.p_code];
      if (!status) return json('invalid_code');
      if (status === 'registered' || state.items[input.p_code]) return json('already_registered');
      if (status !== 'active') return json('not_active');
      state.items[input.p_code] = {
        code: input.p_code, owner_name: input.p_owner_name,
        owner_phone: input.p_owner_phone, contact_info: input.p_contact_info,
        description: input.p_description, preferred_language: input.p_language,
        privacy_accepted: true, is_recovered: null, recovery_reminder_sent: false
      };
      state.codes[input.p_code] = 'registered';
      if (url.pathname.endsWith('_outbox')) {
        state.outbox.push({ event_key: `registration:${input.p_code}`, status: 'pending' });
      }
      if (state.fail === 'rpc_lost_response') throw new Error('Simulated lost RPC response');
      return json('registered');
    }

    if (url.pathname === '/rest/v1/rpc/record_perdilost_found_cycle_outbox' && method === 'POST') {
      const input = JSON.parse(options.body);
      const existing = state.found_reports.find(row => row.request_key === input.p_request_key);
      if (existing) {
        if (existing.code !== input.p_code || existing.message !== input.p_message) {
          return json({ message: 'Request key conflict' }, 409);
        }
        return json(existing.id);
      }
      if (state.codes[input.p_code] !== 'registered' || !state.items[input.p_code]) {
        return json(null);
      }
      const id = `00000000-0000-4000-8000-${String(state.found_reports.length + 1).padStart(12, '0')}`;
      state.found_reports.push({ id, request_key: input.p_request_key,
        code: input.p_code, message: input.p_message, email_sent: false });
      state.items[input.p_code].last_found_at = new Date().toISOString();
      state.outbox.push({ event_key: `found:${id}`, kind: 'found', status: 'pending' });
      if (state.fail === 'rpc_lost_response') throw new Error('Simulated lost RPC response');
      return json(id);
    }

    const table = url.pathname.slice('/rest/v1/'.length);
    const code = matchCode(url.searchParams);
    const codeSet = matchCodeSet(url.searchParams);
    if (table === 'codes') {
      if (method === 'GET') {
        const rows = Object.entries(state.codes)
          .filter(([value, status]) => (!code || code === value) &&
            (!codeSet || codeSet.has(value)) &&
            (!url.searchParams.get('status') || url.searchParams.get('status') === `eq.${status}`))
          .map(([value, status]) => ({ code: value, status }));
        return json(rows);
      }
      if (method === 'PATCH') {
        if (!code || !state.codes[code] ||
            (url.searchParams.has('status') &&
             url.searchParams.get('status') !== `eq.${state.codes[code]}`)) return json([]);
        state.codes[code] = JSON.parse(options.body).status;
        return json([{ code, status: state.codes[code] }]);
      }
    }
    if (table === 'items') {
      if (method === 'GET') {
        const rows = Object.values(state.items).filter(item =>
          (!code || item.code === code) && (!codeSet || codeSet.has(item.code)));
        return json(rows);
      }
      if (method === 'POST') {
        const item = JSON.parse(options.body);
        if (state.items[item.code]) return json({ message: 'duplicate key' }, 409);
        state.items[item.code] = { is_recovered: null, recovery_reminder_sent: false, ...item };
        return json([state.items[item.code]], 201);
      }
      if (method === 'PATCH') {
        if (state.items[code]) Object.assign(state.items[code], JSON.parse(options.body));
        return json(state.items[code] ? [state.items[code]] : []);
      }
      if (method === 'DELETE') {
        delete state.items[code];
        return json({});
      }
    }
    if (table === 'found_reports') {
      if (method === 'GET') return json(state.found_reports);
      if (method === 'POST') {
        const input = JSON.parse(options.body);
        const rows = (Array.isArray(input) ? input : [input]).map(report => ({
          ...report, id: state.found_reports.length + 1,
          created_at: new Date().toISOString()
        }));
        state.found_reports.push(...rows);
        return json(rows, 201);
      }
      if (method === 'PATCH') {
        const id = Number(url.searchParams.get('id')?.slice(3));
        const report = state.found_reports.find(row => row.id === id);
        if (report) Object.assign(report, JSON.parse(options.body));
        return json(report ? [report] : []);
      }
    }
    throw new Error(`Unimplemented local mock: ${method} ${table}`);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    // The local browser never needs a remote resource. Keep inline legacy JS working.
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; connect-src 'self'; script-src 'self' 'unsafe-inline'; " +
      "style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
      "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (url.pathname === '/__test/reset' && req.method === 'POST') {
      state = initialState();
      res.writeHead(204); return res.end();
    }
    if (url.pathname === '/__test/state') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(state));
    }
    if (url.pathname === '/__test/fail' && ['GET', 'POST'].includes(req.method)) {
      state.fail = url.searchParams.get('kind');
      res.writeHead(204); return res.end();
    }
    if (url.pathname === '/__test/token') {
      const code = url.searchParams.get('code') || '10000000000002';
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ token: createRecoveryToken(code) }));
    }
    if (handlers[url.pathname]) {
      res.setHeader('Cache-Control', 'no-store');
      if (state.fail === 'network') { req.socket.destroy(); return; }
      let raw = '';
      let receivedBytes = 0;
      for await (const chunk of req) {
        receivedBytes += chunk.length;
        raw += chunk;
        if (receivedBytes > 32768) { res.writeHead(413); return res.end(); }
      }
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; }
      catch { res.writeHead(400); return res.end(); }
      const reply = {
        status(code) { res.statusCode = code; return this; },
        setHeader(name, value) { res.setHeader(name, value); return this; },
        json(data) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify(data)); return this;
        }
      };
      try {
        await handlers[url.pathname]({
          method: req.method, query: Object.fromEntries(url.searchParams),
          body, headers: req.headers
        }, reply);
      } catch {
        if (!res.headersSent) { res.statusCode = 500; reply.json({ error: 'Local test error' }); }
      }
      return;
    }

    const publicFiles = new Map([
      ['/maintenance.html', 'maintenance.html'],
      ['/recuperado.html', 'recuperado.html'],
      ['/privacidad.html', 'privacidad.html'],
      ['/styles.css', 'styles.css'],
      ['/assets/fontawesome/css/all.min.css', 'assets/fontawesome/css/all.min.css'],
      ['/assets/fontawesome/webfonts/fa-solid-900.woff2',
        'assets/fontawesome/webfonts/fa-solid-900.woff2']
    ]);
    const filename = mode === 'maintenance' &&
      !publicFiles.has(url.pathname) ? 'maintenance.html' :
      publicFiles.get(url.pathname) || (url.pathname === '/' || url.pathname === '/index.html'
        ? 'index.html' : null);
    if (!filename) { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Type', filename.endsWith('.css')
      ? 'text/css; charset=utf-8' : filename.endsWith('.woff2')
        ? 'font/woff2' : 'text/html; charset=utf-8');
    res.end(await readFile(path.join(root, filename)));
  });

  return { server, getState: () => state, reset: () => { state = initialState(); } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const modeArg = process.argv.find(arg => arg.startsWith('--mode='));
  const portArg = process.argv.find(arg => arg.startsWith('--port='));
  const mode = modeArg?.slice(7) || 'maintenance';
  const port = Number(portArg?.slice(7) || 4173);
  const { server } = createLocalApp({ mode });
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write(`Local ${mode} test server: http://127.0.0.1:${server.address().port}\n`);
  });
}
