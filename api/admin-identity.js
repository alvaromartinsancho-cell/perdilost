import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// All Auth calls stay on the server; Production and staging use separate projects.
const COOKIE = '__Secure-perdilost-admin-id';
const MAX_AGE = 30 * 24 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROOT = join(process.cwd(), 'admin');
const RECOVERY_ALIAS = 'project-mcf9q-perdilost.vercel.app';

export function identityMode() { return process.env.PERDILOST_ADMIN_IDENTITY_MODE === '1'; }
export function roleAllows(role, action) {
  const permissions = {
    superadmin: ['read','notes','drafts','export','profile','users'],
    admin: ['read','notes','drafts','export','profile'],
    support: ['read','notes','drafts','profile'],
    reader: ['read','profile']
  };
  return Boolean(permissions[role]?.includes(action));
}
export function kindAllowed(role, kind, detail = false) {
  if (role === 'superadmin' || role === 'admin' || role === 'support') return true;
  return role === 'reader' && !detail && ['codes','items','reports','cycles','outbox','activity'].includes(kind);
}
const hash = value => createHash('sha256').update(value).digest('hex');
const csrfFor = value => createHmac('sha256', process.env.PERDILOST_ADMIN_RATE_SECRET).update(`e20-csrf:${value}`).digest('base64url');
const tokenKey = () => {
  const key = Buffer.from(process.env.PERDILOST_ADMIN_IDENTITY_KEY || '', 'base64url');
  if (key.length !== 32) throw new Error('Identity encryption unavailable');
  return key;
};
function seal(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', tokenKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64url');
}
function open(value) {
  const raw = Buffer.from(value,'base64url');
  if (raw.length < 29 || raw.length > 8192) throw new Error('Invalid session');
  const decipher = createDecipheriv('aes-256-gcm',tokenKey(),raw.subarray(0,12));
  decipher.setAuthTag(raw.subarray(12,28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)),decipher.final()]).toString('utf8'));
}
function claims(jwt) {
  const parts = String(jwt || '').split('.');
  if (parts.length !== 3 || parts[1].length > 8192) throw new Error('Invalid token');
  return JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
}
function getCookie(req) {
  return String(req.headers.cookie || '').match(/(?:^|;\s*)__Secure-perdilost-admin-id=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1] || null;
}
function cookie(value, maxAge = MAX_AGE) {
  return `${COOKIE}=${value}; Path=/admin; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}
function sameOrigin(req) {
  return typeof req.headers.origin === 'string' && req.headers.origin === `https://${req.headers.host}`;
}
function jsonBody(req) {
  if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') return null;
  const value = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  if (!value || Array.isArray(value) || typeof value !== 'object' || Buffer.byteLength(JSON.stringify(value)) > 8192) return null;
  return value;
}
function respond(res, status, value) {
  res.statusCode = status;
  res.setHeader('Content-Type','application/json; charset=utf-8');
  return res.end(JSON.stringify(value));
}
function go(res, location, clear = false) {
  res.statusCode = 303;
  res.setHeader('Location',location);
  if (clear) res.setHeader('Set-Cookie',cookie('',0));
  return res.end();
}
async function html(res, name, type = 'text/html; charset=utf-8') {
  res.statusCode = 200;
  res.setHeader('Content-Type',type);
  return res.end(await readFile(join(ROOT,name)));
}
async function auth(path, { method = 'GET', body, access } = {}) {
  const base = new URL(process.env.SUPABASE_URL).origin;
  const response = await fetch(`${base}/auth/v1${path}`, {
    method,
    headers: {
      apikey: process.env.SUPABASE_AUTH_ANON_KEY,
      ...(access ? { Authorization: `Bearer ${access}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store'
  });
  if (!response.ok) return { ok:false, status:response.status };
  if (response.status === 204) return { ok:true, data:null };
  return { ok:true, data:await response.json() };
}
async function activity(db, action, result, current = null) {
  try { await db('admin_activity', { method:'POST', body:{
    actor_role:current?.role || 'anonymous', actor_user_id:current?.userId || null,
    action, result
  }}); } catch { /* Denials must stay denied if auditing is temporarily unavailable. */ }
}
function sessionPatch(db, current, body) {
  return db(`admin_identity_sessions?token_hash=eq.${current.tokenHash}`,{method:'PATCH',body});
}
export async function identitySession(req, db) {
  const raw = getCookie(req);
  if (!raw) return null;
  const tokenHash = hash(raw);
  const rows = await db(`admin_identity_sessions?token_hash=eq.${tokenHash}&revoked_at=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=token_hash,user_id,auth_session_id,encrypted_tokens,csrf_hash,created_at,expires_at,last_seen_at&limit=1`);
  const row = rows?.[0];
  if (!row) return null;
  const identityRows = await db(`admin_identities?user_id=eq.${row.user_id}&enabled=eq.true&select=user_id,role,display_name,locale,notify_security&limit=1`);
  const identity = identityRows?.[0];
  if (!identity || !roleAllows(identity.role,'read')) return null;
  let tokens = open(row.encrypted_tokens);
  let jwt = claims(tokens.access_token);
  if (Number(jwt.exp) < Math.floor(Date.now()/1000) + 60) {
    const refreshed = await auth('/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:tokens.refresh_token}});
    if (!refreshed.ok || !refreshed.data?.access_token || !refreshed.data?.refresh_token) return null;
    tokens = { access_token:refreshed.data.access_token, refresh_token:refreshed.data.refresh_token };
    jwt = claims(tokens.access_token);
    await db(`admin_identity_sessions?token_hash=eq.${tokenHash}`,{method:'PATCH',body:{encrypted_tokens:seal(tokens)}});
  }
  if (jwt.sub !== row.user_id || jwt.session_id !== row.auth_session_id || !UUID.test(jwt.session_id || '')) return null;
  const user = await auth('/user',{access:tokens.access_token});
  if (!user.ok || user.data?.id !== row.user_id || !user.data?.email_confirmed_at) return null;
  const active = await db('rpc/admin_auth_session_active',{method:'POST',body:{p_user_id:row.user_id,p_session_id:row.auth_session_id}});
  if (active !== true) return null;
  const csrf = csrfFor(raw);
  if (hash(csrf) !== row.csrf_hash) return null;
  if (new Date(row.last_seen_at).getTime() < Date.now()-10*60*1000)
    await db(`admin_identity_sessions?token_hash=eq.${tokenHash}`,{method:'PATCH',body:{last_seen_at:new Date().toISOString()}});
  return {
    role:identity.role, userId:row.user_id, email:user.data.email,
    name:identity.display_name, locale:identity.locale, notifySecurity:identity.notify_security,
    pendingMfa:jwt.aal !== 'aal2', csrf, csrf_hash:row.csrf_hash,
    token_hash:tokenHash, tokenHash, tokens, authSessionId:row.auth_session_id,
    createdAt:row.created_at, expiresAt:row.expires_at, factors:user.data.factors || []
  };
}
function authorizedPost(req, current) {
  return sameOrigin(req) && typeof req.headers['x-admin-csrf'] === 'string' &&
    hash(req.headers['x-admin-csrf']) === current.csrf_hash;
}
function factorFor(current, id, allowUnverified = false) {
  return UUID.test(id || '') && current.factors.some(f => f.id === id && f.factor_type === 'totp' &&
    (f.status === 'verified' || (allowUnverified && f.status === 'unverified')));
}
function publicState(current) {
  return { role:current.role, email:current.email, name:current.name, locale:current.locale,
    pendingMfa:current.pendingMfa, csrf:current.csrf,
    factors:current.factors.filter(f=>f.factor_type==='totp').map(f=>({id:f.id,status:f.status,friendlyName:f.friendly_name || 'Aplicación de códigos'})) };
}
function recoveryEnabled(req) {
  if (process.env.PERDILOST_ADMIN_RECOVERY_EMAIL_ENABLED === '0') return false;
  return process.env.PERDILOST_ADMIN_RECOVERY_EMAIL_ENABLED === '1' ||
    (process.env.VERCEL_ENV === 'preview' && req.headers.host === RECOVERY_ALIAS);
}
function recoveryRedirect(req) {
  const expected = `https://${req.headers.host}/admin/reset-password`;
  return process.env.PERDILOST_ADMIN_RECOVERY_REDIRECT === expected ||
    (process.env.VERCEL_ENV === 'preview' && req.headers.host === RECOVERY_ALIAS)
    ? expected : null;
}
export async function handleIdentity(req,res,path,db) {
  const method = req.method || 'GET';
  if (path === 'login.css' && method === 'GET') { await html(res,'login.css','text/css; charset=utf-8'); return true; }
  if (path === 'identity.js' && method === 'GET') { await html(res,'identity.js','text/javascript; charset=utf-8'); return true; }
  if (path === 'login') {
    if (method === 'GET') await html(res,'identity-login.html');
    else respond(res,405,{error:'Método no permitido.'});
    return true;
  }
  if (path === 'mfa' && method === 'GET') {
    const current = await identitySession(req,db);
    if (!current) go(res,'/admin/login'); else if (!current.pendingMfa) go(res,'/admin/');
    else await html(res,'identity-mfa.html');
    return true;
  }
  if (path === 'forgot' && method === 'GET') { await html(res,recoveryEnabled(req) && recoveryRedirect(req) ? 'identity-forgot-enabled.html' : 'identity-forgot.html'); return true; }
  if (path === 'reset-password' && method === 'GET') { await html(res,'identity-reset.html'); return true; }
  if (!path.startsWith('api/identity/')) return false;
  if (!['GET','POST'].includes(method)) { respond(res,405,{error:'Método no permitido.'}); return true; }
  const action = path.slice('api/identity/'.length);
  try {
    if (action === 'request-recovery' && method === 'POST') {
      if (!sameOrigin(req)) { respond(res,403,{error:'Solicitud rechazada.'}); return true; }
      if (!recoveryEnabled(req) || !recoveryRedirect(req)) { respond(res,503,{error:'Recuperación por correo aún no disponible.'}); return true; }
      const body=jsonBody(req), email=String(body?.email || '').trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { respond(res,400,{error:'Revisa el correo electrónico.'}); return true; }
      const ip=String(req.headers['x-vercel-forwarded-for'] || 'unknown').split(',')[0].trim();
      const keys=[`e21-recovery-ip:${ip}`,`e21-recovery-email:${email}`].map(value=>createHmac('sha256',process.env.PERDILOST_ADMIN_RATE_SECRET).update(value).digest('hex'));
      const allowed=await Promise.all(keys.map(p_key_hash=>db('rpc/admin_take_login_attempt',{method:'POST',body:{p_key_hash}})));
      if (allowed.every(Boolean)) {
        const eligible=await db('rpc/admin_recovery_eligible',{method:'POST',body:{p_email:email}});
        if (eligible === true) {
          const sent=await auth(`/recover?redirect_to=${encodeURIComponent(recoveryRedirect(req))}`,{method:'POST',body:{email}});
          // Keep the public response identical for existing and unknown addresses.
          // Audit delivery failures so an email provider limit cannot look like success internally.
          await activity(db,'request_recovery',sent.ok?'ok':'error');
        } else await activity(db,'request_recovery','denied');
      } else await activity(db,'request_recovery','denied');
      respond(res,200,{message:'Si el acceso está habilitado, recibirás instrucciones en el correo verificado.'}); return true;
    }
    if ((action === 'complete-recovery' || action === 'complete-invitation') && method === 'POST') {
      if (!sameOrigin(req)) { respond(res,403,{error:'Solicitud rechazada.'}); return true; }
      const invitation = action === 'complete-invitation';
      if (!invitation && (!recoveryEnabled(req) || !recoveryRedirect(req))) { respond(res,503,{error:'Recuperación por correo aún no disponible.'}); return true; }
      const body=jsonBody(req), access=body?.accessToken, password=body?.password;
      if (typeof access !== 'string' || access.length > 8192 || typeof password !== 'string' || password.length < 14 || password.length > 200) {
        respond(res,400,{error:'Enlace o contraseña no válidos.'}); return true;
      }
      const jwt=claims(access);
      // Hosted Auth currently marks a verified recovery email session as "otp".
      // Keep ordinary password sessions excluded; the checks below still bind
      // this session to a confirmed, enabled admin identity and a live Auth session.
      const allowedMethods = invitation ? ['invite','otp'] : ['recovery','otp'];
      if (!Array.isArray(jwt.amr) || !jwt.amr.some(x=>allowedMethods.includes(x?.method)) || !UUID.test(jwt.sub || '') || Number(jwt.exp) <= Math.floor(Date.now()/1000)) {
        respond(res,401,{error:'Enlace no válido o caducado.'}); return true;
      }
      const user=await auth('/user',{access});
      if (!user.ok || user.data?.id!==jwt.sub || !user.data?.email_confirmed_at) { respond(res,401,{error:'Enlace no válido o caducado.'}); return true; }
      const eligible=await db('rpc/admin_recovery_eligible',{method:'POST',body:{p_email:user.data.email}});
      if (eligible!==true) { respond(res,401,{error:'Enlace no válido o caducado.'}); return true; }
      if (invitation) {
        // Implicit-flow invitation links can carry an `otp` AMR. Permit that
        // only for an explicitly pending account, never an activated admin.
        const pending=await db(`admin_identities?user_id=eq.${jwt.sub}&enabled=eq.true&activation_pending=eq.true&select=user_id&limit=1`);
        if (pending?.length!==1) { respond(res,401,{error:'Enlace no válido o caducado.'}); return true; }
      }
      const active=await db('rpc/admin_auth_session_active',{method:'POST',body:{p_user_id:jwt.sub,p_session_id:jwt.session_id}});
      if (active!==true) { respond(res,401,{error:'Enlace no válido o caducado.'}); return true; }
      const changed=await auth('/user',{method:'PUT',access,body:{password}});
      if (!changed.ok) { respond(res,503,{error:'No se pudo completar el cambio.'}); return true; }
      if (invitation) {
        const completed=await db(`admin_identities?user_id=eq.${jwt.sub}&activation_pending=eq.true`,{method:'PATCH',body:{activation_pending:false,updated_at:new Date().toISOString()}});
        if (completed?.length!==1) { respond(res,503,{error:'No se pudo finalizar la activación.'}); return true; }
      }
      await db(`admin_identity_sessions?user_id=eq.${jwt.sub}&revoked_at=is.null`,{method:'PATCH',body:{revoked_at:new Date().toISOString()}});
      await auth('/logout?scope=global',{method:'POST',access});
      await activity(db,invitation?'complete_invitation':'complete_recovery','ok',{userId:jwt.sub,role:'superadmin'});
      respond(res,200,{ok:true}); return true;
    }
    if (action === 'login' && method === 'POST') {
      if (!sameOrigin(req)) { respond(res,403,{error:'Solicitud rechazada.'}); return true; }
      const body = jsonBody(req);
      const email = String(body?.email || '').trim().toLowerCase();
      const password = body?.password;
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          typeof password !== 'string' || password.length < 12 || password.length > 200) {
        respond(res,401,{error:'No se pudo iniciar sesión.'}); return true;
      }
      const ip = String(req.headers['x-vercel-forwarded-for'] || 'unknown').split(',')[0].trim();
      const salt = process.env.PERDILOST_ADMIN_RATE_SECRET;
      const ipHash = createHmac('sha256',salt).update(`e20-ip:${ip}`).digest('hex');
      const emailHash = createHmac('sha256',salt).update(`e20-email:${email}`).digest('hex');
      const [ipAllowed,emailAllowed] = await Promise.all([ipHash,emailHash].map(p_key_hash=>db('rpc/admin_take_login_attempt',{method:'POST',body:{p_key_hash}})));
      if (!ipAllowed || !emailAllowed) { respond(res,429,{error:'Demasiados intentos. Espera 15 minutos.'}); return true; }
      const signed = await auth('/token?grant_type=password',{method:'POST',body:{email,password}});
      if (!signed.ok || !signed.data?.access_token || !signed.data?.refresh_token) {
        await activity(db,'login','denied'); respond(res,401,{error:'No se pudo iniciar sesión.'}); return true;
      }
      const user = signed.data.user || (await auth('/user',{access:signed.data.access_token})).data;
      const identityRows = user?.id ? await db(`admin_identities?user_id=eq.${user.id}&enabled=eq.true&select=user_id,role&limit=1`) : [];
      if (!user?.email_confirmed_at || !identityRows?.[0] || !roleAllows(identityRows[0].role,'read')) {
        await auth('/logout?scope=local',{method:'POST',access:signed.data.access_token});
        await activity(db,'login','denied'); respond(res,401,{error:'No se pudo iniciar sesión.'}); return true;
      }
      const token = randomBytes(32).toString('base64url');
      const jwt = claims(signed.data.access_token);
      if (!UUID.test(jwt.session_id || '') || jwt.sub !== user.id) { respond(res,503,{error:'Acceso temporalmente no disponible.'}); return true; }
      const current = {tokenHash:hash(token),userId:user.id,role:identityRows[0].role};
      await db('admin_identity_sessions',{method:'POST',body:{
        token_hash:current.tokenHash, user_id:user.id, auth_session_id:jwt.session_id,
        encrypted_tokens:seal({access_token:signed.data.access_token,refresh_token:signed.data.refresh_token}),
        csrf_hash:hash(csrfFor(token)), expires_at:new Date(Date.now()+MAX_AGE*1000).toISOString(),
        ip_hash:ipHash, agent_hint:String(req.headers['user-agent'] || '').replace(/[^\x20-\x7e]/g,'').slice(0,80)
      }});
      await db(`admin_login_attempts?key_hash=in.(${ipHash},${emailHash})`,{method:'DELETE'});
      await activity(db,'login','ok',current);
      res.setHeader('Set-Cookie',cookie(token));
      respond(res,200,{next:'mfa'}); return true;
    }
    const current = await identitySession(req,db);
    if (!current) { respond(res,401,{error:'Sesión requerida.'}); return true; }
    if (method === 'POST' && !authorizedPost(req,current)) { respond(res,403,{error:'Solicitud rechazada.'}); return true; }
    if (action === 'state' && method === 'GET') { respond(res,200,publicState(current)); return true; }
    if (action === 'backup-enroll' && method === 'POST') {
      if (current.pendingMfa || current.factors.filter(f=>f.factor_type==='totp'&&f.status==='verified').length!==1 ||
          current.factors.some(f=>f.factor_type==='totp'&&f.status==='unverified')) { respond(res,403,{error:'Operación no disponible.'}); return true; }
      const enrolled=await auth('/factors',{method:'POST',access:current.tokens.access_token,body:{factor_type:'totp',friendly_name:'Perdilost respaldo'}});
      if (!enrolled.ok || !UUID.test(enrolled.data?.id || '') || !enrolled.data?.totp?.qr_code) { respond(res,503,{error:'No se pudo preparar el respaldo.'}); return true; }
      await activity(db,'backup_factor_enroll','ok',current);
      respond(res,200,{factorId:enrolled.data.id,qrCode:enrolled.data.totp.qr_code,secret:enrolled.data.totp.secret}); return true;
    }
    if (action === 'enroll' && method === 'POST') {
      if (!current.pendingMfa || current.factors.some(f=>f.factor_type==='totp' && f.status==='verified')) { respond(res,403,{error:'Operación no disponible.'}); return true; }
      const pending=current.factors.filter(f=>f.factor_type==='totp' && f.status==='unverified');
      if (pending.length) {
        // A previous enrollment can be abandoned after the QR is shown. Only
        // remove our own unverified primary factor; never touch verified or
        // differently named factors, even when Auth reports an error.
        if (pending.length!==1 || pending[0].friendly_name!=='Perdilost' || !UUID.test(pending[0].id)) {
          respond(res,503,{error:'No se pudo preparar el segundo factor.'}); return true;
        }
        const removed=await auth(`/factors/${pending[0].id}`,{method:'DELETE',access:current.tokens.access_token});
        if (!removed.ok) { respond(res,503,{error:'No se pudo preparar el segundo factor.'}); return true; }
        const refreshed=await auth('/user',{access:current.tokens.access_token});
        // GoTrue omits `factors` entirely once the last factor is removed.
        // An omitted property means zero factors; a malformed present value
        // still fails closed.
        const remaining=refreshed.data?.factors;
        if (!refreshed.ok || refreshed.data?.id!==current.userId ||
            (remaining !== undefined && !Array.isArray(remaining)) ||
            (remaining || []).some(f=>f.factor_type==='totp')) {
          respond(res,503,{error:'No se pudo preparar el segundo factor.'}); return true;
        }
        await activity(db,'discard_unverified_totp','ok',current);
      }
      const enrolled = await auth('/factors',{method:'POST',access:current.tokens.access_token,body:{factor_type:'totp',friendly_name:'Perdilost'}});
      if (!enrolled.ok || !UUID.test(enrolled.data?.id || '') || !enrolled.data?.totp?.qr_code) { respond(res,503,{error:'No se pudo preparar el segundo factor.'}); return true; }
      respond(res,200,{factorId:enrolled.data.id,qrCode:enrolled.data.totp.qr_code,secret:enrolled.data.totp.secret}); return true;
    }
    if (action === 'challenge' && method === 'POST') {
      const body = jsonBody(req);
      if (!factorFor(current,body?.factorId,true) || (!current.pendingMfa && !current.factors.some(f=>f.id===body.factorId&&f.status==='unverified'))) { respond(res,403,{error:'Factor no autorizado.'}); return true; }
      const challenge = await auth(`/factors/${body.factorId}/challenge`,{method:'POST',access:current.tokens.access_token,body:{}});
      if (!challenge.ok || !UUID.test(challenge.data?.id || '')) { respond(res,401,{error:'No se pudo iniciar la comprobación.'}); return true; }
      respond(res,200,{challengeId:challenge.data.id}); return true;
    }
    if (action === 'verify' && method === 'POST') {
      const body = jsonBody(req);
      if (!factorFor(current,body?.factorId,true) || (!current.pendingMfa && !current.factors.some(f=>f.id===body.factorId&&f.status==='unverified')) || !UUID.test(body?.challengeId || '') || !/^\d{6}$/.test(body?.code || '')) {
        respond(res,400,{error:'Código de verificación no válido.'}); return true;
      }
      const ip = String(req.headers['x-vercel-forwarded-for'] || 'unknown').split(',')[0].trim();
      const keyHash = createHmac('sha256',process.env.PERDILOST_ADMIN_RATE_SECRET).update(`e20-mfa:${current.userId}:${ip}`).digest('hex');
      if (!(await db('rpc/admin_take_login_attempt',{method:'POST',body:{p_key_hash:keyHash}}))) { respond(res,429,{error:'Demasiados intentos. Espera 15 minutos.'}); return true; }
      const verified = await auth(`/factors/${body.factorId}/verify`,{method:'POST',access:current.tokens.access_token,body:{challenge_id:body.challengeId,code:body.code}});
      if (!verified.ok || !verified.data?.access_token || !verified.data?.refresh_token || claims(verified.data.access_token).aal !== 'aal2') {
        await activity(db,'mfa','denied',current); respond(res,401,{error:'Código de verificación no válido.'}); return true;
      }
      await sessionPatch(db,current,{encrypted_tokens:seal({access_token:verified.data.access_token,refresh_token:verified.data.refresh_token})});
      await db(`admin_login_attempts?key_hash=eq.${keyHash}`,{method:'DELETE'});
      await activity(db,'mfa','ok',current);
      respond(res,200,{next:'/admin/'}); return true;
    }
    if (action === 'logout' && method === 'POST') {
      const body = jsonBody(req) || {};
      const global = body.all === true;
      const filter = global ? `user_id=eq.${current.userId}&revoked_at=is.null` : `token_hash=eq.${current.tokenHash}`;
      await db(`admin_identity_sessions?${filter}`,{method:'PATCH',body:{revoked_at:new Date().toISOString()}});
      await auth(`/logout?scope=${global?'global':'local'}`,{method:'POST',access:current.tokens.access_token});
      await activity(db,global?'logout_all':'logout','ok',current);
      res.setHeader('Set-Cookie',cookie('',0)); respond(res,200,{ok:true}); return true;
    }
    if (current.pendingMfa) { respond(res,403,{error:'Completa el segundo factor.'}); return true; }
    if (action === 'profile' && method === 'GET') {
      const rows = await db(`admin_identity_sessions?user_id=eq.${current.userId}&revoked_at=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=token_hash,created_at,last_seen_at,expires_at,agent_hint&order=created_at.desc&limit=30`);
      respond(res,200,{name:current.name,email:current.email,locale:current.locale,notifySecurity:current.notifySecurity,
        role:current.role,sessions:rows.map(({token_hash,...row})=>({...row,id:token_hash,current:token_hash===current.tokenHash}))}); return true;
    }
    if (action === 'profile' && method === 'POST') {
      const body = jsonBody(req);
      if (typeof body?.name !== 'string' || body.name.trim().length < 1 || body.name.length > 120 || !['es','en'].includes(body.locale) || typeof body.notifySecurity !== 'boolean') {
        respond(res,400,{error:'Revisa los datos del perfil.'}); return true;
      }
      await db(`admin_identities?user_id=eq.${current.userId}`,{method:'PATCH',body:{display_name:body.name.trim(),locale:body.locale,notify_security:body.notifySecurity,updated_at:new Date().toISOString()}});
      await activity(db,'update_profile','ok',current); respond(res,200,{ok:true}); return true;
    }
    if (action === 'revoke' && method === 'POST') {
      const body = jsonBody(req);
      if (!/^[0-9a-f]{64}$/.test(body?.session || '')) { respond(res,400,{error:'Sesión no válida.'}); return true; }
      const rows = await db(`admin_identity_sessions?token_hash=eq.${body.session}&user_id=eq.${current.userId}&revoked_at=is.null&select=token_hash,auth_session_id&limit=1`);
      if (!rows.length) { respond(res,404,{error:'Sesión no encontrada.'}); return true; }
      await db(`admin_identity_sessions?token_hash=eq.${body.session}`,{method:'PATCH',body:{revoked_at:new Date().toISOString()}});
      await activity(db,'revoke_session','ok',current);
      if (body.session === current.tokenHash) res.setHeader('Set-Cookie',cookie('',0));
      respond(res,200,{ok:true}); return true;
    }
    if (action === 'change-password' && method === 'POST') {
      const body = jsonBody(req);
      if (typeof body?.password !== 'string' || body.password.length < 14 || body.password.length > 200) { respond(res,400,{error:'Utiliza una contraseña de 14 a 200 caracteres.'}); return true; }
      const changed = await auth('/user',{method:'PUT',access:current.tokens.access_token,body:{password:body.password}});
      if (!changed.ok) { respond(res,503,{error:'No se pudo cambiar la contraseña. Comprueba la configuración de seguridad de Auth.'}); return true; }
      await db(`admin_identity_sessions?user_id=eq.${current.userId}&revoked_at=is.null`,{method:'PATCH',body:{revoked_at:new Date().toISOString()}});
      await auth('/logout?scope=global',{method:'POST',access:current.tokens.access_token});
      await activity(db,'change_password','ok',current);
      res.setHeader('Set-Cookie',cookie('',0)); respond(res,200,{ok:true}); return true;
    }
    respond(res,404,{error:'No encontrado.'}); return true;
  } catch {
    respond(res,503,{error:'Acceso temporalmente no disponible.'}); return true;
  }
}
