-- E22: perdilost-prod only (kvyhbvzncrqnklafmcgr).
-- Administration schema only; no business rows, demo seed, email or staging credentials.
-- Apply as one migration after verified encrypted backup/restore.

create table if not exists public.admin_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  csrf_hash text not null check (csrf_hash ~ '^[0-9a-f]{64}$'),
  role text not null check (role in ('owner')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  constraint admin_sessions_expiry check (expires_at > created_at)
);
create index if not exists admin_sessions_expiry_idx on public.admin_sessions(expires_at);
create table if not exists public.admin_login_attempts (
  key_hash text primary key check (key_hash ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null,
  attempts integer not null check (attempts >= 0),
  blocked_until timestamptz
);
create table if not exists public.admin_activity (
  id bigint generated always as identity primary key,
  actor_role text not null check (actor_role in ('owner','anonymous')),
  action text not null check (length(action) between 1 and 80),
  subject_type text,
  subject_id text,
  result text not null check (result in ('ok','denied','error')),
  created_at timestamptz not null default now()
);
create index if not exists admin_activity_time_idx on public.admin_activity(created_at desc);
create table if not exists public.admin_notes (
  id uuid primary key default gen_random_uuid(),
  subject_type text not null check (subject_type in ('code','item','owner','report','cycle','communication','privacy')),
  subject_id text not null check (length(subject_id) between 1 and 100),
  body text not null check (length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  created_by text not null default 'owner' check (created_by = 'owner')
);
create index if not exists admin_notes_subject_idx on public.admin_notes(subject_type,subject_id,created_at desc);
create table if not exists public.admin_message_drafts (
  id uuid primary key default gen_random_uuid(),
  subject_type text not null check (subject_type in ('code','item','report','support')),
  subject_id text not null check (length(subject_id) between 1 and 100),
  template text not null check (template in ('welcome','registration','found','reminder','recovered','review','support','rating')),
  language text not null check (language in ('es','en')),
  recipient_hint text,
  subject text not null check (length(subject) between 1 and 180),
  body text not null check (length(body) between 1 and 6000),
  status text not null default 'draft' check (status = 'draft'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists admin_drafts_time_idx on public.admin_message_drafts(created_at desc);

alter table public.admin_sessions enable row level security;
alter table public.admin_login_attempts enable row level security;
alter table public.admin_activity enable row level security;
alter table public.admin_notes enable row level security;
alter table public.admin_message_drafts enable row level security;
revoke all on public.admin_sessions, public.admin_login_attempts, public.admin_activity,
  public.admin_notes, public.admin_message_drafts from public, anon, authenticated;
grant select,insert,update,delete on public.admin_sessions, public.admin_login_attempts to service_role;
grant select,insert on public.admin_activity, public.admin_notes to service_role;
grant select,insert,update on public.admin_message_drafts to service_role;
grant usage,select on sequence public.admin_activity_id_seq to service_role;

create or replace function public.admin_take_login_attempt(p_key_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := clock_timestamp(); v_row public.admin_login_attempts%rowtype;
begin
  if p_key_hash !~ '^[0-9a-f]{64}$' then return false; end if;
  insert into public.admin_login_attempts(key_hash,window_start,attempts)
    values(p_key_hash,v_now,0) on conflict (key_hash) do nothing;
  select * into v_row from public.admin_login_attempts where key_hash=p_key_hash for update;
  if v_row.blocked_until > v_now then return false; end if;
  if v_row.window_start <= v_now - interval '15 minutes' then
    update public.admin_login_attempts set window_start=v_now, attempts=1, blocked_until=null
      where key_hash=p_key_hash;
    return true;
  end if;
  update public.admin_login_attempts set attempts=v_row.attempts+1,
      blocked_until=case when v_row.attempts+1 >= 5 then v_now+interval '15 minutes' else null end
    where key_hash=p_key_hash;
  return v_row.attempts+1 <= 5;
end $$;
revoke all on function public.admin_take_login_attempt(text) from public, anon, authenticated;
grant execute on function public.admin_take_login_attempt(text) to service_role;

-- Monthly aggregates use actual recorded timestamps; no invented historic dates.
create or replace function public.admin_monthly_stats()
returns table(month date, codes bigint, items bigint, reports bigint, recoveries bigint)
language sql security definer set search_path = '' as $$
  with months as (
    select generate_series(date_trunc('month', now()) - interval '5 months',
                           date_trunc('month', now()), interval '1 month')::date as month_start
  )
  select m.month_start,
    (select count(*) from public.codes c where c.created_at >= m.month_start and c.created_at < m.month_start + interval '1 month'),
    (select count(*) from public.items i where i.created_at >= m.month_start and i.created_at < m.month_start + interval '1 month'),
    (select count(*) from public.found_reports f where f.created_at >= m.month_start and f.created_at < m.month_start + interval '1 month'),
    (select count(*) from public.items i where i.recovered_at >= m.month_start and i.recovered_at < m.month_start + interval '1 month')
  from months m order by m.month_start;
$$;
revoke all on function public.admin_monthly_stats() from public, anon, authenticated;
grant execute on function public.admin_monthly_stats() to service_role;

create or replace function public.admin_audit_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.admin_activity(actor_role,action,subject_type,subject_id,result)
  values('owner',case when TG_TABLE_NAME='admin_notes' then 'create_note' else 'create_draft' end,
         new.subject_type,new.subject_id,'ok');
  return new;
end $$;
revoke all on function public.admin_audit_insert() from public, anon, authenticated;
create trigger admin_notes_audit_insert after insert on public.admin_notes
  for each row execute function public.admin_audit_insert();
create trigger admin_drafts_audit_insert after insert on public.admin_message_drafts
  for each row execute function public.admin_audit_insert();

create table if not exists public.admin_identities (
  user_id uuid primary key references auth.users(id) on delete restrict,
  role text not null check (role in ('superadmin','admin','support','reader')),
  enabled boolean not null default false,
  display_name text not null default '' check (length(display_name) <= 120),
  locale text not null default 'es' check (locale in ('es','en')),
  notify_security boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_identity_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references public.admin_identities(user_id) on delete cascade,
  auth_session_id uuid not null,
  encrypted_tokens text not null,
  csrf_hash text not null check (csrf_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  ip_hash text check (ip_hash is null or ip_hash ~ '^[0-9a-f]{64}$'),
  agent_hint text check (length(agent_hint) <= 80),
  constraint admin_identity_session_expiry check (expires_at > created_at)
);
create index if not exists admin_identity_sessions_user_idx
  on public.admin_identity_sessions(user_id,created_at desc);
create index if not exists admin_identity_sessions_expiry_idx
  on public.admin_identity_sessions(expires_at);

alter table public.admin_identities enable row level security;
alter table public.admin_identity_sessions enable row level security;
revoke all on public.admin_identities,public.admin_identity_sessions from public,anon,authenticated;
grant select,insert,update on public.admin_identities to service_role;
grant select,insert,update,delete on public.admin_identity_sessions to service_role;

-- A signed-out Supabase Auth session must not remain usable through a JWT
-- until its normal expiry. This RPC is available only to the backend key.
create or replace function public.admin_auth_session_active(p_user_id uuid,p_session_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.sessions s
    where s.id = p_session_id and s.user_id = p_user_id
  );
$$;
revoke all on function public.admin_auth_session_active(uuid,uuid) from public,anon,authenticated;
grant execute on function public.admin_auth_session_active(uuid,uuid) to service_role;

-- Preserve E19 activity while adding accountable actor IDs for E20.
alter table public.admin_activity add column if not exists actor_user_id uuid;
alter table public.admin_notes add column if not exists actor_user_id uuid;
alter table public.admin_message_drafts add column if not exists actor_user_id uuid;
alter table public.admin_activity drop constraint if exists admin_activity_actor_role_check;
alter table public.admin_activity add constraint admin_activity_actor_role_check
  check (actor_role in ('owner','anonymous','superadmin','admin','support','reader'));
alter table public.admin_notes drop constraint if exists admin_notes_created_by_check;
alter table public.admin_notes add constraint admin_notes_created_by_check
  check (created_by in ('owner','superadmin','admin','support'));

create or replace function public.admin_audit_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_role text;
begin
  select role into v_role from public.admin_identities where user_id = new.actor_user_id;
  insert into public.admin_activity(actor_role,actor_user_id,action,subject_type,subject_id,result)
  values(coalesce(v_role,'owner'),new.actor_user_id,
         case when TG_TABLE_NAME='admin_notes' then 'create_note' else 'create_draft' end,
         new.subject_type,new.subject_id,'ok');
  return new;
end $$;
revoke all on function public.admin_audit_insert() from public,anon,authenticated;

create or replace function public.admin_recovery_eligible(p_email text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.users u
    join public.admin_identities i on i.user_id = u.id
    where lower(u.email) = lower(p_email)
      and u.email_confirmed_at is not null
      and i.enabled = true
      and i.role in ('superadmin','admin','support','reader')
  );
$$;
revoke all on function public.admin_recovery_eligible(text) from public,anon,authenticated;
grant execute on function public.admin_recovery_eligible(text) to service_role;
