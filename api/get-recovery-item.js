import { authorizeRecovery } from './_recovery-auth.js';
import { isOperationEnabled, sendUnavailable } from './_maintenance.js';
import { serviceOrigin } from './_config.js';
import { reservePublicQuota, quotaError } from './_public-quota.js';

export default async function handler(req, res) {
  res.setHeader?.('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  try {
    const { code, language } = req.query || {};
    const authorizationHeader = req.headers?.authorization;
    const token = typeof authorizationHeader === 'string' &&
      authorizationHeader.startsWith('Bearer ')
      ? authorizationHeader.slice(7)
      : null;
    const idioma = language === 'en' ? 'en' : 'es';

    if (!isOperationEnabled('recovery')) {
      return sendUnavailable(res, idioma);
    }

    const textos = {
      es: {
        missingFields: 'Faltan datos obligatorios',
        invalidFormat: 'Formato de datos no válido',
        dataTooLong: 'Los datos enviados son demasiado largos',
        invalidCode: 'No se ha encontrado un objeto asociado a este código.',
        invalidToken: 'El enlace de recuperación no es válido.',
        expiredToken: 'El enlace de recuperación ha caducado.',
        serverConfig: 'Error de configuración del servidor'
      },
      en: {
        missingFields: 'Required data is missing',
        invalidFormat: 'Invalid data format',
        dataTooLong: 'The submitted data is too long',
        invalidCode: 'No item was found for this code.',
        invalidToken: 'The recovery link is not valid.',
        expiredToken: 'The recovery link has expired.',
        serverConfig: 'Server configuration error'
      }
    };

    if (!code || !token) {
      return res.status(400).json({
        error: textos[idioma].missingFields
      });
    }

    if (typeof code !== 'string' || typeof token !== 'string') {
      return res.status(400).json({
        error: textos[idioma].invalidFormat
      });
    }

    if (code.length > 100) {
      return res.status(400).json({
        error: textos[idioma].dataTooLong
      });
    }

    const codeNormalizado = code.trim();

    if (!codeNormalizado) {
      return res.status(400).json({
        error: textos[idioma].missingFields
      });
    }

    const quota = await reservePublicQuota(req, 'recovery', codeNormalizado);
    if (!quota.allowed) return quotaError(res, idioma, quota);
    const authorization = await authorizeRecovery(token, codeNormalizado);

    if (!authorization.ok) {
      if (authorization.error === 'server_config' || authorization.error === 'upstream') {
        return res.status(500).json({ error: textos[idioma].serverConfig });
      }

      return res.status(400).json({
        error: authorization.error === 'expired_token'
          ? textos[idioma].expiredToken
          : textos[idioma].invalidToken
      });
    }

    const supabaseUrl = serviceOrigin('SUPABASE_URL');
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    const respuestaItem = await fetch(
      `${supabaseUrl}/rest/v1/items?code=eq.${encodeURIComponent(codeNormalizado)}&select=code,description,preferred_language`,
      {
        method: 'GET',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json'
        }
      }
    );

    if (!respuestaItem.ok) {
      return res.status(500).json({
        error: textos[idioma].serverConfig
      });
    }

    const items = await respuestaItem.json();
    const item = Array.isArray(items) && items.length > 0 ? items[0] : null;

    if (!item) {
      return res.status(400).json({
        error: textos[idioma].invalidCode
      });
    }

    return res.status(200).json({
      ok: true,
      code: item.code,
      description: item.description || null,
      preferred_language: item.preferred_language === 'en' ? 'en' : 'es'
    });
  } catch (error) {
    const idiomaError = req.query?.language === 'en' ? 'en' : 'es';

    return res.status(500).json({
      error: idiomaError === 'en' ? 'Internal error' : 'Error interno'
    });
  }
}
