import assert from 'node:assert/strict';

const target = new URL(process.argv[2] || '');
assert.match(target.hostname, /^project-mcf9q-[a-z0-9-]+\.vercel\.app$/);
assert.equal(process.env.PERDILOST_PREVIEW_ISOLATED, 'true');
assert.equal(new URL(process.env.SUPABASE_URL || '').hostname,
  'qxrlkbqhphwxreeyeisx.supabase.co');
assert.equal(process.env.PERDILOST_EMAIL_DELIVERY_ENABLED, undefined);
assert.equal(process.env.RESEND_API_KEY, undefined);
assert.ok(process.env.VERCEL_OIDC_TOKEN);

const auth = { 'x-vercel-trusted-oidc-idp-token': process.env.VERCEL_OIDC_TOKEN };
async function get(path) {
  return fetch(new URL(path, target), { headers: auth, redirect: 'manual' });
}
async function post(path, body) {
  const response = await fetch(new URL(path, target), {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'manual'
  });
  return { status: response.status, body: await response.json() };
}

const home = await get('/');
assert.equal(home.status, 200);
assert.match(await home.text(), /mantenimiento/i);
assert.equal(home.headers.get('x-frame-options'), 'DENY');
assert.equal(home.headers.get('referrer-policy'), 'no-referrer');
assert.match(home.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
const privatePage = await get('/acceso-privado/');
assert.equal(privatePage.status, 200);
assert.match(await privatePage.text(), /acceso privado/i);
const recovery = await get('/recuperado.html');
assert.equal(recovery.status, 200);
assert.match(recovery.headers.get('x-robots-tag') || '', /noindex/);
assert.match(recovery.headers.get('cache-control') || '', /no-store/);

const code = '10000000009141'; // Staging-only, confirmed absent before the probe.
const registration = await post('/api/register-code', {
  code, owner_name: 'Synthetic owner', description: 'Synthetic item',
  contact_info: 'owner@example.invalid', contact_info_repeat: 'owner@example.invalid',
  language: 'en', privacy_accepted: true
});
assert.equal(registration.status, 400);
assert.doesNotMatch(registration.body.error, /registered|available|active/i);
const notice = await post('/api/report-found-item', {
  code, message: 'Synthetic notice', request_id: 'cf3581e3-bf49-48f6-8a38-5d06e6ca82ae',
  language: 'en', privacy_accepted: true
});
assert.equal(notice.status, 400);
assert.doesNotMatch(notice.body.error, /registered|available|active/i);
const invalidToken = await post('/api/resolve-recovery-token', { token: 'invalid', language: 'en' });
assert.equal(invalidToken.status, 400);
process.stdout.write('E17 Preview: maintenance, private login, headers, generic errors, invalid token OK; no real email.\n');
