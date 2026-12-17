-- LOCAL CANDIDATE. Execute only after 04_outbox_candidate.sql in an isolated DB.
-- Worker must use the stable event_key as Resend Idempotency-Key.
begin;

create function public.claim_perdilost_email(
  p_at timestamptz default now(),p_kind text default 'registration')
returns table(id uuid,event_key text,kind text,code text,found_report_id uuid,
              attempts integer,lease_token uuid)
language plpgsql security invoker set search_path = ''
as $$
begin
  return query
  with due as (
    select o.id from public.email_outbox o
    where o.kind=p_kind and o.attempts < 5 and (
      (o.status in ('pending','failed') and o.next_attempt_at <= p_at)
      or
      (o.status = 'leased' and o.lease_until <= p_at and
       o.first_attempt_at >= p_at - interval '23 hours')
    )
    order by o.next_attempt_at,o.id
    for update skip locked limit 1
  )
  update public.email_outbox o
     set status='leased', attempts=o.attempts+1,
         first_attempt_at=coalesce(o.first_attempt_at,p_at),
         lease_until=p_at + interval '2 minutes',
         lease_token=gen_random_uuid(), updated_at=p_at
    from due where o.id=due.id
  returning o.id,o.event_key,o.kind,o.code,o.found_report_id,
            o.attempts,o.lease_token;
end;
$$;

create function public.complete_perdilost_email(
  p_id uuid,p_lease_token uuid,p_provider_message_id text,p_at timestamptz default now()
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_count integer;
begin
  update public.email_outbox
     set status='sent', sent_at=p_at, updated_at=p_at,
         provider_message_id=p_provider_message_id,
         lease_until=null, lease_token=null, last_error_code=null
   where id=p_id and status='leased' and lease_token=p_lease_token;
  get diagnostics v_count = row_count;
  return v_count=1;
end;
$$;

create function public.fail_perdilost_email(
  p_id uuid,p_lease_token uuid,p_kind text,p_at timestamptz default now()
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_count integer;
begin
  if p_kind not in ('temporary','permanent','ambiguous') then
    raise exception 'Invalid failure kind';
  end if;
  update public.email_outbox
     set status=case when p_kind='ambiguous' then 'leased' else 'failed' end,
         attempts=case when p_kind='permanent' then 5 else attempts end,
         next_attempt_at=p_at + make_interval(secs => least(3600,60 * (2 ^ least(attempts,5))::integer)),
         lease_until=case when p_kind='ambiguous'
           then p_at + make_interval(secs => least(3600,60 * (2 ^ least(attempts,5))::integer))
           else null end,
         lease_token=case when p_kind='ambiguous' then lease_token else null end,
         last_error_code=p_kind, updated_at=p_at
   where id=p_id and status='leased' and lease_token=p_lease_token;
  get diagnostics v_count = row_count;
  return v_count=1;
end;
$$;

revoke all on function public.claim_perdilost_email(timestamptz,text) from public,anon,authenticated;
revoke all on function public.complete_perdilost_email(uuid,uuid,text,timestamptz)
  from public,anon,authenticated;
revoke all on function public.fail_perdilost_email(uuid,uuid,text,timestamptz)
  from public,anon,authenticated;
grant execute on function public.claim_perdilost_email(timestamptz,text) to service_role;
grant execute on function public.complete_perdilost_email(uuid,uuid,text,timestamptz) to service_role;
grant execute on function public.fail_perdilost_email(uuid,uuid,text,timestamptz) to service_role;
commit;

-- Expired leases older than the provider's idempotency window stay leased for
-- manual reconciliation. Do not silently force them back to pending.
