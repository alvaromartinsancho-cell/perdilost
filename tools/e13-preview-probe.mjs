import assert from 'node:assert/strict';

const target = new URL(process.argv[2] || '');
assert.equal(target.hostname.endsWith('.vercel.app'), true);
assert.equal(target.hostname.startsWith('project-mcf9q-'), true);
assert.equal(process.env.PERDILOST_PREVIEW_ISOLATED, 'true');
assert.equal(new URL(process.env.SUPABASE_URL || '').hostname,
  'qxrlkbqhphwxreeyeisx.supabase.co');
assert.equal(process.env.PERDILOST_EMAIL_DELIVERY_ENABLED, undefined);
assert.equal(process.env.RESEND_API_KEY, undefined);
assert.ok(process.env.VERCEL_OIDC_TOKEN);
const auth = { 'x-vercel-trusted-oidc-idp-token': process.env.VERCEL_OIDC_TOKEN };
async function check(path, expected) {
  const response = await fetch(new URL(path, target), { headers: auth, redirect: 'manual' });
  assert.equal(response.status, expected, `${path}: ${response.status}`);
  return response.text();
}
const home = await check('/', 200);
assert.match(home, /mantenimiento/i);
const privatePage = await check('/acceso-privado/', 200);
assert.match(privatePage, /acceso privado|private access/i);
await check('/api/get-recovery-item?code=10000000009141', 400);
const review = await check('/revision-aviso.html', 200);
assert.match(review, /noindex,nofollow/);
process.stdout.write('E13 Preview protected read-only probe: OK\n');
