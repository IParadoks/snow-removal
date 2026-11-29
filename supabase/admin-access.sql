-- Shared admin access for the snow-removal site.
-- First create a Supabase Vault secret named: admin_access_code
-- Set its value to the access code you want to use. Do NOT put it in JS.
-- Enable Authentication -> Sign In / Providers -> Anonymous Sign-Ins.

create or replace function public.claim_admin_access(p_code text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  expected_code text;
  current_user_id uuid;
begin
  current_user_id := auth.uid();
  if current_user_id is null or auth.role() <> 'authenticated' then
    raise exception 'Authentication required';
  end if;

  select decrypted_secret
    into expected_code
    from vault.decrypted_secrets
   where name = 'admin_access_code'
   limit 1;

  if expected_code is null or p_code is distinct from expected_code then
    raise exception 'Invalid access code';
  end if;

  insert into public.profiles (user_id, is_admin)
  values (current_user_id, true)
  on conflict (user_id)
  do update set is_admin = true;
end;
$$;

revoke all on function public.claim_admin_access(text) from public;
revoke all on function public.claim_admin_access(text) from anon;
grant execute on function public.claim_admin_access(text) to authenticated;
