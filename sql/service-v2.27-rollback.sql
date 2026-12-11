-- Rollback of server v2.27 (testing a build again with the owner's approval).
-- Drops the requests and their functions. Builds already re-opened by an
-- approval stay as they are (their sign-off cleared, back in QC testing).
drop function if exists public.qc_retest_decide(bigint, boolean, text);
drop function if exists public.qc_retest_requests();
drop function if exists public.qc_retest_count();
drop function if exists public.qc_retest_status(text);
drop function if exists public.qc_retest_cancel(bigint);
drop function if exists public.qc_retest_request(text, text, text);
drop function if exists public._qc_retest_json(public.qc_retest_requests);
drop function if exists public._qc_retest_approver_ok();
drop table if exists public.qc_retest_requests;
