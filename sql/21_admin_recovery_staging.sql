-- E21: apply only to perdilost-staging Free after verifying the project ID.
-- Service-only eligibility check; never expose whether an address exists to a caller.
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
