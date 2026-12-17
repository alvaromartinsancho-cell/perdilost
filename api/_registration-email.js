import { escapeHtml } from './_html.js';

export function buildRegistrationEmail({ idioma, codeNormalizado, ownerNameNormalizado, ownerPhoneNormalizado, contactInfoNormalizado, descriptionNormalizada }) {
    const subject = idioma === 'en'
      ? 'You have successfully registered your Perdilost code'
      : 'Has registrado correctamente tu código Perdilost';

    const text = idioma === 'en'
      ? `Hello ${ownerNameNormalizado},

Welcome to Perdilost and thank you for trusting our service.

Your Perdilost code registration has been completed successfully.

Registered code:
${codeNormalizado}

Contact details:
Name: ${ownerNameNormalizado}
Phone: ${ownerPhoneNormalizado || 'Not provided'}
Email: ${contactInfoNormalizado}

Message or description provided:
${descriptionNormalizada || 'Not provided'}

How your code works:
If someone finds your item and uses this code on our website to notify us, they will not have access to your personal data. We will send you their message to this same email address so you can contact them and recover your item.

If you want to stop using Perdilost, request the deletion of your data, modify the information linked to your code or stop receiving non-essential communications, please write to infoperdilost@gmail.com including your Perdilost code and the email used to register it.

Thank you for using Perdilost.`
      : `Hola ${ownerNameNormalizado},

Bienvenido a Perdilost y gracias por confiar en nuestro servicio.

El registro de tu código en Perdilost se ha completado correctamente.

Código registrado:
${codeNormalizado}

Datos de contacto:
Nombre: ${ownerNameNormalizado}
Teléfono: ${ownerPhoneNormalizado || 'No informado'}
Email: ${contactInfoNormalizado}

Mensaje o descripción indicada:
${descriptionNormalizada || 'No informada'}

Funcionamiento de tu código:
Si en algún momento alguien encuentra tu objeto y utiliza este código en nuestra web para comunicarlo, esa persona no tendrá acceso a tus datos personales. Nosotros te enviaremos a este mismo correo el mensaje que nos haya dejado para que puedas ponerte en contacto y recuperarlo.

Si quieres dejar de usar Perdilost, solicitar la supresión de tus datos, modificar la información asociada a tu código o dejar de recibir comunicaciones no imprescindibles, escríbenos a infoperdilost@gmail.com indicando tu código Perdilost y el email con el que lo registraste.

Gracias por utilizar Perdilost.`;

    const html = idioma === 'en'
      ? `
        <div style="background:#f4f7fb;padding:30px 15px;font-family:Arial,sans-serif;color:#1f2937;font-size:14px;line-height:1.7;">
          <div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px;border:1px solid #e5e7eb;box-shadow:0 8px 24px rgba(0,0,0,0.06);font-size:14px;line-height:1.7;">
            <div style="margin-bottom:24px;">
              <h1 style="margin:0;font-size:26px;line-height:1.25;color:#1e3a8a;">Perdilost</h1>
              <p style="margin:8px 0 0 0;color:#475569;font-size:14px;line-height:1.7;">${subject}</p>
            </div>

            <p style="margin:0 0 16px 0;font-size:14px;line-height:1.7;">Hello ${escapeHtml(ownerNameNormalizado)},</p>

            <p style="margin:0 0 20px 0;font-size:14px;line-height:1.7;">
              Welcome to Perdilost and thank you for trusting our service.
            </p>

            <p style="margin:0 0 20px 0;font-size:14px;line-height:1.7;">
              Your Perdilost code registration has been completed successfully.
            </p>

            <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:14px;padding:18px 20px;margin:24px 0;">
              <div style="font-weight:bold;color:#1e40af;margin-bottom:10px;font-size:14px;line-height:1.7;">Registered code</div>
              <div style="color:#1f2937;font-size:14px;line-height:1.7;">${codeNormalizado}</div>
            </div>

            <div style="margin:24px 0;">
              <div style="font-weight:bold;color:#1f2937;margin-bottom:10px;font-size:14px;line-height:1.7;">Contact details</div>
              <div style="color:#475569;font-size:14px;line-height:1.7;">
                Name: ${escapeHtml(ownerNameNormalizado)}<br>
                Phone: ${escapeHtml(ownerPhoneNormalizado || 'Not provided')}<br>
                Email: ${escapeHtml(contactInfoNormalizado)}
              </div>
            </div>

            <div style="background:#f8fafc;border:1px solid #e5e7eb;border-radius:14px;padding:18px 20px;margin:24px 0;">
              <div style="font-weight:bold;color:#1f2937;margin-bottom:10px;font-size:14px;line-height:1.7;">Message or description provided</div>
              <div style="color:#475569;font-size:14px;line-height:1.7;white-space:pre-line;">${escapeHtml(descriptionNormalizada || 'Not provided')}</div>
            </div>

            <p style="margin:24px 0 0 0;font-size:14px;line-height:1.7;color:#475569;">
              If someone finds your item and uses this code on our website to notify us, they will not have access to your personal data. We will send you their message to this same email address so you can contact them and recover your item.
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

            <p style="margin:0 0 16px 0;font-size:14px;line-height:1.7;">Hola ${escapeHtml(ownerNameNormalizado)},</p>

            <p style="margin:0 0 20px 0;font-size:14px;line-height:1.7;">
              Bienvenido a Perdilost y gracias por confiar en nuestro servicio.
            </p>

            <p style="margin:0 0 20px 0;font-size:14px;line-height:1.7;">
              El registro de tu código en Perdilost se ha completado correctamente.
            </p>

            <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:14px;padding:18px 20px;margin:24px 0;">
              <div style="font-weight:bold;color:#1e40af;margin-bottom:10px;font-size:14px;line-height:1.7;">Código registrado</div>
              <div style="color:#1f2937;font-size:14px;line-height:1.7;">${codeNormalizado}</div>
            </div>

            <div style="margin:24px 0;">
              <div style="font-weight:bold;color:#1f2937;margin-bottom:10px;font-size:14px;line-height:1.7;">Datos de contacto</div>
              <div style="color:#475569;font-size:14px;line-height:1.7;">
                Nombre: ${escapeHtml(ownerNameNormalizado)}<br>
                Teléfono: ${escapeHtml(ownerPhoneNormalizado || 'No informado')}<br>
                Email: ${escapeHtml(contactInfoNormalizado)}
              </div>
            </div>

            <div style="background:#f8fafc;border:1px solid #e5e7eb;border-radius:14px;padding:18px 20px;margin:24px 0;">
              <div style="font-weight:bold;color:#1f2937;margin-bottom:10px;font-size:14px;line-height:1.7;">Mensaje o descripción indicada</div>
              <div style="color:#475569;font-size:14px;line-height:1.7;white-space:pre-line;">${escapeHtml(descriptionNormalizada || 'No informada')}</div>
            </div>

            <p style="margin:24px 0 0 0;font-size:14px;line-height:1.7;color:#475569;">
              Si en algún momento alguien encuentra tu objeto y utiliza este código en nuestra web para comunicarlo, esa persona no tendrá acceso a tus datos personales. Nosotros te enviaremos a este mismo correo el mensaje que nos haya dejado para que puedas ponerte en contacto y recuperarlo.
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
