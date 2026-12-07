const OPERATIONS = {
  register: 'PERDILOST_ALLOW_REGISTER',
  found: 'PERDILOST_ALLOW_FOUND',
  recovery: 'PERDILOST_ALLOW_RECOVERY',
  reminders: 'PERDILOST_ALLOW_REMINDERS'
};

const MAINTENANCE_DEFAULTS = {
  register: false,
  found: false,
  recovery: true,
  reminders: false
};

export function isOperationEnabled(operation) {
  const variable = OPERATIONS[operation];
  if (!variable) throw new Error('Unknown operation');

  // A protected Preview is still unsafe while it shares Production credentials.
  if (process.env.VERCEL_ENV === 'preview' &&
      process.env.PERDILOST_PREVIEW_ISOLATED !== 'true') {
    return false;
  }

  const override = process.env[variable];
  if (override === 'open') return true;
  if (override === 'closed') return false;
  if (override !== undefined) return false;

  return process.env.PERDILOST_MAINTENANCE_MODE === 'off'
    ? true
    : MAINTENANCE_DEFAULTS[operation];
}

export function sendUnavailable(res, language) {
  res.setHeader?.('Cache-Control', 'no-store');
  res.setHeader?.('Retry-After', '3600');
  return res.status(503).json({
    ok: false,
    error: language === 'en'
      ? 'This service is temporarily unavailable.'
      : 'Este servicio no está disponible temporalmente.'
  });
}
