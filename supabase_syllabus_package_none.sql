-- ════════════════════════════════════════════════════════════════════════
--  A package can say "no syllabus" and mean it
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table -- it adds one column to `packages` -- so no row
--  security guard is needed with it. A new column inherits the table's.
--
--  DEPLOY ORDER: this file FIRST, then the apps. The apps write a column
--  that does not exist until this runs; the wrong order fails the save
--  rather than corrupting anything, but it fails in front of the office.
--
--  WHY
--  supabase_syllabus_on_package.sql put the syllabus on the package with
--  the lesson type behind it, which left one thing unsayable: a package
--  that should grade NOBODY while its lesson type grades everybody else.
--  A holiday intensive under LTS Group, a make-up block, a one-off clinic
--  sold against a graded lesson type -- all of them inherited Star Swim
--  Passport and put a ladder in front of a coach who was not teaching it.
--
--  Blank on a package means INHERIT, not none. That is the right default
--  and it is why this needs a column of its own rather than a convention:
--  there is no value of grading_program_id that means "stop", because
--  null already means "ask upstairs".
--
--  WHAT IT DOES NOT DO
--  It does not touch a single existing package. The column defaults to
--  false, so every package carries on answering exactly as it did this
--  morning. Nothing is seeded, nothing is migrated, nothing moves.
--
--  ONE FUNCTION CHANGES. student_syllabus_id() is still the only place
--  that decides which syllabus a swimmer is on, so student_grading() and
--  my_roster_grading() pick this up without being re-created -- they
--  already call it. Re-creating them to say the same thing twice is how
--  two answers to one question get started.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'packages'
                    and column_name = 'grading_program_id') then
    raise exception 'packages has no grading_program_id, so the syllabus is not on the package yet. Run supabase_syllabus_on_package.sql first -- this file only adds the "none" case to it.';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'student_syllabus_id') then
    raise exception 'student_syllabus_id() does not exist. Run supabase_syllabus_on_package.sql first.';
  end if;
end $$;


-- ─── The column ─────────────────────────────────────────────────────────
-- not null with a default, so there is no third state. A nullable
-- boolean here would mean "no syllabus, maybe", and every caller would
-- have to coalesce it or quietly read null as false by accident.
alter table packages
  add column if not exists no_syllabus boolean not null default false;

comment on column packages.no_syllabus is
  'True when this package deliberately grades nobody, even though its '
  'lesson type carries a syllabus. Distinct from grading_program_id '
  'being null, which means "use the lesson type''s".';


-- ─── Say it once, in the data as well as in the screen ──────────────────
-- A package cannot both name a syllabus and refuse one. The admin screen
-- sends one or the other, but a screen is not where a rule like this
-- belongs: a stray update, an import, or next year's screen would skip
-- it, and the two columns would disagree with nothing to say which won.
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'packages_syllabus_one_answer') then
    -- Tidy up first, or the constraint cannot be added. Nothing should
    -- match this today; the file says how many did either way.
    update packages set grading_program_id = null
     where no_syllabus and grading_program_id is not null;
    alter table packages
      add constraint packages_syllabus_one_answer
      check (not (no_syllabus and grading_program_id is not null));
  end if;
end $$;


-- ─── Which syllabus is this swimmer on? ─────────────────────────────────
-- THE ONLY PLACE THAT ANSWERS IT. Re-created whole. The only difference
-- from supabase_syllabus_on_package.sql is the no_syllabus line.
--
-- It drops that enrolment out of the running rather than answering null
-- for the whole swimmer. A child in a Saturday clinic that grades nobody
-- AND a weekday LTS class is still on the LTS ladder -- the clinic is
-- silent, not an eraser. The order is unchanged: the first lesson type
-- by sort order, which is a choice the office makes by ordering them.
create or replace function student_syllabus_id(p_student uuid)
returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(pk.grading_program_id, lt.grading_program_id)
    from student_enrollments se
    join scheduler_lesson_types lt on lt.id = se.lesson_type_id
    left join packages pk on pk.id = se.package_id
   where se.student_id = p_student
     -- The package's refusal beats the lesson type's answer. coalesce
     -- because a swimmer with no package at all has no row to refuse
     -- with, and that must keep reading as "ask the lesson type".
     and not coalesce(pk.no_syllabus, false)
     and coalesce(pk.grading_program_id, lt.grading_program_id) is not null
   order by lt.sort_order nulls last, lt.name
   limit 1;
$$;

revoke all on function student_syllabus_id(uuid) from public, anon;
grant execute on function student_syllabus_id(uuid) to authenticated, service_role;

comment on function student_syllabus_id(uuid) is
  'The syllabus a swimmer is on: their package''s, else their lesson '
  'type''s, unless the package says no syllabus at all. The one answer '
  '-- student_grading() and my_roster_grading() both call this rather '
  'than working it out twice.';


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- Row 3 is the one to read before you close the tab. It should be 0 on
-- the day you run this -- nothing is migrated, nothing moves. If it is
-- not 0, somebody has already set the flag and those swimmers are off
-- their ladder on purpose.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'the column is there, and it has one meaning' as thing,
         (select case when is_nullable = 'NO' then 'not null, default false — right'
                      else 'NULLABLE — wrong, a third state means "no syllabus, maybe"' end
            from information_schema.columns
           where table_schema = 'public' and table_name = 'packages'
             and column_name = 'no_syllabus') as detail
  union all
  select 2, 'a package cannot both name a syllabus and refuse one',
         case when exists (select 1 from pg_constraint
                            where conname = 'packages_syllabus_one_answer')
              then 'enforced in the database, not only in the screen'
              else 'NOT ENFORCED — tell Claude, the check did not install' end
  union all
  select 3, 'packages set to grade nobody',
         (select count(*)::text from packages where no_syllabus)
      || ' package(s). On the day you run this it should be 0 — this file '
      || 'migrates nothing. Set it in Settings → Lesson Types → Packages.'
  union all
  select 4, 'swimmers it takes off a ladder',
         (select count(*)::text from (
            select distinct se.student_id
              from student_enrollments se
              join scheduler_lesson_types lt on lt.id = se.lesson_type_id
              left join packages pk on pk.id = se.package_id
             where coalesce(pk.no_syllabus, false)
               and student_syllabus_id(se.student_id) is null) x)
      || ' — swimmers whose only enrolment is on a package that grades '
      || 'nobody. A swimmer on a silent package AND a graded one keeps '
      || 'the graded ladder and is not counted here.'
  union all
  select 5, 'swimmers who will see a badge this week',
         (select count(*)::text from (
            select distinct wss.student_id
              from weekly_sessions ws
              join weekly_session_students wss on wss.session_id = ws.id
             where (ws.week_start_date + (ws.weekday - 1))::date
                     between date_trunc('week', current_date)::date
                         and date_trunc('week', current_date)::date + 6
               and student_syllabus_id(wss.student_id) is not null) x)
      || ' — this should be the same number it was before you ran this file'
  union all
  select 6, 'next',
         'Deploy the apps AFTER this. The package dropdown then offers '
      || 'three answers: use the lesson type''s, a named syllabus, or no '
      || 'syllabus at all.'
  ) z
 order by z.k;
