-- Execute once in your Supabase project SQL editor.
create table if not exists public.user_chats (
  user_id uuid primary key references auth.users(id) on delete cascade,
  chats jsonb not null default '[]'::jsonb check (jsonb_typeof(chats) = 'array'),
  updated_at timestamptz not null default now()
);
alter table public.user_chats enable row level security;
revoke all on public.user_chats from anon, public;
grant select, insert, update, delete on public.user_chats to authenticated;
drop policy if exists "Own chats only" on public.user_chats;
create policy "Own chats only" on public.user_chats for all to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);
