import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import handler from '../api/admin.js';

process.env.VERCEL_ENV='preview';
process.env.PERDILOST_PREVIEW_ISOLATED='true';
process.env.PERDILOST_ADMIN_ENABLED='1';
process.env.PERDILOST_ADMIN_IDENTITY_MODE='1';
process.env.SUPABASE_URL='https://qxrlkbqhphwxreeyeisx.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic-test-service-key';
process.env.SUPABASE_AUTH_ANON_KEY='synthetic-test-publishable-key';
process.env.PERDILOST_ADMIN_IDENTITY_KEY=randomBytes(32).toString('base64url');
process.env.PERDILOST_ADMIN_RATE_SECRET=randomBytes(32).toString('base64url');

function res() { return {statusCode:200,headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;},end(v){this.body=v?.toString()||'';}}; }
async function call(path,method='GET',body){
  const response=res();
  await handler({method,url:`/admin/${path}`,query:{path},headers:{host:'preview.example.test',origin:'https://preview.example.test', 'content-type':'application/x-www-form-urlencoded'},body},response);
  return response;
}

test('one Preview exposes only the individual login and closes the panel anonymously',async()=>{
  const login=await call('login');
  assert.equal(login.statusCode,200);
  assert.match(login.body,/Correo electrónico/);
  assert.doesNotMatch(login.body,/Contraseña administrativa/);
  const oldPassword=await call('login','POST',{password:'synthetic-old-preview-password'});
  assert.equal(oldPassword.statusCode,405,oldPassword.body);
  const panel=await call('');
  assert.equal(panel.statusCode,303);
  assert.equal(panel.headers.location,'/admin/login');
});
