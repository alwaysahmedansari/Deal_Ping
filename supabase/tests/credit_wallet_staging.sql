-- Disposable staging database only, after applying migration. Rolls back synthetic users and all test rows.
-- Requires a privileged SQL runner. DO NOT execute against production.
begin;
insert into auth.users(id,aud,role) values
 ('f89ca95a-8c70-4a77-9a53-58a7c09bef01','authenticated','authenticated'),
 ('f89ca95a-8c70-4a77-9a53-58a7c09bef02','authenticated','authenticated');
do $$ begin
 if has_function_privilege('authenticated','public.credit_reserve(uuid,uuid,text,text)','execute') or has_function_privilege('anon','public.credit_settle(uuid,uuid,text)','execute') or has_table_privilege('authenticated','public.credit_wallets','update') then raise exception 'Client has privileged wallet access'; end if;
end $$;
set local role service_role;
do $$
declare a uuid:='f89ca95a-8c70-4a77-9a53-58a7c09bef01'; b uuid:='f89ca95a-8c70-4a77-9a53-58a7c09bef02'; r uuid:='31d8a1b0-dca9-40b3-9f80-748c6d06bce1'; x jsonb;
begin
 x:=public.credit_account(a); if (x->>'balance')::int<>15 then raise exception 'Initial balance'; end if;
 x:=public.credit_reserve(a,r,'analysis',repeat('a',64)); if (x->>'balance')::int<>10 or (x->>'new')::boolean is not true then raise exception 'Debit'; end if;
 x:=public.credit_reserve(a,r,'analysis',repeat('a',64)); if (x->>'balance')::int<>10 or (x->>'new')::boolean is not false then raise exception 'Duplicate debit'; end if;
 x:=public.credit_reserve(a,r,'search',repeat('b',64)); if x->>'reason'<>'request_conflict' then raise exception 'Payload conflict'; end if;
 x:=public.credit_settle(a,r,'failed'); if (x->>'balance')::int<>15 then raise exception 'Refund'; end if;
 x:=public.credit_settle(a,r,'failed'); if (x->>'balance')::int<>15 then raise exception 'Duplicate refund'; end if;
 x:=public.credit_account(b); if (x->>'balance')::int<>15 then raise exception 'Owner isolation'; end if;
 x:=public.credit_reserve(b,r,'search',repeat('a',64)); if (x->>'balance')::int<>14 then raise exception 'Second owner independent request'; end if;
 x:=public.credit_settle(b,r,'succeeded'); if x->>'status'<>'succeeded' then raise exception 'Settlement'; end if;
 if (select count(*) from public.credit_ledger where user_id=a)<>3 then raise exception 'Ledger duplicate'; end if;
 for i in 1..3 loop
  x:=public.credit_reserve(a,gen_random_uuid(),'analysis',repeat('c',64)); if (x->>'accepted')::boolean is not true then raise exception 'Affordable debit rejected'; end if;
 end loop;
 x:=public.credit_reserve(a,gen_random_uuid(),'search',repeat('d',64)); if x->>'reason'<>'insufficient_credits' then raise exception 'Overspending'; end if;
 raise notice 'Credit wallet staging assertions passed';
end $$;
reset role;
rollback;
