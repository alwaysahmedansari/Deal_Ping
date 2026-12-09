-- Dealping credit cutover. Apply only after staging tests and a backup, during a maintenance window.
-- No paid accounts may be silently converted. Existing free usage is deducted from the initial 15.
begin;
lock table public.subscriptions, public.usage_events in share row exclusive mode;
do $$ begin
  if exists(select 1 from public.subscriptions where plan <> 'free' and status in ('active','trialing') and period_end > now()) then
    raise exception 'Paid or scheduled subscriptions require explicit migration before credit cutover';
  end if;
end $$;
create table public.credit_wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance integer not null check (balance >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.credit_requests (
  user_id uuid not null references public.credit_wallets(user_id) on delete cascade,
  request_id uuid not null,
  operation text not null check(operation in ('search','response','analysis')),
  fingerprint text not null check(fingerprint ~ '^[a-f0-9]{64}$'),
  cost integer not null check(cost > 0),
  status text not null default 'reserved' check(status in ('reserved','succeeded','refunded')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  primary key(user_id,request_id)
);
create table public.credit_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.credit_wallets(user_id) on delete cascade,
  request_id uuid,
  event text not null check(event in ('opening','debit','refund')),
  delta integer not null,
  balance_after integer not null check(balance_after >= 0),
  created_at timestamptz not null default now(),
  foreign key(user_id,request_id) references public.credit_requests(user_id,request_id) on delete cascade,
  check ((event='opening' and request_id is null and delta>=0) or (event='debit' and request_id is not null and delta<0) or (event='refund' and request_id is not null and delta>0))
);
create unique index credit_ledger_opening_once on public.credit_ledger(user_id) where event='opening';
create unique index credit_ledger_request_event_once on public.credit_ledger(user_id,request_id,event) where request_id is not null;
create index credit_ledger_user_history on public.credit_ledger(user_id,created_at desc,id desc);
create index credit_requests_pending on public.credit_requests(created_at) where status='reserved';
alter table public.credit_wallets enable row level security;
alter table public.credit_requests enable row level security;
alter table public.credit_ledger enable row level security;
-- All access via authenticated server endpoints. No client writes or direct RPC execution.
revoke all on public.credit_wallets,public.credit_requests,public.credit_ledger from public,anon,authenticated,service_role;
grant select,insert,update on public.credit_wallets,public.credit_requests to service_role;
grant select,insert on public.credit_ledger to service_role;
revoke all on sequence public.credit_ledger_id_seq from public,anon,authenticated,service_role;
grant usage,select on sequence public.credit_ledger_id_seq to service_role;

create function public.credit_account(p_user_id uuid) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare v_balance integer; v_initial integer;
begin
  -- One opening balance even with concurrent first requests. Historical usage stays untouched.
  select greatest(0,15-least(count(*),15)::integer) into v_initial
    from public.usage_events where user_id=p_user_id and plan='free';
  insert into public.credit_wallets(user_id,balance) values(p_user_id,v_initial)
    on conflict(user_id) do nothing returning balance into v_balance;
  if found then
    insert into public.credit_ledger(user_id,event,delta,balance_after) values(p_user_id,'opening',v_initial,v_initial);
  else
    select balance into strict v_balance from public.credit_wallets where user_id=p_user_id for update;
  end if;
  return jsonb_build_object('balance',v_balance,'history',coalesce((select jsonb_agg(to_jsonb(h) order by h.id desc) from (select id,event,delta,balance_after,created_at from public.credit_ledger where user_id=p_user_id order by id desc limit 20) h),'[]'::jsonb));
end $$;

create function public.credit_reserve(p_user_id uuid,p_request_id uuid,p_operation text,p_fingerprint text) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare v_balance integer; v_cost integer; v_existing public.credit_requests%rowtype;
begin
  v_cost := case p_operation when 'search' then 1 when 'response' then 1 when 'analysis' then 5 else null end;
  if p_user_id is null or p_request_id is null or v_cost is null or p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid credit request';
  end if;
  perform public.credit_account(p_user_id);
  select balance into strict v_balance from public.credit_wallets where user_id=p_user_id for update;
  select * into v_existing from public.credit_requests where user_id=p_user_id and request_id=p_request_id;
  if found then
    if v_existing.operation<>p_operation or v_existing.fingerprint<>p_fingerprint then
      return jsonb_build_object('accepted',false,'new',false,'reason','request_conflict','balance',v_balance);
    end if;
    return jsonb_build_object('accepted',true,'new',false,'status',v_existing.status,'balance',v_balance,'cost',v_existing.cost);
  end if;
  if v_balance<v_cost then
    return jsonb_build_object('accepted',false,'new',false,'reason','insufficient_credits','balance',v_balance,'cost',v_cost);
  end if;
  insert into public.credit_requests(user_id,request_id,operation,fingerprint,cost) values(p_user_id,p_request_id,p_operation,p_fingerprint,v_cost);
  update public.credit_wallets set balance=balance-v_cost,updated_at=now() where user_id=p_user_id returning balance into v_balance;
  insert into public.credit_ledger(user_id,request_id,event,delta,balance_after) values(p_user_id,p_request_id,'debit',-v_cost,v_balance);
  return jsonb_build_object('accepted',true,'new',true,'status','reserved','balance',v_balance,'cost',v_cost);
end $$;

create function public.credit_settle(p_user_id uuid,p_request_id uuid,p_outcome text) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare v_balance integer; v_request public.credit_requests%rowtype; v_target text;
begin
  if p_outcome is null or p_outcome not in ('succeeded','failed') then raise exception 'Invalid outcome'; end if;
  v_target := case when p_outcome='failed' then 'refunded' else 'succeeded' end;
  select balance into strict v_balance from public.credit_wallets where user_id=p_user_id for update;
  select * into strict v_request from public.credit_requests where user_id=p_user_id and request_id=p_request_id;
  if v_request.status <> 'reserved' then
    if v_request.status <> v_target then raise exception 'Conflicting settlement'; end if;
    return jsonb_build_object('status',v_request.status,'balance',v_balance);
  end if;
  if v_target='refunded' then
    update public.credit_wallets set balance=balance+v_request.cost,updated_at=now() where user_id=p_user_id returning balance into v_balance;
    insert into public.credit_ledger(user_id,request_id,event,delta,balance_after) values(p_user_id,p_request_id,'refund',v_request.cost,v_balance);
  end if;
  update public.credit_requests set status=v_target,settled_at=now() where user_id=p_user_id and request_id=p_request_id;
  return jsonb_build_object('status',v_target,'balance',v_balance);
end $$;
revoke all on function public.credit_account(uuid),public.credit_reserve(uuid,uuid,text,text),public.credit_settle(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.credit_account(uuid),public.credit_reserve(uuid,uuid,text,text),public.credit_settle(uuid,uuid,text) to service_role;
-- Stop old deployments from consuming the legacy quota after the cutover.
revoke execute on function public.reserve_lead_search(uuid,uuid,text) from service_role,public,anon,authenticated;
notify pgrst, 'reload schema';
commit;
