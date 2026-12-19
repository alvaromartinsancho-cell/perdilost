-- E19 staging-only follow-up: write audit rows atomically with admin changes.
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
