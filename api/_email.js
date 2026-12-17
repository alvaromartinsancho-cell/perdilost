/** Basic backend guard matching the public email fields, including direct API calls. */
export function isValidEmail(value) {
  if (typeof value !== 'string' || value.length > 320 || /[\s\x00-\x1f\x7f<>]/.test(value)) {
    return false;
  }
  const parts = value.split('@');
  if (parts.length !== 2 || !parts[0] || parts[0].length > 64) return false;
  const labels = parts[1].split('.');
  return labels.length >= 2 && labels.every(label =>
    label.length > 0 && label.length <= 63 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
  );
}
