-- Synthetic transactional regression. All rows are rolled back.
begin;
insert into public.codes(code,status) values
  ('10000000009131','registered'),('10000000009132','registered');
insert into public.items(code,owner_name,contact_info,description,preferred_language,
  privacy_accepted,privacy_accepted_at,privacy_version,activated_at)
values ('10000000009131','Fictitious','owner@example.invalid','Test object','en',true,now(),'v1',now()),
       ('10000000009132','Fictitious','owner@example.invalid','Test object','es',true,now(),'v1',now());

do $$
declare r1 uuid; r2 uuid; c1 uuid; c2 uuid; reminder uuid; result text;
begin
  r1 := public.record_perdilost_found_cycle_outbox('11111111-1111-4111-8111-111111119131',
    '10000000009131','Fake first report',null,null,null);
  select loss_cycle_id into c1 from public.found_reports where id=r1;
  if c1 is null then raise exception 'First report did not create an open cycle'; end if;
  reminder := public.queue_perdilost_cycle_reminder(r1,now()+interval '2 days');
  if reminder is null or public.queue_perdilost_cycle_reminder(r1,now()+interval '2 days')<>reminder
    then raise exception 'Reminder was not queued idempotently'; end if;
  result := public.confirm_perdilost_loss_cycle('10000000009131',c1,0,true,null);
  if result <> 'confirmed' then raise exception 'First cycle could not close'; end if;
  if public.queue_perdilost_cycle_reminder(r1,now()+interval '2 days') is not null
    then raise exception 'Closed loss still queues reminders'; end if;
  r2 := public.record_perdilost_found_cycle_outbox('22222222-2222-4222-8222-222222229131',
    '10000000009131','Fake second report',null,null,null);
  if (select review_state from public.found_reports where id=r2) <> 'pending'
    then raise exception 'Later report was not queued for review'; end if;
  if not public.issue_perdilost_owner_review(repeat('a',64),r2,now()+interval '1 day')
    then raise exception 'Review token not issued'; end if;
  if not public.issue_perdilost_owner_review(repeat('a',64),r2,
      (select expires_at from public.owner_review_tokens where token_hash=repeat('a',64)))
    then raise exception 'Review issuance is not idempotent'; end if;
  result := public.decide_perdilost_owner_review(repeat('a',64),'new_loss');
  if result <> 'new_cycle_confirmed' then raise exception 'New loss decision failed'; end if;
  select loss_cycle_id into c2 from public.found_reports where id=r2;
  if c2=c1 or (select cycle_number from public.loss_cycles where id=c2) <> 2
    then raise exception 'Second loss did not use the same label'; end if;
  if public.confirm_perdilost_loss_cycle('10000000009131',c1,1,false,null) <> 'stale_cycle'
    then raise exception 'Old link could affect second loss'; end if;
  if public.decide_perdilost_owner_review(repeat('a',64),'new_loss') <> 'already_decided'
    then raise exception 'Review decision is not idempotent'; end if;
end $$;

insert into public.loss_cycles(code,cycle_number,state,source,opened_at)
values ('10000000009132',1,'legacy_unknown','legacy',null);
do $$
declare r uuid; c uuid; result text;
begin
  r := public.record_perdilost_found_cycle_outbox('33333333-3333-4333-8333-333333339132',
    '10000000009132','Fake legacy report',null,null,null);
  if (select review_state from public.found_reports where id=r) <> 'pending_legacy'
    then raise exception 'Unknown historical status not preserved'; end if;
  if not public.issue_perdilost_owner_review(repeat('b',64),r,now()+interval '1 day')
    then raise exception 'Legacy review token not issued'; end if;
  result := public.decide_perdilost_owner_review(repeat('b',64),'old_episode');
  if result <> 'old_episode_confirmed' then raise exception 'Legacy same episode failed'; end if;
  select id into c from public.loss_cycles where code='10000000009132';
  if (select state from public.loss_cycles where id=c) <> 'open' or
     (select opened_at from public.loss_cycles where id=c) is not null
    then raise exception 'Historic date was invented or cycle did not open'; end if;
end $$;
select 'e13_synthetic_cycle_regression_ok' as result;
rollback;
