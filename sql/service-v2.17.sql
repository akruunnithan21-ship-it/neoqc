-- ════════════════════════════════════════════════════════════════════════════
--  Server v2.17 — the staff list needs a sign-in (owner, 30 Nov 2026).
--
--  "profiles anon read" let anyone holding the app's public key read every
--  staff row (name, email, designation, tier, mobile) without signing in.
--  Checked first: the app, the website and the customer pages read profiles
--  only after sign-in, NeoHR (okhttp) never reads the table at all, no policy
--  or view an anonymous caller can reach uses it, and the request logs show no
--  unsigned read. Signed-in reads ("auth read profiles", "profiles staff read")
--  and people editing their own row are unchanged.
--  Undo: sql/service-v2.17-rollback.sql
-- ════════════════════════════════════════════════════════════════════════════
begin;
drop policy if exists "profiles anon read" on public.profiles;
revoke all on public.profiles from anon;
commit;
