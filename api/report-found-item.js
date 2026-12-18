import { isOperationEnabled, sendUnavailable } from './_maintenance.js';
import { renderFoundEmail } from './_found-email-template.js';
import { isValidEmail } from './_email.js';
import { serviceOrigin } from './_config.js';
import { bodyWithinLimit } from './_request-size.js';
import { reservePublicQuota, quotaError } from './_public-quota.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  try {
    const {
      code,
      finder_name,
      finder_phone,
      finder_contact,
      message,
      language,
      request_id,
      privacy_accepted
    } = req.body || {};

    const idioma = language === 'en' ? 'en' : 'es';

    if (!isOperationEnabled('found')) {
      return sendUnavailable(res, idioma);
    }

    if (!bodyWithinLimit(req)) {
      return res.status(413).json({ error: idioma === 'en' ? 'Request too large.' : 'Solicitud demasiado grande.' });
    }

    const textos = {
      es: {
        missingFields: 'Faltan datos obligatorios',
        invalidFormat: 'Formato de datos no válido',
        invalidEmail: 'Introduce un email válido.',
        dataTooLong: 'Los datos enviados son demasiado largos',
        invalidCode: 'No hemos podido tramitar el aviso. Comprueba el código o contacta con soporte.',
        serverConfig: 'Error de configuración del servidor',
        saveNoticeError: 'No se ha podido guardar el aviso',
        updateLastFoundError: 'No se ha podido actualizar la fecha del último hallazgo',
        emailSendError: 'Aviso guardado correctamente. No hemos podido entregar el email al propietario en este momento, pero tu mensaje ha quedado registrado y lo revisaremos para intentar contactar con él. También puedes contactar directamente con nosotros: avisos@perdilost.com',
        markEmailError: 'El email se ha enviado, pero no se ha podido actualizar el estado de envío en la base de datos',
        success: 'Aviso guardado y email enviado correctamente',
        emailQueued: 'Aviso guardado. La entrega del email está pendiente de procesamiento.'
      },
      en: {
        missingFields: 'Required data is missing',
        invalidFormat: 'Invalid data format',
        invalidEmail: 'Enter a valid email address.',
        dataTooLong: 'The submitted data is too long',
        invalidCode: 'We could not process the notice. Please check the code or contact support.',
        serverConfig: 'Server configuration error',
        saveNoticeError: 'The notice could not be saved',
        updateLastFoundError: 'The last found date could not be updated',
        emailSendError: 'Notice saved correctly. We could not deliver the email to the owner at this time, but your message has been recorded and we will review the issue to try to contact them. You can also contact us directly at: avisos@perdilost.com',
        markEmailError: 'The email was sent, but the delivery status could not be updated in the database',
        success: 'Notice saved and email sent correctly',
        emailQueued: 'Notice saved. Email delivery is pending processing.'
      }
    };

    if (!code || !message || privacy_accepted !== true) {
      return res.status(400).json({
        error: textos[idioma].missingFields
      });
    }

    if (
      typeof code !== 'string' ||
      typeof message !== 'string' ||
      (finder_name !== undefined && finder_name !== null && typeof finder_name !== 'string') ||
      (finder_phone !== undefined && finder_phone !== null && typeof finder_phone !== 'string') ||
      (finder_contact !== undefined && finder_contact !== null && typeof finder_contact !== 'string')
    ) {
      return res.status(400).json({
        error: textos[idioma].invalidFormat
      });
    }

    if (
      code.length > 100 ||
      message.length > 5000 ||
      (finder_name && finder_name.length > 200) ||
      (finder_phone && finder_phone.length > 100) ||
      (finder_contact && finder_contact.length > 320)
    ) {
      return res.status(400).json({
        error: textos[idioma].dataTooLong
      });
    }

    const supabaseUrl = serviceOrigin('SUPABASE_URL');
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const foundMode = process.env.PERDILOST_FOUND_MODE || 'legacy';
    if (!['legacy', 'rpc_outbox'].includes(foundMode)) {
      return res.status(500).json({ error: textos[idioma].serverConfig });
    }
    if (process.env.VERCEL_ENV && foundMode !== 'rpc_outbox') {
      return sendUnavailable(res, idioma);
    }
    const resendApiKey = process.env.RESEND_API_KEY;

    if (!supabaseUrl || !serviceRoleKey || (foundMode === 'legacy' && !resendApiKey)) {
      return res.status(500).json({
        error: textos[idioma].serverConfig
      });
    }

    const codeNormalizado = code.trim();
    const messageNormalizado = message.trim();
    const finderNameNormalizado = finder_name ? finder_name.trim() : null;
    const finderPhoneNormalizado = finder_phone ? finder_phone.trim() : null;
    const finderContactNormalizado = finder_contact ? finder_contact.trim() : null;

    if (!codeNormalizado || !messageNormalizado) {
      return res.status(400).json({
        error: textos[idioma].missingFields
      });
    }

    if (finderContactNormalizado && !isValidEmail(finderContactNormalizado)) {
      return res.status(400).json({ error: textos[idioma].invalidEmail });
    }

    const quota = await reservePublicQuota(req, 'found', codeNormalizado,
      typeof request_id === 'string' ? request_id : null,
      JSON.stringify([codeNormalizado,messageNormalizado,finderNameNormalizado,
        finderPhoneNormalizado,finderContactNormalizado]));
    if (!quota.allowed) return quotaError(res, idioma, quota);

    const supabaseHeaders = {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json'
    };

    if (foundMode === 'rpc_outbox') {
      if (typeof request_id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request_id)) {
        return res.status(400).json({ error: textos[idioma].invalidFormat });
      }
      // One database transaction. A timeout may follow a committed write;
      // never retry through the legacy write/email path.
      const rpcResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/record_perdilost_found_cycle_outbox`, {
        method: 'POST', headers: supabaseHeaders,
        body: JSON.stringify({
          p_request_key: request_id, p_code: codeNormalizado,
          p_message: messageNormalizado, p_finder_name: finderNameNormalizado,
          p_finder_phone: finderPhoneNormalizado,
          p_finder_contact: finderContactNormalizado
        })
      });
      if (!rpcResponse.ok) {
        return res.status(500).json({ error: textos[idioma].saveNoticeError });
      }
      const reportId = await rpcResponse.json();
      if (reportId === null) {
        return res.status(400).json({ error: textos[idioma].invalidCode });
      }
      if (typeof reportId !== 'string' || !/^[0-9a-f-]{36}$/i.test(reportId)) {
        return res.status(500).json({ error: textos[idioma].saveNoticeError });
      }
      return res.status(200).json({
        ok: true, emailSent: false, emailQueued: true,
        message: textos[idioma].emailQueued
      });
    }

    const respuestaCode = await fetch(
      `${supabaseUrl}/rest/v1/codes?code=eq.${encodeURIComponent(codeNormalizado)}&select=code,status`,
      {
        method: 'GET',
        headers: supabaseHeaders
      }
    );

    if (!respuestaCode.ok) {
      return res.status(500).json({
        error: textos[idioma].serverConfig
      });
    }

    const codes = await respuestaCode.json();
    const codeItem = Array.isArray(codes) && codes.length > 0 ? codes[0] : null;

    if (!codeItem || codeItem.status !== 'registered') {
      return res.status(400).json({
        error: textos[idioma].invalidCode
      });
    }

    const respuestaItem = await fetch(
      `${supabaseUrl}/rest/v1/items?code=eq.${encodeURIComponent(codeNormalizado)}&select=code,owner_name,contact_info,preferred_language`,
      {
        method: 'GET',
        headers: supabaseHeaders
      }
    );

    if (!respuestaItem.ok) {
      return res.status(500).json({
        error: textos[idioma].serverConfig
      });
    }

    const items = await respuestaItem.json();
    const propietario = Array.isArray(items) && items.length > 0 ? items[0] : null;

    if (!propietario || !propietario.contact_info) {
      return res.status(400).json({
        error: textos[idioma].invalidCode
      });
    }

    const respuestaInsert = await fetch(`${supabaseUrl}/rest/v1/found_reports`, {
      method: 'POST',
      headers: {
        ...supabaseHeaders,
        Prefer: 'return=representation'
      },
      body: JSON.stringify([
        {
          code: codeNormalizado,
          finder_name: finderNameNormalizado || null,
          finder_phone: finderPhoneNormalizado || null,
          finder_contact: finderContactNormalizado || null,
          message: messageNormalizado,
          email_sent: false,
          finder_privacy_accepted_at: new Date().toISOString(),
          finder_privacy_version: 'v1'
        }
      ])
    });

    if (!respuestaInsert.ok) {
      return res.status(500).json({
        error: textos[idioma].saveNoticeError
      });
    }

    const reportesInsertados = await respuestaInsert.json();
    const reporte = Array.isArray(reportesInsertados) && reportesInsertados.length > 0
      ? reportesInsertados[0]
      : null;

    const respuestaUpdateLastFound = await fetch(
      `${supabaseUrl}/rest/v1/items?code=eq.${encodeURIComponent(codeNormalizado)}`,
      {
        method: 'PATCH',
        headers: supabaseHeaders,
        body: JSON.stringify({
          last_found_at: new Date().toISOString()
        })
      }
    );

    if (!respuestaUpdateLastFound.ok) {
      return res.status(500).json({
        error: textos[idioma].updateLastFoundError
      });
    }

    const idiomaPropietario = propietario.preferred_language === 'en' ? 'en' : 'es';

    if (process.env.PERDILOST_EMAIL_DELIVERY_ENABLED !== '1') {
      return res.status(200).json({
        ok: false, emailSent: false, message: textos[idioma].emailSendError
      });
    }

    const { subject, text, html } = renderFoundEmail({ idiomaPropietario, propietario,
      codeNormalizado, messageNormalizado, finderNameNormalizado,
      finderPhoneNormalizado, finderContactNormalizado });

    const respuestaEmail = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'Perdilost <avisos@perdilost.com>',
        to: [propietario.contact_info],
        subject,
        text,
        html
      })
    });

    if (!respuestaEmail.ok) {
      return res.status(200).json({
        ok: false,
        emailSent: false,
        message: textos[idioma].emailSendError
      });
    }

    if (reporte && reporte.id) {
      const respuestaMarcarEmail = await fetch(
        `${supabaseUrl}/rest/v1/found_reports?id=eq.${reporte.id}`,
        {
          method: 'PATCH',
          headers: supabaseHeaders,
          body: JSON.stringify({
            email_sent: true
          })
        }
      );

      if (!respuestaMarcarEmail.ok) {
        return res.status(200).json({
          ok: false,
          emailSent: true,
          message: textos[idioma].markEmailError
        });
      }
    }

    return res.status(200).json({
      ok: true,
      emailSent: true,
      message: textos[idioma].success
    });
  } catch (error) {
    const idiomaError = req.body?.language === 'en' ? 'en' : 'es';

    return res.status(500).json({
      error: idiomaError === 'en' ? 'Internal error' : 'Error interno'
    });
  }
}
