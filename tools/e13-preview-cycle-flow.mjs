import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import { createRecoveryToken } from '../api/_recovery-token.js';

const target = new URL(process.argv[2] || '');
assert.equal(target.hostname.startsWith('project-mcf9q-'), true);
assert.equal(new URL(process.env.SUPABASE_URL || '').hostname,
  'qxrlkbqhphwxreeyeisx.supabase.co');
assert.equal(process.env.PERDILOST_PREVIEW_ISOLATED, 'true');
assert.equal(process.env.PERDILOST_EMAIL_DELIVERY_ENABLED, undefined);
assert.equal(process.env.RESEND_API_KEY, undefined);
assert.ok(process.env.VERCEL_OIDC_TOKEN);
assert.ok(process.env.RECOVERY_TOKEN_SECRET?.length >= 32);
const cli = path.resolve(import.meta.dirname, '..', '..', 'perdilost',
  'local-artifacts', 'supabase-cli', 'supabase.exe');
const code = '10000000009141';
const baseHeaders = { 'x-vercel-trusted-oidc-idp-token': process.env.VERCEL_OIDC_TOKEN };
function db(sql, readOnly = true) {
  const args = ['db','query','--remote=qxrlkbqhphwxreeyeisx',
    '--output-format','json', ...(readOnly ? ['--read-only'] : ['--yes']), sql];
  const output = execFileSync(cli, args, { encoding: 'utf8', windowsHide: true,
    env: { ...process.env, DO_NOT_TRACK: '1' }, timeout: 30000 });
  return JSON.parse(output).rows;
}
async function post(pathname, body) {
  const response = await fetch(new URL(pathname, target), {
    method:'POST', headers:{...baseHeaders,'Content-Type':'application/json'},
    body:JSON.stringify(body)
  });
  return { status:response.status, data:await response.json() };
}
const oldToken = createRecoveryToken(code);
const resolved = await post('/api/resolve-recovery-token', { token:oldToken,language:'en' });
assert.equal(resolved.status, 200);
const item = await fetch(new URL(`/api/get-recovery-item?code=${code}&language=en`, target), {
  headers:{...baseHeaders, Authorization:`Bearer ${oldToken}`}
});
assert.equal(item.status, 200);
const closed = await post('/api/confirm-recovery', {
  code,token:oldToken,recovered:true,comments:'Synthetic recovery',language:'en'
});
assert.equal(closed.status, 200);
const found = await post('/api/report-found-item', {
  code,finder_name:'',finder_phone:'',finder_contact:'',
  message:'Synthetic second report after recovery',language:'en',
  request_id:'61616161-6161-4616-8616-616161616161',privacy_accepted:true
});
assert.equal(found.status, 200);
const reports = db(`select id::text,review_state from public.found_reports where code='${code}' and message='Synthetic second report after recovery'`);
assert.equal(reports.length, 1);
assert.equal(reports[0].review_state, 'pending');
const reportId = reports[0].id;
assert.match(reportId, /^[0-9a-f-]{36}$/);
const token = createHmac('sha256', process.env.RECOVERY_TOKEN_SECRET)
  .update(`perdilost-review:${reportId}`).digest('base64url');
const hash = createHash('sha256').update(token).digest('hex');
const issued = db(`select public.issue_perdilost_owner_review('${hash}','${reportId}',now()+interval '1 day') as issued`, false);
assert.equal(issued[0]?.issued, true);
const decided = await post('/api/review-found-report', {token,decision:'new_loss',language:'en'});
assert.equal(decided.status, 200);
assert.equal(decided.data.result, 'new_cycle_confirmed');
const again = await post('/api/review-found-report', {token,decision:'new_loss',language:'en'});
assert.equal(again.data.result, 'already_decided');
const cycles = db(`select id::text,cycle_number,version,state from public.loss_cycles where code='${code}' order by cycle_number desc limit 1`);
assert.equal(cycles[0].cycle_number, 2);
assert.equal(cycles[0].state, 'open');
const stale = await post('/api/confirm-recovery', {
  code,token:oldToken,recovered:false,language:'en'
});
assert.equal(stale.status, 400);
const currentToken = createRecoveryToken(code, cycles[0]);
const negative = await post('/api/confirm-recovery', {
  code,token:currentToken,recovered:false,comments:'Synthetic not yet',language:'en'
});
assert.equal(negative.status, 200);
process.stdout.write('E13 Preview synthetic recovery, owner review and second loss: OK\n');
