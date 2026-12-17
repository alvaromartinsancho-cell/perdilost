-- LOCAL CANDIDATE. Requires 00, 01, 04 and 05 in an isolated database.
-- Does not call a mail provider or change the current API.
begin;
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
commit;

-- A future API must obtain a stable request UUID before its first attempt.
-- The returned UUID means persisted and queued, never delivered.
