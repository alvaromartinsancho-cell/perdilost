import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { processRegistrationEmail } from './_registration-worker.js';
import { processFoundEmailLocal } from './_found-worker.js';
import { processReminderEmailLocal } from './_reminder-worker.js';
import { createRecoveryToken } from './_recovery-token.js';
import { serviceOrigin } from './_config.js';

const DAY = 86400000;

export function authorizedCron(req) {
  const expected = process.env.CRON_SECRET;
  const auth = req.headers?.authorization;
  const actual = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!expected || !actual) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function dbRequest(origin, key) {
  return async (path, { method = 'GET', body } = {}) => fetch(`${origin}/rest/v1${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

function fixedTime(value, days) {
  const date = Date.parse(value);
  if (!Number.isFinite(date) || date > Date.now() + 60000) return null;
  const expiry = date + days * DAY;
  return expiry > Date.now() ? expiry : null;
}

export async function runOutbox({ request, send, baseUrl, reviewSecret } = {}) {
  const origin = serviceOrigin('SUPABASE_URL');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const app = baseUrl || serviceOrigin('APP_BASE_URL');
  if (!origin || !key || !app) throw new Error('Outbox configuration missing');
  const db = request || dbRequest(origin, key);
  const transport = send || makeSender();
  const secret = reviewSecret || process.env.RECOVERY_TOKEN_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Review secret missing');
  const makeReviewLink = async ({ report }) => {
    const expires = fixedTime(report.created_at, 7);
    if (!expires) return null;
    const token = createHmac('sha256', secret).update(`perdilost-review:${report.id}`).digest('base64url');
    const response = await db('/rpc/issue_perdilost_owner_review', {
      method: 'POST', body: { p_token_hash: createHash('sha256').update(token).digest('hex'),
        p_report_id: report.id, p_expires_at: new Date(expires).toISOString() }
    });
    if (!response.ok || await response.json() !== true) return null;
    const url = new URL('/revision-aviso.html', app);
    url.hash = new URLSearchParams({ token }).toString();
    return url.toString();
  };
  const makeRecoveryLink = ({ cycle, outbox }) => {
    const expires = fixedTime(outbox.created_at, 30);
    if (!expires) return null;
    const token = createRecoveryToken(cycle.code, cycle, expires);
    const url = new URL('/recuperado.html', app);
    url.hash = new URLSearchParams({ token }).toString();
    return url.toString();
  };
  const registration = await processRegistrationEmail({ request: db, send: transport });
  const found = await processFoundEmailLocal({ request: db, send: transport, makeReviewLink });
  const reminder = await processReminderEmailLocal({ request: db, send: transport, makeRecoveryLink });
  return { registration: registration.status, found: found.status, reminder: reminder.status };
}

// Drain a bounded number of events per cron invocation. Unfinished events
// remain in the outbox for the next run; leases and event keys prevent overlap.
export async function drainOutbox(options = {}) {
  const maxRounds = 10;
  const deadline = Date.now() + 15000;
  const handled = { registration: 0, found: 0, reminder: 0 };
  let rounds = 0;
  while (rounds < maxRounds && Date.now() < deadline) {
    const outcome = await runOutbox(options);
    rounds += 1;
    let active = false;
    for (const kind of Object.keys(handled)) {
      if (outcome[kind] !== 'idle') {
        handled[kind] += 1;
        active = true;
      }
    }
    if (!active) break;
  }
  return { rounds, handled };
}

function makeSender() {
  if (process.env.PERDILOST_EMAIL_DELIVERY_ENABLED !== '1') {
    throw new Error('Email delivery is disabled');
  }
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('Email provider is not configured');
  return async ({ idempotencyKey, ...message }) => {
    let response;
    try {
      response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(message)
      });
    } catch {
      throw Object.assign(new Error('Ambiguous provider result'), { kind: 'ambiguous' });
    }
    if (!response.ok) {
      const kind = response.status === 429 ? 'temporary' :
        response.status >= 500 ? 'ambiguous' : 'permanent';
      throw Object.assign(new Error('Provider rejected request'), { kind });
    }
    const result = await response.json();
    if (typeof result?.id !== 'string' || !result.id) {
      throw Object.assign(new Error('Ambiguous provider result'), { kind: 'ambiguous' });
    }
    return { id: result.id };
  };
}
