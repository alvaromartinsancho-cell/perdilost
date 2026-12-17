-- E13 independent Perdilost Production only. Additive migration.
-- Run only after verified encrypted backup.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
do $preflight$ begin
  if to_regclass('public.loss_cycles') is not null or
     to_regclass('public.public_request_buckets') is not null then
    raise exception 'E13 schema already present; abort';
  end if;
  if to_regclass('public.codes') is null or
     to_regclass('public.items') is null or
     to_regclass('public.found_reports') is null or
     to_regclass('public.email_outbox') is null then
    raise exception 'Perdilost base schema incomplete';
  end if;
end $preflight$;
-- E13 found-report outbox definitions for the independent Perdilost database.
-- The required base schema and outbox tables must already exist.
-- This SQL does not call a mail provider.
alter table public.found_reports add column request_key uuid;
alter table public.found_reports add column finder_privacy_accepted_at timestamptz;
alter table public.found_reports add column finder_privacy_version text;
create unique index found_reports_request_key_unique
  on public.found_reports(request_key) where request_key is not null;

create function public.record_perdilost_found_outbox(
  p_request_key uuid,p_code text,p_message text,p_finder_name text,
  p_finder_phone text,p_finder_contact text
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_status text; v_existing public.found_reports%rowtype;
        v_id uuid; v_now timestamptz := transaction_timestamp();
begin
  if p_request_key is null or p_code is null or p_code !~ '^[1-9][0-9]{13}$' or
     p_message is null or length(btrim(p_message)) = 0 or length(p_message) > 5000 or
     length(coalesce(p_finder_name,'')) > 200 or
     length(coalesce(p_finder_phone,'')) > 100 or
     length(coalesce(p_finder_contact,'')) > 320 then
    raise exception 'Invalid found report';
  end if;
  select * into v_existing from public.found_reports where request_key=p_request_key;
  if found then
    if v_existing.code <> p_code or
       v_existing.message is distinct from btrim(p_message) or
       v_existing.finder_name is distinct from nullif(btrim(p_finder_name),'') or
       v_existing.finder_phone is distinct from nullif(btrim(p_finder_phone),'') or
       v_existing.finder_contact is distinct from nullif(btrim(p_finder_contact),'') then
      raise exception 'Request key conflict';
    end if;
    return v_existing.id;
  end if;
  select c.status into v_status from public.codes c where c.code=p_code for update;
  if v_status is distinct from 'registered' then return null; end if;
  -- The code row serializes retries for one label; recheck after waiting.
  select * into v_existing from public.found_reports where request_key=p_request_key;
  if found then
    if v_existing.code <> p_code or
       v_existing.message is distinct from btrim(p_message) or
       v_existing.finder_name is distinct from nullif(btrim(p_finder_name),'') or
       v_existing.finder_phone is distinct from nullif(btrim(p_finder_phone),'') or
       v_existing.finder_contact is distinct from nullif(btrim(p_finder_contact),'') then
      raise exception 'Request key conflict';
    end if;
    return v_existing.id;
  end if;
  if not exists(select 1 from public.items i where i.code=p_code) then return null; end if;
  insert into public.found_reports
    (request_key,code,message,finder_name,finder_phone,finder_contact,email_sent,created_at,
     finder_privacy_accepted_at,finder_privacy_version)
  values(p_request_key,p_code,btrim(p_message),nullif(btrim(p_finder_name),''),
    nullif(btrim(p_finder_phone),''),nullif(btrim(p_finder_contact),''),false,v_now,v_now,'v1')
  returning id into v_id;
  update public.items set last_found_at=v_now where code=p_code;
  insert into public.email_outbox(event_key,kind,code,found_report_id,created_at,updated_at)
  values('found:' || v_id,'found',p_code,v_id,v_now,v_now);
  return v_id;
end;
$$;
revoke all on function public.record_perdilost_found_outbox(
  uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.record_perdilost_found_outbox(
  uuid,text,text,text,text,text) to service_role;

-- Preserve the existing email_sent projection only after provider acceptance.
create or replace function public.complete_perdilost_email(
  p_id uuid,p_lease_token uuid,p_provider_message_id text,p_at timestamptz default now()
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_kind text; v_report_id uuid;
begin
  update public.email_outbox
     set status='sent', sent_at=p_at, updated_at=p_at,
         provider_message_id=p_provider_message_id,
         lease_until=null, lease_token=null, last_error_code=null
   where id=p_id and status='leased' and lease_token=p_lease_token
  returning kind,found_report_id into v_kind,v_report_id;
  if not found then return false; end if;
  if v_kind='found' then
    update public.found_reports set email_sent=true where id=v_report_id;
    if not found then raise exception 'Found report missing'; end if;
  end if;
  return true;
end;
$$;

-- A future API must obtain a stable request UUID before its first attempt.
-- The returned UUID means persisted and queued, never delivered.
-- E13 option C cycle definitions. The required base and outbox schema must exist.
-- Historical notice dates and cycle membership are not inferred.

create table public.loss_cycles (
  id uuid primary key default gen_random_uuid(),
  code text not null references public.items(code) on update cascade on delete restrict,
  cycle_number integer not null check (cycle_number > 0),
  state text not null check (state in ('open', 'closed', 'legacy_unknown')),
  source text not null check (source in ('legacy', 'new')),
  previous_cycle_id uuid references public.loss_cycles(id) on delete restrict,
  version bigint not null default 0 check (version >= 0),
  opened_at timestamptz,
  closed_at timestamptz,
  recovery_comments text,
  recorded_at timestamptz not null default now(),
  constraint loss_cycles_code_number_unique unique (code, cycle_number),
  constraint loss_cycles_id_code_unique unique (id, code),
  constraint loss_cycles_closed_shape check (
    (state = 'closed' and closed_at is not null) or
    (state <> 'closed' and closed_at is null)
  )
);
create unique index loss_cycles_one_open_per_code
  on public.loss_cycles(code) where state = 'open';
create unique index loss_cycles_one_successor
  on public.loss_cycles(previous_cycle_id) where previous_cycle_id is not null;

-- Historic reports remain unassigned: one legacy item may cover several
-- episodes, so assigning all its reports to one cycle would invent history.
alter table public.found_reports add column loss_cycle_id uuid;
alter table public.found_reports add column review_closed_cycle_id uuid;
alter table public.found_reports add column review_state text
  check (review_state in ('associated','pending','pending_legacy','old_episode','new_loss'));
alter table public.found_reports add column review_version bigint not null default 0
  check (review_version >= 0);
alter table public.found_reports add constraint found_reports_loss_cycle_code_fkey
  foreign key (loss_cycle_id, code) references public.loss_cycles(id, code)
  on update cascade on delete restrict;
create index found_reports_loss_cycle_idx on public.found_reports(loss_cycle_id)
  where loss_cycle_id is not null;
alter table public.found_reports add constraint found_reports_review_cycle_code_fkey
  foreign key (review_closed_cycle_id, code) references public.loss_cycles(id, code)
  on update cascade on delete restrict;

-- Future found/reminder events can be tied to a cycle; existing registration
-- events and old outbox rows remain valid with NULL.
alter table public.email_outbox add column loss_cycle_id uuid;
alter table public.email_outbox add constraint email_outbox_loss_cycle_code_fkey
  foreign key (loss_cycle_id, code) references public.loss_cycles(id, code)
  on update cascade on delete restrict;
alter table public.email_outbox drop constraint email_outbox_event_shape;
alter table public.email_outbox add constraint email_outbox_event_shape check (
  (kind='registration' and found_report_id is null) or
  (kind='found' and found_report_id is not null) or
  (kind='reminder')
);

alter table public.loss_cycles enable row level security;
revoke all on public.loss_cycles from public, anon, authenticated;
grant select, insert, update on public.loss_cycles to service_role;

-- This one-row-per-item projection preserves the observable current state.
-- NULL opened_at means the old loss began at an unknown time; recorded_at is
-- the migration time, never presented as a historic loss date.
insert into public.loss_cycles
  (code, cycle_number, state, source, opened_at, closed_at, recovery_comments)
select i.code, 1,
  case when i.is_recovered = true then 'closed'
       when i.is_recovered = false then 'open'
       else 'legacy_unknown' end,
  'legacy', null, i.recovered_at, i.recovery_comments
from public.items i;

-- Hashes only: the signed token and its secret never enter the database.
create table public.owner_review_tokens (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  report_id uuid not null references public.found_reports(id) on delete restrict,
  code text not null,
  closed_cycle_id uuid not null,
  report_version bigint not null check (report_version >= 0),
  expires_at timestamptz not null,
  used_at timestamptz,
  decision text check (decision in ('new_loss','old_episode')),
  result_cycle_id uuid references public.loss_cycles(id) on delete restrict,
  constraint owner_review_closed_cycle_code_fkey foreign key (closed_cycle_id,code)
    references public.loss_cycles(id,code) on delete restrict,
  constraint owner_review_used_shape check ((used_at is null and decision is null and result_cycle_id is null)
    or (used_at is not null and decision is not null and result_cycle_id is not null))
);
create index owner_review_report_idx on public.owner_review_tokens(report_id);
alter table public.owner_review_tokens enable row level security;
revoke all on public.owner_review_tokens from public,anon,authenticated;
grant select,insert,update on public.owner_review_tokens to service_role;

-- The code lock serializes new notices and owner decisions for one label.
create function public.record_perdilost_found_cycle_outbox(
  p_request_key uuid,p_code text,p_message text,p_finder_name text,
  p_finder_phone text,p_finder_contact text
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_status text; v_id uuid; v_report public.found_reports%rowtype;
        v_cycle public.loss_cycles%rowtype; v_now timestamptz := transaction_timestamp();
begin
  select status into v_status from public.codes where code=p_code for update;
  if v_status is distinct from 'registered' then return null; end if;
  v_id := public.record_perdilost_found_outbox(p_request_key,p_code,p_message,
    p_finder_name,p_finder_phone,p_finder_contact);
  if v_id is null then return null; end if;
  select * into v_report from public.found_reports where id=v_id for update;
  if v_report.review_state is not null then return v_id; end if;
  select * into v_cycle from public.loss_cycles where code=p_code
    order by cycle_number desc limit 1 for update;
  if not found then
    insert into public.loss_cycles(code,cycle_number,state,source,opened_at)
      values(p_code,1,'open','new',v_now) returning * into v_cycle;
  end if;
  if v_cycle.state='open' then
    update public.found_reports set loss_cycle_id=v_cycle.id,review_state='associated'
      where id=v_id;
    update public.email_outbox set loss_cycle_id=v_cycle.id where event_key='found:' || v_id;
    update public.items set is_recovered=false where code=p_code and is_recovered is null;
  elsif v_cycle.state='closed' then
    update public.found_reports set review_closed_cycle_id=v_cycle.id,review_state='pending'
      where id=v_id;
  else
    update public.found_reports set review_closed_cycle_id=v_cycle.id,
      review_state='pending_legacy' where id=v_id;
  end if;
  return v_id;
end;
$$;

create function public.issue_perdilost_owner_review(
  p_token_hash text,p_report_id uuid,p_expires_at timestamptz,p_at timestamptz default now()
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_report public.found_reports%rowtype; v_status text;
begin
  if p_token_hash !~ '^[0-9a-f]{64}$' or p_expires_at <= p_at or
     p_expires_at > p_at + interval '7 days' then return false; end if;
  select * into v_report from public.found_reports where id=p_report_id for update;
  if v_report.review_state not in ('pending','pending_legacy') or
     v_report.review_closed_cycle_id is null then return false; end if;
  select status into v_status from public.codes where code=v_report.code;
  if v_status is distinct from 'registered' then return false; end if;
  insert into public.owner_review_tokens(token_hash,report_id,code,closed_cycle_id,
    report_version,expires_at) values(p_token_hash,p_report_id,v_report.code,
    v_report.review_closed_cycle_id,v_report.review_version,p_expires_at)
    on conflict(token_hash) do nothing;
  return exists(select 1 from public.owner_review_tokens t
    where t.token_hash=p_token_hash and t.report_id=p_report_id and
      t.report_version=v_report.review_version and
      t.closed_cycle_id=v_report.review_closed_cycle_id and
      t.expires_at=p_expires_at and t.used_at is null);
end;
$$;

create function public.decide_perdilost_owner_review(
  p_token_hash text,p_decision text,p_at timestamptz default now()
) returns text language plpgsql security invoker set search_path = '' as $$
declare v_code text; v_status text; v_token public.owner_review_tokens%rowtype;
        v_report public.found_reports%rowtype; v_closed public.loss_cycles%rowtype;
        v_latest public.loss_cycles%rowtype; v_target uuid;
begin
  if p_decision not in ('new_loss','old_episode') then return 'invalid_decision'; end if;
  select code into v_code from public.owner_review_tokens where token_hash=p_token_hash;
  if not found then return 'invalid_token'; end if;
  select status into v_status from public.codes where code=v_code for update;
  select * into v_token from public.owner_review_tokens where token_hash=p_token_hash for update;
  if v_status is distinct from 'registered' or v_token.expires_at <= p_at then return 'invalid_token'; end if;
  if v_token.used_at is not null then
    return case when v_token.decision=p_decision then 'already_decided' else 'stale_review' end;
  end if;
  select * into v_report from public.found_reports where id=v_token.report_id for update;
  if v_report.code<>v_code or v_report.review_state not in ('pending','pending_legacy') or
     v_report.review_closed_cycle_id is distinct from v_token.closed_cycle_id or
     v_report.review_version<>v_token.report_version then return 'stale_review'; end if;
  select * into v_closed from public.loss_cycles where id=v_token.closed_cycle_id for update;
  if (v_report.review_state='pending' and v_closed.state<>'closed') or
     (v_report.review_state='pending_legacy' and v_closed.state<>'legacy_unknown')
     then return 'stale_review'; end if;
  select * into v_latest from public.loss_cycles where code=v_code
    order by cycle_number desc limit 1 for update;
  if p_decision='old_episode' then
    v_target := v_closed.id;
    if v_closed.state='legacy_unknown' and v_latest.id=v_closed.id then
      -- The owner confirms that this is the current loss. No historic date is invented.
      update public.loss_cycles set state='open',version=version+1
        where id=v_closed.id;
      update public.items set is_recovered=false where code=v_code;
    end if;
  elsif v_latest.id=v_closed.id then
    insert into public.loss_cycles(code,cycle_number,state,source,previous_cycle_id,opened_at)
      values(v_code,v_closed.cycle_number+1,'open','new',v_closed.id,p_at)
      returning id into v_target;
    update public.items set is_recovered=false,recovered_at=null,recovery_comments=null
      where code=v_code;
  elsif v_latest.previous_cycle_id=v_closed.id and v_latest.state='open' then
    v_target := v_latest.id;
  else
    return 'stale_review';
  end if;
  update public.found_reports set loss_cycle_id=v_target,review_state=p_decision,
    review_version=review_version+1 where id=v_report.id;
  update public.email_outbox set loss_cycle_id=v_target
    where event_key='found:' || v_report.id;
  update public.owner_review_tokens set used_at=p_at,decision=p_decision,
    result_cycle_id=v_target where token_hash=p_token_hash;
  return case when p_decision='new_loss' then 'new_cycle_confirmed'
              else 'old_episode_confirmed' end;
end;
$$;

-- The API must verify the episode-specific recovery token before calling this RPC.
create function public.confirm_perdilost_loss_cycle(
  p_code text,p_cycle_id uuid,p_expected_version bigint,p_recovered boolean,
  p_comments text,p_at timestamptz default now()
) returns text language plpgsql security invoker set search_path = '' as $$
declare v_status text; v_cycle public.loss_cycles%rowtype;
begin
  if p_recovered is null or p_expected_version is null or length(coalesce(p_comments,''))>5000
    then return 'invalid_confirmation'; end if;
  select status into v_status from public.codes where code=p_code for update;
  if v_status is distinct from 'registered' then return 'inactive_code'; end if;
  select * into v_cycle from public.loss_cycles where code=p_code
    order by cycle_number desc limit 1 for update;
  if v_cycle.id is distinct from p_cycle_id then return 'stale_cycle'; end if;
  if v_cycle.version<>p_expected_version then return 'stale_version'; end if;
  if v_cycle.state='closed' then return 'cycle_closed'; end if;
  update public.loss_cycles set version=version+1,recovery_comments=p_comments,
    state=case when p_recovered then 'closed' else 'open' end,
    closed_at=case when p_recovered then p_at else null end where id=v_cycle.id;
  update public.items set is_recovered=p_recovered,
    recovered_at=case when p_recovered then p_at else null end,
    recovery_comments=p_comments where code=p_code;
  return 'confirmed';
end;
$$;

create function public.queue_perdilost_cycle_reminder(
  p_report_id uuid,p_at timestamptz default now()
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_report public.found_reports%rowtype; v_status text; v_recovered boolean;
        v_cycle public.loss_cycles%rowtype; v_id uuid; v_key text;
begin
  select * into v_report from public.found_reports where id=p_report_id;
  if not found or v_report.loss_cycle_id is null or
     v_report.created_at > p_at - interval '1 day' then return null; end if;
  select status into v_status from public.codes where code=v_report.code for update;
  select is_recovered into v_recovered from public.items where code=v_report.code;
  select * into v_cycle from public.loss_cycles where id=v_report.loss_cycle_id for update;
  if v_status is distinct from 'registered' or v_recovered is distinct from false or
     v_cycle.state is distinct from 'open' then return null; end if;
  v_key := 'reminder:' || v_cycle.id || ':' || v_report.id;
  insert into public.email_outbox(event_key,kind,code,found_report_id,loss_cycle_id)
    values(v_key,'reminder',v_report.code,v_report.id,v_cycle.id)
    on conflict(event_key) do nothing returning id into v_id;
  if v_id is null then select id into v_id from public.email_outbox where event_key=v_key; end if;
  return v_id;
end;
$$;

revoke all on function public.record_perdilost_found_cycle_outbox(uuid,text,text,text,text,text),
  public.issue_perdilost_owner_review(text,uuid,timestamptz,timestamptz),
  public.decide_perdilost_owner_review(text,text,timestamptz),
  public.confirm_perdilost_loss_cycle(text,uuid,bigint,boolean,text,timestamptz),
  public.queue_perdilost_cycle_reminder(uuid,timestamptz)
  from public,anon,authenticated;
grant execute on function public.record_perdilost_found_cycle_outbox(uuid,text,text,text,text,text),
  public.issue_perdilost_owner_review(text,uuid,timestamptz,timestamptz),
  public.decide_perdilost_owner_review(text,text,timestamptz),
  public.confirm_perdilost_loss_cycle(text,uuid,bigint,boolean,text,timestamptz),
  public.queue_perdilost_cycle_reminder(uuid,timestamptz) to service_role;

-- E13 optional quota functions; API use remains controlled by feature flags.
-- The backend must HMAC identifiers with a separate secret before calling them;
-- never store a raw code, token or IP in this table.
create table public.public_request_buckets (
  route text not null check (route in ('register','found','recovery')),
  bucket_type text not null check (bucket_type in ('ip','code','request')),
  key_hash bytea not null check (octet_length(key_hash) = 32),
  window_start timestamptz not null,
  hits integer not null check (hits > 0),
  expires_at timestamptz not null,
  primary key (route,bucket_type,key_hash,window_start)
);
create index public_request_buckets_expiry_idx
  on public.public_request_buckets(expires_at);
alter table public.public_request_buckets enable row level security;
revoke all on public.public_request_buckets from public,anon,authenticated;
grant select,insert,update,delete on public.public_request_buckets to service_role;

create table public.public_request_reservations (
  route text not null check (route in ('register','found','recovery')),
  bucket_type text not null check (bucket_type in ('ip','code','request')),
  key_hash bytea not null check (octet_length(key_hash)=32),
  request_hash bytea not null check (octet_length(request_hash)=32),
  window_start timestamptz not null,
  allowed boolean,
  remaining integer,
  expires_at timestamptz not null,
  primary key (route,bucket_type,key_hash,request_hash,window_start)
);
create index public_request_reservations_expiry_idx
  on public.public_request_reservations(expires_at);
alter table public.public_request_reservations enable row level security;
revoke all on public.public_request_reservations from public,anon,authenticated;
grant select,insert,update,delete on public.public_request_reservations to service_role;

create function public.reserve_perdilost_quota(
  p_route text,p_bucket_type text,p_key_hash bytea,
  p_at timestamptz,p_window_seconds integer,p_limit integer
) returns table(allowed boolean,remaining integer)
language plpgsql security invoker set search_path = '' as $$
declare v_start timestamptz; v_hits integer;
begin
  if p_route is null or p_route not in ('register','found','recovery') or
     p_bucket_type is null or p_bucket_type not in ('ip','code','request') or
     p_key_hash is null or octet_length(p_key_hash) <> 32 or
     p_at is null or p_window_seconds is null or
     p_window_seconds not between 60 and 3600 or
     p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Invalid quota parameters';
  end if;

  v_start := to_timestamp(floor(extract(epoch from p_at) / p_window_seconds) * p_window_seconds);
  insert into public.public_request_buckets
    (route,bucket_type,key_hash,window_start,hits,expires_at)
  values (p_route,p_bucket_type,p_key_hash,v_start,1,
          v_start + interval '1 day')
  on conflict (route,bucket_type,key_hash,window_start)
  do update set hits = public.public_request_buckets.hits + 1
    where public.public_request_buckets.hits < p_limit
  returning hits into v_hits;

  return query select v_hits is not null,
    greatest(0,p_limit - coalesce(v_hits,p_limit));
end;
$$;

revoke all on function public.reserve_perdilost_quota(
  text,text,bytea,timestamptz,integer,integer) from public,anon,authenticated;
grant execute on function public.reserve_perdilost_quota(
  text,text,bytea,timestamptz,integer,integer) to service_role;

-- Stable HMAC of request ID + normalized payload prevents a retry from
-- consuming quota twice. Unique insert serializes simultaneous repeats.
create function public.reserve_perdilost_quota_idempotent(
  p_route text,p_bucket_type text,p_key_hash bytea,p_request_hash bytea,
  p_at timestamptz,p_window_seconds integer,p_limit integer
) returns table(allowed boolean,remaining integer)
language plpgsql security invoker set search_path = '' as $$
declare v_start timestamptz; v_inserted boolean; v_allowed boolean; v_remaining integer;
begin
  if p_route is null or p_route not in ('register','found','recovery') or
     p_bucket_type is null or p_bucket_type not in ('ip','code','request') or
     p_key_hash is null or octet_length(p_key_hash)<>32 or
     p_request_hash is null or octet_length(p_request_hash)<>32 or
     p_at is null or p_window_seconds is null or
     p_window_seconds not between 60 and 3600 or
     p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Invalid quota parameters';
  end if;
  v_start := to_timestamp(floor(extract(epoch from p_at)/p_window_seconds)*p_window_seconds);
  insert into public.public_request_reservations(route,bucket_type,key_hash,
    request_hash,window_start,expires_at)
    values(p_route,p_bucket_type,p_key_hash,p_request_hash,v_start,v_start+interval '1 day')
    on conflict do nothing returning true into v_inserted;
  if v_inserted is distinct from true then
    select r.allowed,r.remaining into v_allowed,v_remaining
      from public.public_request_reservations r
      where r.route=p_route and r.bucket_type=p_bucket_type and r.key_hash=p_key_hash
        and r.request_hash=p_request_hash and r.window_start=v_start for update;
    if v_allowed is null then raise exception 'Incomplete quota reservation'; end if;
    return query select v_allowed,v_remaining;
    return;
  end if;
  select q.allowed,q.remaining into v_allowed,v_remaining
    from public.reserve_perdilost_quota(p_route,p_bucket_type,p_key_hash,
      p_at,p_window_seconds,p_limit) q;
  update public.public_request_reservations r set allowed=v_allowed,remaining=v_remaining
    where r.route=p_route and r.bucket_type=p_bucket_type and r.key_hash=p_key_hash
      and r.request_hash=p_request_hash and r.window_start=v_start;
  return query select v_allowed,v_remaining;
end;
$$;
revoke all on function public.reserve_perdilost_quota_idempotent(
  text,text,bytea,bytea,timestamptz,integer,integer) from public,anon,authenticated;
grant execute on function public.reserve_perdilost_quota_idempotent(
  text,text,bytea,bytea,timestamptz,integer,integer) to service_role;

create function public.purge_perdilost_quota(p_at timestamptz)
returns integer language plpgsql security invoker set search_path = '' as $$
declare v_count integer;
begin
  if p_at is null then raise exception 'Invalid purge time'; end if;
  delete from public.public_request_buckets where expires_at <= p_at;
  get diagnostics v_count = row_count;
  delete from public.public_request_reservations where expires_at <= p_at;
  return v_count;
end;
$$;
revoke all on function public.purge_perdilost_quota(timestamptz)
  from public,anon,authenticated;
grant execute on function public.purge_perdilost_quota(timestamptz)
  to service_role;

-- Future operation: call purge once per day in an isolated worker.
-- This migration does not add a remote cron or WAF rule.
-- Final E13 function definitions, matching the validated staging behavior.
alter table public.found_reports add column if not exists finder_privacy_accepted_at timestamptz;
alter table public.found_reports add column if not exists finder_privacy_version text;
create or replace function public.record_perdilost_found_outbox(
  p_request_key uuid,p_code text,p_message text,p_finder_name text,
  p_finder_phone text,p_finder_contact text
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_status text; v_existing public.found_reports%rowtype;
        v_id uuid; v_now timestamptz := transaction_timestamp();
begin
  if p_request_key is null or p_code is null or p_code !~ '^[1-9][0-9]{13}$' or
     p_message is null or length(btrim(p_message)) = 0 or length(p_message) > 5000 or
     length(coalesce(p_finder_name,'')) > 200 or
     length(coalesce(p_finder_phone,'')) > 100 or
     length(coalesce(p_finder_contact,'')) > 320 then
    raise exception 'Invalid found report';
  end if;
  select * into v_existing from public.found_reports where request_key=p_request_key;
  if found then
    if v_existing.code <> p_code or
       v_existing.message is distinct from btrim(p_message) or
       v_existing.finder_name is distinct from nullif(btrim(p_finder_name),'') or
       v_existing.finder_phone is distinct from nullif(btrim(p_finder_phone),'') or
       v_existing.finder_contact is distinct from nullif(btrim(p_finder_contact),'') then
      raise exception 'Request key conflict';
    end if;
    return v_existing.id;
  end if;
  select c.status into v_status from public.codes c where c.code=p_code for update;
  if v_status is distinct from 'registered' then return null; end if;
  -- The code row serializes retries for one label; recheck after waiting.
  select * into v_existing from public.found_reports where request_key=p_request_key;
  if found then
    if v_existing.code <> p_code or
       v_existing.message is distinct from btrim(p_message) or
       v_existing.finder_name is distinct from nullif(btrim(p_finder_name),'') or
       v_existing.finder_phone is distinct from nullif(btrim(p_finder_phone),'') or
       v_existing.finder_contact is distinct from nullif(btrim(p_finder_contact),'') then
      raise exception 'Request key conflict';
    end if;
    return v_existing.id;
  end if;
  if not exists(select 1 from public.items i where i.code=p_code) then return null; end if;
  insert into public.found_reports
    (request_key,code,message,finder_name,finder_phone,finder_contact,email_sent,created_at,
     finder_privacy_accepted_at,finder_privacy_version)
  values(p_request_key,p_code,btrim(p_message),nullif(btrim(p_finder_name),''),
    nullif(btrim(p_finder_phone),''),nullif(btrim(p_finder_contact),''),false,v_now,v_now,'v1')
  returning id into v_id;
  update public.items set last_found_at=v_now where code=p_code;
  insert into public.email_outbox(event_key,kind,code,found_report_id,created_at,updated_at)
  values('found:' || v_id,'found',p_code,v_id,v_now,v_now);
  return v_id;
end;
$$;
create or replace function public.record_perdilost_found_cycle_outbox(
  p_request_key uuid,p_code text,p_message text,p_finder_name text,
  p_finder_phone text,p_finder_contact text
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_status text; v_id uuid; v_report public.found_reports%rowtype;
        v_cycle public.loss_cycles%rowtype; v_now timestamptz := transaction_timestamp();
begin
  select status into v_status from public.codes where code=p_code for update;
  if v_status is distinct from 'registered' then return null; end if;
  v_id := public.record_perdilost_found_outbox(p_request_key,p_code,p_message,
    p_finder_name,p_finder_phone,p_finder_contact);
  if v_id is null then return null; end if;
  select * into v_report from public.found_reports where id=v_id for update;
  if v_report.review_state is not null then return v_id; end if;
  select * into v_cycle from public.loss_cycles where code=p_code
    order by cycle_number desc limit 1 for update;
  if not found then
    insert into public.loss_cycles(code,cycle_number,state,source,opened_at)
      values(p_code,1,'open','new',v_now) returning * into v_cycle;
  end if;
  if v_cycle.state='open' then
    update public.found_reports set loss_cycle_id=v_cycle.id,review_state='associated'
      where id=v_id;
    update public.email_outbox set loss_cycle_id=v_cycle.id where event_key='found:' || v_id;
    update public.items set is_recovered=false where code=p_code and is_recovered is null;
  elsif v_cycle.state='closed' then
    update public.found_reports set review_closed_cycle_id=v_cycle.id,review_state='pending'
      where id=v_id;
  else
    update public.found_reports set review_closed_cycle_id=v_cycle.id,
      review_state='pending_legacy' where id=v_id;
  end if;
  return v_id;
end;
$$;
create or replace function public.issue_perdilost_owner_review(
  p_token_hash text,p_report_id uuid,p_expires_at timestamptz,p_at timestamptz default now()
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_report public.found_reports%rowtype; v_status text;
begin
  if p_token_hash !~ '^[0-9a-f]{64}$' or p_expires_at <= p_at or
     p_expires_at > p_at + interval '7 days' then return false; end if;
  select * into v_report from public.found_reports where id=p_report_id for update;
  if v_report.review_state not in ('pending','pending_legacy') or
     v_report.review_closed_cycle_id is null then return false; end if;
  select status into v_status from public.codes where code=v_report.code;
  if v_status is distinct from 'registered' then return false; end if;
  insert into public.owner_review_tokens(token_hash,report_id,code,closed_cycle_id,
    report_version,expires_at) values(p_token_hash,p_report_id,v_report.code,
    v_report.review_closed_cycle_id,v_report.review_version,p_expires_at)
    on conflict(token_hash) do nothing;
  return exists(select 1 from public.owner_review_tokens t
    where t.token_hash=p_token_hash and t.report_id=p_report_id and
      t.report_version=v_report.review_version and
      t.closed_cycle_id=v_report.review_closed_cycle_id and
      t.expires_at=p_expires_at and t.used_at is null);
end;
$$;
create or replace function public.decide_perdilost_owner_review(
  p_token_hash text,p_decision text,p_at timestamptz default now()
) returns text language plpgsql security invoker set search_path = '' as $$
declare v_code text; v_status text; v_token public.owner_review_tokens%rowtype;
        v_report public.found_reports%rowtype; v_closed public.loss_cycles%rowtype;
        v_latest public.loss_cycles%rowtype; v_target uuid;
begin
  if p_decision not in ('new_loss','old_episode') then return 'invalid_decision'; end if;
  select code into v_code from public.owner_review_tokens where token_hash=p_token_hash;
  if not found then return 'invalid_token'; end if;
  select status into v_status from public.codes where code=v_code for update;
  select * into v_token from public.owner_review_tokens where token_hash=p_token_hash for update;
  if v_status is distinct from 'registered' or v_token.expires_at <= p_at then return 'invalid_token'; end if;
  if v_token.used_at is not null then
    return case when v_token.decision=p_decision then 'already_decided' else 'stale_review' end;
  end if;
  select * into v_report from public.found_reports where id=v_token.report_id for update;
  if v_report.code<>v_code or v_report.review_state not in ('pending','pending_legacy') or
     v_report.review_closed_cycle_id is distinct from v_token.closed_cycle_id or
     v_report.review_version<>v_token.report_version then return 'stale_review'; end if;
  select * into v_closed from public.loss_cycles where id=v_token.closed_cycle_id for update;
  if (v_report.review_state='pending' and v_closed.state<>'closed') or
     (v_report.review_state='pending_legacy' and v_closed.state<>'legacy_unknown')
     then return 'stale_review'; end if;
  select * into v_latest from public.loss_cycles where code=v_code
    order by cycle_number desc limit 1 for update;
  if p_decision='old_episode' then
    v_target := v_closed.id;
    if v_closed.state='legacy_unknown' and v_latest.id=v_closed.id then
      -- The owner confirms that this is the current loss. No historic date is invented.
      update public.loss_cycles set state='open',version=version+1
        where id=v_closed.id;
      update public.items set is_recovered=false where code=v_code;
    end if;
  elsif v_latest.id=v_closed.id then
    insert into public.loss_cycles(code,cycle_number,state,source,previous_cycle_id,opened_at)
      values(v_code,v_closed.cycle_number+1,'open','new',v_closed.id,p_at)
      returning id into v_target;
    update public.items set is_recovered=false,recovered_at=null,recovery_comments=null
      where code=v_code;
  elsif v_latest.previous_cycle_id=v_closed.id and v_latest.state='open' then
    v_target := v_latest.id;
  else
    return 'stale_review';
  end if;
  update public.found_reports set loss_cycle_id=v_target,review_state=p_decision,
    review_version=review_version+1 where id=v_report.id;
  update public.email_outbox set loss_cycle_id=v_target
    where event_key='found:' || v_report.id;
  update public.owner_review_tokens set used_at=p_at,decision=p_decision,
    result_cycle_id=v_target where token_hash=p_token_hash;
  return case when p_decision='new_loss' then 'new_cycle_confirmed'
              else 'old_episode_confirmed' end;
end;
$$;
create or replace function public.confirm_perdilost_loss_cycle(
  p_code text,p_cycle_id uuid,p_expected_version bigint,p_recovered boolean,
  p_comments text,p_at timestamptz default now()
) returns text language plpgsql security invoker set search_path = '' as $$
declare v_status text; v_cycle public.loss_cycles%rowtype;
begin
  if p_recovered is null or p_expected_version is null or length(coalesce(p_comments,''))>5000
    then return 'invalid_confirmation'; end if;
  select status into v_status from public.codes where code=p_code for update;
  if v_status is distinct from 'registered' then return 'inactive_code'; end if;
  select * into v_cycle from public.loss_cycles where code=p_code
    order by cycle_number desc limit 1 for update;
  if v_cycle.id is distinct from p_cycle_id then return 'stale_cycle'; end if;
  if v_cycle.version<>p_expected_version then return 'stale_version'; end if;
  if v_cycle.state='closed' then return 'cycle_closed'; end if;
  update public.loss_cycles set version=version+1,recovery_comments=p_comments,
    state=case when p_recovered then 'closed' else 'open' end,
    closed_at=case when p_recovered then p_at else null end where id=v_cycle.id;
  update public.items set is_recovered=p_recovered,
    recovered_at=case when p_recovered then p_at else null end,
    recovery_comments=p_comments where code=p_code;
  return 'confirmed';
end;
$$;
commit;
