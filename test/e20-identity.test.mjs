import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { handleIdentity, identitySession, kindAllowed, roleAllows } from '../api/admin-identity.js';

const USER = randomUUID(), AUTH_SESSION = randomUUID(), FACTOR = randomUUID(), RETRY_FACTOR = randomUUID(), BACKUP = randomUUID();
const key = randomBytes(32).toString('base64url');
process.env.VERCEL_ENV='preview';
process.env.PERDILOST_ADMIN_IDENTITY_MODE='1';
process.env.SUPABASE_URL='https://qxrlkbqhphwxreeyeisx.supabase.co';
process.env.SUPABASE_AUTH_ANON_KEY='test-publishable-key';
process.env.PERDILOST_ADMIN_IDENTITY_KEY=key;
process.env.PERDILOST_ADMIN_RATE_SECRET=randomBytes(32).toString('base64url');
const jwt = (aal,method='password') => ['eyJhbGciOiJIUzI1NiJ9',Buffer.from(JSON.stringify({sub:USER,session_id:AUTH_SESSION,aal,amr:[{method}],exp:Math.floor(Date.now()/1000)+3600})).toString('base64url'),'test'].join('.');
const store = {sessions:new Map(), identity:{user_id:USER,role:'superadmin',enabled:true,activation_pending:false,display_name:'Prueba E20',locale:'es',notify_security:true},factors:[],authActive:true,authCalls:[],activity:[],recoveryStatus:200,enrollCount:0};
function db(path,{method='GET',body}={}) {
  if(path==='rpc/admin_take_login_attempt') return true;
  if(path==='rpc/admin_auth_session_active') return store.authActive;
  if(path==='rpc/admin_recovery_eligible') return body.p_email==='demo.e20@example.invalid';
  if(path.startsWith('admin_identities?')) {
    if(method==='PATCH'){Object.assign(store.identity,body);return [store.identity];}
    if(path.includes('activation_pending=eq.true') && !store.identity.activation_pending)return [];
    return store.identity.enabled ? [store.identity] : [];
  }
  if(path==='admin_identity_sessions' && method==='POST'){store.sessions.set(body.token_hash,body);return [body];}
  if(path.startsWith('admin_identity_sessions?')) {
    const token=path.match(/token_hash=eq\.([0-9a-f]{64})/)?.[1];
    if(method==='GET') {
      if(token) { const row=store.sessions.get(token);return row&&!row.revoked_at?[row]:[]; }
      return [...store.sessions.values()].filter(row=>!row.revoked_at);
    }
    if(method==='PATCH') {
      const selected=token?[store.sessions.get(token)]:[...store.sessions.values()];
      for(const row of selected) if(row) Object.assign(row,body);
      return selected;
    }
  }
  if(path.startsWith('admin_login_attempts?') && method==='DELETE')return [];
  if(path==='admin_activity' && method==='POST'){store.activity.push(body);return [body];}
  throw Error(`Unexpected mock database path: ${path}`);
}
const originalFetch=global.fetch;
global.fetch=async (url,options={})=>{
  const path=new URL(url).pathname.replace('/auth/v1','');store.authCalls.push(path);
  const body=options.body?JSON.parse(options.body):{};
  const answer=(status,value)=>({ok:status>=200&&status<300,status,json:async()=>value});
  if(path==='/token' && new URL(url).searchParams.get('grant_type')==='password') {
    if(body.email!=='demo.e20@example.invalid'||body.password!=='fictional-password-123')return answer(400,{});
    return answer(200,{access_token:jwt('aal1'),refresh_token:'refresh-test',user:{id:USER,email:'demo.e20@example.invalid',email_confirmed_at:new Date().toISOString()}});
  }
  if(path==='/recover')return answer(store.recoveryStatus,{});
  if(path==='/user' && options.method==='PUT')return answer(200,{id:USER});
  if(path==='/user')return answer(200,{id:USER,email:'demo.e20@example.invalid',email_confirmed_at:new Date().toISOString(),...(store.factors.length ? {factors:store.factors} : {})});
  if(path==='/factors' && options.method==='POST') {const id=[FACTOR,RETRY_FACTOR,BACKUP][store.enrollCount++];const friendly_name=body.friendly_name;store.factors.push({id,factor_type:'totp',status:'unverified',friendly_name});return answer(200,{id,totp:{qr_code:'<svg/>',secret:'fictional-secret'}});}
  if(path.startsWith('/factors/') && options.method==='DELETE') {const id=path.split('/')[2],index=store.factors.findIndex(f=>f.id===id);if(index<0||store.factors[index].status!=='unverified')return answer(403,{});store.factors.splice(index,1);return answer(200,{id});}
  if(path.startsWith('/factors/') && path.endsWith('/challenge'))return answer(200,{id:AUTH_SESSION});
  if(path.startsWith('/factors/') && path.endsWith('/verify')){if(body.code!=='123456')return answer(400,{});store.factors.find(f=>path.includes(f.id)).status='verified';return answer(200,{access_token:jwt('aal2'),refresh_token:'refresh-verified'});}
  if(path==='/logout')return {ok:true,status:204};
  throw Error(`Unexpected mock Auth path: ${path}`);
};
test.after(()=>{global.fetch=originalFetch;});
function request(path,{method='GET',body,cookie,csrf,host='preview.example.test',origin=`https://${host}`}={}) {
  return {method,url:`/admin/${path}`,headers:{host,origin,'content-type':'application/json',cookie:cookie||'',...(csrf?{'x-admin-csrf':csrf}:{})},body};
}
function response(){return {statusCode:200,headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;},end(v){this.body=v?JSON.parse(v):null;}};}
async function call(path,options){const res=response();await handleIdentity(request(path,options),res,path,db);return res;}

test('roles and backend reading permissions stay distinct',()=>{
  assert.equal(roleAllows('reader','notes'),false);
  assert.equal(roleAllows('support','notes'),true);
  assert.equal(roleAllows('admin','users'),false);
  assert.equal(roleAllows('superadmin','users'),true);
  assert.equal(kindAllowed('reader','owners'),false);
  assert.equal(kindAllowed('reader','items',true),false);
  assert.equal(kindAllowed('reader','items'),true);
});
test('individual login, TOTP enrollment and revocation without email',async()=>{
  const cross=await call('api/identity/login',{method:'POST',origin:'https://other.invalid',body:{email:'demo.e20@example.invalid',password:'fictional-password-123'}});
  assert.equal(cross.statusCode,403);
  const wrong=await call('api/identity/login',{method:'POST',body:{email:'demo.e20@example.invalid',password:'fictional-password-bad'}});
  assert.equal(wrong.statusCode,401);
  const login=await call('api/identity/login',{method:'POST',body:{email:'demo.e20@example.invalid',password:'fictional-password-123'}});
  assert.equal(login.statusCode,200);assert.equal(login.body.next,'mfa');
  assert.match(login.headers['set-cookie'],/HttpOnly; Secure; SameSite=Strict/);
  const cookie=login.headers['set-cookie'].split(';')[0];
  const pending=await identitySession(request('api/session',{cookie}),db);
  assert.equal(pending.pendingMfa,true);
  const state=await call('api/identity/state',{cookie});assert.equal(state.body.pendingMfa,true);
  const denied=await call('api/identity/enroll',{method:'POST',cookie,body:{}});assert.equal(denied.statusCode,403);
  const enrolled=await call('api/identity/enroll',{method:'POST',cookie,csrf:state.body.csrf,body:{}});
  assert.equal(enrolled.statusCode,200);assert.equal(enrolled.body.factorId,FACTOR);
  const retried=await call('api/identity/enroll',{method:'POST',cookie,csrf:state.body.csrf,body:{}});
  assert.equal(retried.statusCode,200);assert.equal(retried.body.factorId,RETRY_FACTOR);
  assert.deepEqual(store.factors.map(f=>f.id),[RETRY_FACTOR]);
  assert.equal(store.activity.at(-1).action,'discard_unverified_totp');
  const challenge=await call('api/identity/challenge',{method:'POST',cookie,csrf:state.body.csrf,body:{factorId:RETRY_FACTOR}});
  assert.equal(challenge.statusCode,200);
  const invalid=await call('api/identity/verify',{method:'POST',cookie,csrf:state.body.csrf,body:{factorId:RETRY_FACTOR,challengeId:challenge.body.challengeId,code:'000000'}});
  assert.equal(invalid.statusCode,401);
  const verified=await call('api/identity/verify',{method:'POST',cookie,csrf:state.body.csrf,body:{factorId:RETRY_FACTOR,challengeId:challenge.body.challengeId,code:'123456'}});
  assert.equal(verified.statusCode,200);
  const noReplace=await call('api/identity/enroll',{method:'POST',cookie,csrf:state.body.csrf,body:{}});
  assert.equal(noReplace.statusCode,403);
  assert.deepEqual(store.factors.filter(f=>f.status==='verified').map(f=>f.id),[RETRY_FACTOR]);
  const ready=await identitySession(request('api/session',{cookie}),db);assert.equal(ready.pendingMfa,false);
  const backup=await call('api/identity/backup-enroll',{method:'POST',cookie,csrf:ready.csrf,body:{}});
  assert.equal(backup.statusCode,200);assert.equal(backup.body.factorId,BACKUP);
  const backupChallenge=await call('api/identity/challenge',{method:'POST',cookie,csrf:ready.csrf,body:{factorId:BACKUP}});
  assert.equal(backupChallenge.statusCode,200);
  const backupVerified=await call('api/identity/verify',{method:'POST',cookie,csrf:ready.csrf,body:{factorId:BACKUP,challengeId:backupChallenge.body.challengeId,code:'123456'}});
  assert.equal(backupVerified.statusCode,200);
  assert.equal(store.factors.filter(f=>f.status==='verified').length,2);
  const profile=await call('api/identity/profile',{cookie});assert.equal(profile.statusCode,200);assert.equal(profile.body.sessions.length,1);
  const logout=await call('api/identity/logout',{method:'POST',cookie,csrf:ready.csrf,body:{}});assert.equal(logout.statusCode,200);
  assert.equal(await identitySession(request('api/session',{cookie}),db),null);
  assert.equal(store.authCalls.includes('/recover'),false);
});
test('password recovery stays disabled until explicitly enabled and rejects a password-session token',async()=>{
  const disabled=await call('api/identity/request-recovery',{method:'POST',body:{email:'demo.e20@example.invalid'}});
  assert.equal(disabled.statusCode,503);
  assert.equal(store.authCalls.filter(x=>x==='/recover').length,0);
  process.env.PERDILOST_ADMIN_RECOVERY_EMAIL_ENABLED='1';
  process.env.PERDILOST_ADMIN_RECOVERY_REDIRECT='https://preview.example.test/admin/reset-password';
  const requested=await call('api/identity/request-recovery',{method:'POST',body:{email:'demo.e20@example.invalid'}});
  assert.equal(requested.statusCode,200);
  assert.equal(store.authCalls.filter(x=>x==='/recover').length,1);
  assert.equal(store.activity.at(-1).result,'ok');
  store.recoveryStatus=429;
  const limited=await call('api/identity/request-recovery',{method:'POST',body:{email:'demo.e20@example.invalid'}});
  assert.equal(limited.statusCode,200);
  assert.equal(limited.body.message,requested.body.message);
  assert.equal(store.activity.at(-1).result,'error');
  store.recoveryStatus=200;
  const forged=await call('api/identity/complete-recovery',{method:'POST',body:{accessToken:jwt('aal1'),password:'fictional-new-password'}});
  assert.equal(forged.statusCode,401);
  const hostedOtp=await call('api/identity/complete-recovery',{method:'POST',body:{accessToken:jwt('aal1','otp'),password:'fictional-new-password'}});
  assert.equal(hostedOtp.statusCode,200);
  const completed=await call('api/identity/complete-recovery',{method:'POST',body:{accessToken:jwt('aal1','recovery'),password:'fictional-new-password'}});
  assert.equal(completed.statusCode,200);
  delete process.env.PERDILOST_ADMIN_RECOVERY_EMAIL_ENABLED;
  delete process.env.PERDILOST_ADMIN_RECOVERY_REDIRECT;
});
test('invitation requires an unused activation and never enables public recovery',async()=>{
  const wrong=await call('api/identity/complete-invitation',{method:'POST',body:{accessToken:jwt('aal1','password'),password:'fictional-invite-password'}});
  assert.equal(wrong.statusCode,401);
  const recovered=await call('api/identity/complete-invitation',{method:'POST',body:{accessToken:jwt('aal1','recovery'),password:'fictional-invite-password'}});
  assert.equal(recovered.statusCode,401);
  store.identity.activation_pending=true;
  const emailOtp=await call('api/identity/complete-invitation',{method:'POST',body:{accessToken:jwt('aal1','otp'),password:'fictional-invite-password'}});
  assert.equal(emailOtp.statusCode,200);
  assert.equal(store.identity.activation_pending,false);
  const invited=await call('api/identity/complete-invitation',{method:'POST',body:{accessToken:jwt('aal1','invite'),password:'fictional-invite-password'}});
  assert.equal(invited.statusCode,401);
  assert.equal(store.authCalls.filter(x=>x==='/recover').length,2);
});
test('recovery is scoped to the stable private Preview alias without global flags',async()=>{
  delete process.env.PERDILOST_ADMIN_RECOVERY_EMAIL_ENABLED;
  delete process.env.PERDILOST_ADMIN_RECOVERY_REDIRECT;
  const host='project-mcf9q-perdilost.vercel.app';
  const scoped=await call('api/identity/complete-recovery',{method:'POST',host,body:{accessToken:jwt('aal1','otp'),password:'fictional-new-password'}});
  assert.equal(scoped.statusCode,200);
  const other=await call('api/identity/complete-recovery',{method:'POST',host:'other-preview.vercel.app',body:{accessToken:jwt('aal1','otp'),password:'fictional-new-password'}});
  assert.equal(other.statusCode,503);
  process.env.PERDILOST_ADMIN_RECOVERY_EMAIL_ENABLED='0';
  const disabled=await call('api/identity/complete-recovery',{method:'POST',host,body:{accessToken:jwt('aal1','otp'),password:'fictional-new-password'}});
  assert.equal(disabled.statusCode,503);
  delete process.env.PERDILOST_ADMIN_RECOVERY_EMAIL_ENABLED;
});
