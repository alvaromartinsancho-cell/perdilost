// Cycle-bound reminder worker. The caller supplies database and sender I/O.
import { renderReminderEmailFromRows } from './_reminder-email-template.js';

async function read(response) {
  if (!response?.ok) throw new Error('Local data request failed');
  return response.json();
}
const one = value => Array.isArray(value) && value.length === 1 ? value[0] : null;

export async function processReminderEmailLocal({ request, makeRecoveryLink,
  render = renderReminderEmailFromRows, send }) {
  if (![request, render, send].every(fn => typeof fn === 'function')) {
    throw new TypeError('Request, renderer and sender required');
  }
  const claimed = await read(await request('/rpc/claim_perdilost_email', {
    method: 'POST', body: { p_kind: 'reminder' }
  }));
  if (!Array.isArray(claimed) || claimed.length > 1) throw new Error('Invalid claim response');
  if (!claimed.length) return { status: 'idle' };
  const event = claimed[0];
  const base = { p_id: event.id, p_lease_token: event.lease_token };
  let outcome;
  try {
    const outbox = one(await read(await request(
      `/email_outbox?id=eq.${encodeURIComponent(event.id)}&select=id,kind,code,found_report_id,loss_cycle_id,created_at`
    )));
    const reportId = event.found_report_id;
    if (event.kind !== 'reminder' || !outbox || outbox.kind !== 'reminder' ||
        outbox.code !== event.code || outbox.found_report_id !== reportId ||
        !outbox.loss_cycle_id ||
        event.event_key !== `reminder:${outbox.loss_cycle_id}:${reportId}`) {
      outcome = { kind: 'permanent' };
    } else {
      const report = one(await read(await request(
        `/found_reports?id=eq.${encodeURIComponent(reportId)}&select=id,code,loss_cycle_id`
      )));
      const code = one(await read(await request(
        `/codes?code=eq.${encodeURIComponent(event.code)}&select=code,status`
      )));
      const item = one(await read(await request(
        `/items?code=eq.${encodeURIComponent(event.code)}&select=code,owner_name,contact_info,description,preferred_language,is_recovered`
      )));
      const cycle = one(await read(await request(
        `/loss_cycles?code=eq.${encodeURIComponent(event.code)}&select=id,code,state,version&order=cycle_number.desc&limit=1`
      )));
      if (!report || report.code !== event.code ||
          report.loss_cycle_id !== outbox.loss_cycle_id ||
          code?.status !== 'registered' || !item?.contact_info ||
          item.code !== event.code || item.is_recovered !== false ||
          cycle?.id !== outbox.loss_cycle_id || cycle.state !== 'open') {
        outcome = { kind: 'permanent' };
      } else {
        const recoveryUrl = await makeRecoveryLink?.({ event, report, item, cycle, outbox });
        if (!recoveryUrl) outcome = { kind: 'temporary' };
        else if (typeof recoveryUrl !== 'string' || !recoveryUrl.startsWith('https://')) {
          outcome = { kind: 'permanent' };
        } else {
          const content = render({ report, item, cycle, recoveryUrl });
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
  } catch (error) {
    outcome = { kind: ['temporary','permanent','ambiguous'].includes(error?.kind)
      ? error.kind : 'ambiguous' };
  }
  const endpoint = outcome.kind === 'sent' ? 'complete_perdilost_email' : 'fail_perdilost_email';
  const body = outcome.kind === 'sent'
    ? { ...base, p_provider_message_id: outcome.id }
    : { ...base, p_kind: outcome.kind };
  const result = await read(await request(`/rpc/${endpoint}`, { method: 'POST', body }));
  return { status: result === true ? outcome.kind : 'stale' };
}
