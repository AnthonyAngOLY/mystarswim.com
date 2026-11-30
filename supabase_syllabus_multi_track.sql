-- ════════════════════════════════════════════════════════════════════════
--  A swimmer can be on more than one syllabus at once
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row security guard is needed with it.
--
--  DEPLOY ORDER: this file FIRST, then the apps. The apps read a key
--  that does not exist until it runs, and a missing key draws nothing --
--  so the wrong order is invisible rather than broken, which is the
--  worse failure.
--
--  THE TWO QUESTIONS THIS ANSWERS
--
--  1. Two packages, SAME syllabus.
--     Already right, and not by luck. Progress is stored against
--     (student_id, milestone_id) -- not against the package, the
--     enrolment or the lesson type -- so three packages pointing at the
--     Passport cannot make three ladders. There is one Passport ladder
--     in existence and every tick lands on it. A normal package and a
--     three-month promotion package draw from one progression.
--
--     This file does not change that. It makes it explicit: the set of
--     current syllabuses is DISTINCT, so the deduplication is set
--     semantics rather than a rule somebody has to remember.
--
--  2. Two packages, DIFFERENT syllabuses.
--     This was broken, and quietly. student_syllabus_id() ends in
--     `order by lt.sort_order limit 1`, so the swimmer got ONE ladder
--     and the other vanished from "current" -- then reappeared lower
--     down the parent app under "the syllabus they were on before".
--
--     A child who does Learn to Swim on Wednesday and Toddler on
--     Saturday had their Saturday class described to their parent as
--     history. `previous` is defined as "has progress and is not
--     current", which conflates CAME OFF IT with ALSO ON IT.
--
--  THE FIX IS SMALL BECAUSE THE STORAGE WAS ALREADY RIGHT. Nothing
--  moves and nothing is migrated. The reader assumed one ladder; it now
--  asks for the set.
--
--  WHAT STAYS THE SAME, ON PURPOSE
--  student_syllabus_id() still returns ONE -- the first by lesson type
--  order. It is a published contract, and the badge beside a name on a
--  coach's class list has room for exactly one. Two badges on one name
--  would be worse than either.
--
--  student_grading() keeps `program` and `milestones` meaning the
--  primary ladder, and gains `tracks` alongside them. A phone running
--  last month's build draws the one ladder it has always drawn.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'student_syllabus_id') then
    raise exception 'student_syllabus_id() does not exist. Run supabase_syllabus_on_package.sql and supabase_syllabus_package_none.sql first.';
  end if;
end $$;


-- ─── Every syllabus this swimmer is currently on ────────────────────────
-- THE ONE PLACE THAT ANSWERS IT, now in the plural.
--
-- `distinct` is doing the real work. Two packages on the same syllabus
-- collapse to one row here, so nothing downstream has to know that was
-- ever a question.
--
-- Ordered by the lesson type the office put first, which is the same
-- order student_syllabus_id() has always used -- so the primary ladder
-- is the one it has always been, and nothing a parent is looking at
-- today changes underneath them.
create or replace function student_syllabus_ids(p_student uuid)
returns setof uuid
language sql stable security definer set search_path = public as $$
  -- GROUP BY, not DISTINCT ON. `distinct on (pid)` requires the query to
  -- be ordered by pid first, which orders the RESULT by a uuid -- and a
  -- uuid is random, so the primary ladder would be whichever syllabus
  -- happened to sort first. Every swimmer already on two would have had
  -- the ladder under their name swapped for the other one, silently, on
  -- the day this ran.
  --
  -- Grouping dedupes without touching the order, and min() keeps the
  -- best rank each syllabus is reachable at: a syllabus reached through
  -- two lesson types ranks at the earlier of them.
  select pid from (
    select coalesce(pk.grading_program_id, lt.grading_program_id) as pid,
           min(lt.sort_order) as so,
           min(lt.name)       as nm
      from student_enrollments se
      join scheduler_lesson_types lt on lt.id = se.lesson_type_id
      left join packages pk on pk.id = se.package_id
     where se.student_id = p_student
       -- The package's refusal beats the lesson type's answer, exactly
       -- as in the singular form. coalesce because a swimmer with no
       -- package at all has no row to refuse with.
       and not coalesce(pk.no_syllabus, false)
       and coalesce(pk.grading_program_id, lt.grading_program_id) is not null
     group by 1
  ) x
  -- The same order student_syllabus_id() has always used, so the
  -- primary ladder is the one it has always been.
  order by x.so nulls last, x.nm;
$$;

revoke all on function student_syllabus_ids(uuid) from public, anon;
grant execute on function student_syllabus_ids(uuid) to authenticated, service_role;

comment on function student_syllabus_ids(uuid) is
  'Every syllabus a swimmer is currently on, distinct, the primary one '
  'first. Two packages on the same syllabus give one row.';


-- ─── The singular form, now the first of the set ────────────────────────
-- Unchanged in meaning and unchanged in signature. Written in terms of
-- the set so the two cannot answer differently -- which is the fault
-- that cost a week when two functions decided "whose swimmers" in their
-- own words.
create or replace function student_syllabus_id(p_student uuid)
returns uuid
language sql stable security definer set search_path = public as $$
  select sid from student_syllabus_ids(p_student) sid limit 1;
$$;

revoke all on function student_syllabus_id(uuid) from public, anon;
grant execute on function student_syllabus_id(uuid) to authenticated, service_role;


-- ─── student_grading(), carrying every track ────────────────────────────
-- Re-created whole. The differences from supabase_syllabus_on_package
-- .sql are: it asks for the SET, `previous` and `also_earned` exclude
-- every current ladder rather than only the primary, and `tracks` is
-- new.
create or replace function student_grading(p_student uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_prog   uuid; v_out jsonb; v_high integer; v_levels integer;
  v_all    uuid[];
  v_band   text; v_band_total integer; v_band_done integer;
begin
  -- The one question, asked in the one place. This used to do the join
  -- itself and read the syllabus off the lesson type, which is now only
  -- half the rule: the package answers first.
  -- EVERY ladder this swimmer is currently on, not one.
  --
  -- A child on Learn to Swim on Wednesday and Toddler on Saturday is on
  -- two, and until now the second simply disappeared from "current" and
  -- turned up lower down labelled "the syllabus they were on before".
  -- That label was a lie about a class they go to every week.
  --
  -- Two packages pointing at the SAME syllabus still give one entry.
  -- That is not a special case in here; student_syllabus_ids() returns a
  -- distinct set, and progress is stored per (student, milestone) rather
  -- than per package, so three packages on the Passport were always one
  -- ladder and always will be.
  select array_agg(sid order by ord) into v_all
    from student_syllabus_ids(p_student) with ordinality as t(sid, ord);
  v_prog := v_all[1];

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
         and not (m2.program_id = any(v_all))), '[]'::jsonb),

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
       where not (pv.id = any(v_all))
         and (exists (select 1 from student_task_marks k7
                        join grading_tasks t7 on t7.id = k7.task_id
                        join grading_milestones m7 on m7.id = t7.milestone_id
                       where k7.student_id = p_student and k7.removed_at is null
                         and m7.program_id = pv.id)
           or exists (select 1 from student_milestones sm8
                        join grading_milestones m8 on m8.id = sm8.milestone_id
                       where sm8.student_id = p_student and sm8.revoked_at is null
                         and m8.program_id = pv.id))), '[]'::jsonb),

    'milestones', grading_ladder(p_student, v_prog),

    -- NEW. EVERY current ladder, the primary one first, in the order
    -- the office put the lesson types in.
    --
    -- `program` and `milestones` above keep meaning the primary, so a
    -- phone running last month's build is untouched -- it draws the one
    -- ladder it has always drawn. A build that knows about `tracks` can
    -- ignore both and draw the lot.
    'tracks', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'name', t.name, 'subtitle', t.subtitle,
               'icon', t.icon_path, 'colour', t.colour,
               'is_active', t.is_active,
               'primary', (t.id = v_prog),
               'syllabus', case
                 when coalesce(t.syllabus_body, t.syllabus_name, t.syllabus_version,
                               t.syllabus_note, t.syllabus_url) is null then null
                 else jsonb_build_object('body', t.syllabus_body,
                                         'name', t.syllabus_name,
                                         'version', t.syllabus_version,
                                         'note', t.syllabus_note,
                                         'url', t.syllabus_url) end,
               'levels_total', (select count(*) from grading_milestones m9
                                 where m9.program_id = t.id and m9.is_active),
               'level', (select max(m9.level_no) from student_milestones sm9
                           join grading_milestones m9 on m9.id = sm9.milestone_id
                          where sm9.student_id = p_student and sm9.revoked_at is null
                            and m9.program_id = t.id),
               'milestones', grading_ladder(p_student, t.id))
             order by o.ord)
        from unnest(v_all) with ordinality as o(pid, ord)
        join grading_programs t on t.id = o.pid), '[]'::jsonb))
    into v_out
    from grading_programs p where p.id = v_prog;

  return v_out;
end $$;

revoke all on function student_grading(uuid) from public, anon;
grant execute on function student_grading(uuid) to authenticated, service_role;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. Counted from the tables, not through a gated function:
-- the SQL editor carries no JWT, and a count that goes through a gate
-- reports an empty school to whoever runs it.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'swimmers on more than one syllabus at once' as thing,
         (select count(*)::text from (
            select se.student_id
              from student_enrollments se
              join scheduler_lesson_types lt on lt.id = se.lesson_type_id
              left join packages pk on pk.id = se.package_id
             where not coalesce(pk.no_syllabus, false)
               and coalesce(pk.grading_program_id, lt.grading_program_id) is not null
             group by se.student_id
            having count(distinct coalesce(pk.grading_program_id, lt.grading_program_id)) > 1) x)
      || ' swimmer(s). Until now each of them was shown ONE ladder, and the '
      || 'other turned up lower down the parent app labelled "the syllabus '
      || 'they were on before" — about a class they go to every week.' as detail
  union all
  select 2, 'swimmers on two packages that share a syllabus',
         (select count(*)::text from (
            select se.student_id,
                   coalesce(pk.grading_program_id, lt.grading_program_id) as pid
              from student_enrollments se
              join scheduler_lesson_types lt on lt.id = se.lesson_type_id
              left join packages pk on pk.id = se.package_id
             where not coalesce(pk.no_syllabus, false)
               and coalesce(pk.grading_program_id, lt.grading_program_id) is not null
             group by 1, 2
            having count(*) > 1) x)
      || ' swimmer/syllabus pair(s). These already drew from one progression — '
      || 'progress is stored per milestone, not per package — and still do. '
      || 'A normal package and a three-month promotion are one ladder.'
  union all
  select 3, 'the two functions cannot disagree',
         case when (select p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                     where n.nspname='public' and p.proname='student_syllabus_id')
                   like '%student_syllabus_ids%'
              then 'student_syllabus_id() is the first of the set, so the badge on a '
                || 'class list and the ladder under the name read the same'
              else 'NOT INSTALLED — tell Claude' end
  union all
  select 4, 'what the apps will draw',
         'program and milestones still mean the PRIMARY ladder, so a phone on '
      || 'last month''s build is untouched. tracks is new and carries every '
      || 'current ladder, primary first.'
  union all
  select 5, 'next',
         'Deploy the apps AFTER this. A swimmer on two syllabuses then shows both, '
      || 'and neither is called history.'
  ) z
 order by z.k;
