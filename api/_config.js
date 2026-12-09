/** Only explicit HTTPS origins are accepted for backend destinations. */
export function serviceOrigin(variable) {
  if (variable !== 'SUPABASE_URL' && variable !== 'APP_BASE_URL') {
    throw new Error('Unsupported service URL setting');
  }
  const raw = process.env[variable];
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}
