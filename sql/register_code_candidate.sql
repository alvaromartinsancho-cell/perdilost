-- CANDIDATE ONLY. Do not execute against the shared project or Production.
-- Recheck actual schema, grants and constraints on an isolated copy first.
-- This transaction replaces the separate INSERT items / PATCH codes sequence.
begin;

create or replace function public.register_perdilost_code(
  p_code text, p_owner_name text, p_owner_phone text,
  p_contact_info text, p_description text, p_language text
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_status text;
  v_now timestamptz := transaction_timestamp();
begin
  -- The API must still validate size, email, consent and payload before this call.
  -- The row lock serializes two claims of the same active code.
  select c.status into v_status
    from public.codes as c
    where c.code = p_code
    for update;

  if not found then return 'invalid_code'; end if;
  if v_status = 'registered' then return 'already_registered'; end if;
  if v_status <> 'active' then return 'not_active'; end if;

  -- This check protects against pre-existing inconsistent data in a copy.
  if exists (select 1 from public.items where code = p_code) then
    return 'already_registered';
  end if;

  insert into public.items (
    code, owner_name, owner_phone, contact_info, description,
    preferred_language, privacy_accepted, privacy_accepted_at,
    privacy_version, activated_at
  ) values (
    p_code, p_owner_name, nullif(p_owner_phone, ''), p_contact_info,
    p_description, p_language, true, v_now, 'v1', v_now
  );

  update public.codes
     set status = 'registered', registered_at = v_now
   where code = p_code and status = 'active';
  if not found then raise exception 'Code state changed during registration'; end if;
  return 'registered';
end;
$$;

revoke all on function public.register_perdilost_code(text,text,text,text,text,text)
  from public, anon, authenticated;
grant execute on function public.register_perdilost_code(text,text,text,text,text,text)
  to service_role;
commit;

-- Review before execution: invoker runs with service_role's broad existing
-- privileges on the shared project. Isolation in a new project is required.
-- Email delivery is outside this transaction. Design a separate durable outbox
-- with a unique event key and provider idempotency key before activating RPC.
