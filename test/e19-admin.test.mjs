import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, scryptSync } from 'node:crypto';
import handler from '../api/admin.js';

const salt = randomBytes(24);
const password = 'E19-demo-password-only';
const digest = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const verifier = `scrypt$16384$8$1$${salt.toString('base64url')}$${digest.toString('base64url')}`;
const sessions = new Map();
const notes = [];
let audits = 0;
let requests = [];
process.env.VERCEL_ENV = 'preview';
process.env.PERDILOST_PREVIEW_ISOLATED = 'true';
process.env.PERDILOST_ADMIN_ENABLED = '1';
process.env.SUPABASE_URL = 'https://qxrlkbqhphwxreeyeisx.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.PERDILOST_ADMIN_PASSWORD_HASH = verifier;
process.env.PERDILOST_ADMIN_RATE_SECRET = 'test-rate-secret';

global.fetch = async (input, options={}) => {
  const url = new URL(input); requests.push(`${options.method||'GET'} ${url.pathname}${url.search}`);
  const path = url.pathname.replace('/rest/v1/','');
  const json = (data,status=200,headers={}) => new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json',...headers}});
  if(path==='rpc/admin_take_login_attempt') return json(true);
  if(path==='admin_login_attempts' && options.method==='DELETE') return new Response(null,{status:204});
  if(path==='admin_sessions' && options.method==='POST') {const body=JSON.parse(options.body);sessions.set(body.token_hash,body);return json([body],201);}
  if(path==='admin_sessions' && options.method==='PATCH') {const key=url.searchParams.get('token_hash')?.slice(3);if(sessions.has(key)) sessions.get(key).revoked_at=new Date().toISOString();return json([sessions.get(key)],200);}
  if(path==='admin_sessions') {const key=url.searchParams.get('token_hash')?.slice(3);const row=sessions.get(key);return json(row&&!row.revoked_at?[row]:[]);}
  if(path==='admin_activity' && options.method==='POST') {audits++;return json([{id:audits}],201);}
  if(path==='admin_notes' && options.method==='POST') {const body=JSON.parse(options.body);notes.push(body);return json([{id:'note-test'}],201);}
  if(path==='admin_message_drafts' && options.method==='POST') return json([{id:'draft-test'}],201);
  if(path==='rpc/admin_monthly_stats') return json([{month:'2026-12-01',codes:1,items:1,reports:0,recoveries:0}]);
  if(options.headers?.Range==='0-0') return json([] ,200,{'content-range':'0-0/3'});
  if(path==='codes') return json([{id:1,code:'90000000000001',status:'registered',created_at:'2026-12-01T10:00:00Z'}]);
  return json([]);
};
function res() {return { headers:{},statusCode:200,setHeader(key,value){this.headers[key.toLowerCase()]=value;},end(body){this.body=body;return this;} };}
async function call(path,method='GET',body=null,cookie=null,csrf=null,origin='https://preview.example') {
  const headers={host:'preview.example',...(origin?{origin}:{}),...(cookie?{cookie}:{}),...(csrf?{'x-admin-csrf':csrf}:{})};
  if(body!==null) headers['content-type']=method==='POST'&&path==='login'?'application/x-www-form-urlencoded':'application/json';
  const req={url:`/api/admin?path=${encodeURIComponent(path)}`,query:{path},method,headers,body};const response=res();await handler(req,response);return response;
}
test('Production and wrong Supabase host fail closed',async()=>{
  process.env.VERCEL_ENV='production';assert.equal((await call('login')).statusCode,404);
  process.env.VERCEL_ENV='preview';process.env.SUPABASE_URL='https://other.supabase.co';assert.equal((await call('login')).statusCode,404);
  process.env.SUPABASE_URL='https://qxrlkbqhphwxreeyeisx.supabase.co';
});
test('login page works, direct API and assets deny anonymous users',async()=>{
  assert.equal((await call('login')).statusCode,200);
  assert.equal((await call('api/session')).statusCode,401);
  assert.equal((await call('api/list')).statusCode,401);
  assert.equal((await call('panel.js')).statusCode,401);
});
test('origin and password checks precede protected session',async()=>{
  assert.equal((await call('login','POST','password=x',null,null,'https://evil.example')).statusCode,403);
  assert.equal((await call('login','POST','password=wrong')).statusCode,303);
  assert.equal((await call('api/session')).statusCode,401);
});
let authCookie, csrfToken;
test('valid login creates isolated expiring session',async()=>{
  const response=await call('login','POST',{password});
  assert.equal(response.statusCode,303);assert.match(response.headers['set-cookie'],/HttpOnly; Secure; SameSite=Strict/);
  authCookie=response.headers['set-cookie'].split(';')[0];
  const s=await call('api/session','GET',null,authCookie);
  assert.equal(s.statusCode,200);csrfToken=JSON.parse(s.body).csrf;assert.ok(csrfToken);
});
test('summary, pagination and global search are server-side',async()=>{
  const summary=await call('api/summary','GET',null,authCookie);assert.equal(summary.statusCode,200);assert.equal(JSON.parse(summary.body).counts.codes,3);
  const list=await call('api/list','GET',null,authCookie);assert.equal(list.statusCode,400);
  const req={url:'/api/admin?path=api/list&kind=codes&page=2&q=9000',query:{path:'api/list'},method:'GET',headers:{host:'preview.example',cookie:authCookie}};
  const response=res();await handler(req,response);assert.equal(response.statusCode,200);
  assert.ok(requests.some(r=>r.includes('offset=20')));
});
test('writes reject missing CSRF and accept only a scoped note',async()=>{
  const body=JSON.stringify({subject_type:'code',subject_id:'1',body:'Nota ficticia'});
  assert.equal((await call('api/note','POST',body,authCookie)).statusCode,403);
  assert.equal((await call('api/note','POST',body,authCookie,'bad')).statusCode,403);
  assert.equal((await call('api/note','POST',body,authCookie,csrfToken)).statusCode,201);
  assert.equal(notes.length,1);
});
test('draft remains draft and logout revokes session',async()=>{
  const body=JSON.stringify({subject_type:'support',subject_id:'E19-DEMO',template:'support',language:'es',subject:'Prueba',body:'Sin envío'});
  assert.equal((await call('api/draft','POST',body,authCookie,csrfToken)).statusCode,201);
  assert.equal((await call('api/logout','POST','{}',authCookie,csrfToken)).statusCode,303);
  assert.equal((await call('api/session','GET',null,authCookie)).statusCode,401);
});
