-- LOCAL CANDIDATE ONLY. No public API calls this function yet.
-- The backend must HMAC identifiers with a separate secret before calling it;
-- never store a raw code, token or IP in this table.
begin;
create table public.public_request_buckets (
  route text not null check (route in ('register','found','recovery')),
  bucket_type text not null check (bucket_type in ('ip','code','request')),
  key_hash bytea not null check (octet_length(key_hash) = 32),
  window_start timestamptz not null,
  hits integer not null check (hits > 0),
  expires_at timestamptz not null,
  primary key (route,bucket_type,key_hash,window_start)
);
create index public_request_buckets_expiry_idx
  on public.public_request_buckets(expires_at);
alter table public.public_request_buckets enable row level security;
revoke all on public.public_request_buckets from public,anon,authenticated;
grant select,insert,update,delete on public.public_request_buckets to service_role;

create table public.public_request_reservations (
  route text not null check (route in ('register','found','recovery')),
  bucket_type text not null check (bucket_type in ('ip','code','request')),
  key_hash bytea not null check (octet_length(key_hash)=32),
  request_hash bytea not null check (octet_length(request_hash)=32),
  window_start timestamptz not null,
  allowed boolean,
  remaining integer,
  expires_at timestamptz not null,
  primary key (route,bucket_type,key_hash,request_hash,window_start)
);
create index public_request_reservations_expiry_idx
  on public.public_request_reservations(expires_at);
alter table public.public_request_reservations enable row level security;
revoke all on public.public_request_reservations from public,anon,authenticated;
grant select,insert,update,delete on public.public_request_reservations to service_role;

create function public.reserve_perdilost_quota(
  p_route text,p_bucket_type text,p_key_hash bytea,
  p_at timestamptz,p_window_seconds integer,p_limit integer
) returns table(allowed boolean,remaining integer)
language plpgsql security invoker set search_path = '' as $$
declare v_start timestamptz; v_hits integer;
begin
  if p_route is null or p_route not in ('register','found','recovery') or
     p_bucket_type is null or p_bucket_type not in ('ip','code','request') or
     p_key_hash is null or octet_length(p_key_hash) <> 32 or
     p_at is null or p_window_seconds is null or
     p_window_seconds not between 60 and 3600 or
     p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Invalid quota parameters';
  end if;

  v_start := to_timestamp(floor(extract(epoch from p_at) / p_window_seconds) * p_window_seconds);
  insert into public.public_request_buckets
    (route,bucket_type,key_hash,window_start,hits,expires_at)
  values (p_route,p_bucket_type,p_key_hash,v_start,1,
          v_start + interval '1 day')
  on conflict (route,bucket_type,key_hash,window_start)
  do update set hits = public.public_request_buckets.hits + 1
    where public.public_request_buckets.hits < p_limit
  returning hits into v_hits;

  return query select v_hits is not null,
    greatest(0,p_limit - coalesce(v_hits,p_limit));
end;
$$;

revoke all on function public.reserve_perdilost_quota(
  text,text,bytea,timestamptz,integer,integer) from public,anon,authenticated;
grant execute on function public.reserve_perdilost_quota(
  text,text,bytea,timestamptz,integer,integer) to service_role;

-- Stable HMAC of request ID + normalized payload prevents a retry from
-- consuming quota twice. Unique insert serializes simultaneous repeats.
create function public.reserve_perdilost_quota_idempotent(
  p_route text,p_bucket_type text,p_key_hash bytea,p_request_hash bytea,
  p_at timestamptz,p_window_seconds integer,p_limit integer
) returns table(allowed boolean,remaining integer)
language plpgsql security invoker set search_path = '' as $$
declare v_start timestamptz; v_inserted boolean; v_allowed boolean; v_remaining integer;
begin
  if p_route is null or p_route not in ('register','found','recovery') or
     p_bucket_type is null or p_bucket_type not in ('ip','code','request') or
     p_key_hash is null or octet_length(p_key_hash)<>32 or
     p_request_hash is null or octet_length(p_request_hash)<>32 or
     p_at is null or p_window_seconds is null or
     p_window_seconds not between 60 and 3600 or
     p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'Invalid quota parameters';
  end if;
  v_start := to_timestamp(floor(extract(epoch from p_at)/p_window_seconds)*p_window_seconds);
  insert into public.public_request_reservations(route,bucket_type,key_hash,
    request_hash,window_start,expires_at)
    values(p_route,p_bucket_type,p_key_hash,p_request_hash,v_start,v_start+interval '1 day')
    on conflict do nothing returning true into v_inserted;
  if v_inserted is distinct from true then
    select r.allowed,r.remaining into v_allowed,v_remaining
      from public.public_request_reservations r
      where r.route=p_route and r.bucket_type=p_bucket_type and r.key_hash=p_key_hash
        and r.request_hash=p_request_hash and r.window_start=v_start for update;
    if v_allowed is null then raise exception 'Incomplete quota reservation'; end if;
    return query select v_allowed,v_remaining;
    return;
  end if;
  select q.allowed,q.remaining into v_allowed,v_remaining
    from public.reserve_perdilost_quota(p_route,p_bucket_type,p_key_hash,
      p_at,p_window_seconds,p_limit) q;
  update public.public_request_reservations r set allowed=v_allowed,remaining=v_remaining
    where r.route=p_route and r.bucket_type=p_bucket_type and r.key_hash=p_key_hash
      and r.request_hash=p_request_hash and r.window_start=v_start;
  return query select v_allowed,v_remaining;
end;
$$;
revoke all on function public.reserve_perdilost_quota_idempotent(
  text,text,bytea,bytea,timestamptz,integer,integer) from public,anon,authenticated;
grant execute on function public.reserve_perdilost_quota_idempotent(
  text,text,bytea,bytea,timestamptz,integer,integer) to service_role;

create function public.purge_perdilost_quota(p_at timestamptz)
returns integer language plpgsql security invoker set search_path = '' as $$
declare v_count integer;
begin
  if p_at is null then raise exception 'Invalid purge time'; end if;
  delete from public.public_request_buckets where expires_at <= p_at;
  get diagnostics v_count = row_count;
  delete from public.public_request_reservations where expires_at <= p_at;
  return v_count;
end;
$$;
revoke all on function public.purge_perdilost_quota(timestamptz)
  from public,anon,authenticated;
grant execute on function public.purge_perdilost_quota(timestamptz)
  to service_role;
commit;

-- Future operation: call purge once per day in an isolated worker.
-- This migration does not add a remote cron or WAF rule.
