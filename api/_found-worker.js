// Found-event worker core. Caller supplies the database request and sender.
import { renderFoundEmailFromRows } from './_found-email-template.js';
async function read(response) {
  if (!response?.ok) throw new Error('Local data request failed');
  return response.json();
}

export async function processFoundEmailLocal({ request, render = renderFoundEmailFromRows,
  makeReviewLink, send }) {
  if (![request, render, send].every(fn => typeof fn === 'function')) {
    throw new TypeError('Request, renderer and sender required');
  }
  const claims = await read(await request('/rpc/claim_perdilost_email', {
    method: 'POST', body: { p_kind: 'found' }
  }));
  if (!Array.isArray(claims) || claims.length > 1) throw new Error('Invalid claim response');
  if (!claims.length) return { status: 'idle' };
  const event = claims[0];
  const base = { p_id: event.id, p_lease_token: event.lease_token };
  const update = async (name, body) => read(await request(`/rpc/${name}`, {
    method: 'POST', body
  }));
  let outcome;
  try {
    if (event.kind !== 'found' || !/^[0-9a-f-]{36}$/i.test(event.found_report_id) ||
        event.event_key !== `found:${event.found_report_id}`) {
      outcome = { kind: 'permanent' };
    } else {
      const reports = await read(await request(
        `/found_reports?id=eq.${encodeURIComponent(event.found_report_id)}&select=id,code,finder_name,finder_phone,finder_contact,message,email_sent,review_state,review_closed_cycle_id,loss_cycle_id,created_at`
      ));
      const report = Array.isArray(reports) && reports.length === 1 ? reports[0] : null;
      if (!report || report.code !== event.code || report.email_sent) {
        outcome = { kind: 'permanent' };
      } else {
        const items = await read(await request(
          `/items?code=eq.${encodeURIComponent(event.code)}&select=code,owner_name,contact_info,preferred_language`
        ));
        const item = Array.isArray(items) && items.length === 1 ? items[0] : null;
        if (!item?.contact_info || item.code !== event.code) {
          outcome = { kind: 'permanent' };
        } else {
          const reviewUrl = ['pending','pending_legacy'].includes(report.review_state)
            ? await makeReviewLink?.({ report, item }) : undefined;
          if (['pending','pending_legacy'].includes(report.review_state) && !reviewUrl) {
            outcome = { kind: 'temporary' };
          } else if (reviewUrl && (typeof reviewUrl !== 'string' ||
              !reviewUrl.startsWith('https://'))) {
            outcome = { kind: 'permanent' };
          } else {
            const content = render({ report, item, reviewUrl });
            if (!content?.subject || !content?.text || !content?.html) {
              outcome = { kind: 'permanent' };
            } else {
              const sent = await send({ from: 'Perdilost <avisos@perdilost.com>',
                to: [item.contact_info], ...content,
                idempotencyKey: event.event_key });
              outcome = sent?.id ? { kind: 'sent', id: sent.id } : { kind: 'ambiguous' };
            }
          }
        }
      }
    }
  } catch (error) {
    outcome = { kind: ['temporary','permanent','ambiguous'].includes(error?.kind)
      ? error.kind : 'ambiguous' };
  }
  const result = outcome.kind === 'sent'
    ? await update('complete_perdilost_email', { ...base, p_provider_message_id: outcome.id })
    : await update('fail_perdilost_email', { ...base, p_kind: outcome.kind });
  return { status: result === true ? outcome.kind : 'stale' };
}
