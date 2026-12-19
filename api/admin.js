import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { handleIdentity, identityMode, identitySession, roleAllows, kindAllowed } from './admin-identity.js';

// Administration accepts only the named staging Preview or independent Production.
const STAGING_HOST = 'qxrlkbqhphwxreeyeisx.supabase.co';
const PRODUCTION_HOST = 'kvyhbvzncrqnklafmcgr.supabase.co';
const COOKIE = '__Secure-perdilost-admin';
const SESSION_SECONDS = 8 * 60 * 60;
const ROOT = join(process.cwd(), 'admin');
const FILES = {
  '': ['index.html', 'text/html; charset=utf-8'],
  'index.html': ['index.html', 'text/html; charset=utf-8'],
  'panel.css': ['panel.css', 'text/css; charset=utf-8'],
  'panel.js': ['panel.js', 'text/javascript; charset=utf-8']
};
const LISTS = {
  codes: { table: 'codes', id: 'id', fields: 'id,code,status,batch_id,created_at,registered_at,deactivated_at', time: 'created_at', filters: ['status'] },
  items: { table: 'items', id: 'id', fields: 'id,code,description,is_recovered,created_at,recovered_at', time: 'created_at', filters: ['is_recovered'] },
  owners: { table: 'items', id: 'id', fields: 'id,code,owner_name,contact_info,owner_phone,preferred_language,created_at', time: 'created_at', filters: [] },
  reports: { table: 'found_reports', id: 'id', fields: 'id,code,review_state,created_at,email_sent,loss_cycle_id', time: 'created_at', filters: ['review_state'] },
  cycles: { table: 'loss_cycles', id: 'id', fields: 'id,code,cycle_number,state,source,opened_at,closed_at,recorded_at', time: 'recorded_at', filters: ['state'] },
  outbox: { table: 'email_outbox', id: 'id', fields: 'id,code,kind,status,attempts,last_error_code,created_at,sent_at', time: 'created_at', filters: ['status','kind'] },
  drafts: { table: 'admin_message_drafts', id: 'id', fields: 'id,subject_type,subject_id,template,language,subject,status,created_at', time: 'created_at', filters: ['status'] },
  activity: { table: 'admin_activity', id: 'id', fields: 'id,actor_role,action,subject_type,subject_id,result,created_at', time: 'created_at', filters: ['result'] }
};
const DETAIL = {
  codes: 'id,code,status,batch_id,label_format,notes,created_at,activated_at,registered_at,deactivated_at,deactivation_reason,selected_for_print_at',
  items: 'id,code,owner_name,contact_info,owner_phone,description,preferred_language,created_at,activated_at,last_found_at,is_recovered,recovered_at,recovery_comments,privacy_accepted_at,privacy_version',
  owners: 'id,code,owner_name,contact_info,owner_phone,preferred_language,created_at',
  reports: 'id,code,finder_name,finder_contact,finder_phone,message,review_state,created_at,loss_cycle_id,review_closed_cycle_id,email_sent',
  cycles: 'id,code,cycle_number,state,source,previous_cycle_id,opened_at,closed_at,recovery_comments,recorded_at',
  outbox: 'id,event_key,code,kind,status,attempts,next_attempt_at,first_attempt_at,last_error_code,created_at,sent_at,loss_cycle_id',
  drafts: 'id,subject_type,subject_id,template,language,recipient_hint,subject,body,status,created_at,updated_at',
  activity: 'id,actor_role,action,subject_type,subject_id,result,created_at'
};

function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function csrfFor(token) { return createHmac('sha256', process.env.PERDILOST_ADMIN_RATE_SECRET).update(`csrf:${token}`).digest('base64url'); }
function headers(res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
}
function reply(res, status, data, method = 'GET') {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return method === 'HEAD' ? res.end() : res.end(JSON.stringify(data));
}
function redirect(res, path, cookie) {
  res.statusCode = 303;
  res.setHeader('Location', path);
  if (cookie) res.setHeader('Set-Cookie', cookie);
  return res.end();
}
function config() {
  const url = process.env.SUPABASE_URL || '';
  const origin = new URL(url).origin;
  const host = new URL(origin).hostname;
  const staging = process.env.VERCEL_ENV === 'preview' &&
    process.env.PERDILOST_PREVIEW_ISOLATED === 'true' && host === STAGING_HOST;
  const production = process.env.VERCEL_ENV === 'production' && host === PRODUCTION_HOST && identityMode();
  if ((!staging && !production) || new URL(origin).protocol !== 'https:' ||
      process.env.PERDILOST_ADMIN_ENABLED !== '1' ||
      !process.env.SUPABASE_SERVICE_ROLE_KEY ||
      (identityMode() ? (!process.env.SUPABASE_AUTH_ANON_KEY || !process.env.PERDILOST_ADMIN_IDENTITY_KEY) : !process.env.PERDILOST_ADMIN_PASSWORD_HASH) ||
      !process.env.PERDILOST_ADMIN_RATE_SECRET) throw new Error('Admin unavailable');
  return { origin, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
}
function productionReadOnly() { return process.env.VERCEL_ENV === 'production'; }
async function db(path, { method = 'GET', body, count = false } = {}) {
  const { origin, key } = config();
  const response = await fetch(`${origin}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
      Prefer: count ? 'count=exact' : method === 'GET' ? '' : 'return=representation',
      ...(count ? { Range: '0-0' } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store'
  });
  if (!response.ok) throw new Error('Admin database request failed');
  if (count) {
    const total = Number((response.headers.get('content-range') || '').split('/')[1]);
    return Number.isFinite(total) ? total : 0;
  }
  if (response.status === 204) return null;
  return response.json();
}
async function auditRequired(action, result, subjectType = null, subjectId = null, current = null) {
  await db('admin_activity', { method: 'POST', body: { actor_role: current?.role || 'owner', actor_user_id:current?.userId || null, action, result, subject_type:subjectType, subject_id:subjectId } });
}
async function audit(action, result, subjectType = null, subjectId = null, current = null) {
  try { await auditRequired(action, result, subjectType, subjectId, current); }
  catch { /* Never log personal data or break a denial because of audit failure. */ }
}
function cookie(req) {
  return String(req.headers.cookie || '').match(/(?:^|;\s*)__Secure-perdilost-admin=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1] || null;
}
function makeCookie(value, maxAge) {
  return `${COOKIE}=${value}; Path=/admin; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}
function sameOrigin(req) {
  return typeof req.headers.origin === 'string' && req.headers.origin === `https://${req.headers.host}`;
}
async function session(req) {
  if (identityMode()) return identitySession(req,db);
  const token = cookie(req);
  if (!token) return null;
  const rows = await db(`admin_sessions?token_hash=eq.${hash(token)}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&revoked_at=is.null&select=token_hash,csrf_hash,role&limit=1`);
  return rows?.[0] ? { ...rows[0], csrf: csrfFor(token) } : null;
}
function verifierMatches(input) {
  const parts = process.env.PERDILOST_ADMIN_PASSWORD_HASH.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt' || parts[1] !== '16384' || parts[2] !== '8' || parts[3] !== '1') throw new Error('Admin verifier unavailable');
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (salt.length !== 24 || expected.length !== 64) throw new Error('Admin verifier unavailable');
  return timingSafeEqual(scryptSync(input, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }), expected);
}
function payload(req) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const raw = typeof req.body === 'string' ? req.body : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : null;
  if (raw && Buffer.byteLength(raw) > 8192) return null;
  if (type === 'application/json') {
    const value = raw ? JSON.parse(raw) : req.body;
    return value && typeof value === 'object' && !Array.isArray(value) &&
      Buffer.byteLength(JSON.stringify(value)) <= 8192 ? value : null;
  }
  if (type === 'application/x-www-form-urlencoded') {
    const formRaw = raw ?? (req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? new URLSearchParams(req.body).toString() : '');
    if (Buffer.byteLength(formRaw) > 1024) return null;
    return Object.fromEntries(new URLSearchParams(formRaw).entries());
  }
  return null;
}
function validText(value, max) { return typeof value === 'string' && value.trim().length > 0 && value.length <= max; }
function safeId(value) { return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value); }
function cleanQuery(value) { return typeof value === 'string' ? value.trim().replace(/[^\p{L}\p{N}@._ -]/gu, '').slice(0, 60) : ''; }
function eq(column, value) { return `${column}=eq.${encodeURIComponent(value)}`; }
async function subjectExists(type, id) {
  const map = { code:['codes','id'], item:['items','id'], owner:['items','id'],
    report:['found_reports','id'], cycle:['loss_cycles','id'], communication:['email_outbox','id'] };
  if (!map[type]) return type === 'support' || type === 'privacy';
  const [table,column] = map[type];
  const rows = await db(`${table}?select=${column}&${eq(column,id)}&limit=1`);
  return rows.length === 1;
}
async function file(res, name, type, method) {
  res.statusCode = 200;
  res.setHeader('Content-Type', type);
  return method === 'HEAD' ? res.end() : res.end(await readFile(join(ROOT, name)));
}
async function list(kind, params) {
  const spec = LISTS[kind];
  if (!spec) return null;
  const page = Math.min(1000, Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1));
  const limit = 20;
  const order = params.get('order') === 'asc' ? 'asc' : 'desc';
  const parts = [`select=${spec.fields}`, `order=${spec.time}.${order}`, `limit=${limit}`, `offset=${(page - 1) * limit}`];
  const state = params.get('state');
  if (state && spec.filters[0] && /^[a-z_]{1,24}$/.test(state)) parts.push(eq(spec.filters[0], state));
  for (const [key, op] of [['from','gte'],['to','lte']]) {
    const value = params.get(key);
    if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) parts.push(`${spec.time}=${op}.${encodeURIComponent(value + (key === 'to' ? 'T23:59:59Z' : 'T00:00:00Z'))}`);
  }
  const q = cleanQuery(params.get('q'));
  if (q) {
    const fields = kind === 'owners' ? ['code','owner_name','contact_info'] : kind === 'drafts' ? ['subject','subject_id'] : kind === 'activity' ? ['action','subject_id'] : ['code'];
    parts.push(`or=(${fields.map(f => `${f}.ilike.${encodeURIComponent('*' + q + '*')}`).join(',')})`);
  }
  const rows = await db(`${spec.table}?${parts.join('&')}`);
  const result = kind === 'owners' ? rows.map(({ contact_info, owner_name, ...row }) => ({ ...row,
    owner_name: owner_name ? `${owner_name.trim().charAt(0)}••••` : null, contact_info: contact_info ? '••••' : null })) : rows;
  return { rows: result, page, hasMore: rows.length === limit };
}
async function detail(kind, id) {
  const spec = LISTS[kind];
  if (!spec || !safeId(id)) return null;
  const rows = await db(`${spec.table}?select=${DETAIL[kind]}&${eq(spec.id, id)}&limit=1`);
  if (!rows?.length) return null;
  const row = rows[0];
  let related = {};
  const code = row.code;
  if (code && ['codes','items','owners','reports','cycles'].includes(kind)) {
    const [item, reports, cycles, events, notes] = await Promise.all([
      db(`items?select=id,code,description,is_recovered,recovered_at&${eq('code', code)}&limit=1`),
      db(`found_reports?select=id,code,review_state,created_at,loss_cycle_id&${eq('code', code)}&order=created_at.desc&limit=30`),
      db(`loss_cycles?select=id,code,cycle_number,state,source,opened_at,closed_at,recorded_at&${eq('code', code)}&order=cycle_number.desc&limit=30`),
      db(`email_outbox?select=id,kind,status,attempts,created_at,sent_at&${eq('code', code)}&order=created_at.desc&limit=30`),
      db(`admin_notes?select=id,subject_type,subject_id,body,created_at&${eq('subject_type', kind === 'owners' ? 'owner' : kind === 'reports' ? 'report' : kind === 'cycles' ? 'cycle' : kind === 'codes' ? 'code' : 'item')}&${eq('subject_id', id)}&order=created_at.desc&limit=30`)
    ]);
    related = { item, reports, cycles, events, notes };
  }
  return { row, related };
}
async function summary() {
  const counts = {
    codes: ['codes', 'id'], available: ['codes', 'id', 'status=eq.available'], registered: ['codes', 'id', 'status=eq.registered'], deactivated: ['codes', 'id', 'status=eq.deactivated'],
    items: ['items','id'], reports: ['found_reports','id'], recovered: ['items','id','is_recovered=eq.true'], pendingRecovery: ['items','id','is_recovered=eq.false'],
    openCycles: ['loss_cycles','id','state=eq.open'], closedCycles: ['loss_cycles','id','state=eq.closed'], pendingMail: ['email_outbox','id','status=eq.pending'], sentMail: ['email_outbox','id','status=eq.sent'], failedMail: ['email_outbox','id','status=eq.failed'], incidents: ['admin_activity','id','result=eq.denied']
  };
  const entries = await Promise.all(Object.entries(counts).map(async ([name, [table, column, filter]]) => [name, await db(`${table}?select=${column}${filter ? '&' + filter : ''}`, { count: true })]));
  const [recent, monthly, latestReports, latestCycles] = await Promise.all([
    db('admin_activity?select=id,action,result,created_at&order=created_at.desc&limit=8'),
    db('rpc/admin_monthly_stats', { method: 'POST', body: {} }),
    db('found_reports?select=id,code,review_state,created_at&order=created_at.desc&limit=5'),
    db('loss_cycles?select=id,code,state,recorded_at&order=recorded_at.desc&limit=5')
  ]);
  return { counts: Object.fromEntries(entries), recent, monthly, latestReports, latestCycles };
}

export default async function handler(req, res) {
  headers(res);
  const method = req.method || 'GET';
  const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const path = String(req.query?.path ?? url.searchParams.get('path') ?? '').replace(/^\/+|\/+$/g, '');
  if (!['GET','HEAD','POST'].includes(method)) return reply(res, 405, { error: 'Método no permitido.' }, method);
  try { config(); } catch { return reply(res, 404, { error: 'No disponible.' }, method); }
  if (identityMode() && await handleIdentity(req,res,path,db)) return;
  if (path === 'login.css' && (method === 'GET' || method === 'HEAD')) return file(res, 'login.css', 'text/css; charset=utf-8', method);
  if (path === 'login' && (method === 'GET' || method === 'HEAD')) {
    const html = await readFile(join(ROOT, 'login.html'), 'utf8');
    const message = url.searchParams.has('error') ? '<p role="alert">No se ha podido iniciar sesión. Revisa la contraseña.</p>' : '';
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return method === 'HEAD' ? res.end() : res.end(html.replace('<!--LOGIN_ERROR-->', message));
  }
  if (path === 'login' && method === 'POST') {
    if (!sameOrigin(req)) return reply(res, 403, { error: 'Solicitud rechazada.' }, method);
    try {
      const body = payload(req);
      const ip = String(req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
      const keyHash = createHmac('sha256', process.env.PERDILOST_ADMIN_RATE_SECRET).update(ip).digest('hex');
      const allowed = await db('rpc/admin_take_login_attempt', { method: 'POST', body: { p_key_hash: keyHash } });
      if (!allowed) return reply(res, 429, { error: 'Demasiados intentos. Espera 15 minutos.' }, method);
      const password = body?.password;
      if (!validText(password, 200) || !verifierMatches(password)) {
        await audit('login', 'denied', null, null, 'anonymous');
        return redirect(res, '/admin/login?error=1');
      }
      await db(`admin_login_attempts?key_hash=eq.${keyHash}`, { method: 'DELETE' });
      const token = randomBytes(32).toString('base64url');
      const csrf = csrfFor(token);
      await auditRequired('login', 'ok');
      await db('admin_sessions', { method: 'POST', body: { token_hash: hash(token), csrf_hash: hash(csrf), role: 'owner', expires_at: new Date(Date.now() + SESSION_SECONDS * 1000).toISOString() } });
      res.setHeader('Set-Cookie', makeCookie(token, SESSION_SECONDS));
      res.setHeader('Location', '/admin/');
      res.statusCode = 303;
      return res.end();
    } catch { return reply(res, 503, { error: 'Acceso temporalmente no disponible.' }, method); }
  }
  let current;
  try { current = await session(req); } catch { return reply(res, 503, { error: 'Acceso temporalmente no disponible.' }, method); }
  if (!current) {
    if (!path || path === 'index.html') return redirect(res, '/admin/login');
    return reply(res, 401, { error: 'Sesión requerida.' }, method);
  }
  if (identityMode() && current.pendingMfa) {
    if (!path || path === 'index.html') return redirect(res,'/admin/mfa');
    return reply(res,403,{error:'Completa el segundo factor.'},method);
  }
  if (!roleAllows(current.role,'read') && current.role !== 'owner') return reply(res, 403, { error: 'Permiso insuficiente.' }, method);
  if (method === 'POST') {
    const csrf = req.headers['x-admin-csrf'];
    if (!sameOrigin(req) || typeof csrf !== 'string' || hash(csrf) !== current.csrf_hash)
      return reply(res, 403, { error: 'Solicitud rechazada.' }, method);
  }
  if (!identityMode() && (path === 'logout' || path === 'api/logout') && method === 'POST') {
    try { await db(`admin_sessions?token_hash=eq.${current.token_hash}`, { method: 'PATCH', body: { revoked_at: new Date().toISOString() } }); await audit('logout', 'ok'); }
    catch { return reply(res, 503, { error: 'No se pudo cerrar la sesión.' }, method); }
    return redirect(res, '/admin/login', makeCookie('', 0));
  }
  if ((method === 'GET' || method === 'HEAD') && FILES[path]) return file(res, ...FILES[path], method);
  if (method === 'GET' && path === 'api/session') return reply(res, 200, { role: current.role, identityMode:identityMode(), readOnly:productionReadOnly(), email:current.email || null, expiresInSeconds: identityMode() ? Math.max(0,Math.floor((new Date(current.expiresAt)-Date.now())/1000)) : SESSION_SECONDS, csrf: current.csrf });
  if (method === 'GET' && path === 'api/summary') {
    try { return reply(res, 200, await summary()); } catch { return reply(res, 503, { error: 'No se pudieron cargar los indicadores.' }); }
  }
  if (method === 'GET' && path === 'api/list') {
    if (identityMode() && !kindAllowed(current.role,url.searchParams.get('kind'))) return reply(res,403,{error:'Permiso insuficiente.'});
    try {
      const result = await list(url.searchParams.get('kind'), url.searchParams);
      return result ? reply(res, 200, result) : reply(res, 400, { error: 'Sección no válida.' });
    } catch { return reply(res, 503, { error: 'No se pudo cargar el listado.' }); }
  }
  if (method === 'GET' && path === 'api/detail') {
    if (identityMode() && !kindAllowed(current.role,url.searchParams.get('kind'),true)) return reply(res,403,{error:'Permiso insuficiente.'});
    try {
      const result = await detail(url.searchParams.get('kind'), url.searchParams.get('id'));
      await auditRequired('read_detail', result ? 'ok' : 'denied', url.searchParams.get('kind'), url.searchParams.get('id'), current);
      return result ? reply(res, 200, result) : reply(res, 404, { error: 'No encontrado.' });
    } catch { return reply(res, 503, { error: 'No se pudo cargar la ficha.' }); }
  }
  if (method === 'GET' && path === 'api/search') {
    if (identityMode() && current.role === 'reader') return reply(res,403,{error:'Permiso insuficiente.'});
    const q = cleanQuery(url.searchParams.get('q'));
    if (q.length < 2) return reply(res, 200, { groups: {} });
    try {
      const groups = {};
      for (const kind of ['codes','items','owners','reports','cycles','outbox']) {
        groups[kind] = (await list(kind, new URLSearchParams({ q }))).rows.slice(0, 5);
      }
      await auditRequired('global_search', 'ok', null, null, current);
      return reply(res, 200, { groups });
    } catch { return reply(res, 503, { error: 'Búsqueda no disponible.' }); }
  }
  if (method === 'GET' && path === 'api/export-codes') {
    if (identityMode() && !roleAllows(current.role,'export')) return reply(res,403,{error:'Permiso insuficiente.'});
    try {
      const state = url.searchParams.get('state');
      const permitted = ['available','ready_to_print','active','registered','deactivated','retired'];
      if (state && !permitted.includes(state)) return reply(res, 400, { error: 'Estado no válido.' });
      const rows = await db(`codes?select=code,status,batch_id,label_format&order=code.asc&limit=500${state ? '&'+eq('status',state) : ''}`);
      const cell = value => {
        const text = String(value ?? '');
        const safe = /^[=+@\-\t\r]/.test(text) ? `'${text}` : text;
        return `"${safe.replaceAll('"','""')}"`;
      };
      const csv = [['codigo','estado','lote','formato'],...rows.map(row=>[row.code,row.status,row.batch_id,row.label_format])]
        .map(row=>row.map(cell).join(',')).join('\r\n');
      await auditRequired('export_codes', 'ok', 'code', state || 'all', current);
      res.statusCode = 200;
      res.setHeader('Content-Type','text/csv; charset=utf-8');
      res.setHeader('Content-Disposition',`attachment; filename="perdilost-${productionReadOnly()?'production':'staging'}-codigos.csv"`);
      return res.end('\ufeff'+csv);
    } catch { return reply(res, 503, { error: 'No se pudo preparar la exportación.' }); }
  }
  if (method === 'POST' && path === 'api/note') {
    if (productionReadOnly()) return reply(res,403,{error:'Esta operación aún no está activada en Production.'},method);
    if (identityMode() && !roleAllows(current.role,'notes')) return reply(res,403,{error:'Permiso insuficiente.'},method);
    const body = payload(req);
    if (!body || !['code','item','owner','report','cycle','communication','privacy'].includes(body.subject_type) || !safeId(body.subject_id) || !validText(body.body, 2000))
      return reply(res, 400, { error: 'Revisa la nota.' }, method);
    try {
      if (!(await subjectExists(body.subject_type, body.subject_id))) return reply(res, 404, { error: 'Referencia no encontrada.' }, method);
      const rows = await db('admin_notes', { method: 'POST', body: { subject_type: body.subject_type, subject_id: body.subject_id, body: body.body.trim(), actor_user_id:current.userId || null, created_by:identityMode() ? current.role : 'owner' } });
      return reply(res, 201, { id: rows[0].id }, method);
    } catch { return reply(res, 503, { error: 'No se pudo guardar la nota.' }, method); }
  }
  if (method === 'POST' && path === 'api/draft') {
    if (productionReadOnly()) return reply(res,403,{error:'Esta operación aún no está activada en Production.'},method);
    if (identityMode() && !roleAllows(current.role,'drafts')) return reply(res,403,{error:'Permiso insuficiente.'},method);
    const body = payload(req);
    if (!body || !['code','item','report','support'].includes(body.subject_type) || !safeId(body.subject_id) ||
        !['welcome','registration','found','reminder','recovered','review','support','rating'].includes(body.template) ||
        !['es','en'].includes(body.language) || !validText(body.subject, 180) || !validText(body.body, 6000) ||
        (body.recipient_hint && (!validText(body.recipient_hint, 180) || !/^[A-Za-z0-9._%+-]+@example\.invalid$/.test(body.recipient_hint))))
      return reply(res, 400, { error: 'Revisa el borrador.' }, method);
    try {
      if (!(await subjectExists(body.subject_type, body.subject_id))) return reply(res, 404, { error: 'Referencia no encontrada.' }, method);
      const rows = await db('admin_message_drafts', { method: 'POST', body: {
        subject_type: body.subject_type, subject_id: body.subject_id, template: body.template,
        language: body.language, recipient_hint: body.recipient_hint || null,
        subject: body.subject.trim(), body: body.body.trim(), status: 'draft', actor_user_id:current.userId || null
      } });
      return reply(res, 201, { id: rows[0].id, status: 'draft' }, method);
    } catch { return reply(res, 503, { error: 'No se pudo guardar el borrador.' }, method); }
  }
  return reply(res, 404, { error: 'No encontrado.' }, method);
}
