-- Staging-only delta over candidates 07 and 09 already installed.
begin;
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