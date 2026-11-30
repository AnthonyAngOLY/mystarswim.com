-- ════════════════════════════════════════════════════════════════════════
--  No parent in the water: wording the passport no longer uses
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row-security guard is needed with it.
--
--  Nothing to deploy with it. It changes stored text; no function moves.
--
--  WHY
--  Stages A and B were loaded when the printed passport described them
--  as parent-and-child lessons. It does not any more -- the current
--  Star_Swim_Passport_System.pdf reads "Water entry assisted" and
--  "Water exit assisted", and says nothing about a parent anywhere --
--  and the database was still carrying the older wording:
--
--    task       "Water entry parent & child together"
--    task       "Water exit parent & child together"
--    syllabus   subtitle "Toddlers · with a parent"
--    syllabus   descriptions and notes about a parent in the water
--
--  Which is how a coach's pad and a parent's phone came to describe a
--  lesson Star Swim does not teach.
--
--  "Assisted" is the passport's own word, and it is the better one: it
--  says the swimmer had help without saying whose. An instructor
--  assisting is the ordinary case.
--
--  NOTHING A COACH TICKED IS TOUCHED. A tick hangs off a task's id, not
--  its name, so renaming a task leaves every mark where it was. The
--  swimmer who was ticked for "Water entry parent & child together" is
--  ticked for "Water entry assisted" -- the same task, correctly named.
--
--  MATCHED ON THE WORDING, NOT ON AN ID. The ids differ between
--  databases and a stage can be renamed in the admin screen, so this
--  looks for the text it is replacing. A row already correct is not
--  matched and not touched, which is what makes the file safe to re-run.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.tables
                  where table_schema = 'public' and table_name = 'grading_tasks') then
    raise exception 'grading_tasks does not exist. Run supabase_grading_programs.sql first, then this file again.';
  end if;
end $$;


do $$
declare v_t integer; v_m integer; v_p integer;
begin
  -- ── The two tasks ────────────────────────────────────────────────────
  update grading_tasks
     set name = replace(name, 'parent & child together', 'assisted')
   where name like '%parent & child together%';
  get diagnostics v_t = row_count;
  raise notice 'Renamed % task(s).', v_t;

  -- ── Stage descriptions ───────────────────────────────────────────────
  update grading_milestones
     set description = 'Swim Starters · Introduces infants and toddlers to the '
                    || 'aquatic environment, with an instructor assisting '
                    || 'throughout.'
   where description like '%A parent is in the water throughout.%';
  get diagnostics v_m = row_count;
  raise notice 'Rewrote % stage description(s).', v_m;

  -- ── The syllabus itself ──────────────────────────────────────────────
  -- Set rather than matched for the subtitle, because what was there
  -- varies by how far through the files a database is -- "Toddlers ·
  -- with a parent" in one, "Toddler Swim with parents" in another.
  -- Anything naming a parent is wrong now, whichever it is.
  update grading_programs
     set subtitle = 'Toddlers'
   where subtitle ilike '%parent%';
  get diagnostics v_p = row_count;
  raise notice 'Rewrote % syllabus subtitle(s).', v_p;

  update grading_programs
     set description = 'Stages A and B of the Swim Passport, with an instructor '
                    || 'assisting in the water. Roughly 2½ to 5 years old. A '
                    || 'child who is ready moves on to the Swim Passport itself, '
                    || 'often at 4 — these two stages are where that readiness '
                    || 'is built, not a shorter version of the same ladder.'
   where description like '%done with a parent%'
      or description like '%with a parent in the water%';

  update grading_programs
     set description = 'Star Swim''s Learn to Swim ladder. Eight stages: A and B '
                    || 'with an instructor assisting, then 1 to 6 from a first '
                    || 'independent submersion to all four strokes with turns. '
                    || 'Progression is competency-based, not age-based.'
   where description like '%in the water with a parent%';

  update grading_programs
     set syllabus_note = replace(syllabus_note,
           'Done with a parent in the water.', 'Done with an instructor assisting.')
   where syllabus_note like '%Done with a parent in the water.%';

  update grading_programs
     set syllabus_note = replace(syllabus_note,
           'a first splash with a parent', 'a first assisted splash')
   where syllabus_note like '%a first splash with a parent%';
end $$;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- Row 1 is the one that matters: it looks for the word anywhere a
-- swimmer, a coach or a parent can read it. Anything but "none" means
-- somebody typed it back in, or a file this one does not know about put
-- it there.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'anything still naming a parent, anywhere on a syllabus' as thing,
         coalesce((
           select string_agg(x.what, '  ·  ' order by x.what) from (
             select 'task: ' || t.name as what from grading_tasks t
              where t.name ilike '%parent%'
             union
             select 'stage: ' || m.name from grading_milestones m
              where m.name ilike '%parent%' or coalesce(m.description,'') ilike '%parent%'
             union
             select 'syllabus: ' || p.name from grading_programs p
              where coalesce(p.subtitle,'') ilike '%parent%'
                 or coalesce(p.description,'') ilike '%parent%'
                 or coalesce(p.syllabus_note,'') ilike '%parent%') x),
           'none — nothing a coach or a family reads mentions a parent') as detail
  union all
  select 2, 'the two entry/exit tasks read as the passport prints them',
         coalesce((select string_agg(t.name, '  ·  ' order by t.name)
                     from grading_tasks t
                    where t.name ilike 'Water e%t%assisted%'), 'NOT FOUND')
  union all
  select 3, 'and every tick on them is still there',
         (select count(*)::text from student_task_marks k
            join grading_tasks t on t.id = k.task_id
           where k.removed_at is null and t.name ilike 'Water e%assisted%')
      || ' tick(s) on those two tasks. Renaming a task cannot lose one: a '
      || 'tick hangs off the task''s id, not its wording.'
  union all
  select 4, 'the toddler syllabus now reads',
         coalesce((select p.name || ' — ' || coalesce(p.subtitle, '(no subtitle)')
                     from grading_programs p
                    where exists (select 1 from grading_milestones m
                                   where m.program_id = p.id and m.label = 'A')
                    order by p.sort_order limit 1), 'no syllabus holds stage A')
  union all
  select 5, 'next',
         'Nothing to deploy. The apps read this text from the database, so a '
      || 'coach closing and reopening the app is enough.'
  ) z
 order by z.k;
