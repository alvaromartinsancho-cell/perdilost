import assert from 'node:assert/strict';

const target = new URL(process.argv[2] || '');
assert.equal(target.hostname.startsWith('project-mcf9q-'), true);
assert.equal(new URL(process.env.SUPABASE_URL || '').hostname,
  'qxrlkbqhphwxreeyeisx.supabase.co');
assert.equal(process.env.PERDILOST_PREVIEW_ISOLATED, 'true');
assert.equal(process.env.PERDILOST_EMAIL_DELIVERY_ENABLED, undefined);
assert.equal(process.env.RESEND_API_KEY, undefined);
const code = '10000000009141'; // Synthetic staging-only label.
const auth = { 'x-vercel-trusted-oidc-idp-token': process.env.VERCEL_OIDC_TOKEN,
  'Content-Type': 'application/json' };
async function post(path, body) {
  const response = await fetch(new URL(path, target), {
    method: 'POST', headers: auth, body: JSON.stringify(body)
  });
  const result = await response.json();
  return { status: response.status, result };
}
const registration = await post('/api/register-code', {
  code, owner_name: 'Fictitious owner', owner_phone: '',
  contact_info: 'owner@example.invalid', contact_info_repeat: 'owner@example.invalid',
  description: 'Synthetic test object', language: 'en', privacy_accepted: true
});
assert.equal(registration.status, 200, `registration: ${registration.status}`);
assert.equal(registration.result.emailQueued, true);
const report = {
  code, finder_name: '', finder_phone: '', finder_contact: '',
  message: 'Synthetic message: item at test desk.', language: 'en',
  request_id: '41414141-4141-4414-8414-414141414141', privacy_accepted: true
};
const found = await post('/api/report-found-item', report);
assert.equal(found.status, 200, `found: ${found.status}`);
assert.equal(found.result.emailQueued, true);
const duplicate = await post('/api/report-found-item', report);
assert.equal(duplicate.status, 200, `duplicate: ${duplicate.status}`);
const noConsent = await post('/api/report-found-item', {
  ...report, request_id: '51515151-5151-4515-8515-515151515151', privacy_accepted: false
});
assert.equal(noConsent.status, 400);
const negativeRecovery = await post('/api/confirm-recovery', {
  code, token: 'invalid', recovered: true, comments: '', language: 'en'
});
assert.equal(negativeRecovery.status, 400);
const negativeReview = await post('/api/review-found-report', {
  token: 'A'.repeat(43), decision: 'new_loss', language: 'en'
});
assert.equal(negativeReview.status, 409);
process.stdout.write('E13 Preview synthetic registration, found, duplicate and negative paths: OK\n');
