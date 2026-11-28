-- ════════════════════════════════════════════════════════════════════════
--  The coaches' class list had no badges, and said nothing about why
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row-security guard is needed with it.
--
--  Nothing to deploy with it. Re-creates one function; no app changes.
--
--  WHAT WAS WRONG
--  my_roster_grading() -- the one call that puts a stage badge beside
--  each swimmer on a coach's class list -- narrowed the week like this:
--
--      where ws.session_date between p_from and p_to
--
--  weekly_sessions has no session_date. It stores the week and the day,
--  and every other file in this project derives the date the same way:
--
--      (ws.week_start_date + (ws.weekday - 1))::date
--
--  plpgsql resolves a column name when the query RUNS, so the function
--  installed perfectly and raised "column ws.session_date does not
--  exist" on every call. The attendance app catches that call on
--  purpose -- a database without the grading module should leave the
--  class list looking exactly as it did -- so the only symptom was no
--  badges, for every swimmer, on every class, with nothing on screen
--  and nothing in a log anybody reads.
--
--  WHY THE TESTS DID NOT CATCH IT
--  The suite's stand-in weekly_sessions had been given a session_date
--  column, because that is what the function asked for. The fixture was
--  shaped to fit the function instead of the database, so the suite
--  called it happily. A mock more capable than the real thing cannot
--  catch misuse. The fixture now matches the live table, and the probe
--  puts a real class in the week, rosters a coach to it and insists on
--  a badge coming back -- calling it against an empty timetable returns
--  no rows whatever is wrong inside, which is how this got through.
--
--  WHAT THIS DOES NOT CHANGE
--  The signature, the columns, the order of the columns, and the
--  grants. An installed phone calls this by name and reads these rows
--  by key; nothing moves.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'weekly_sessions'
                    and column_name = 'week_start_date') then
    raise exception 'weekly_sessions has no week_start_date. This database is not shaped the way the rest of the project expects; stop and look before going further.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'grading_milestones'
                    and column_name = 'label') then
    raise exception 'grading_milestones.label does not exist. Run supabase_grading_stage_labels.sql first, then this file again.';
  end if;
end $$;


-- ─── The badge beside each swimmer on a class list ──────────────────────
-- Re-created whole. The only change from supabase_grading_coach.sql is
-- the line that narrows the week.
create or replace function my_roster_grading(p_from date, p_to date)
returns table (
  student_id   uuid,
  program_name text,
  level_no     integer,
  levels_total integer,
  label        text
)
-- WHOSE SWIMMERS THESE ARE is decided by get_my_session_roster and
-- nowhere else. An earlier version of this function compared
-- session_instructors.instructor_id (a scheduler_instructors id)
-- against attendance_my_crew_id() (an admin_employees id) -- two id
-- spaces that are joined by scheduler_instructors.crew_id and are
-- never equal. It was never true, so every coach got an empty answer,
-- which means "nobody here is on a syllabus" and reads as normal.
-- See supabase_grading_roster_identity.sql.
language plpgsql stable security definer set search_path = public as $$
begin
  -- 31, not the 62 this used to allow. get_my_session_roster refuses
  -- anything wider than 31 days and returns nothing, so a wider window
  -- here would come back empty and read as "nobody is on a syllabus".
  -- One limit, in the place that enforces it.
  if p_from is null or p_to is null or p_to < p_from or p_to > p_from + 31 then return; end if;

  return query
  with mine as (
    -- One question, one answer. This is the same call the class list is
    -- drawn from, so the badge set and the swimmer set cannot drift
    -- apart -- and the three ways of being a coach (crew id, a scheduler
    -- seat that teaches, the office) are decided once, over there.
    --
    -- p_include_others is passed true to match what the attendance app
    -- sends. It no longer narrows anything on the server; it is in the
    -- signature because phones in the wild still send it.
    select distinct r.student_id as sid
      from get_my_session_roster(p_from, p_to, true) r
     where r.student_id is not null
  ),
  prog as (
    select m.sid, lt.grading_program_id as pid
      from mine m
      join student_enrollments se on se.student_id = m.sid
      join scheduler_lesson_types lt on lt.id = se.lesson_type_id
     where lt.grading_program_id is not null
  ),
  pick as (
    -- A swimmer enrolled in two lesson types with two syllabuses gets the
    -- one badge. Which one is arbitrary and stable; two badges on one
    -- name would be worse than either.
    select distinct on (prog.sid) prog.sid, prog.pid
      from prog order by prog.sid, prog.pid
  ),
  top as (
    select p.sid, p.pid,
           (select max(ms.level_no) from student_milestones sm
              join grading_milestones ms on ms.id = sm.milestone_id
             where sm.student_id = p.sid and sm.revoked_at is null
               and ms.program_id = p.pid)::integer as lvl
      from pick p
  )
  select t.sid,
         g.name::text,
         t.lvl,
         (select count(*) from grading_milestones ms
           where ms.program_id = t.pid and ms.is_active)::integer,
         (select ms.label from grading_milestones ms
           where ms.program_id = t.pid and ms.level_no = t.lvl)::text
    from top t join grading_programs g on g.id = t.pid;
end $$;

revoke all on function my_roster_grading(date, date) from public, anon;
grant execute on function my_roster_grading(date, date) to authenticated;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- Row 4 is the one to read. The function itself cannot be called
-- usefully from here -- it asks who you are, and the SQL editor is
-- nobody -- so row 4 runs the same joins without that gate and counts
-- the badges a coach SHOULD see this week. If it is 0, the fault is no
-- longer this function: either no lesson type points at a syllabus, or
-- nobody is rostered to the classes.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'the week is narrowed off the real columns now' as thing,
         case when exists (select 1 from pg_proc p
                            join pg_namespace n on n.oid = p.pronamespace
                           where n.nspname = 'public'
                             and p.proname = 'my_roster_grading'
                             -- The function no longer narrows the week
                             -- itself: it asks get_my_session_roster,
                             -- which has always derived the date from
                             -- week_start_date and weekday. Either shape
                             -- is correct; the old filter is not.
                             and (p.prosrc like '%get_my_session_roster%'
                               or p.prosrc like '%week_start_date%')
                             -- The FILTER, not the words. An earlier
                             -- version of this check looked for the
                             -- column name anywhere in the body and
                             -- matched the comment above explaining the
                             -- fix, so a correct install reported itself
                             -- broken.
                             and p.prosrc not like '%session_date between%')
              then 'yes — the old filter is gone'
              else 'NO. The old version is still installed; do not stop here' end as detail
  union all
  select 2, 'weekly_sessions really has no session_date',
         case when exists (select 1 from information_schema.columns
                            where table_schema='public' and table_name='weekly_sessions'
                              and column_name='session_date')
              then 'it DOES have one — then something else was wrong; tell Claude'
              else 'confirmed: week_start_date + weekday is the only way to a date' end
  union all
  select 3, 'lesson types pointed at a syllabus',
         coalesce((select string_agg(lt.name || ' → ' || p.name, ' · ' order by lt.name)
                     from scheduler_lesson_types lt
                     join grading_programs p on p.id = lt.grading_program_id), 'NONE')
  union all
  select 4, 'badges a coach should see this week',
         (select count(*)::text from (
            select distinct wss.student_id
              from weekly_sessions ws
              join weekly_session_students wss on wss.session_id = ws.id
              join student_enrollments se on se.student_id = wss.student_id
              join scheduler_lesson_types lt on lt.id = se.lesson_type_id
             where (ws.week_start_date + (ws.weekday - 1))::date
                     between date_trunc('week', current_date)::date
                         and date_trunc('week', current_date)::date + 6
               and lt.grading_program_id is not null
               and exists (select 1 from session_instructors si
                            where si.session_id = ws.id)) x)
      || ' swimmer(s) in a rostered class this week whose lesson type has a syllabus'
      || '  — but this counts WITHOUT asking who the coach is, and that is '
      || 'the half this row cannot see. It read 121 on a database where '
      || 'every coach still got nothing, because the function was matching '
      || 'a crew id against a timetable id. Run '
      || 'supabase_grading_roster_identity.sql and read row 3 there.'
  union all
  select 5, 'next',
         'Nothing to deploy. Have a coach close the app fully and open it '
      || 'again, then Classes → the day → the chip beside a name.'
  ) z
 order by z.k;
