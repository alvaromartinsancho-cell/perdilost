-- CANDIDATE for the independent project after 00_schema_candidate.sql.
-- Check Data API exposure and effective grants with the destination owner.
begin;
revoke all on public.codes, public.items, public.found_reports
  from public, anon, authenticated;
revoke all on sequence public.codes_id_seq from public, anon, authenticated;

grant select, update on public.codes to service_role;
grant select, insert, update, delete on public.items to service_role;
grant select, insert, update on public.found_reports to service_role;
-- Legacy registration still deletes its own item on failed transition.
-- Remove DELETE from items only after the atomic RPC is activated and tested.
commit;
