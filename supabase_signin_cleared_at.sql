-- ════════════════════════════════════════════════════════════════════════
--  The one column both sign-in gates read and nothing had created
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It
--  adds a column to a table that already exists and creates no table, so
--  supabase_rls_guard.sql is not needed with it.
--
--  RUN THIS BEFORE ANYTHING ELSE. While it is not in, no parent can sign
--  in at all -- not with a code and not with a password.
--
--  WHAT WAS BROKEN
--  Both gates read parent_otp_sends.cleared_at:
--
--    parent_signin_check   three cap queries        the code screen
--    parent_login_check    the attempt count        the password screen
--
--  The column was not there. plpgsql resolves names when the body RUNS,
--  not when it installs, so both functions installed cleanly, reported
--  success, and then raised `column "cleared_at" does not exist` on the
--  first real call. The Edge Function catches that and says "We could
--  not check that just now", which reads like a network wobble and is
--  not one. Fifteen attempts went into the log that way.
--
--  WHY THE COLUMN WAS MISSING, WHICH IS THE PART WORTH REMEMBERING
--  supabase_signin_reset_attempts.sql adds it. That file is filed in the
--  migration check as a one-off tool -- "clears one number, for a demo"
--  -- alongside the purge scripts, because that is what it is for. So
--  nothing tracked whether it had been run, and nothing needed to, until
--  supabase_parent_archived_message.sql was written on top of its
--  function body and inherited a dependency on its SCHEMA change without
--  either file saying so.
--
--  The migration check then reported entry 99 as IN, correctly -- the
--  functions were there and carried the right words -- while the column
--  they stand on was not. A marker that reads the catalog cannot see a
--  name that only fails when the body runs. That is the same shape of
--  fault as min(uuid), and it is the second time it has reached the live
--  database.
--
--  DO NOT FIX THIS BY RUNNING supabase_signin_reset_attempts.sql.
--  It would work, and it would also re-create both gates from their
--  older bodies -- the ones that answer an archived family exactly as
--  they answer a stranger. That behaviour was reversed on purpose and
--  the repo says it is not to be reversed back. Reverting it as a side
--  effect of chasing a missing column is precisely how it would happen
--  without anyone deciding to.
--
--  So this file adds the column and the index, and TOUCHES NO FUNCTION.
--  It is the schema half of that file on its own, which is the half that
--  turned out to be a dependency.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- Lifted verbatim from supabase_signin_reset_attempts.sql, so that
-- running either one after the other changes nothing.
alter table parent_otp_sends
  add column if not exists cleared_at timestamptz;

comment on column parent_otp_sends.cleared_at is
  'Set when a row should stop counting towards the caps -- a cleared '
  'demonstration, or a wrong password forgiven by a later good one. The '
  'row stays, and the spend report still counts it: it was sent and it '
  'was charged for.';

-- Partial, on exactly the predicate the cap queries use. Both gates run
-- on every sign-in attempt, so this is the hot path of the whole parent
-- app.
create index if not exists parent_otp_sends_live_idx
  on parent_otp_sends (phone, outcome, at desc) where cleared_at is null;

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
--  CATALOG ONLY, AND DELIBERATELY SO. Calling either gate to prove it
--  works would write a row to the send log every time this file is run,
--  and the real proof is a parent getting a code. What is checked here
--  is the dependency itself: the column exists, and the installed bodies
--  are the ones that read it.
select part, item, detail from (

  select 1 as ord, 'the column' as part, 'parent_otp_sends.cleared_at' as item,
         case when exists (select 1 from information_schema.columns
                            where table_schema = 'public'
                              and table_name   = 'parent_otp_sends'
                              and column_name  = 'cleared_at')
              then 'IN — both gates can run now'
              else 'STILL MISSING. Nothing above committed; read the error.' end as detail

  union all
  select 2, 'the gates', 'parent_signin_check — the code screen',
         case when to_regprocedure('public.parent_signin_check(text)') is null
              then 'NOT INSTALLED — run supabase_parent_archived_message.sql'
              when pg_get_functiondef(
                     to_regprocedure('public.parent_signin_check(text)')::oid)
                   like '%cleared_at%'
              then 'reads cleared_at, which now exists'
              else 'does NOT read cleared_at — an older body is installed, and '
                || 'an archived family is being told we have never heard of '
                || 'them. Run supabase_parent_archived_message.sql.' end

  union all
  select 3, 'the gates', 'parent_login_check — the password screen',
         case when to_regprocedure('public.parent_login_check(text)') is null
              then 'not installed under that signature — check by hand'
              when pg_get_functiondef(
                     to_regprocedure('public.parent_login_check(text)')::oid)
                   like '%cleared_at%'
              then 'reads cleared_at, which now exists'
              else 'does NOT read cleared_at — an older body is installed' end

  union all
  select 4, 'the archived rule', 'is it still the one that was decided',
         case when exists (select 1 from pg_proc p
                            where p.proname in ('parent_signin_check','parent_login_check')
                              and pg_get_functiondef(p.oid) like '%012 253 9655%'
                           having count(*) = 2)
              then 'yes — both gates tell a closed account to call 012 253 9655'
              else 'NO. One or both gates have gone back to answering an archived '
                || 'family as a stranger. Run supabase_parent_archived_message.sql.' end

  union all
  select 5, 'what to do now', 'try it',
         'Ask for a code on your own number. Nothing here calls the gates, '
      || 'because doing so would write a row to the send log on every run and '
      || 'the only proof that counts is a code arriving. '
      || (select count(*)::text from parent_otp_sends
           where at > now() - interval '24 hours')
      || ' attempt(s) in the last day, which is the failed ones.'

) t order by ord;
