-- SYNTHETIC LOCAL TEST DATA ONLY. Never apply to a real project.
begin;
insert into public.codes(code,status) values
('10000000000001','active'),
('10000000000002','registered'),
('10000000000003','available'),
('10000000000004','ready_to_print'),
('10000000000005','deactivated'),
('10000000000006','retired');

insert into public.items (
  code,owner_name,contact_info,description,preferred_language,
  privacy_accepted,privacy_accepted_at,privacy_version,activated_at
) values (
  '10000000000002','Persona ficticia','owner@example.invalid',
  'Objeto ficticio','es',true,now(),'v1',now()
);
commit;
