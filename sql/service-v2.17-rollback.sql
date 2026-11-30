-- Undo server v2.17: anyone can read the staff list again without signing in.
begin;
grant select on public.profiles to anon;
drop policy if exists "profiles anon read" on public.profiles;
create policy "profiles anon read" on public.profiles for select to anon using (true);
commit;
