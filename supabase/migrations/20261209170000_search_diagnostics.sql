-- Private diagnostic summaries only. No user ids, queries, prompts, tokens, source URLs or body text.
create table public.search_diagnostics (
 id uuid primary key,
 request_id uuid not null,
 created_at timestamptz not null default now(),
 elapsed_ms integer not null check(elapsed_ms between 0 and 60000),
 stages jsonb not null check(jsonb_typeof(stages)='array' and jsonb_array_length(stages)<=20 and octet_length(stages::text)<=16384)
);
create index search_diagnostics_recent on public.search_diagnostics(created_at desc,id desc);
create index search_diagnostics_request on public.search_diagnostics(request_id);
alter table public.search_diagnostics enable row level security;
revoke all on public.search_diagnostics from public,anon,authenticated,service_role;
grant select,insert,delete on public.search_diagnostics to service_role;
notify pgrst, 'reload schema';
-- Operator must configure retention (recommended maximum 30 days). Example maintenance:
-- delete from public.search_diagnostics where created_at < now() - interval '30 days';
