import { verifyRecoveryToken } from './_recovery-token.js';
import { serviceOrigin } from './_config.js';

/** Authorizes one recovery operation without trusting a previous browser request. */
export async function authorizeRecovery(token, expectedCode) {
  const verified = verifyRecoveryToken(token);

  if (!verified.ok) {
    return { ok: false, error: verified.error };
  }

  if (expectedCode !== undefined &&
      (typeof expectedCode !== 'string' || expectedCode.trim() !== verified.code)) {
    return { ok: false, error: 'invalid_token' };
  }

  const supabaseUrl = serviceOrigin('SUPABASE_URL');
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    return { ok: false, error: 'server_config' };
  }

  const response = await fetch(
    `${supabaseUrl}/rest/v1/codes?code=eq.${encodeURIComponent(verified.code)}&select=code,status`,
    {
      method: 'GET',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json'
      }
    }
  );

  if (!response.ok) {
    return { ok: false, error: 'upstream' };
  }

  const rows = await response.json();
  const codeRow = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;

  if (!codeRow || codeRow.code !== verified.code || codeRow.status !== 'registered') {
    return { ok: false, error: 'invalid_token' };
  }

  return { ok: true, code: verified.code, legacy: verified.legacy };
}
