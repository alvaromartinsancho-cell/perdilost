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

  if (process.env.PERDILOST_CYCLES_ENABLED === '1') {
    const cycleResponse = await fetch(
      `${supabaseUrl}/rest/v1/loss_cycles?code=eq.${encodeURIComponent(verified.code)}` +
      '&select=id,cycle_number,state,version&order=cycle_number.desc&limit=1',
      { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
    );
    if (!cycleResponse.ok) return { ok: false, error: 'upstream' };
    const cycles = await cycleResponse.json();
    const cycle = Array.isArray(cycles) && cycles.length === 1 ? cycles[0] : null;
    if (!cycle || !['open','legacy_unknown'].includes(cycle.state) ||
        (verified.cycleId && (verified.cycleId !== cycle.id ||
          verified.cycleVersion !== cycle.version || cycle.state !== 'open')) ||
        (!verified.cycleId && cycle.cycle_number !== 1)) {
      return { ok: false, error: 'invalid_token' };
    }
    return { ok: true, code: verified.code, legacy: verified.legacy,
      cycleId: cycle.id, cycleVersion: cycle.version };
  }
  return { ok: true, code: verified.code, legacy: verified.legacy };
}
