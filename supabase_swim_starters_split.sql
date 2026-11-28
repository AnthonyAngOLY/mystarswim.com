-- ════════════════════════════════════════════════════════════════════════
--  Swim Starters is its own syllabus again: A and B leave the Passport
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row-security guard is needed with it.
--
--  IT RE-CREATES NO FUNCTION. Not one. That is deliberate and it is the
--  reason this file exists at all instead of "re-run
--  supabase_swim_passport_split.sql" -- see the warning below.
--
--  Nothing to deploy with it. No app changes.
--
--  WHAT IT DOES
--  Moves stages A and B out of the Swim Passport into a syllabus of
--  their own called Swim Starters, closes the gap so Learn to Swim runs
--  1 to 6, and points every toddler lesson type at the new one.
--
--  WHY, IN ANTHONY'S WORDS
--  "A&B Levels are used mainly for lesson type specific Toddler
--  Classes, and Regular learn to swim starts with 1 and end on 6."
--  On one eight-stage ladder a toddler's parent is told their
--  two-year-old is on stage 1 of 8 with six to go. That is not what
--  they bought. Split, the same child is 1 of 2 on a ladder that ends
--  where their lessons end, and a Learn to Swim child starts at stage 1
--  rather than stage 3.
--
--  THE PRINTED PASSPORT DOES NOT CHANGE, and does not need to. It is
--  one book with both halves in it. Both syllabuses credit the same
--  one, so the app prints "Star Swim · Swim Passport v1.0" under each
--  and a parent can see they are two parts of one thing.
--
--  THIS HAS BEEN ROUND ONCE BEFORE, AND IT MATTERS
--  supabase_swim_passport_split.sql did this in October.
--  supabase_grading_bands.sql then undid it in favour of three bands on
--  one ladder, on the reasoning that every printed thing Star Swim has
--  is one book. That reasoning was sound about the paper and wrong
--  about the lessons: a band still counts inside an eight-stage
--  programme, and the lesson types are genuinely two different products
--  sold to two different families.
--
--  So this is the split again, kept, with the half of the bands file
--  that was right: Swim Basics (1-3) and Swim Strokes (4-6) stay as
--  bands inside the Passport. Swim Starters has no band, because with
--  two stages the syllabus IS the band and printing the name twice
--  helps nobody.
--
--  *** IF YOU EVER RE-RUN supabase_grading_bands.sql, RUN THIS FILE
--  AFTER IT. *** That file still carries the fold -- it is how the
--  October split was undone -- and running it puts every toddler back
--  on the eight-stage ladder without a word. Nothing is lost when it
--  does; this file puts it back. But the order matters, the same way
--  supabase_grading_roster_date.sql has to follow
--  supabase_grading_coach.sql.
--
--  *** DO NOT RUN supabase_swim_passport_split.sql INSTEAD OF THIS. ***
--  That file does the same data move AND re-creates student_grading().
--  Four later files have re-created it since -- bands, awards, friendly
--  names, and the syllabus switch, which is what puts "Previously on …"
--  on a parent's screen. Running the October file today would roll the
--  function back four generations, and nothing would say so: it
--  installs cleanly and the loss shows up as a feature that used to be
--  there yesterday.
--
--  NOTHING A COACH TICKED IS LOST. Ticks hang off tasks, tasks hang off
--  milestones, and the milestone rows themselves move -- ids intact. A
--  child who finished stage A this morning still holds stage A after
--  this runs.
--
--  AND THE EARLIER HALF STAYS VISIBLE. A Learn to Swim child who came
--  up through A and B keeps those badges on their parent's screen:
--  student_grading() already returns `also_earned` and `previous`, so
--  the old ladder is drawn beneath the current one with every tick on
--  the stage it was made on. That machinery is already installed and
--  this file does not touch it.
--
--  AFTERWARDS: supabase_swim_passport_wording.sql CANNOT BE RE-RUN as
--  it stands. It finds the passport by looking for one syllabus holding
--  both stage A and stage 6, and after this file no syllabus holds
--  both. It refuses loudly rather than doing nothing, which is the
--  right failure, but it is a refusal -- tell Claude if you need it
--  again. Its work is already in the task rows and they move with the
--  stages, so there is no reason to re-run it.
-- ════════════════════════════════════════════════════════════════════════


-- ─── Is what this file builds on actually here? ─────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'grading_milestones'
                    and column_name = 'band') then
    raise exception 'grading_milestones.band does not exist. Run supabase_grading_bands.sql first, then this file again.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'grading_milestones'
                    and column_name = 'label') then
    raise exception 'grading_milestones.label does not exist. Run supabase_grading_stage_labels.sql first, then this file again.';
  end if;
end $$;


do $$
declare
  v_pass   uuid;
  v_start  uuid;
  v_moved  integer;
  v_points integer;
  v_n      integer;
begin
  -- By its top stage, not by its name. A syllabus can be renamed in the
  -- admin screen at any time -- that is the whole point of the labels
  -- rule -- and a file that finds it by name stops working the day
  -- somebody does. Stage 6 is the Learn to Swim half whether or not A
  -- and B are still sitting on it, which is what makes this file safe
  -- to run a second time.
  select p.id into v_pass
    from grading_programs p
    join grading_milestones m on m.program_id = p.id
   where m.label = '6'
   order by p.sort_order, p.name
   limit 1;

  if v_pass is null then
    raise exception 'No syllabus here has a stage labelled 6, so there is nothing to split. Run supabase_swim_passport_syllabus.sql first, then this file again.';
  end if;

  -- ── The toddler half ─────────────────────────────────────────────────
  -- It may already exist and be switched off: supabase_grading_bands.sql
  -- folded it back in and left the row behind on purpose, because an
  -- older audit row may name it. Void, do not delete -- which means
  -- reviving it rather than making a second one with the same name.
  select id into v_start from grading_programs where name = 'Swim Starters';
  if v_start is null then
    insert into grading_programs (name, subtitle, sort_order, colour)
    values ('Swim Starters', 'Toddlers · with a parent', 2, '#2CBDBE')
    returning id into v_start;
    raise notice 'Created the Swim Starters syllabus.';
  else
    raise notice 'Reviving the existing Swim Starters syllabus.';
  end if;

  update grading_programs
     set is_active        = true,
         subtitle         = 'Toddlers · with a parent',
         sort_order        = 2,
         colour           = coalesce(colour, '#2CBDBE'),
         icon_path        = coalesce(icon_path, '/badges/ss-a-water-discovery.png'),
         description      = 'Stages A and B of the Swim Passport, done with a parent '
                         || 'in the water. Roughly 2½ to 5 years old. A child who is '
                         || 'ready moves on to the Swim Passport itself, often at 4 — '
                         || 'these two stages are where that readiness is built, not a '
                         || 'shorter version of the same ladder.',
         -- The same book. Both halves credit it, so the line the apps
         -- print under each syllabus is the same line.
         syllabus_body    = 'Star Swim',
         syllabus_name    = 'Swim Passport',
         syllabus_version = '1.0',
         syllabus_note    = 'Stages A and B of the Star Swim Swim Passport — the same '
                         || 'printed passport the Learn to Swim stages are in. Done '
                         || 'with a parent in the water. The stage names and the Swim '
                         || 'Starters grouping follow the YMCA of the USA swim lesson '
                         || 'framework. A stage lights up here when a Star Swim coach '
                         || 'has ticked every skill on it.'
   where id = v_start;

  -- ── Is there anything left to move? ──────────────────────────────────
  -- Everything from here to the end of the move is skipped on a second
  -- run, and everything AFTER it is not: the bands, the descriptions and
  -- the lesson types are set every time. A file that did nothing at all
  -- the second time would leave a toddler lesson type added next month
  -- pointed at the six-stage ladder, which is the exact thing this file
  -- exists to prevent.
  if not exists (select 1 from grading_milestones
                  where program_id = v_pass and label in ('A', 'B')) then
    raise notice 'Stages A and B are already off the Learn to Swim half. Nothing moved.';
  else

  -- ── Is there already a stage A over there? ───────────────────────────
  -- If both halves hold a stage with the same label, moving would
  -- collide on the (program_id, level_no) index and the whole file would
  -- roll back with a key violation and no explanation. It means
  -- somebody has seeded the passport a second time, and the two stage As
  -- are not interchangeable: one of them carries the ticks.
  if exists (select 1 from grading_milestones a
              where a.program_id = v_start
                and exists (select 1 from grading_milestones b
                             where b.program_id = v_pass and b.label = a.label)) then
    raise exception
      'Both syllabuses already hold a stage with the same label, so this passport '
      'has been seeded twice. Moving would merge two different stages that coaches '
      'have ticked separately. Stop and tell Claude which set is the real one; do '
      'not resolve it by deleting, because one of them has a child''s record on it.';
  end if;

  -- ── Move A and B across ──────────────────────────────────────────────
  -- The milestone ids do not change, so every tick, every earned stage
  -- and every certificate already recorded against them comes too.
  update grading_milestones
     set program_id = v_start,
         level_no   = case label when 'A' then 1 else 2 end,
         -- No band on a two-stage ladder: the syllabus is the band.
         band       = null
   where program_id = v_pass and label in ('A', 'B');
  get diagnostics v_moved = row_count;
  raise notice 'Moved % stage(s) to Swim Starters.', v_moved;

  -- ── Close the gap the move left ──────────────────────────────────────
  -- 3→1, 4→2 … 8→6, in ASCENDING order: each target is already free by
  -- the time it is wanted, so the (program_id, level_no) unique index is
  -- never momentarily violated. Descending would collide on the first
  -- row. supabase_grading_bands.sql goes the other way for the same
  -- reason, and gets it right in the opposite direction.
  for v_n in 3 .. 8 loop
    update grading_milestones
       set level_no = v_n - 2
     where program_id = v_pass and level_no = v_n;
  end loop;

  end if;   -- there was something to move

  -- ── The two bands that were right ────────────────────────────────────
  -- Off the printed back page, which groups 1-3 and 4-6. Set every time,
  -- so a stage added by hand later is banded by re-running this file.
  update grading_milestones m
     set band = case when m.level_no <= 3 then 'Swim Basics' else 'Swim Strokes' end
   where m.program_id = v_pass;

  update grading_programs
     set subtitle    = 'Learn to Swim',
         sort_order  = 3,
         description = 'Stages 1 to 6 of the Swim Passport, performed by the child '
                    || 'alone: from a first independent submersion to all four '
                    || 'strokes with turns, in two bands — Swim Basics (1–3) and '
                    || 'Swim Strokes (4–6). Children arriving from Swim Starters '
                    || 'often begin here at 4. Progression is competency-based, not '
                    || 'age-based.'
   where id = v_pass;

  -- ── Point the toddler lesson types at it ─────────────────────────────
  -- Done here rather than left as a note at the bottom, because the last
  -- time it was left as a note it was never done: Swim Starters sat with
  -- nobody on it until the bands file folded it back in.
  --
  -- Matched on the word "toddler" in the lesson type's name, which is
  -- Anthony's own rule for which classes these stages are for. It is a
  -- match on a name and it can be wrong; the last query says exactly
  -- which lesson types moved and which did not, and changing one back is
  -- a dropdown in Settings → Lesson Types that costs nothing and loses
  -- no ticks.
  update scheduler_lesson_types
     set grading_program_id = v_start
   where grading_program_id = v_pass
     and name ilike '%toddler%';
  get diagnostics v_points = row_count;
  raise notice 'Pointed % toddler lesson type(s) at Swim Starters.', v_points;

  raise notice 'Split complete: Swim Starters A–B, Swim Passport 1–6.';
end $$;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- One statement. The Supabase editor shows the result of the last
-- statement only.
--
-- Row 4 is the one to check before you close the tab: every lesson type
-- and which syllabus it is on. Anything in the wrong column is a
-- dropdown in Settings → Lesson Types, and no tick is lost either way.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'Swim Starters' as thing,
         coalesce((select string_agg(coalesce(m.label, m.level_no::text) || ' ' || m.name,
                                     '  ·  ' order by m.level_no)
                     from grading_programs p join grading_milestones m on m.program_id = p.id
                    where p.name = 'Swim Starters'),
                  'NOTHING — the move did not happen; do not stop here') as detail
  union all
  select 2, 'Swim Passport',
         coalesce((select string_agg(coalesce(m.label, m.level_no::text) || ' ' || m.name,
                                     '  ·  ' order by m.level_no)
                     from grading_programs p join grading_milestones m on m.program_id = p.id
                    where p.id = (select p2.id from grading_programs p2
                                   join grading_milestones m2 on m2.program_id = p2.id
                                  where m2.label = '6' limit 1)),
                  'NOTHING FOUND')
  union all
  select 3, 'the stages are numbered from 1 again',
         (select case when min(m.level_no) = 1 and max(m.level_no) = count(*)
                      then 'yes — 1 to ' || max(m.level_no)::text || ', no gap'
                      else 'NO: ' || min(m.level_no)::text || ' to ' || max(m.level_no)::text
                        || ' across ' || count(*)::text || ' stages. Tell Claude.' end
            from grading_milestones m
           where m.program_id = (select p2.id from grading_programs p2
                                  join grading_milestones m2 on m2.program_id = p2.id
                                 where m2.label = '6' limit 1))
  union all
  select 4, 'every lesson type, and the syllabus it is on',
         coalesce((select string_agg(lt.name || ' → ' || coalesce(p.name, 'NONE'),
                                     '  ·  ' order by lt.name)
                     from scheduler_lesson_types lt
                     left join grading_programs p on p.id = lt.grading_program_id
                    where lt.is_active is not false), 'no lesson types at all')
  union all
  select 5, 'ticks still standing after the move',
         (select count(*)::text from student_task_marks where removed_at is null)
      || ' tick(s) · '
      || (select count(*)::text from student_milestones where revoked_at is null)
      || ' stage(s) earned. The milestone rows moved with their ids, so these '
      || 'numbers should be exactly what they were before you ran this.'
  union all
  select 6, 'swimmers who will now see a previous syllabus',
         (select count(distinct sm.student_id)::text
            from student_milestones sm
            join grading_milestones m on m.id = sm.milestone_id
            join grading_programs p on p.id = m.program_id
           where sm.revoked_at is null and p.name = 'Swim Starters'
             and exists (select 1 from student_enrollments se
                          join scheduler_lesson_types lt on lt.id = se.lesson_type_id
                         where se.student_id = sm.student_id
                           and lt.grading_program_id is not null
                           and lt.grading_program_id <> p.id))
      || ' — Learn to Swim children who came up through A and B. Their badges '
      || 'are kept and drawn beneath the current ladder; nothing was undone.'
  union all
  select 7, 'next',
         'Nothing to deploy. Check row 4, fix any lesson type in Settings → '
      || 'Lesson Types → Graded on, and have a coach close the app fully and '
      || 'open it again.'
  ) z
 order by z.k;
