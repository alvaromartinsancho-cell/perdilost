import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const target = new URL(process.argv[2] || '');
assert.match(target.hostname, /^project-mcf9q-[a-z0-9-]+\.vercel\.app$/);
const root = new URL('../', import.meta.url);
const local = new URL('local-artifacts/admin-e19/', root);
const envText = await readFile(new URL('preview.env', local), 'utf8');
function value(name) {
  const raw = envText.split(/\r?\n/).find(line => line.startsWith(`${name}=`))?.slice(name.length+1);
  if (!raw) return null;
  return raw.startsWith('"') ? JSON.parse(raw) : raw;
}
assert.equal(new URL(value('SUPABASE_URL')).hostname, 'qxrlkbqhphwxreeyeisx.supabase.co');
assert.equal(value('PERDILOST_PREVIEW_ISOLATED'), 'true');
assert.equal(value('PERDILOST_ADMIN_ENABLED'), '1');
assert.equal(value('RESEND_API_KEY'), null);
const oidc = value('VERCEL_OIDC_TOKEN');
assert.ok(oidc);
const cipher = (await readFile(new URL('admin-password.dpapi', local),'utf8')).trim();
const ps = spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
  'Add-Type -AssemblyName System.Security; $cipher=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $bytes=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Text.Encoding]::UTF8.GetString($bytes)'],
  {input:cipher,encoding:'utf8',windowsHide:true});
if(ps.status!==0) throw new Error('Local protected credential unavailable');
const password=ps.stdout.trim();
async function request(path,{method='GET',body,cookie,csrf}={}) {
  const headers={'x-vercel-trusted-oidc-idp-token':oidc,
    ...(method==='POST'?{'Origin':target.origin}:{}),
    ...(cookie?{'Cookie':cookie}:{}),
    ...(csrf?{'X-Admin-CSRF':csrf}:{})};
  if(body!==undefined) headers['Content-Type']=typeof body==='string'?'application/x-www-form-urlencoded':'application/json';
  return fetch(new URL(path,target),{method,headers,body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body),redirect:'manual'});
}
const loginPage=await request('/admin/login');assert.equal(loginPage.status,200);assert.match(await loginPage.text(),/Administración privada/);
const anonymous=await request('/admin/api/summary');assert.equal(anonymous.status,401);
const anonymousScript=await request('/admin/panel.js');assert.equal(anonymousScript.status,401);
const wrongOrigin=await fetch(new URL('/admin/login',target),{method:'POST',headers:{'x-vercel-trusted-oidc-idp-token':oidc,'Origin':'https://invalid.example','Content-Type':'application/x-www-form-urlencoded'},body:'password=x',redirect:'manual'});assert.equal(wrongOrigin.status,403);
const login=await request('/admin/login',{method:'POST',body:new URLSearchParams({password}).toString()});
assert.equal(login.status,303,`Login returned ${login.status}`);
const cookieHeader=login.headers.get('set-cookie');
if(!cookieHeader) throw new Error(`Login redirected without session cookie to ${new URL(login.headers.get('location')||'/',target).pathname}`);
const cookie=cookieHeader.split(';')[0];
assert.match(login.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);
const session=await request('/admin/api/session',{cookie});assert.equal(session.status,200);
const {csrf}=await session.json();assert.ok(csrf);
const summary=await request('/admin/api/summary',{cookie});assert.equal(summary.status,200);
const {counts,monthly}=await summary.json();assert.equal(counts.codes,35);assert.equal(counts.items,14);assert.equal(counts.reports,12);assert.equal(counts.openCycles,12);assert.equal(monthly.length,6);
const list=await request('/admin/api/list?kind=codes&page=1&q=9000',{cookie});assert.equal(list.status,200);const codeRows=(await list.json()).rows;assert.equal(codeRows.length,20);
const ownerList=await request('/admin/api/list?kind=owners',{cookie});assert.equal(ownerList.status,200);const owners=await ownerList.json();assert.equal(owners.rows[0].contact_info,'••••');
const exportCsv=await request('/admin/api/export-codes',{cookie});assert.equal(exportCsv.status,200);assert.match(exportCsv.headers.get('content-type'),/text\/csv/);assert.match(await exportCsv.text(),/codigo,|"codigo"/);
const detail=await request('/admin/api/detail?kind=items&id='+encodeURIComponent(owners.rows[0].id),{cookie});assert.equal(detail.status,200);
const noCsrf=await request('/admin/api/note',{method:'POST',cookie,body:{subject_type:'code',subject_id:'90000000000001',body:'E19 ficticia'}});assert.equal(noCsrf.status,403);
const note=await request('/admin/api/note',{method:'POST',cookie,csrf,body:{subject_type:'code',subject_id:String(codeRows[0].id),body:'E19 nota ficticia de prueba'}});assert.equal(note.status,201);
const draft=await request('/admin/api/draft',{method:'POST',cookie,csrf,body:{subject_type:'support',subject_id:'E19-DEMO',template:'support',language:'es',recipient_hint:'demo@example.invalid',subject:'Prueba E19',body:'Borrador ficticio, sin envío.'}});assert.equal(draft.status,201);assert.equal((await draft.json()).status,'draft');
const logout=await request('/admin/api/logout',{method:'POST',cookie,csrf,body:{}});assert.equal(logout.status,303);
const revoked=await request('/admin/api/session',{cookie});assert.equal(revoked.status,401);
const maintenance=await request('/');assert.equal(maintenance.status,200);assert.match(await maintenance.text(),/mantenimiento/i);
process.stdout.write('E19 remote Preview: auth, session, CSRF, 35/14/12 fixtures, pagination, masked owners, detail, note, draft, revocation and maintenance OK; no real mail.\n');
