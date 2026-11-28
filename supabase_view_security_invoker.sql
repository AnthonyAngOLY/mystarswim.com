-- ════════════════════════════════════════════════════════════════════════
--  My summary showed everybody's hours
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table. It creates no policy either -- every policy this
--  needs has existed since the day the tables were made; they were simply
--  not being consulted.
--
--  Nothing to deploy with it. No app changes.
--
--  RUN THIS ONE SOON. Until it is run, any signed-in coach can read every
--  other coach's hours, lateness, absence and leave balance by opening
--  My summary, and the admin app's own screens are unaffected either way.
--
--  WHAT WAS WRONG
--  The attendance app's My summary reads v_attendance_monthly directly.
--  That view sits on shifts, which has had correct row security from the
--  start:
--
--      create policy shifts_worker_read on shifts for select
--        using (crew_id = attendance_my_crew_id() and not is_void);
--
--  and the migration that built the view said, in a comment:
--
--      -- Views inherit the RLS of their base tables (they are not
--      -- SECURITY DEFINER), so a worker reading these sees only their
--      -- own shifts.
--
--  That comment is wrong, and it is wrong in the direction that costs
--  something. A view in PostgreSQL reads its base tables as the view's
--  OWNER, not as the person running the query. The owner here is the
--  role that ran the migration, which bypasses row security. So the
--  policy was evaluated for the owner, passed, and every row came back
--  -- to every signed-in worker.
--
--  Since PostgreSQL 15 a view can say otherwise:
--
--      alter view ... set (security_invoker = true);
--
--  and then the base tables are read as the caller, which is what the
--  comment claimed was happening all along. That is the whole fix. The
--  policies do not change, because the policies were never the problem.
--
--  WHY THE ADMIN SCREENS ARE UNAFFECTED
--  attendance_is_admin() is true for a scheduler admin's token, and
--  shifts_admin_all and leave_ent_own_read both already allow on it. An
--  office seat reading these views still sees everyone; a coach now sees
--  themselves.
--
--  public_schedule_preview IS DELIBERATELY LEFT ALONE
--  The public website reads it with no login at all, and it is meant to:
--  it shows the class timetable. It runs as its owner on purpose, which
--  is how the page can show the timetable while weekly_sessions itself
--  stays locked. supabase_rls_stage_a.sql says so in as many words. The
--  last query below names it and says it is correct, rather than leaving
--  it looking like one that was missed.
--
--  THE GENERAL SHAPE OF THIS
--  A view is the one place in this database where a policy can be
--  written, be correct, and still not run. Anything new that reads a
--  per-person table through a view wants security_invoker on it. The
--  last query is the standing check: it lists every view and says.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is this server new enough? ─────────────────────────────────────────
-- security_invoker arrived in PostgreSQL 15. On anything older the alter
-- below is a syntax error in the middle of the file, which is a confusing
-- way to be told. Say it plainly instead.
do $$
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'This server is PostgreSQL %, and security_invoker views need 15 or newer. Do not work around this by adding a crew filter inside the view: the admin screens read the same view and need every row. Tell Claude what version this is.', current_setting('server_version');
  end if;
end $$;


-- ─── The three views that hold one person's record ──────────────────────
-- Each one is read by the attendance app with no filter of its own, on
-- the understanding that the database will only hand over the reader's
-- own rows. Now it does.
do $$
declare v text;
begin
  foreach v in array array['v_attendance_shift_facts',
                           'v_attendance_monthly',
                           'v_leave_balances']
  loop
    -- Named one at a time rather than "every view": turning this on for
    -- a view that is meant to run as its owner would take the public
    -- timetable off the website, and a loop over pg_class would do
    -- exactly that the first time somebody re-ran it.
    if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public' and c.relname = v and c.relkind = 'v') then
      execute format('alter view public.%I set (security_invoker = true)', v);
    else
      raise notice '% is not installed here; skipped. If the attendance or leave migration has not been run on this database, run it and then run this file again.', v;
    end if;
  end loop;
end $$;


-- ─── The comment that was wrong, corrected where it was read ────────────
-- Inside a guard for the same reason as the alters above: on a database
-- where the attendance migration has not run there is nothing to comment
-- on, and `comment on view` has no `if exists`.
do $$
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relname = 'v_attendance_shift_facts'
                and c.relkind = 'v') then
    comment on view v_attendance_shift_facts is
      'One row per shift, with the hours and lateness the reports add up. '
      'security_invoker: a worker reading this gets their own shifts, by the '
      'policies on shifts. Without that setting a view reads its base tables '
      'as its owner and row security is not consulted.';
  end if;
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relname = 'v_attendance_monthly'
                and c.relkind = 'v') then
    comment on view v_attendance_monthly is
      'My summary. Per month, per category. security_invoker — see '
      'v_attendance_shift_facts.';
  end if;
end $$;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- Every view in the database, and whether it reads as the caller. The
-- four known ones are judged; anything else is listed as needing a look,
-- because a view added later is exactly how this comes back.
select v.ord as "#", v.view_name, v.reads_as, v.verdict
  from (
  select case when c.relname in ('v_attendance_shift_facts', 'v_attendance_monthly',
                                 'v_leave_balances') then 1
              when c.relname = 'public_schedule_preview' then 2
              else 3 end as ord,
         c.relname::text as view_name,
         case when array_to_string(coalesce(c.reloptions, '{}'), ',') like '%security_invoker=true%'
              then 'the caller' else 'the view owner (row security not consulted)' end as reads_as,
         case
           when c.relname in ('v_attendance_shift_facts', 'v_attendance_monthly',
                              'v_leave_balances')
             then case when array_to_string(coalesce(c.reloptions, '{}'), ',') like '%security_invoker=true%'
                       then 'correct — one person''s record, to that person'
                       else 'WRONG. This file did not take. Do not stop here.' end
           when c.relname = 'public_schedule_preview'
             then case when array_to_string(coalesce(c.reloptions, '{}'), ',') like '%security_invoker=true%'
                       then 'WRONG — the public timetable needs owner rights; the website will have gone blank'
                       else 'correct — the public timetable, deliberately owner-rights' end
           else 'unjudged. A view added since this file was written: decide '
             || 'which of the two it is and say so here.'
         end as verdict
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'v'
  ) v
 order by v.ord, v.view_name;
