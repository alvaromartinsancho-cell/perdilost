import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecoveryToken, verifyRecoveryToken } from '../api/_recovery-token.js';
import { authorizeRecovery } from '../api/_recovery-auth.js';
import reviewHandler from '../api/review-found-report.js';
import { reservePublicQuota } from '../api/_public-quota.js';
import { runOutbox, drainOutbox } from '../api/_outbox-runner.js';

const code = '10000000009131';
const c1 = '11111111-1111-4111-8111-111111111111';
const c2 = '22222222-2222-4222-8222-222222222222';
const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;

function response(data, ok = true) { return { ok, json: async () => data }; }
function mockRes() {
  return { headers: {}, statusCode: 200, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } };
}
test.afterEach(() => { process.env = { ...originalEnv }; globalThis.fetch = originalFetch; });

test('historical recovery link works only on the first cycle; new links bind to a version', async () => {
  process.env.RECOVERY_TOKEN_SECRET = 'test-secret-with-more-than-thirty-two-characters';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
  process.env.PERDILOST_CYCLES_ENABLED = '1';
  let latest = { id: c1, cycle_number: 1, state: 'legacy_unknown', version: 0 };
  globalThis.fetch = async url => response(url.includes('/codes?')
    ? [{ code, status: 'registered' }] : [latest]);
  const oldLink = createRecoveryToken(code);
  assert.equal((await authorizeRecovery(oldLink, code)).ok, true);
  latest = { id: c2, cycle_number: 2, state: 'open', version: 0 };
  assert.equal((await authorizeRecovery(oldLink, code)).error, 'invalid_token');
  const currentLink = createRecoveryToken(code, latest);
  assert.equal((await authorizeRecovery(currentLink, code)).ok, true);
  latest = { ...latest, version: 1 };
  assert.equal((await authorizeRecovery(currentLink, code)).error, 'invalid_token');
  assert.equal(verifyRecoveryToken(currentLink).cycleId, c2);
});

test('review stays closed in maintenance and accepts only a valid single-use token', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
  process.env.PERDILOST_CYCLES_ENABLED = '1';
  const token = 'A'.repeat(43);
  const req = { method: 'POST', body: { token, decision: 'new_loss', language: 'en' } };
  let calls = 0;
  globalThis.fetch = async () => { calls++; return response('new_cycle_confirmed'); };
  let res = mockRes();
  await reviewHandler(req, res);
  assert.equal(res.statusCode, 503);
  assert.equal(calls, 0);
  process.env.PERDILOST_ALLOW_FOUND = 'open';
  res = mockRes();
  await reviewHandler({ ...req, body: { ...req.body, token: 'bad' } }, res);
  assert.equal(res.statusCode, 400);
  res = mockRes();
  await reviewHandler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.result, 'new_cycle_confirmed');
  assert.equal(calls, 1);
});

test('quota sends hashed identifiers and fails closed on upstream error', async () => {
  process.env.PERDILOST_ABUSE_ENABLED = '1';
  process.env.PERDILOST_ABUSE_SECRET = 'separate-fake-abuse-secret-over-32-chars';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return response([{ allowed: true, remaining: 5 }]);
  };
  const req = { headers: { 'x-vercel-forwarded-for': '203.0.113.7' } };
  assert.equal((await reservePublicQuota(req, 'found', code, c1, 'fake payload')).allowed, true);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => !JSON.stringify(call.body).includes(code) &&
    !JSON.stringify(call.body).includes('203.0.113.7')));
  assert.ok(calls.every(call => call.body.p_key_hash.startsWith('\\x')));
  globalThis.fetch = async () => response(null, false);
  assert.equal((await reservePublicQuota(req, 'found', code)).unavailable, true);
});

test('outbox runner with no due events never calls an email provider', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
  let sent = 0;
  const result = await runOutbox({
    request: async () => response([]), send: async () => { sent++; return { id: 'fake' }; },
    baseUrl: 'https://preview.example.invalid', reviewSecret: 'fake-review-secret-longer-than-thirty-two'
  });
  assert.deepEqual(result, { registration: 'idle', found: 'idle', reminder: 'idle' });
  assert.equal(sent, 0);
});

test('outbox uses a stable event key and quarantines an ambiguous provider result', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
  const event = { id: c1, kind: 'registration', code,
    event_key: `registration:${code}`, lease_token: c2 };
  let failureKind = null;
  const request = async (path, opts) => {
    if (path === '/rpc/claim_perdilost_email') return response(
      opts.body.p_kind === 'registration' ? [event] : []);
    if (path.startsWith('/items?')) return response([{ code,
      owner_name: 'Fictitious', contact_info: 'owner@example.invalid',
      description: 'Synthetic object', preferred_language: 'en' }]);
    if (path === '/rpc/fail_perdilost_email') {
      failureKind = opts.body.p_kind; return response(true);
    }
    throw new Error(`Unexpected fake path: ${path}`);
  };
  let sentKey = null;
  const send = async message => {
    sentKey = message.idempotencyKey;
    throw Object.assign(new Error('Synthetic timeout after acceptance'), { kind: 'ambiguous' });
  };
  const result = await runOutbox({ request, send,
    baseUrl: 'https://preview.example.invalid', reviewSecret: 'fake-review-secret-longer-than-thirty-two' });
  assert.equal(result.registration, 'ambiguous');
  assert.equal(sentKey, `registration:${code}`);
  assert.equal(failureKind, 'ambiguous');
});

test('found outbox creates a review link for a legacy unknown cycle without real email', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
  const reportId = c2;
  const event = { id: c1, kind: 'found', code,
    found_report_id: reportId, event_key: `found:${reportId}`, lease_token: c2 };
  let reviewIssued = false;
  const request = async (path, opts) => {
    if (path === '/rpc/claim_perdilost_email') return response(
      opts.body.p_kind === 'found' ? [event] : []);
    if (path.startsWith('/found_reports?')) return response([{
      id: reportId, code, message: 'Synthetic notice',
      created_at: new Date().toISOString(), review_state: 'pending_legacy',
      email_sent: false
    }]);
    if (path.startsWith('/items?')) return response([{
      code, owner_name: 'Fictitious', contact_info: 'owner@example.invalid',
      preferred_language: 'en'
    }]);
    if (path === '/rpc/issue_perdilost_owner_review') {
      reviewIssued = /^[0-9a-f]{64}$/.test(opts.body.p_token_hash);
      return response(true);
    }
    if (path === '/rpc/complete_perdilost_email') return response(true);
    throw new Error(`Unexpected fake path: ${path}`);
  };
  let sent = null;
  const result = await runOutbox({ request, send: async value => {
    sent = value; return { id: 'fake-provider-id' };
  }, baseUrl: 'https://preview.example.invalid',
  reviewSecret: 'fake-review-secret-longer-than-thirty-two' });
  assert.equal(result.found, 'sent');
  assert.equal(reviewIssued, true);
  assert.equal(sent.idempotencyKey, `found:${reportId}`);
  assert.match(sent.text, /revision-aviso\.html\?token=/);
});

test('reminder outbox uses the current cycle and a stable key with a fake sender', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
  process.env.RECOVERY_TOKEN_SECRET = 'test-secret-with-more-than-thirty-two-characters';
  const reportId = '33333333-3333-4333-8333-333333333333';
  const eventKey = `reminder:${c1}:${reportId}`;
  const event = { id: c2, kind: 'reminder', code, found_report_id: reportId,
    event_key: eventKey, lease_token: c1 };
  const request = async (path, opts) => {
    if (path === '/rpc/claim_perdilost_email') return response(
      opts.body.p_kind === 'reminder' ? [event] : []);
    if (path.startsWith('/email_outbox?')) return response([{
      id: c2, kind: 'reminder', code, found_report_id: reportId,
      loss_cycle_id: c1, created_at: new Date().toISOString()
    }]);
    if (path.startsWith('/found_reports?')) return response([{
      id: reportId, code, loss_cycle_id: c1
    }]);
    if (path.startsWith('/codes?')) return response([{ code, status: 'registered' }]);
    if (path.startsWith('/items?')) return response([{
      code, owner_name: 'Fictitious', contact_info: 'owner@example.invalid',
      description: 'Synthetic object', preferred_language: 'en', is_recovered: false
    }]);
    if (path.startsWith('/loss_cycles?')) return response([{
      id: c1, code, state: 'open', version: 0
    }]);
    if (path === '/rpc/complete_perdilost_email') return response(true);
    throw new Error(`Unexpected fake path: ${path}`);
  };
  let sent;
  const result = await runOutbox({ request, send: async value => {
    sent = value; return { id: 'fake-provider-id' };
  }, baseUrl: 'https://preview.example.invalid',
  reviewSecret: 'fake-review-secret-longer-than-thirty-two' });
  assert.equal(result.reminder, 'sent');
  assert.equal(sent.idempotencyKey, eventKey);
  assert.match(sent.text, /recuperado\.html\?token=/);
});

test('one cron invocation drains more than one queued registration with fake transport', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
  const secondCode = '10000000009132';
  const pending = [code, secondCode];
  const sent = [];
  const request = async (path, opts) => {
    if (path === '/rpc/claim_perdilost_email') {
      if (opts.body.p_kind !== 'registration' || pending.length === 0) return response([]);
      const current = pending.shift();
      return response([{ id: c1, kind: 'registration', code: current,
        event_key: `registration:${current}`, lease_token: c2 }]);
    }
    if (path.startsWith('/items?')) {
      const current = path.includes(secondCode) ? secondCode : code;
      return response([{ code: current, owner_name: 'Fictitious',
        contact_info: 'owner@example.invalid', description: 'Synthetic object',
        preferred_language: 'en' }]);
    }
    if (path === '/rpc/complete_perdilost_email') return response(true);
    throw new Error(`Unexpected fake path: ${path}`);
  };
  const result = await drainOutbox({ request, send: async value => {
    sent.push(value.idempotencyKey); return { id: 'fake-provider-id' };
  }, baseUrl: 'https://preview.example.invalid',
  reviewSecret: 'fake-review-secret-longer-than-thirty-two' });
  assert.deepEqual(sent, [`registration:${code}`, `registration:${secondCode}`]);
  assert.equal(result.handled.registration, 2);
  assert.equal(result.rounds, 3);
});
