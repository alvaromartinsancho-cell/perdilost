-- Apply first to isolated staging, then to independent perdilost-prod after Preview validation.
-- No personal application rows or P-MARC objects are changed.
begin;

create table public.private_access_control (
  id boolean primary key default true check (id),
  enabled boolean not null default false
);
insert into public.private_access_control(id, enabled) values (true, false);

create table public.private_access_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index private_access_sessions_expires_at_idx
  on public.private_access_sessions(expires_at);

create table public.private_access_attempts (
  client_key text primary key check (client_key ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0)
);

alter table public.private_access_control enable row level security;
alter table public.private_access_sessions enable row level security;
alter table public.private_access_attempts enable row level security;
revoke all on public.private_access_control, public.private_access_sessions,
  public.private_access_attempts from public, anon, authenticated;
grant select, insert, update, delete on public.private_access_control,
  public.private_access_sessions, public.private_access_attempts to service_role;

create function public.private_access_take_attempt(p_client_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  current_attempts integer;
  started_at timestamptz;
begin
  if p_client_key is null or p_client_key !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  insert into public.private_access_attempts(client_key, attempts)
    values (p_client_key, 0) on conflict (client_key) do nothing;
  select attempts, window_start into current_attempts, started_at
    from public.private_access_attempts
    where client_key = p_client_key for update;

  if started_at <= now() - interval '15 minutes' then
    update public.private_access_attempts
      set attempts = 1, window_start = now()
      where client_key = p_client_key;
    return true;
  end if;
  if current_attempts >= 5 then
    return false;
  end if;
  update public.private_access_attempts set attempts = current_attempts + 1
    where client_key = p_client_key;
  return true;
end;
$$;
revoke all on function public.private_access_take_attempt(text)
  from public, anon, authenticated;
grant execute on function public.private_access_take_attempt(text) to service_role;
commit;
