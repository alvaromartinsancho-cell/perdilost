import { isOperationEnabled, sendUnavailable } from './_maintenance.js';
import { buildRegistrationEmail } from './_registration-email.js';
import { isValidEmail } from './_email.js';
import { serviceOrigin } from './_config.js';
import { reservePublicQuota, quotaError } from './_public-quota.js';
import { bodyWithinLimit } from './_request-size.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método no permitido' });
  }

  try {
    const {
      code,
      owner_name,
      owner_phone,
      contact_info,
      contact_info_repeat,
      description,
      language,
      privacy_accepted
    } = req.body || {};

    const idioma = language === 'en' ? 'en' : 'es';

    if (!isOperationEnabled('register')) {
      return sendUnavailable(res, idioma);
    }

    if (!bodyWithinLimit(req)) {
      return res.status(413).json({ error: idioma === 'en' ? 'Request too large.' : 'Solicitud demasiado grande.' });
    }

    const textos = {
      es: {
        missingFields: 'Debes completar todos los campos para registrar tu código.',
        invalidFormat: 'Formato de datos no válido.',
        dataTooLong: 'Los datos enviados son demasiado largos.',
        invalidCode: 'No hemos podido registrar este código. Compruébalo o contacta con soporte.',
        alreadyRegistered: 'No hemos podido registrar este código. Compruébalo o contacta con soporte.',
        privacyRequired: 'Debes aceptar la información de protección de datos para registrar tu código.',
        emailsDoNotMatch: 'Los emails no coinciden. Revisa ambos campos.',
        invalidEmail: 'Introduce un email válido.',
        serverConfig: 'Error de configuración del servidor',
        saveError: 'Error al guardar el registro.',
        emailSendError: 'Código activado correctamente, pero no hemos podido enviarte el email de confirmación.',
        emailQueued: 'Código activado correctamente. El email de confirmación está pendiente de envío.',
        success: 'Código activado correctamente. Te hemos enviado un email de confirmación con los datos del registro.'
      },
      en: {
        missingFields: 'You must complete all fields to register your code.',
        invalidFormat: 'Invalid data format.',
        dataTooLong: 'The submitted data is too long.',
        invalidCode: 'We could not register this code. Please check it or contact support.',
        alreadyRegistered: 'We could not register this code. Please check it or contact support.',
        privacyRequired: 'You must accept the data protection information to register your code.',
        emailsDoNotMatch: 'The email addresses do not match. Please check both fields.',
        invalidEmail: 'Enter a valid email address.',
        serverConfig: 'Server configuration error',
        saveError: 'Error saving the registration.',
        emailSendError: 'Code activated correctly, but we could not send you the confirmation email.',
        emailQueued: 'Code activated correctly. The confirmation email is queued for delivery.',
        success: 'Code activated correctly. We have sent you a confirmation email with the registration details.'
      }
    };

    if (
      !code ||
      !owner_name ||
      !contact_info ||
      !contact_info_repeat ||
      !description
    ) {
      return res.status(400).json({
        error: textos[idioma].missingFields
      });
    }

    if (
      typeof code !== 'string' ||
      typeof owner_name !== 'string' ||
      typeof contact_info !== 'string' ||
      typeof contact_info_repeat !== 'string' ||
      typeof description !== 'string' ||
      (owner_phone !== undefined && owner_phone !== null && typeof owner_phone !== 'string') ||
      typeof privacy_accepted !== 'boolean'
    ) {
      return res.status(400).json({
        error: textos[idioma].invalidFormat
      });
    }

    if (
      code.length > 100 ||
      owner_name.length > 200 ||
      contact_info.length > 320 ||
      contact_info_repeat.length > 320 ||
      description.length > 5000 ||
      (owner_phone && owner_phone.length > 100)
    ) {
      return res.status(400).json({
        error: textos[idioma].dataTooLong
      });
    }

    if (!privacy_accepted) {
      return res.status(400).json({
        error: textos[idioma].privacyRequired
      });
    }

    const codeNormalizado = code.trim();
    const ownerNameNormalizado = owner_name.trim();
    const ownerPhoneNormalizado = owner_phone ? owner_phone.trim() : null;
    const contactInfoNormalizado = contact_info.trim();
    const contactInfoRepeatNormalizado = contact_info_repeat.trim();
    const descriptionNormalizada = description.trim();

    if (
      !codeNormalizado ||
      !ownerNameNormalizado ||
      !contactInfoNormalizado ||
      !contactInfoRepeatNormalizado ||
      !descriptionNormalizada
    ) {
      return res.status(400).json({
        error: textos[idioma].missingFields
      });
    }

    if (contactInfoNormalizado !== contactInfoRepeatNormalizado) {
      return res.status(400).json({
        error: textos[idioma].emailsDoNotMatch
      });
    }

    if (!isValidEmail(contactInfoNormalizado)) {
      return res.status(400).json({ error: textos[idioma].invalidEmail });
    }

    const quota = await reservePublicQuota(req, 'register', codeNormalizado);
    if (!quota.allowed) return quotaError(res, idioma, quota);

    const supabaseUrl = serviceOrigin('SUPABASE_URL');
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return res.status(500).json({
        error: textos[idioma].serverConfig
      });
    }

    const supabaseHeaders = {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json'
    };

    const registrationMode = process.env.PERDILOST_REGISTER_MODE || 'legacy';
    if (!['legacy', 'rpc', 'rpc_outbox'].includes(registrationMode)) {
      return res.status(500).json({ error: textos[idioma].serverConfig });
    }
    // Public deployments may write registrations only with the transactional
    // outbox. Opening the form alone cannot re-enable legacy direct email.
    if (process.env.VERCEL_ENV && registrationMode !== 'rpc_outbox') {
      return sendUnavailable(res, idioma);
    }

    if (registrationMode === 'rpc' || registrationMode === 'rpc_outbox') {
      // One database transaction. Never retry through the legacy path after an
      // ambiguous timeout: the first attempt may already have committed.
      const rpcName = registrationMode === 'rpc_outbox'
        ? 'register_perdilost_code_outbox' : 'register_perdilost_code';
      const rpcResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/${rpcName}`, {
        method: 'POST',
        headers: supabaseHeaders,
        body: JSON.stringify({
          p_code: codeNormalizado,
          p_owner_name: ownerNameNormalizado,
          p_owner_phone: ownerPhoneNormalizado,
          p_contact_info: contactInfoNormalizado,
          p_description: descriptionNormalizada,
          p_language: idioma
        })
      });
      if (!rpcResponse.ok) {
        return res.status(500).json({ error: textos[idioma].saveError });
      }
      const outcome = await rpcResponse.json();
      if (outcome === 'already_registered') {
        return res.status(400).json({ error: textos[idioma].alreadyRegistered });
      }
      if (outcome === 'invalid_code' || outcome === 'not_active') {
        return res.status(400).json({ error: textos[idioma].invalidCode });
      }
      if (outcome !== 'registered') {
        return res.status(500).json({ error: textos[idioma].saveError });
      }
      if (registrationMode === 'rpc_outbox') {
        return res.status(200).json({
          ok: true, emailSent: false, emailQueued: true,
          message: textos[idioma].emailQueued
        });
      }
    } else {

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

    if (!codeItem) {
      return res.status(400).json({
        error: textos[idioma].invalidCode
      });
    }

    if (codeItem.status === 'registered') {
      return res.status(400).json({
        error: textos[idioma].alreadyRegistered
      });
    }

    if (codeItem.status !== 'active') {
      return res.status(400).json({
        error: textos[idioma].invalidCode
      });
    }

    const respuestaItemExistente = await fetch(
      `${supabaseUrl}/rest/v1/items?code=eq.${encodeURIComponent(codeNormalizado)}&select=code`,
      {
        method: 'GET',
        headers: supabaseHeaders
      }
    );

    if (!respuestaItemExistente.ok) {
      return res.status(500).json({
        error: textos[idioma].serverConfig
      });
    }

    const itemsExistentes = await respuestaItemExistente.json();
    const itemExistente = Array.isArray(itemsExistentes) && itemsExistentes.length > 0 ? itemsExistentes[0] : null;

    if (itemExistente) {
      return res.status(400).json({
        error: textos[idioma].alreadyRegistered
      });
    }

    const ahora = new Date().toISOString();

    const respuestaInsert = await fetch(
      `${supabaseUrl}/rest/v1/items`,
      {
        method: 'POST',
        headers: {
          ...supabaseHeaders,
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          code: codeNormalizado,
          owner_name: ownerNameNormalizado,
          owner_phone: ownerPhoneNormalizado || null,
          contact_info: contactInfoNormalizado,
          description: descriptionNormalizada,
          preferred_language: idioma,
          privacy_accepted: true,
          privacy_accepted_at: ahora,
          privacy_version: 'v1',
          activated_at: ahora
        })
      }
    );

    if (!respuestaInsert.ok) {
      let detalleInsert = null;

      try {
        detalleInsert = await respuestaInsert.json();
      } catch (e) {
        detalleInsert = null;
      }

      const detalleTexto = JSON.stringify(detalleInsert || {});

      if (
        respuestaInsert.status === 409 ||
        detalleTexto.includes('duplicate key') ||
        detalleTexto.includes('items_code_unique')
      ) {
        return res.status(400).json({
          error: textos[idioma].alreadyRegistered
        });
      }

      return res.status(500).json({
        error: textos[idioma].saveError
      });
    }

    const respuestaUpdateCode = await fetch(
      `${supabaseUrl}/rest/v1/codes?code=eq.${encodeURIComponent(codeNormalizado)}&status=eq.active`,
      {
        method: 'PATCH',
        headers: {
          ...supabaseHeaders,
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          status: 'registered',
          registered_at: ahora
        })
      }
    );

    if (!respuestaUpdateCode.ok) {
      await fetch(
        `${supabaseUrl}/rest/v1/items?code=eq.${encodeURIComponent(codeNormalizado)}`,
        {
          method: 'DELETE',
          headers: {
            ...supabaseHeaders,
            Prefer: 'return=minimal'
          }
        }
      ).catch(() => {});

      return res.status(500).json({
        error: textos[idioma].saveError
      });
    }

    let updatedCodes = [];

    try {
      updatedCodes = await respuestaUpdateCode.json();
    } catch (e) {
      updatedCodes = [];
    }

    if (!Array.isArray(updatedCodes) || updatedCodes.length === 0) {
      await fetch(
        `${supabaseUrl}/rest/v1/items?code=eq.${encodeURIComponent(codeNormalizado)}`,
        {
          method: 'DELETE',
          headers: {
            ...supabaseHeaders,
            Prefer: 'return=minimal'
          }
        }
      ).catch(() => {});

      return res.status(500).json({
        error: textos[idioma].saveError
      });
    }
    }

    // The local legacy path is retained for isolated regression tests only.
    // Even there, direct delivery requires an explicit mail enable flag.
    if (process.env.PERDILOST_EMAIL_DELIVERY_ENABLED !== '1') {
      return res.status(200).json({
        ok: false, emailSent: false, message: textos[idioma].emailSendError
      });
    }
    const resendApiKey = process.env.RESEND_API_KEY;

    if (!resendApiKey) {
      return res.status(200).json({
        ok: false,
        emailSent: false,
        message: textos[idioma].emailSendError
      });
    }

    const { subject, text, html } = buildRegistrationEmail({
      idioma, codeNormalizado, ownerNameNormalizado, ownerPhoneNormalizado,
      contactInfoNormalizado, descriptionNormalizada
    });

    const respuestaEmail = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'Perdilost <avisos@perdilost.com>',
        to: [contactInfoNormalizado],
        subject,
        text,
        html
      })
    });

    try {
      await respuestaEmail.json();
    } catch (e) {}

    if (!respuestaEmail.ok) {
      return res.status(200).json({
        ok: false,
        emailSent: false,
        message: textos[idioma].emailSendError
      });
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
