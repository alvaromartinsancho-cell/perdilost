-- E19: apply ONLY to qxrlkbqhphwxreeyeisx (perdilost-staging Free).
-- Adds isolated administration state. No changes to business tables or Production.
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
