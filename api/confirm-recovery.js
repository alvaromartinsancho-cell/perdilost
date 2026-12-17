import { authorizeRecovery } from './_recovery-auth.js';
import { isOperationEnabled, sendUnavailable } from './_maintenance.js';
import { serviceOrigin } from './_config.js';
import { bodyWithinLimit } from './_request-size.js';
import { reservePublicQuota, quotaError } from './_public-quota.js';

export default async function handler(req, res) {
  res.setHeader?.('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  try {
    const { code, token, recovered, comments, language } = req.body || {};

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
        dataTooLong: 'Los datos enviados son demasiado largos',
        invalidCode: 'No se ha encontrado un objeto asociado a este código.',
        invalidToken: 'El enlace de recuperación no es válido.',
        expiredToken: 'El enlace de recuperación ha caducado.',
        serverConfig: 'Error de configuración del servidor',
        saveError: 'Error al guardar la confirmación.',
        success: 'Confirmación guardada correctamente.'
      },
      en: {
        missingFields: 'Required data is missing',
        invalidFormat: 'Invalid data format',
        dataTooLong: 'The submitted data is too long',
        invalidCode: 'No item was found for this code.',
        invalidToken: 'The recovery link is not valid.',
        expiredToken: 'The recovery link has expired.',
        serverConfig: 'Server configuration error',
        saveError: 'Error saving the confirmation.',
        success: 'Confirmation saved correctly.'
      }
    };

    if (!code || !token || typeof recovered !== 'boolean') {
      return res.status(400).json({
        error: textos[idioma].missingFields
      });
    }

    if (
      typeof code !== 'string' ||
      typeof token !== 'string' ||
      (comments !== undefined && comments !== null && typeof comments !== 'string')
    ) {
      return res.status(400).json({
        error: textos[idioma].invalidFormat
      });
    }

    if (
      code.length > 100 ||
      (comments && comments.length > 5000)
    ) {
      return res.status(400).json({
        error: textos[idioma].dataTooLong
      });
    }

    const codeNormalizado = code.trim();
    const commentsNormalizados = comments ? comments.trim() : null;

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

    if (process.env.PERDILOST_CYCLES_ENABLED === '1') {
      const response = await fetch(`${supabaseUrl}/rest/v1/rpc/confirm_perdilost_loss_cycle`, {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          p_code: codeNormalizado,
          p_cycle_id: authorization.cycleId,
          p_expected_version: authorization.cycleVersion,
          p_recovered: recovered,
          p_comments: commentsNormalizados
        })
      });
      if (!response.ok) return res.status(500).json({ error: textos[idioma].saveError });
      const result = await response.json();
      if (result !== 'confirmed') {
        return res.status(409).json({ error: textos[idioma].invalidToken });
      }
      return res.status(200).json({ ok: true, message: textos[idioma].success });
    }

    const respuestaItem = await fetch(
      `${supabaseUrl}/rest/v1/items?code=eq.${encodeURIComponent(codeNormalizado)}&select=code`,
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

    const datosActualizar = {
      is_recovered: recovered,
      recovery_comments: commentsNormalizados || null,
      recovered_at: recovered ? new Date().toISOString() : null
    };

    const respuestaUpdate = await fetch(
      `${supabaseUrl}/rest/v1/items?code=eq.${encodeURIComponent(codeNormalizado)}`,
      {
        method: 'PATCH',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify(datosActualizar)
      }
    );

    if (!respuestaUpdate.ok) {
      return res.status(500).json({
        error: textos[idioma].saveError
      });
    }

    const updatedItems = await respuestaUpdate.json();
    if (!Array.isArray(updatedItems) || updatedItems.length !== 1 ||
        updatedItems[0].code !== codeNormalizado) {
      return res.status(500).json({ error: textos[idioma].saveError });
    }

    return res.status(200).json({
      ok: true,
      message: textos[idioma].success
    });
  } catch (error) {
    const idiomaError = req.body?.language === 'en' ? 'en' : 'es';

    return res.status(500).json({
      error: idiomaError === 'en' ? 'Internal error' : 'Error interno'
    });
  }
}
