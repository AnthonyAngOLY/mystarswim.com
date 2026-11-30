-- ════════════════════════════════════════════════════════════════════════
--  The syllabus moves from the lesson type to the package
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table -- it adds one column to `packages` -- so no row
--  security guard is needed with it. A new column inherits the table's.
--
--  DEPLOY ORDER: this file FIRST, then the apps. Nothing breaks if the
--  apps go first; the new control simply will not save.
--
--  WHY
--  A lesson type is what a class is. A package is what a family bought.
--  Two families on LTS Group can be on different packages, and it is the
--  package that says which ladder the child is climbing -- a trial, a
--  term, a family bundle. Hanging the syllabus off the lesson type made
--  every package under it the same, which is one setting too coarse.
--
--  NOTHING CHANGES ON THE DAY YOU RUN IT. Every package inherits the
--  syllabus its lesson type already points at, so every swimmer keeps
--  the exact ladder they had this morning. From then on the package is
--  where the office sets it, and a package left blank falls back to its
--  lesson type.
--
--  THE FALLBACK IS NOT A COURTESY, IT IS LOAD-BEARING.
--  student_enrollments.package_id is NULLABLE. A swimmer enrolled on a
--  lesson type with no package chosen has no package to carry a
--  syllabus, and without the fallback their ladder would vanish --
--  silently, because an empty answer from these functions means "not on
--  a syllabus", which is a normal thing to be told. The last query
--  counts them.
--
--  ONE FUNCTION ANSWERS IT. student_syllabus_id() is the only place that
--  decides which syllabus a swimmer is on, and student_grading() and
--  my_roster_grading() both call it. The last time two functions
--  answered the same question in their own words, every coach's class
--  list came up blank for a week and nothing said why.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.tables
                  where table_schema = 'public' and table_name = 'packages') then
    raise exception 'There is no packages table. This database is not shaped the way the scheduler expects; stop and look before going further.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'student_enrollments'
                    and column_name = 'package_id') then
    raise exception 'student_enrollments has no package_id, so an enrolment cannot say which package it is on and the syllabus has nothing to hang from. Stop and tell Claude.';
  end if;
end $$;


-- ─── The column ─────────────────────────────────────────────────────────
alter table packages add column if not exists grading_program_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'packages_grading_program_fkey') then
    alter table packages
      add constraint packages_grading_program_fkey
      foreign key (grading_program_id) references grading_programs(id)
      -- Turning a syllabus off is the documented way to retire one, and
      -- it refuses to delete once anybody has progress on it. If one is
      -- ever genuinely deleted, a package pointing at it falls back to
      -- its lesson type rather than breaking the delete.
      on delete set null;
  end if;
end $$;

comment on column packages.grading_program_id is
  'Which syllabus a swimmer on this package climbs. Null means fall back '
  'to the lesson type''s, which is what every enrolment with no package '
  'relies on.';

create index if not exists packages_grading_program_idx
  on packages (grading_program_id) where grading_program_id is not null;


-- ─── Carry the existing setting down, once ──────────────────────────────
-- Only where the package has none, so a re-run never overwrites a choice
-- somebody has since made in the admin screen.
do $$
declare v_n integer;
begin
  update packages pk
     set grading_program_id = lt.grading_program_id
    from scheduler_lesson_types lt
   where lt.id = pk.lesson_type_id
     and pk.grading_program_id is null
     and lt.grading_program_id is not null;
  get diagnostics v_n = row_count;
  raise notice 'Seeded % package(s) from their lesson type.', v_n;
end $$;


-- ─── Which syllabus is this swimmer on? ─────────────────────────────────
-- THE ONLY PLACE THAT ANSWERS IT. The package first, the lesson type as
-- the fallback.
--
-- Ordered by the lesson type the same way student_grading() always has,
-- so a swimmer on two graded lesson types gets the same answer as
-- before -- the first by sort order, which is a choice the office makes
-- by ordering them.
create or replace function student_syllabus_id(p_student uuid)
returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(pk.grading_program_id, lt.grading_program_id)
    from student_enrollments se
    join scheduler_lesson_types lt on lt.id = se.lesson_type_id
    left join packages pk on pk.id = se.package_id
   where se.student_id = p_student
     and coalesce(pk.grading_program_id, lt.grading_program_id) is not null
   order by lt.sort_order nulls last, lt.name
   limit 1;
$$;

-- It takes a student id and does no ownership check, like grading_ladder.
revoke all on function student_syllabus_id(uuid) from public, anon;
grant execute on function student_syllabus_id(uuid) to authenticated, service_role;

comment on function student_syllabus_id(uuid) is
  'The syllabus a swimmer is on: their package''s, else their lesson '
  'type''s. The one answer -- student_grading() and my_roster_grading() '
  'both call this rather than working it out twice.';


-- ─── student_grading(), asking that question instead of its own ─────────
-- Re-created whole. The ONLY difference from
-- supabase_syllabus_switch.sql is the first statement in the body.
create or replace function student_grading(p_student uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_prog   uuid; v_out jsonb; v_high integer; v_levels integer;
  v_band   text; v_band_total integer; v_band_done integer;
begin
  -- The one question, asked in the one place. This used to do the join
  -- itself and read the syllabus off the lesson type, which is now only
  -- half the rule: the package answers first.
  v_prog := student_syllabus_id(p_student);

  if v_prog is null then
    return jsonb_build_object('ok', true, 'graded', false);
  end if;

  select count(*) into v_levels
    from grading_milestones where program_id = v_prog and is_active;

  select max(m.level_no) into v_high
    from student_milestones sm
    join grading_milestones m on m.id = sm.milestone_id
   where sm.student_id = p_student and sm.revoked_at is null
     and m.program_id = v_prog;

  select m.band into v_band
    from grading_milestones m
   where m.program_id = v_prog and m.is_active and m.band is not null
     and not exists (select 1 from student_milestones sm
                      where sm.milestone_id = m.id and sm.student_id = p_student
                        and sm.revoked_at is null)
   order by m.level_no
   limit 1;

  if v_band is null then
    select m.band into v_band
      from grading_milestones m
     where m.program_id = v_prog and m.is_active and m.band is not null
     order by m.level_no desc
     limit 1;
  end if;

  if v_band is not null then
    select count(*) into v_band_total
      from grading_milestones m
     where m.program_id = v_prog and m.is_active and m.band = v_band;
    select count(*) into v_band_done
      from grading_milestones m
      join student_milestones sm on sm.milestone_id = m.id
                                and sm.student_id = p_student
                                and sm.revoked_at is null
     where m.program_id = v_prog and m.is_active and m.band = v_band;
  end if;

  select jsonb_build_object(
    'ok', true,
    'graded', true,
    'program', jsonb_build_object('id', p.id, 'name', p.name,
                                  'subtitle', p.subtitle, 'icon', p.icon_path,
                                  'colour', p.colour,
      'syllabus', case
        when coalesce(p.syllabus_body, p.syllabus_name, p.syllabus_version,
                      p.syllabus_note, p.syllabus_url) is null then null
        else jsonb_build_object('body', p.syllabus_body,
                                'name', p.syllabus_name,
                                'version', p.syllabus_version,
                                'note', p.syllabus_note,
                                'url', p.syllabus_url) end),
    'level', v_high,
    'levels_total', v_levels,
    'band', case when v_band is null then null else
      jsonb_build_object('name', v_band, 'done', v_band_done,
                         'total', v_band_total) end,
    'also_earned', coalesce((
      select jsonb_agg(jsonb_build_object(
               'program', p2.name, 'level_no', m2.level_no, 'label', m2.label,
               'name', m2.name, 'icon', m2.icon_path, 'colour', m2.colour,
               'achieved_at', sm2.achieved_at)
             order by p2.sort_order, m2.level_no)
        from student_milestones sm2
        join grading_milestones m2 on m2.id = sm2.milestone_id
        join grading_programs p2 on p2.id = m2.program_id
       where sm2.student_id = p_student and sm2.revoked_at is null
         and m2.program_id <> v_prog), '[]'::jsonb),

    -- ── The syllabus or syllabuses they were on before ────────────────
    -- Driven by progress, not by a flag. Reinstating the old syllabus
    -- makes it the current one, which takes it out of here, which
    -- removes the remark -- with nothing to clear up.
    'previous', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pv.id, 'name', pv.name, 'subtitle', pv.subtitle,
               'icon', pv.icon_path, 'colour', pv.colour,
               'is_active', pv.is_active,
               'syllabus', case
                 when coalesce(pv.syllabus_body, pv.syllabus_name,
                               pv.syllabus_version, pv.syllabus_note,
                               pv.syllabus_url) is null then null
                 else jsonb_build_object('body', pv.syllabus_body,
                                         'name', pv.syllabus_name,
                                         'version', pv.syllabus_version,
                                         'note', pv.syllabus_note,
                                         'url', pv.syllabus_url) end,
               'levels_total', (select count(*) from grading_milestones m3
                                 where m3.program_id = pv.id and m3.is_active),
               'level', (select max(m4.level_no) from student_milestones sm4
                           join grading_milestones m4 on m4.id = sm4.milestone_id
                          where sm4.student_id = p_student
                            and sm4.revoked_at is null
                            and m4.program_id = pv.id),
               -- When this syllabus was last worked on. We do not record
               -- the moment a lesson type was repointed, so saying "moved
               -- on 3 March" would be a guess. The last tick is a fact.
               'last_seen', greatest(
                 (select max(k5.marked_at) from student_task_marks k5
                    join grading_tasks t5 on t5.id = k5.task_id
                    join grading_milestones m5 on m5.id = t5.milestone_id
                   where k5.student_id = p_student and k5.removed_at is null
                     and m5.program_id = pv.id),
                 (select max(sm6.achieved_at) from student_milestones sm6
                    join grading_milestones m6 on m6.id = sm6.milestone_id
                   where sm6.student_id = p_student and sm6.revoked_at is null
                     and m6.program_id = pv.id)),
               'milestones', grading_ladder(p_student, pv.id))
             order by pv.sort_order, pv.name)
        from grading_programs pv
       where pv.id <> v_prog
         and (exists (select 1 from student_task_marks k7
                        join grading_tasks t7 on t7.id = k7.task_id
                        join grading_milestones m7 on m7.id = t7.milestone_id
                       where k7.student_id = p_student and k7.removed_at is null
                         and m7.program_id = pv.id)
           or exists (select 1 from student_milestones sm8
                        join grading_milestones m8 on m8.id = sm8.milestone_id
                       where sm8.student_id = p_student and sm8.revoked_at is null
                         and m8.program_id = pv.id))), '[]'::jsonb),

    'milestones', grading_ladder(p_student, v_prog))
    into v_out
    from grading_programs p where p.id = v_prog;

  return v_out;
end $$;
revoke all on function student_grading(uuid) from public, anon;
grant execute on function student_grading(uuid) to authenticated, service_role;


-- ─── The badge on a class list, asking the same question ────────────────
-- Re-created whole. The ONLY difference from
-- supabase_grading_roster_identity.sql is the `prog` step.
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
    -- The same one question student_grading() asks, so the badge on the
    -- class list and the ladder inside the panel cannot disagree about
    -- which syllabus a swimmer is on. This used to do the join here and
    -- read the syllabus off the lesson type, which is now only half the
    -- rule.
    select m.sid, student_syllabus_id(m.sid) as pid
      from mine m
  ),
  pick as (
    -- A swimmer enrolled in two lesson types with two syllabuses gets the
    -- one badge; student_syllabus_id() already picked which, by the same
    -- lesson-type order the panel uses, so the two cannot differ. All
    -- that is left here is to drop the swimmers who are on none.
    select p.sid, p.pid from prog p where p.pid is not null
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


-- ─── What is using this syllabus, counting packages too ─────────────────
-- Re-created whole. The ONLY difference from supabase_syllabus_switch.sql
-- is the 'packages' key, added at the END of the returned object.
create or replace function grading_program_usage(p_program uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_out jsonb;
begin
  if not is_website_login() then
    return jsonb_build_object('ok', false, 'error', 'Not signed in.');
  end if;
  if not exists (select 1 from grading_programs where id = p_program) then
    return jsonb_build_object('ok', false, 'error', 'No such syllabus.');
  end if;

  select jsonb_build_object(
    'ok', true,
    'program', jsonb_build_object('id', p.id, 'name', p.name,
                                  'is_active', p.is_active),
    'lesson_types', coalesce((
      select jsonb_agg(jsonb_build_object('id', lt.id, 'name', lt.name)
                       order by lt.sort_order nulls last, lt.name)
        from scheduler_lesson_types lt
       where lt.grading_program_id = p.id), '[]'::jsonb),
    'stages', (select count(*) from grading_milestones m where m.program_id = p.id),
    'tasks',  (select count(*) from grading_tasks t
                 join grading_milestones m on m.id = t.milestone_id
                where m.program_id = p.id),
    'swimmers', grading_program_swimmers(p.id),
    'awards', (
      select count(*) from student_milestones sm
       join grading_milestones m on m.id = sm.milestone_id
      where m.program_id = p.id and sm.revoked_at is null),
    -- AT THE END, where a new key belongs: a screen running last
    -- month's build ignores one it does not know, but only because
    -- nothing before it moved.
    --
    -- Without this the office's "what is using this syllabus" answer
    -- names only lesson types, and since the syllabus moved onto the
    -- package a ladder the whole school is climbing can be reached
    -- without a single lesson type naming it. That reads as "nobody is
    -- on it", which is the wrong thing to be told right before a
    -- delete.
    'packages', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pk.id,
               'name', coalesce(lt.name || ' · ', '') || pk.name)
                       order by lt.sort_order nulls last, lt.name,
                                pk.sort_order nulls last, pk.name)
        from packages pk
        left join scheduler_lesson_types lt on lt.id = pk.lesson_type_id
       where pk.grading_program_id = p.id), '[]'::jsonb))
   into v_out
   from grading_programs p where p.id = p_program;

  return v_out
      || jsonb_build_object(
           'deletable', (v_out->>'swimmers')::int = 0,
           'reason', case when (v_out->>'swimmers')::int = 0 then null
                     else (v_out->>'swimmers')
                       || ' swimmer(s) have progress recorded on this syllabus. '
                       || 'Turn it off instead -- their records stay readable.' end);
end $$;

revoke all on function grading_program_usage(uuid) from public, anon;
grant execute on function grading_program_usage(uuid) to authenticated, service_role;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- Row 4 is the one to read before you close the tab: swimmers who would
-- have lost their ladder if the lesson type had been dropped as a
-- fallback. If that number is 0 the fallback is unused today; it is
-- still what every enrolment with no package relies on tomorrow.
select z.k as "#", z.thing, z.detail
  from (
  -- Both halves counted over the SAME set, which the first run of this
  -- did not do: the numerator counted hidden packages and the
  -- denominator did not, so row 1 said 22 while row 2 listed 21 and the
  -- missing one looked like a package the seed had skipped. A count that
  -- does not match the list beside it sends somebody hunting for a fault
  -- that is not there.
  select 1 k, 'packages now carrying a syllabus' as thing,
         (select count(*)::text from packages
           where grading_program_id is not null and is_active is not false)
      || ' of ' || (select count(*)::text from packages where is_active is not false)
      || ' active package(s). Hidden packages are left out of both halves, and '
      || (select count(*)::text from packages
           where grading_program_id is not null and is_active is false)
      || ' hidden package(s) carry one.' as detail
  union all
  select 2, 'which package goes to which syllabus',
         coalesce((select string_agg(lt.name || ' / ' || pk.name || ' → ' || g.name,
                                     '  ·  ' order by lt.name, pk.name)
                     from packages pk
                     join grading_programs g on g.id = pk.grading_program_id
                     left join scheduler_lesson_types lt on lt.id = pk.lesson_type_id
                    where pk.is_active is not false), 'NONE — nothing was seeded')
  union all
  select 3, 'one function answers it, and both callers use it',
         (select count(*)::text from pg_proc p
            join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public'
             and p.proname in ('student_grading', 'my_roster_grading')
             and p.prosrc like '%student_syllabus_id%')
      || ' of 2 (2 is right)'
  union all
  select 4, 'swimmers relying on the lesson-type fallback',
         (select count(*)::text from (
            select distinct se.student_id
              from student_enrollments se
              join scheduler_lesson_types lt on lt.id = se.lesson_type_id
              left join packages pk on pk.id = se.package_id
             where lt.grading_program_id is not null
               and coalesce(pk.grading_program_id, lt.grading_program_id)
                     = lt.grading_program_id
               and pk.grading_program_id is null) x)
      || ' swimmer(s) have no package on the enrolment, or a package with no '
      || 'syllabus set. They keep their ladder through the lesson type. '
      || 'Do not remove that setting.'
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
         'Deploy the apps AFTER this. The syllabus is then set per package '
      || 'in Settings → Lesson Types → Packages, and the lesson type keeps '
      || 'its own setting as the fallback.'
  ) z
 order by z.k;
