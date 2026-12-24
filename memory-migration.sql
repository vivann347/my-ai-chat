-- V2.8: additive migration. Run in the existing Supabase SQL editor.
-- Existing accounts and conversations are unchanged.
create table if not exists public.user_memory (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  entries text[] not null default '{}',
  version uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default now(),
  constraint user_memory_bounds check (
    cardinality(entries) <= 24 and octet_length(array_to_json(entries)::text) <= 24000
  )
);
alter table public.user_memory enable row level security;
revoke all on public.user_memory from anon, public;
grant select, insert, update, delete on public.user_memory to authenticated;
drop policy if exists "Own memories only" on public.user_memory;
create policy "Own memories only" on public.user_memory for all to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);
