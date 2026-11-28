-- ════════════════════════════════════════════════════════════════════════
--  Still no badges: the function was asking the wrong question about who
--  the coach is
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row-security guard is needed with it.
--
--  Nothing to deploy with it. One function is re-created; no app changes,
--  no new arguments, no new columns.
--
--  Run it AFTER supabase_grading_roster_date.sql. If you ever re-run
--  either supabase_grading_coach.sql or supabase_grading_roster_date.sql,
--  run this file again after it -- although both now carry this same body,
--  so re-running them is no longer a way to lose the fix.
--
--  WHAT WAS WRONG
--  The date fix was real and it was not enough. my_roster_grading decided
--  whose children to badge like this:
--
--      exists (select 1 from session_instructors si
--               where si.session_id = ws.id and si.instructor_id = v_me)
--
--  v_me is attendance_my_crew_id() -- an admin_employees id, the attendance
--  system's idea of a person. session_instructors.instructor_id is a
--  scheduler_instructors id, the timetable's idea of the same person. They
--  are different tables with different ids, and the two are joined by
--  scheduler_instructors.crew_id, which this function never looked at.
--
--  So the test was comparing an id from one table against an id from
--  another. It is never true. Every coach got an empty answer, and an
--  empty answer from this function means exactly "none of these swimmers
--  is on a syllabus" -- which is a normal thing to be told, so nothing
--  anywhere said a word.
--
--  The office saw badges throughout, because can_write_office() is true at
--  a desk and short-circuits the test before it is reached. "It works on
--  my screen" was accurate and was pointing at the fault.
--
--  WHY THE TESTS DID NOT CATCH IT, AGAIN
--  The suite's probe rostered its coach by writing the crew id into
--  session_instructors.instructor_id -- the shape the broken function
--  wanted, not the shape the live table holds. The same mistake as the
--  invented session_date column, one layer further in: last time the
--  fixture invented a column, this time it put the wrong kind of id in a
--  real one. The probe now resolves the coach through
--  scheduler_instructors the way the database does, and a crew id written
--  into that column makes it fail.
--
--  THE FIX, AND WHY IT IS SMALLER THAN THE BUG
--  "Which swimmers may this person see this week" was already answered,
--  correctly and in one place, by get_my_session_roster -- the function the
--  class list itself is built from. It handles a coach by crew id, an
--  office seat that teaches by app_user_id, shift overlap, and cancelled
--  classes. This function now asks it, instead of keeping a second and
--  worse copy of the same reasoning.
--
--  That also means the badges can no longer disagree with the list they
--  sit on. A swimmer on the screen is a swimmer this function was asked
--  about; there is no third rule deciding between them.
--
--  WHAT DOES NOT CHANGE
--  The name, the arguments, the returned columns and their order, and the
--  grants. An installed phone calls this by name and reads these rows by
--  key; nothing moves.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'get_my_session_roster') then
    raise exception 'get_my_session_roster does not exist. Run supabase_coach_roster.sql first, then this file again.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'scheduler_instructors'
                    and column_name = 'crew_id') then
    raise exception 'scheduler_instructors.crew_id does not exist. That column is how a coach on the timetable is matched to a coach in the attendance system; without it this database cannot tell they are the same person. Stop and look before going further.';
  end if;
end $$;


-- ─── The badge beside each swimmer on a class list ──────────────────────
-- Re-created whole, as every change to this function is.
create or replace function my_roster_grading(p_from date, p_to date)
returns table (
  student_id   uuid,
  program_name text,
  level_no     integer,
  levels_total integer,
  label        text
)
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

comment on function my_roster_grading(date, date) is
  'The stage badge beside each swimmer on a class list. Whose swimmers '
  'those are is decided by get_my_session_roster and nowhere else.';


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- Row 3 is the one that would have caught this. It counts how many
-- session_instructors rows name somebody the timetable knows about. If
-- that is 0 while there are rows in the table, the two id spaces have
-- come apart and nothing below will help.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'the function asks the roster who the coach is' as thing,
         case when exists (select 1 from pg_proc p
                            join pg_namespace n on n.oid = p.pronamespace
                           where n.nspname = 'public'
                             and p.proname = 'my_roster_grading'
                             and p.prosrc like '%get_my_session_roster%'
                             and p.prosrc not like '%si.instructor_id = v_me%')
              then 'yes — the crew-id comparison is gone'
              else 'NO. The old version is still installed; do not stop here' end as detail
  union all
  select 2, 'the two ids it used to confuse',
         (select count(*)::text from admin_employees) || ' crew record(s) · '
      || (select count(*)::text from scheduler_instructors) || ' timetable coach(es) · '
      || (select count(*)::text from scheduler_instructors where crew_id is not null)
      || ' of those linked to a crew record'
  union all
  select 3, 'rostered classes that name a real timetable coach',
         (select count(*)::text from session_instructors si
           where exists (select 1 from scheduler_instructors sc where sc.id = si.instructor_id))
      || ' of ' || (select count(*)::text from session_instructors)
      || ' (the two numbers should match)'
  union all
  select 4, 'coaches who are linked and will now see badges',
         coalesce((select string_agg(sc.name, ' · ' order by sc.name)
                     from scheduler_instructors sc
                    where sc.crew_id is not null
                      and exists (select 1 from session_instructors si
                                   where si.instructor_id = sc.id)),
                  'NONE — no timetable coach with a crew record is on any class. '
               || 'Link them in the scheduler before expecting badges.')
  union all
  select 5, 'coaches on a class with NO crew record',
         coalesce((select string_agg(sc.name, ' · ' order by sc.name)
                     from scheduler_instructors sc
                    where sc.crew_id is null
                      and exists (select 1 from session_instructors si
                                   where si.instructor_id = sc.id)),
                  'none — every coach on the timetable is linked')
      || '  (these sign in to the attendance app as somebody the timetable '
      || 'cannot match, so they see no classes at all, let alone badges)'
  union all
  select 6, 'next',
         'Nothing to deploy. Have a coach close the app fully and open it '
      || 'again, then Classes → the day → the chip beside a name.'
  ) z
 order by z.k;
