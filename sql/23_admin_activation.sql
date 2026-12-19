-- E22 follow-up: a one-time activation gate for invitation links.
-- Does not change existing business tables, users, or credentials.
alter table public.admin_identities
  add column if not exists activation_pending boolean not null default false;
