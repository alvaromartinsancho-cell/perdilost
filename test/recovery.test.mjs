import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import getRecoveryItem from '../api/get-recovery-item.js';
import confirmRecovery from '../api/confirm-recovery.js';
import resolveRecoveryToken from '../api/resolve-recovery-token.js';
import { createRecoveryToken, verifyRecoveryToken, RECOVERY_TOKEN_PURPOSE } from '../api/_recovery-token.js';

const CODE = '12345678901234';
const OTHER_CODE = '23456789012345';
const TEST_URL = 'https://perdilost-test.invalid';
const TEST_SECRET = 'local-only-recovery-secret';

process.env.SUPABASE_URL = TEST_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-only-service-key';
process.env.RECOVERY_TOKEN_SECRET = TEST_SECRET;

// Every test replaces fetch. A missing mock fails closed instead of reaching the network.
globalThis.fetch = async () => { throw new Error('Unmocked network request blocked'); };

function response() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

async function invoke(handler, request) {
  const res = response();
  await handler(request, res);
  return res;
}

function signedToken(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', TEST_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

function mockSupabase({ status = 'registered', codeExists = true, itemExists = true,
                        failCodes = false, failItems = false, patchRows = null } = {}) {
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_URL, 'No external service is allowed');
    calls.push({ path: url.pathname, method: options.method || 'GET', body: options.body });
    if (url.pathname === '/rest/v1/codes') {
      return { ok: !failCodes, json: async () => codeExists ? [{ code: CODE, status }] : [] };
    }
    if (url.pathname === '/rest/v1/items' && (options.method || 'GET') === 'GET') {
      return { ok: !failItems, json: async () => itemExists ? [{
        code: CODE, description: 'Synthetic item', preferred_language: 'en'
      }] : [] };
    }
    if (url.pathname === '/rest/v1/items' && options.method === 'PATCH') {
      assert.equal(options.headers.Prefer, 'return=representation');
      return { ok: !failItems, json: async () => patchRows ?? [{ code: CODE }] };
    }
    throw new Error('Unexpected mocked route');
  };
  return calls;
}

function getRequest(token, code = CODE, language = 'es') {
  return {
    method: 'GET',
    query: { code, language },
    headers: token ? { authorization: `Bearer ${token}` } : {}
  };
}

function confirmRequest(token, code = CODE, recovered = true, language = 'es') {
  return { method: 'POST', body: { code, token, recovered, comments: 'Synthetic comment', language } };
}

test('R17: query without token is rejected before database access', async () => {
  const calls = mockSupabase();
  const res = await invoke(getRecoveryItem, getRequest(null));
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('R18: confirmation without token is rejected before database access', async () => {
  const calls = mockSupabase();
  const res = await invoke(confirmRecovery, confirmRequest(null));
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('recovery API responses are non-cacheable and obsolete GET resolution is rejected', async () => {
  const calls = mockSupabase();
  const token = createRecoveryToken(CODE);
  const [get, confirm, oldResolve] = await Promise.all([
    invoke(getRecoveryItem, getRequest(token)),
    invoke(confirmRecovery, confirmRequest(token)),
    invoke(resolveRecoveryToken, { method: 'GET', query: { token } })
  ]);
  assert.equal(get.headers['Cache-Control'], 'no-store');
  assert.equal(confirm.headers['Cache-Control'], 'no-store');
  assert.equal(oldResolve.headers['Cache-Control'], 'no-store');
  assert.equal(oldResolve.statusCode, 405);
  assert.ok(calls.length > 0);
});

test('R14: malformed token is rejected', async () => {
  const calls = mockSupabase();
  const res = await invoke(getRecoveryItem, getRequest('invalid.token'));
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('R14: tampered token is rejected', async () => {
  const calls = mockSupabase();
  const token = createRecoveryToken(CODE);
  const replacement = token.endsWith('A') ? 'B' : 'A';
  const res = await invoke(getRecoveryItem, getRequest(`${token.slice(0, -1)}${replacement}`));
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('R14: expired token is rejected', async () => {
  const calls = mockSupabase();
  const token = signedToken({ version: 2, purpose: RECOVERY_TOKEN_PURPOSE, code: CODE, exp: Date.now() - 1 });
  const res = await invoke(getRecoveryItem, getRequest(token));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /caducado/);
  assert.equal(calls.length, 0);
});

test('R14: token for another code is rejected', async () => {
  const calls = mockSupabase();
  const res = await invoke(getRecoveryItem, getRequest(createRecoveryToken(CODE), OTHER_CODE));
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('R14: wrong token purpose is rejected', async () => {
  const calls = mockSupabase();
  const token = signedToken({ version: 2, purpose: 'another-purpose', code: CODE, exp: Date.now() + 10000 });
  const res = await invoke(confirmRecovery, confirmRequest(token));
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

for (const status of ['deactivated', 'retired']) {
  test(`R15: ${status} code is rejected`, async () => {
    const calls = mockSupabase({ status });
    const res = await invoke(getRecoveryItem, getRequest(createRecoveryToken(CODE)));
    assert.equal(res.statusCode, 400);
    assert.equal(calls.filter(call => call.path.endsWith('/items')).length, 0);
  });
}

test('R14: nonexistent code is rejected', async () => {
  mockSupabase({ codeExists: false });
  const res = await invoke(getRecoveryItem, getRequest(createRecoveryToken(CODE)));
  assert.equal(res.statusCode, 400);
});

test('R14: resolve accepts a valid registered token and returns only its code', async () => {
  mockSupabase();
  const res = await invoke(resolveRecoveryToken, {
    method: 'POST', body: { token: createRecoveryToken(CODE), language: 'en' }
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, code: CODE });
});

test('R17: legitimate query returns only item description and language', async () => {
  mockSupabase();
  const res = await invoke(getRecoveryItem, getRequest(createRecoveryToken(CODE)));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.description, 'Synthetic item');
  assert.equal(res.body.preferred_language, 'en');
  assert.equal(res.body.owner_name, undefined);
  assert.equal(res.body.contact_info, undefined);
});

test('R19: positive confirmation writes a recovery date', async () => {
  const calls = mockSupabase();
  const res = await invoke(confirmRecovery, confirmRequest(createRecoveryToken(CODE), CODE, true));
  assert.equal(res.statusCode, 200);
  const patch = calls.find(call => call.method === 'PATCH');
  assert.equal(JSON.parse(patch.body).is_recovered, true);
  assert.ok(JSON.parse(patch.body).recovered_at);
});

test('R19: confirmation does not claim success when no item was updated', async () => {
  mockSupabase({ patchRows: [] });
  const res = await invoke(confirmRecovery, confirmRequest(createRecoveryToken(CODE)));
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.ok, undefined);
});

test('R19: negative confirmation keeps future positive confirmation possible', async () => {
  const calls = mockSupabase();
  const token = createRecoveryToken(CODE);
  const negative = await invoke(confirmRecovery, confirmRequest(token, CODE, false));
  const positive = await invoke(confirmRecovery, confirmRequest(token, CODE, true));
  assert.equal(negative.statusCode, 200);
  assert.equal(positive.statusCode, 200);
  const patches = calls.filter(call => call.method === 'PATCH');
  assert.equal(patches.length, 2);
  assert.equal(JSON.parse(patches[0].body).is_recovered, false);
  assert.equal(JSON.parse(patches[0].body).recovered_at, null);
  assert.equal(JSON.parse(patches[1].body).is_recovered, true);
});

test('R20: signed token remains reusable until expiry while code is registered', () => {
  const token = createRecoveryToken(CODE);
  assert.equal(verifyRecoveryToken(token).ok, true);
  assert.equal(verifyRecoveryToken(token).ok, true);
});

test('R14: legacy signed reminder link remains valid until expiry', async () => {
  mockSupabase();
  const token = signedToken({ code: CODE, exp: Date.now() + 10000 });
  const res = await invoke(resolveRecoveryToken, { method: 'POST', body: { token, language: 'es' } });
  assert.equal(res.statusCode, 200);
  assert.equal(verifyRecoveryToken(token).legacy, true);
});

test('R24: upstream failure returns a safe 500 and makes no update', async () => {
  const calls = mockSupabase({ failCodes: true });
  const res = await invoke(confirmRecovery, confirmRequest(createRecoveryToken(CODE)));
  assert.equal(res.statusCode, 500);
  assert.equal(calls.some(call => call.method === 'PATCH'), false);
});

test('R25: errors respect ES and EN without leaking internals', async () => {
  const calls = mockSupabase();
  const es = await invoke(getRecoveryItem, getRequest('invalid.token', CODE, 'es'));
  const en = await invoke(getRecoveryItem, getRequest('invalid.token', CODE, 'en'));
  assert.match(es.body.error, /enlace/);
  assert.match(en.body.error, /link/);
  assert.equal(calls.length, 0);
});

test('R32: every simulated database request is confined to the invalid test host', async () => {
  const calls = mockSupabase();
  const res = await invoke(getRecoveryItem, getRequest(createRecoveryToken(CODE)));
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 2);
});
