-- E20. Apply ONLY to qxrlkbqhphwxreeyeisx (perdilost-staging Free).
-- Adds individual administrator identities and revocable browser sessions.
-- No real owner account, email delivery, business data or Production change.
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
