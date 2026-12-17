-- LOCAL CANDIDATE for the future outbox cut. Not called by the current API.
-- The existing RPC is retained for controlled rollback.
begin;
create function public.register_perdilost_code_outbox(
  p_code text,p_owner_name text,p_owner_phone text,
  p_contact_info text,p_description text,p_language text
) returns text language plpgsql security invoker set search_path = '' as $$
declare v_status text; v_now timestamptz := transaction_timestamp();
begin
  select c.status into v_status from public.codes c
    where c.code=p_code for update;
  if not found then return 'invalid_code'; end if;
  if v_status='registered' then return 'already_registered'; end if;
  if v_status<>'active' then return 'not_active'; end if;
  if exists(select 1 from public.items where code=p_code) then
    return 'already_registered';
  end if;
  insert into public.items(code,owner_name,owner_phone,contact_info,description,
    preferred_language,privacy_accepted,privacy_accepted_at,privacy_version,activated_at)
  values(p_code,p_owner_name,nullif(p_owner_phone,''),p_contact_info,p_description,
    p_language,true,v_now,'v1',v_now);
  update public.codes set status='registered',registered_at=v_now
    where code=p_code and status='active';
  if not found then raise exception 'Code state changed during registration'; end if;
  insert into public.email_outbox(event_key,kind,code,created_at,updated_at)
    values('registration:' || p_code,'registration',p_code,v_now,v_now);
  return 'registered';
end;
$$;
revoke all on function public.register_perdilost_code_outbox(text,text,text,text,text,text)
  from public,anon,authenticated;
grant execute on function public.register_perdilost_code_outbox(text,text,text,text,text,text)
  to service_role;
commit;
