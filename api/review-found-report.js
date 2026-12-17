import { createHash } from 'node:crypto';
import { isOperationEnabled, sendUnavailable } from './_maintenance.js';
import { serviceOrigin } from './_config.js';
import { bodyWithinLimit } from './_request-size.js';
import { reservePublicQuota, quotaError } from './_public-quota.js';

export default async function handler(req, res) {
  res.setHeader?.('Cache-Control', 'no-store');
  res.setHeader?.('Referrer-Policy', 'no-referrer');
  const language = req.body?.language === 'en' ? 'en' : 'es';
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!isOperationEnabled('found') || process.env.PERDILOST_CYCLES_ENABLED !== '1') {
    return sendUnavailable(res, language);
  }
  if (!bodyWithinLimit(req)) return res.status(413).json({ error: 'Request too large' });
  const { token, decision } = req.body || {};
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      !['new_loss', 'old_episode'].includes(decision)) {
    return res.status(400).json({ error: language === 'en' ? 'Invalid link or decision.' : 'Enlace o decisión no válidos.' });
  }
  const quota = await reservePublicQuota(req, 'recovery', null);
  if (!quota.allowed) return quotaError(res, language, quota);
  const origin = serviceOrigin('SUPABASE_URL');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!origin || !key) return res.status(500).json({ error: 'Server configuration error' });
  try {
    const response = await fetch(`${origin}/rest/v1/rpc/decide_perdilost_owner_review`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_token_hash: createHash('sha256').update(token).digest('hex'),
        p_decision: decision
      })
    });
    if (!response.ok) return res.status(502).json({ error: language === 'en' ? 'Please try again later.' : 'Inténtalo más tarde.' });
    const result = await response.json();
    if (result === 'new_cycle_confirmed' || result === 'old_episode_confirmed' || result === 'already_decided') {
      return res.status(200).json({ ok: true, result });
    }
    return res.status(409).json({ error: language === 'en' ? 'This link is invalid or has expired.' : 'Este enlace no es válido o ha caducado.' });
  } catch {
    return res.status(502).json({ error: language === 'en' ? 'Please try again later.' : 'Inténtalo más tarde.' });
  }
}
