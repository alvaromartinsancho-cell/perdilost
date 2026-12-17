import { authorizeRecovery } from './_recovery-auth.js';
import { isOperationEnabled, sendUnavailable } from './_maintenance.js';
import { bodyWithinLimit } from './_request-size.js';
import { reservePublicQuota, quotaError } from './_public-quota.js';

export default async function handler(req, res) {
  res.setHeader?.('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  try {
    const { token, language } = req.body || {};
    const idioma = language === 'en' ? 'en' : 'es';

    if (!isOperationEnabled('recovery')) {
      return sendUnavailable(res, idioma);
    }

    if (!bodyWithinLimit(req)) {
      return res.status(413).json({ error: idioma === 'en' ? 'Request too large.' : 'Solicitud demasiado grande.' });
    }

    const textos = {
      es: {
        missingFields: 'Faltan datos obligatorios',
        invalidFormat: 'Formato de datos no válido',
        invalidToken: 'El enlace de recuperación no es válido.',
        expiredToken: 'El enlace de recuperación ha caducado.',
        serverConfig: 'Error de configuración del servidor'
      },
      en: {
        missingFields: 'Required data is missing',
        invalidFormat: 'Invalid data format',
        invalidToken: 'The recovery link is not valid.',
        expiredToken: 'The recovery link has expired.',
        serverConfig: 'Server configuration error'
      }
    };

    if (!token) {
      return res.status(400).json({
        error: textos[idioma].missingFields
      });
    }

    if (typeof token !== 'string') {
      return res.status(400).json({
        error: textos[idioma].invalidFormat
      });
    }

    const quota = await reservePublicQuota(req, 'recovery', null);
    if (!quota.allowed) return quotaError(res, idioma, quota);
    const resultado = await authorizeRecovery(token);

    if (!resultado.ok) {
      if (resultado.error === 'server_config' || resultado.error === 'upstream') {
        return res.status(500).json({ error: textos[idioma].serverConfig });
      }

      return res.status(400).json({
        error: resultado.error === 'expired_token'
          ? textos[idioma].expiredToken
          : textos[idioma].invalidToken
      });
    }

    return res.status(200).json({
      ok: true,
      code: resultado.code
    });
  } catch (error) {
    const idiomaError = req.body?.language === 'en' ? 'en' : 'es';

    return res.status(500).json({
      error: idiomaError === 'en' ? 'Internal error' : 'Error interno'
    });
  }
}
