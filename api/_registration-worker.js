// Worker core; transport and database access are injected by the caller.
import { buildRegistrationEmail } from './_registration-email.js';

async function json(response) {
  if (!response.ok) throw new Error(`Local PostgREST HTTP ${response.status}`);
  return response.json();
}

export async function processRegistrationEmail({ request, send }) {
  if (typeof request !== 'function' || typeof send !== 'function') {
    throw new TypeError('A PostgREST request and sender are required');
  }
  const claims = await json(await request('/rpc/claim_perdilost_email', {
    method: 'POST', body: { p_kind: 'registration' }
  }));
  if (!Array.isArray(claims) || claims.length > 1) throw new Error('Invalid claim response');
  if (!claims.length) return { status: 'idle' };
  const event = claims[0];
  const update = async (functionName, body) => json(await request(`/rpc/${functionName}`, {
    method: 'POST', body
  }));
  const base = { p_id: event.id, p_lease_token: event.lease_token };
  let outcome;
  try {
    if (event.kind !== 'registration' || !/^registration:[1-9][0-9]{13}$/.test(event.event_key) ||
        event.event_key !== `registration:${event.code}`) {
      outcome = { kind: 'permanent' };
    } else {
      const items = await json(await request(
        `/items?code=eq.${encodeURIComponent(event.code)}&select=code,owner_name,owner_phone,contact_info,description,preferred_language`
      ));
      const item = Array.isArray(items) && items.length === 1 ? items[0] : null;
      if (!item?.contact_info) {
        outcome = { kind: 'permanent' };
      } else {
        const { subject, text, html } = buildRegistrationEmail({
          idioma: item.preferred_language === 'en' ? 'en' : 'es',
          codeNormalizado: item.code,
          ownerNameNormalizado: item.owner_name,
          ownerPhoneNormalizado: item.owner_phone,
          contactInfoNormalizado: item.contact_info,
          descriptionNormalizada: item.description
        });
        const sent = await send({
          from: 'Perdilost <avisos@perdilost.com>', to: [item.contact_info],
          subject, text, html, idempotencyKey: event.event_key
        });
        outcome = sent?.id ? { kind: 'sent', id: sent.id } : { kind: 'ambiguous' };
      }
    }
  } catch (error) {
    outcome = { kind: ['temporary', 'permanent', 'ambiguous'].includes(error?.kind)
      ? error.kind : 'ambiguous' };
  }
  if (outcome.kind === 'sent') {
    const updated = await update('complete_perdilost_email', {
      ...base, p_provider_message_id: outcome.id
    });
    return { status: updated === true ? 'sent' : 'stale' };
  }
  const updated = await update('fail_perdilost_email', { ...base, p_kind: outcome.kind });
  return { status: updated === true ? outcome.kind : 'stale' };
}
