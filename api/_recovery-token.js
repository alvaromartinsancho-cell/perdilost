import crypto from 'crypto';

export const RECOVERY_TOKEN_PURPOSE = 'confirm-recovery';
const TOKEN_LIFETIME_MS = 1000 * 60 * 60 * 24 * 30;
const CODE_PATTERN = /^[1-9][0-9]{13}$/;

function getSecret() {
  const secret = process.env.RECOVERY_TOKEN_SECRET;

  if (!secret) {
    throw new Error('Missing RECOVERY_TOKEN_SECRET');
  }

  return secret;
}

export function createRecoveryToken(code, cycle = null, expiresAt = Date.now() + TOKEN_LIFETIME_MS) {
  const secret = getSecret();

  if (typeof code !== 'string' || !CODE_PATTERN.test(code.trim())) {
    throw new Error('Invalid code');
  }

  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
      expiresAt > Date.now() + TOKEN_LIFETIME_MS) {
    throw new Error('Invalid expiry');
  }
  const payload = {
    version: cycle ? 3 : 2,
    purpose: RECOVERY_TOKEN_PURPOSE,
    code: code.trim(),
    exp: expiresAt
  };
  if (cycle) {
    if (typeof cycle.id !== 'string' ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(cycle.id) ||
        !Number.isSafeInteger(cycle.version) || cycle.version < 0) {
      throw new Error('Invalid loss cycle');
    }
    payload.cycle_id = cycle.id;
    payload.cycle_version = cycle.version;
  }

  const payloadBase64 = Buffer.from(JSON.stringify(payload)).toString('base64url');

  const signature = crypto
    .createHmac('sha256', secret)
    .update(payloadBase64)
    .digest('base64url');

  return `${payloadBase64}.${signature}`;
}

export function verifyRecoveryToken(token) {
  const secret = getSecret();

  if (typeof token !== 'string' || token.length > 2048 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    return { ok: false, error: 'invalid_token' };
  }

  const [payloadBase64, signature] = token.split('.');

  if (!payloadBase64 || !signature) {
    return { ok: false, error: 'invalid_token' };
  }

  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(payloadBase64)
    .digest('base64url');

  const providedSignature = Buffer.from(signature);
  const validSignature = Buffer.from(expectedSignature);

  if (providedSignature.length !== validSignature.length ||
      !crypto.timingSafeEqual(providedSignature, validSignature)) {
    return { ok: false, error: 'invalid_token' };
  }

  let payload = null;

  try {
    payload = JSON.parse(Buffer.from(payloadBase64, 'base64url').toString('utf8'));
  } catch (e) {
    return { ok: false, error: 'invalid_token' };
  }

  if (typeof payload?.code !== 'string' || !CODE_PATTERN.test(payload.code)) {
    return { ok: false, error: 'invalid_token' };
  }

  if (typeof payload?.exp !== 'number' || !Number.isFinite(payload.exp)) {
    return { ok: false, error: 'invalid_token' };
  }

  const currentPurpose = payload.version === 2 &&
    payload.purpose === RECOVERY_TOKEN_PURPOSE;
  const cyclePurpose = payload.version === 3 &&
    payload.purpose === RECOVERY_TOKEN_PURPOSE &&
    typeof payload.cycle_id === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(payload.cycle_id) &&
    Number.isSafeInteger(payload.cycle_version) && payload.cycle_version >= 0;
  const legacyPurpose = payload.version === undefined &&
    payload.purpose === undefined &&
    Object.keys(payload).sort().join(',') === 'code,exp';

  if (!currentPurpose && !cyclePurpose && !legacyPurpose) {
    return { ok: false, error: 'invalid_token' };
  }

  if (Date.now() >= payload.exp) {
    return { ok: false, error: 'expired_token' };
  }

  return {
    ok: true,
    code: payload.code,
    legacy: legacyPurpose,
    cycleId: cyclePurpose ? payload.cycle_id : null,
    cycleVersion: cyclePurpose ? payload.cycle_version : null
  };
}
