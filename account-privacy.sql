-- V4.0 optional account deletion migration. Run once in Supabase SQL Editor.
-- No service-role key is needed. Calls can only delete the caller, and only
-- after a fresh password-authenticated JWT. Existing accounts are untouched.
begin;
create or replace function public.delete_my_ai_account()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  claims jsonb := auth.jwt();
  cutoff numeric := extract(epoch from pg_catalog.clock_timestamp());
begin
  if caller is null or claims->>'role' is distinct from 'authenticated' then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  -- The JWT is verified by PostgREST. Require a recently completed password
  -- authentication, not merely a token refresh or recovery link.
  if not exists (
    select 1 from pg_catalog.jsonb_array_elements(
      case when pg_catalog.jsonb_typeof(claims->'amr') = 'array'
      then claims->'amr' else '[]'::jsonb end
    ) as claim(value)
    where claim.value->>'method' = 'password'
      and case when pg_catalog.jsonb_typeof(claim.value->'timestamp') = 'number'
        then (claim.value->>'timestamp')::numeric between cutoff - 180 and cutoff + 5
        else false end
  ) then
    raise exception 'Fresh password sign-in required' using errcode = '42501';
  end if;
  -- user_chats and user_memory have ON DELETE CASCADE references.
  delete from auth.users where id = caller;
  return found;
end;
$$;
revoke all on function public.delete_my_ai_account() from public, anon, authenticated;
grant execute on function public.delete_my_ai_account() to authenticated;
commit;
