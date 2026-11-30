-- ════════════════════════════════════════════════════════════════════════════
--  Neo Service 1.19 — server v2.16: customer questions on repairs and warranty
--  parts (owner, 30 Nov 2026: QC and Service gain what the Customers screen
--  needs). Builds already have ticket_queries and keep it.
--
--  customer_questions
--    A question someone asked the workshop on a customer's behalf, and its
--    answer. One row per question; the answer is written once and can be
--    corrected by whoever may answer, never deleted.
--
--  care_ask(p jsonb)                 ask: { kind, ref_id, question, client_request_id }
--  care_answer(p_id, p_answer, p_close)
--    answer it, or close it without an answer.
--
--  Who: service questions need the Service desk role or above, warranty parts
--  the RMA desk role or above, to read, ask and answer. The server sets who
--  and when, and takes the code from the ticket.
--
--  Adds one table and two functions. Changes nothing that exists.
--  Undo: sql/service-v2.16-rollback.sql (it deletes the questions).
-- ════════════════════════════════════════════════════════════════════════════
begin;

create table public.customer_questions (
  id                bigint generated always as identity primary key,
  asked_at          timestamptz not null default now(),
  kind              text not null check (kind in ('service', 'rma')),
  ref_id            text not null check (length(ref_id) between 1 and 80),
  code              text,
  question          text not null check (length(question) between 1 and 500),
  asked_by_email    text not null,
  asked_by_name     text,
  status            text not null default 'open' check (status in ('open', 'answered', 'closed')),
  answer            text check (answer is null or length(answer) between 1 and 1000),
  answered_at       timestamptz,
  answered_by_email text,
  answered_by_name  text,
  client_request_id uuid unique
);
comment on table public.customer_questions is
  'Questions asked for a customer on a repair or a warranty part, with the workshop''s answer. Written only by care_ask() and care_answer().';
create index customer_questions_ref_idx on public.customer_questions (kind, ref_id, asked_at desc);
create index customer_questions_open_idx on public.customer_questions (asked_at desc) where status = 'open';

alter table public.customer_questions enable row level security;
revoke all on public.customer_questions from public, anon, authenticated;
grant select on public.customer_questions to authenticated;
create policy cq_select on public.customer_questions for select to authenticated
  using (case kind when 'service' then (select public.svc_reader()) else (select public.rma_reader()) end);

create or replace function public.care_ask(p jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_kind text := p ->> 'kind';
  v_ref text := btrim(coalesce(p ->> 'ref_id', ''));
  v_q text := nullif(btrim(coalesce(p ->> 'question', '')), '');
  v_req uuid;
  v_code text;
  v_stage text;
  v_row public.customer_questions;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'NEO_GATE: Nothing to ask.'; end if;
  if v_kind is null or v_kind not in ('service', 'rma') then raise exception 'NEO_GATE: Say what the question is about.'; end if;
  if not public.has_module(v_kind, 'desk') then raise exception 'NEO_DENIED: You don''t have access to ask here.'; end if;
  if v_q is null then raise exception 'NEO_GATE: Write the question first.'; end if;
  if length(v_q) > 500 then raise exception 'NEO_GATE: Keep the question under 500 characters.'; end if;
  begin
    v_req := nullif(p ->> 'client_request_id', '')::uuid;
  exception when others then
    raise exception 'NEO_GATE: The request is not valid. Try again.';
  end;
  if v_req is not null then
    select * into v_row from public.customer_questions where client_request_id = v_req;
    if found then
      if v_row.asked_by_email <> v_me.email then raise exception 'NEO_GATE: That question was already saved by someone else.'; end if;
      return to_jsonb(v_row);
    end if;
  end if;
  if v_kind = 'service' then
    select sj.public_code, sj.stage into v_code, v_stage from public.service_jobs sj where sj.id = v_ref;
  else
    select rc.public_code, rc.stage into v_code, v_stage from public.rma_cases rc where rc.id = v_ref;
  end if;
  if not found then raise exception 'NEO_GATE: That ticket no longer exists.'; end if;
  if v_stage = 'closed' then raise exception 'NEO_GATE: That ticket is closed.'; end if;
  insert into public.customer_questions (kind, ref_id, code, question, asked_by_email, asked_by_name, client_request_id)
  values (v_kind, v_ref, v_code, v_q, v_me.email, v_me.full_name, v_req)
  returning * into v_row;
  return to_jsonb(v_row);
end $$;
revoke all on function public.care_ask(jsonb) from public, anon;
grant execute on function public.care_ask(jsonb) to authenticated;

create or replace function public.care_answer(p_id bigint, p_answer text, p_close boolean default false)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_me public.profiles := public._neo_me();
  v_a text := nullif(btrim(coalesce(p_answer, '')), '');
  v_row public.customer_questions;
begin
  select * into v_row from public.customer_questions where id = p_id for update;
  if not found then raise exception 'NEO_GATE: That question no longer exists.'; end if;
  if not public.has_module(v_row.kind, 'desk') then raise exception 'NEO_DENIED: You don''t have access to answer here.'; end if;
  if v_a is null and not coalesce(p_close, false) then raise exception 'NEO_GATE: Write the answer first.'; end if;
  if v_a is not null and length(v_a) > 1000 then raise exception 'NEO_GATE: Keep the answer under 1000 characters.'; end if;
  -- Closing without an answer never wipes one that is there.
  if v_a is null and v_row.answer is not null then raise exception 'NEO_GATE: That question already has an answer.'; end if;
  update public.customer_questions
     set answer = v_a,
         status = case when v_a is null then 'closed' else 'answered' end,
         answered_at = now(), answered_by_email = v_me.email, answered_by_name = v_me.full_name
   where id = p_id
  returning * into v_row;
  return to_jsonb(v_row);
end $$;
revoke all on function public.care_answer(bigint, text, boolean) from public, anon;
grant execute on function public.care_answer(bigint, text, boolean) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.customer_questions;
  end if;
end $$;

commit;
