import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import handler from '../api/admin.js';

const production = 'https://kvyhbvzncrqnklafmcgr.supabase.co';
process.env.VERCEL_ENV='production';
process.env.PERDILOST_ADMIN_ENABLED='1';
process.env.PERDILOST_ADMIN_IDENTITY_MODE='1';
process.env.SUPABASE_URL=production;
process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic-production-test-key';
process.env.SUPABASE_AUTH_ANON_KEY='synthetic-production-publishable-key';
process.env.PERDILOST_ADMIN_IDENTITY_KEY=randomBytes(32).toString('base64url');
process.env.PERDILOST_ADMIN_RATE_SECRET=randomBytes(32).toString('base64url');
global.fetch=async()=>{throw new Error('Unauthenticated request reached Supabase');};
function res(){return {statusCode:200,headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;},end(v){this.body=v?.toString()||'';}};}
async function call(path,method='GET',body){const response=res();await handler({method,url:`/admin/${path}`,query:{path},headers:{host:'perdilost.com',origin:'https://perdilost.com','content-type':'application/json'},body},response);return response;}

test('Production admin requires exact independent host and individual identity mode',async()=>{
  assert.equal((await call('login')).statusCode,200);
  assert.equal((await call('login','POST',{})).statusCode,405);
  assert.equal((await call('api/session')).statusCode,401);
  assert.equal((await call('api/list')).statusCode,401);
  process.env.PERDILOST_ADMIN_IDENTITY_MODE='0';assert.equal((await call('login')).statusCode,404);
  process.env.PERDILOST_ADMIN_IDENTITY_MODE='1';
  process.env.SUPABASE_URL='https://qxrlkbqhphwxreeyeisx.supabase.co';assert.equal((await call('login')).statusCode,404);
  process.env.SUPABASE_URL='http://kvyhbvzncrqnklafmcgr.supabase.co';assert.equal((await call('login')).statusCode,404);
  process.env.SUPABASE_URL=production;
  process.env.PERDILOST_ADMIN_ENABLED='0';assert.equal((await call('login')).statusCode,404);
});
