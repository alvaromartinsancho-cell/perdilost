import test from 'node:test';
import assert from 'node:assert/strict';
import register from '../api/register-code.js';
import found from '../api/report-found-item.js';
import { reservePublicQuota } from '../api/_public-quota.js';

const keys = [
  'VERCEL_ENV', 'PERDILOST_ALLOW_REGISTER', 'PERDILOST_ALLOW_FOUND',
  'PERDILOST_REGISTER_MODE', 'PERDILOST_FOUND_MODE',
  'PERDILOST_PREVIEW_ISOLATED',
  'PERDILOST_ABUSE_ENABLED', 'PERDILOST_ABUSE_SECRET',
  'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY'
];

function res() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

function env(values) {
  const before = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, values);
  return () => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

const validRegistration = {
  code: '12345678901234', owner_name: 'Fictitious owner',
  contact_info: 'owner@example.invalid', contact_info_repeat: 'owner@example.invalid',
  description: 'Synthetic item', privacy_accepted: true, language: 'en'
};
const validNotice = {
  code: '12345678901234', message: 'Synthetic report', privacy_accepted: true,
  request_id: '30a7630a-2d60-4a2a-a508-d58bde403ad1', language: 'en'
};
const syntheticConfig = {
  VERCEL_ENV: 'preview', PERDILOST_PREVIEW_ISOLATED: 'true',
  PERDILOST_ALLOW_REGISTER: 'open', PERDILOST_ALLOW_FOUND: 'open',
  PERDILOST_ABUSE_ENABLED: '1', PERDILOST_ABUSE_SECRET: 's'.repeat(48),
  SUPABASE_URL: 'https://staging.invalid', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-only',
  RESEND_API_KEY: 'synthetic-mail-key'
};
const trustedHeaders = { 'x-vercel-forwarded-for': '203.0.113.8' };

test('a remote endpoint fails closed when abuse configuration is absent', async () => {
  const restore = env({ VERCEL_ENV: 'preview' });
  const oldFetch = globalThis.fetch;
  try {
    globalThis.fetch = () => { throw new Error('No network expected'); };
    const result = await reservePublicQuota({ headers: trustedHeaders }, 'recovery', null);
    assert.deepEqual(result, { allowed: false, unavailable: true });
  } finally { globalThis.fetch = oldFetch; restore(); }
});

test('a remote quota rejects an untrusted forwarded-IP fallback', async () => {
  const restore = env(syntheticConfig);
  const oldFetch = globalThis.fetch;
  try {
    globalThis.fetch = () => { throw new Error('No network expected'); };
    const result = await reservePublicQuota({ headers: { 'x-forwarded-for': '203.0.113.8' } }, 'register', validRegistration.code);
    assert.deepEqual(result, { allowed: false, unavailable: true });
  } finally { globalThis.fetch = oldFetch; restore(); }
});

test('opening remote forms cannot invoke the legacy write-and-email paths', async () => {
  const restore = env({ ...syntheticConfig, PERDILOST_REGISTER_MODE: 'legacy', PERDILOST_FOUND_MODE: 'legacy' });
  const oldFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (input) => {
      calls.push(String(input));
      assert.match(String(input), /^https:\/\/staging\.invalid\/rest\/v1\/rpc\/reserve_perdilost_quota/);
      return { ok: true, json: async () => [{ allowed: true }] };
    };
    const registration = res();
    await register({ method: 'POST', headers: trustedHeaders, body: validRegistration }, registration);
    assert.equal(registration.statusCode, 503);
    const notice = res();
    await found({ method: 'POST', headers: trustedHeaders, body: validNotice }, notice);
    assert.equal(notice.statusCode, 503);
    assert.equal(calls.length, 2, 'only the two registration quota checks may run');
  } finally { globalThis.fetch = oldFetch; restore(); }
});

test('registered and unavailable code errors have indistinguishable public registration responses', async () => {
  const restore = env({ ...syntheticConfig, PERDILOST_REGISTER_MODE: 'rpc_outbox' });
  const oldFetch = globalThis.fetch;
  try {
    const results = [];
    for (const outcome of ['already_registered', 'invalid_code']) {
      globalThis.fetch = async (input) => {
        const path = new URL(input).pathname;
        if (path.includes('reserve_perdilost_quota')) return { ok: true, json: async () => [{ allowed: true }] };
        assert.equal(path, '/rest/v1/rpc/register_perdilost_code_outbox');
        return { ok: true, json: async () => outcome };
      };
      const response = res();
      await register({ method: 'POST', headers: trustedHeaders, body: validRegistration }, response);
      results.push({ status: response.statusCode, body: response.body });
    }
    assert.deepEqual(results[0], results[1]);
    assert.equal(results[0].status, 400);
  } finally { globalThis.fetch = oldFetch; restore(); }
});

test('an unavailable found-item code does not disclose registration status', async () => {
  const restore = env({ ...syntheticConfig, PERDILOST_FOUND_MODE: 'rpc_outbox' });
  const oldFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input) => {
      const path = new URL(input).pathname;
      if (path.includes('reserve_perdilost_quota')) return { ok: true, json: async () => [{ allowed: true }] };
      assert.equal(path, '/rest/v1/rpc/record_perdilost_found_cycle_outbox');
      return { ok: true, json: async () => null };
    };
    const response = res();
    await found({ method: 'POST', headers: trustedHeaders, body: validNotice }, response);
    assert.equal(response.statusCode, 400);
    assert.doesNotMatch(response.body.error, /registered|registrado/i);
  } finally { globalThis.fetch = oldFetch; restore(); }
});
