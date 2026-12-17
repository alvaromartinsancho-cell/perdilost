import { escapeHtml } from './_html.js';

export function renderFoundEmail({ idiomaPropietario, propietario, codeNormalizado,
  messageNormalizado, finderNameNormalizado, finderPhoneNormalizado, finderContactNormalizado }) {
    const subject = idiomaPropietario === 'en'
      ? 'Someone has found an item linked to your Perdilost code'
      : 'Han encontrado una pertenencia asociada a tu código Perdilost';

    const text = idiomaPropietario === 'en'
      ? `Hello ${propietario.owner_name || ''},

We would like to let you know that someone has found an item linked to your Perdilost code: ${codeNormalizado}.

The person who found it left us the following message:

${messageNormalizado}

Contact details (if provided):
Name: ${finderNameNormalizado || 'Not provided'}
Phone: ${finderPhoneNormalizado || 'Not provided'}
Email: ${finderContactNormalizado || 'Not provided'}

We recommend that you get in touch as soon as possible so you can recover it.

If you want to stop using Perdilost, request the deletion of your data, modify the information linked to your code or stop receiving non-essential communications, please write to infoperdilost@gmail.com including your Perdilost code and the email used to register it.`
      : `Hola ${propietario.owner_name || ''},

Te informamos de que alguien ha encontrado una pertenencia asociada a tu código de Perdilost: ${codeNormalizado}.

La persona que la ha encontrado nos ha dejado el siguiente mensaje:

${messageNormalizado}

Datos de contacto (si los ha facilitado):
Nombre: ${finderNameNormalizado || 'No facilitado'}
Teléfono: ${finderPhoneNormalizado || 'No facilitado'}
Email: ${finderContactNormalizado || 'No facilitado'}

Te recomendamos ponerte en contacto lo antes posible para poder recuperarla.

Si quieres dejar de usar Perdilost, solicitar la supresión de tus datos, modificar la información asociada a tu código o dejar de recibir comunicaciones no imprescindibles, escríbenos a infoperdilost@gmail.com indicando tu código Perdilost y el email con el que lo registraste.`;

    const html = idiomaPropietario === 'en'
      ? `
        <div style="background:#f4f7fb;padding:30px 15px;font-family:Arial,sans-serif;color:#1f2937;font-size:14px;line-height:1.7;">
          <div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px;border:1px solid #e5e7eb;box-shadow:0 8px 24px rgba(0,0,0,0.06);font-size:14px;line-height:1.7;">
            <div style="margin-bottom:24px;">
              <h1 style="margin:0;font-size:26px;line-height:1.25;color:#1e3a8a;">Perdilost</h1>
              <p style="margin:8px 0 0 0;color:#475569;font-size:14px;line-height:1.7;">${subject}</p>
            </div>

            <p style="margin:0 0 16px 0;font-size:14px;line-height:1.7;">Hello ${escapeHtml(propietario.owner_name || '')},</p>

            <p style="margin:0 0 20px 0;font-size:14px;line-height:1.7;">
              We would like to let you know that someone has found an item linked to your Perdilost code: <strong>${codeNormalizado}</strong>.
            </p>

            <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:14px;padding:18px 20px;margin:24px 0;">
              <div style="font-weight:bold;color:#1e40af;margin-bottom:10px;font-size:14px;line-height:1.7;">Message received</div>
              <div style="color:#1f2937;font-size:14px;line-height:1.7;white-space:pre-line;">${escapeHtml(messageNormalizado)}</div>
            </div>

            <div style="margin:24px 0;">
              <div style="font-weight:bold;color:#1f2937;margin-bottom:10px;font-size:14px;line-height:1.7;">Contact details (if provided)</div>
              <div style="color:#475569;font-size:14px;line-height:1.7;">
                Name: ${escapeHtml(finderNameNormalizado || 'Not provided')}<br>
                Phone: ${escapeHtml(finderPhoneNormalizado || 'Not provided')}<br>
                Email: ${escapeHtml(finderContactNormalizado || 'Not provided')}
              </div>
            </div>

            <p style="margin:24px 0 0 0;font-size:14px;line-height:1.7;color:#475569;">
              We recommend that you get in touch as soon as possible so you can recover it.
            </p>

            <div style="margin-top:28px;padding-top:20px;border-top:1px solid #e5e7eb;color:#475569;font-size:14px;line-height:1.7;">
              If you have any questions or would like more information about Perdilost, you can write to
              <a href="mailto:infoperdilost@gmail.com" style="color:#1e40af;text-decoration:none;font-size:14px;line-height:1.7;">infoperdilost@gmail.com</a>.
            </div>

            <div style="margin-top:14px;font-size:11px;line-height:1.5;color:#94a3b8;">
              If you want to stop using Perdilost, request the deletion of your data, modify the information linked to your code or stop receiving non-essential communications, please write to
              <a href="mailto:infoperdilost@gmail.com" style="color:#64748b;text-decoration:none;font-size:11px;line-height:1.5;">infoperdilost@gmail.com</a>
              including your Perdilost code and the email used to register it.
            </div>
          </div>
        </div>
      `
      : `
        <div style="background:#f4f7fb;padding:30px 15px;font-family:Arial,sans-serif;color:#1f2937;font-size:14px;line-height:1.7;">
          <div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px;border:1px solid #e5e7eb;box-shadow:0 8px 24px rgba(0,0,0,0.06);font-size:14px;line-height:1.7;">
            <div style="margin-bottom:24px;">
              <h1 style="margin:0;font-size:26px;line-height:1.25;color:#1e3a8a;">Perdilost</h1>
              <p style="margin:8px 0 0 0;color:#475569;font-size:14px;line-height:1.7;">${subject}</p>
            </div>

            <p style="margin:0 0 16px 0;font-size:14px;line-height:1.7;">Hola ${escapeHtml(propietario.owner_name || '')},</p>

            <p style="margin:0 0 20px 0;font-size:14px;line-height:1.7;">
              Te informamos de que alguien ha encontrado una pertenencia asociada a tu código de Perdilost: <strong>${codeNormalizado}</strong>.
            </p>

            <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:14px;padding:18px 20px;margin:24px 0;">
              <div style="font-weight:bold;color:#1e40af;margin-bottom:10px;font-size:14px;line-height:1.7;">Mensaje recibido</div>
              <div style="color:#1f2937;font-size:14px;line-height:1.7;white-space:pre-line;">${escapeHtml(messageNormalizado)}</div>
            </div>

            <div style="margin:24px 0;">
              <div style="font-weight:bold;color:#1f2937;margin-bottom:10px;font-size:14px;line-height:1.7;">Datos de contacto (si los ha facilitado)</div>
              <div style="color:#475569;font-size:14px;line-height:1.7;">
                Nombre: ${escapeHtml(finderNameNormalizado || 'No facilitado')}<br>
                Teléfono: ${escapeHtml(finderPhoneNormalizado || 'No facilitado')}<br>
                Email: ${escapeHtml(finderContactNormalizado || 'No facilitado')}
              </div>
            </div>

            <p style="margin:24px 0 0 0;font-size:14px;line-height:1.7;color:#475569;">
              Te recomendamos ponerte en contacto lo antes posible para poder recuperarla.
            </p>

            <div style="margin-top:28px;padding-top:20px;border-top:1px solid #e5e7eb;color:#475569;font-size:14px;line-height:1.7;">
              Para cualquier duda o si quieres más información sobre Perdilost, puedes escribir a
              <a href="mailto:infoperdilost@gmail.com" style="color:#1e40af;text-decoration:none;font-size:14px;line-height:1.7;">infoperdilost@gmail.com</a>.
            </div>

            <div style="margin-top:14px;font-size:11px;line-height:1.5;color:#94a3b8;">
              Si quieres dejar de usar Perdilost, solicitar la supresión de tus datos, modificar la información asociada a tu código o dejar de recibir comunicaciones no imprescindibles, escríbenos a
              <a href="mailto:infoperdilost@gmail.com" style="color:#64748b;text-decoration:none;font-size:11px;line-height:1.5;">infoperdilost@gmail.com</a>
              indicando tu código Perdilost y el email con el que lo registraste.
            </div>
          </div>
        </div>
      `;

  return { subject, text, html };
}

export function renderFoundEmailFromRows({ report, item, reviewUrl }) {
  const content = renderFoundEmail({
    idiomaPropietario: item.preferred_language === 'en' ? 'en' : 'es',
    propietario: item, codeNormalizado: report.code, messageNormalizado: report.message,
    finderNameNormalizado: report.finder_name, finderPhoneNormalizado: report.finder_phone,
    finderContactNormalizado: report.finder_contact
  });
  if (!reviewUrl) return content;
  const language = item.preferred_language === 'en' ? 'en' : 'es';
  const label = language === 'en' ? 'Review whether this is a new loss:'
    : 'Confirma si se trata de una nueva pérdida:';
  return { ...content, text: content.text + '\n\n' + label + '\n' + reviewUrl,
    html: content.html + '<p>' + escapeHtml(label) + ' <a href="' +
      escapeHtml(reviewUrl) + '">' + escapeHtml(reviewUrl) + '</a></p>' };
}
