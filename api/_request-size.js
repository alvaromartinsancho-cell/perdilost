const MAX_JSON_BYTES = 32 * 1024;

/** Limit parsed API work; the platform must separately cap bytes before parsing. */
export function bodyWithinLimit(req) {
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > MAX_JSON_BYTES) return false;
  try {
    return Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf8') <= MAX_JSON_BYTES;
  } catch {
    return false;
  }
}
