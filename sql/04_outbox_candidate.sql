-- CANDIDATE ONLY for a NEW independent project. Not active in the API.
-- Event creation must join the corresponding business transaction.
begin;
create table public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  kind text not null check (kind in ('registration','found','reminder')),
  code text not null,
  found_report_id uuid references public.found_reports(id) on delete restrict,
  status text not null default 'pending'
    check (status in ('pending','leased','sent','failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  first_attempt_at timestamptz,
  lease_until timestamptz,
  lease_token uuid,
  provider_message_id text,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint email_outbox_event_shape check (
    (kind = 'found' and found_report_id is not null) or
    (kind <> 'found' and found_report_id is null)
  )
);
create index email_outbox_due_idx on public.email_outbox(next_attempt_at,id)
  where status in ('pending','failed');
create index email_outbox_lease_idx on public.email_outbox(lease_until,id)
  where status = 'leased';
alter table public.email_outbox enable row level security;
revoke all on public.email_outbox from public, anon, authenticated;
grant select, insert, update on public.email_outbox to service_role;
commit;

-- Required worker design before activation:
-- * Claim due rows with FOR UPDATE SKIP LOCKED and a short lease.
-- * Use event_key as Resend Idempotency-Key; Resend retains it for 24 hours.
-- * After an ambiguous timeout older than 24h, quarantine/reconcile manually
--   instead of promising exactly-once delivery.
-- * Store no email address or message body here: re-read authorized source row.
-- * Purge sent metadata after a defined retention period, not during recovery.
