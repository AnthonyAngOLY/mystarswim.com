-- ════════════════════════════════════════════════════════════════════════
--  "Regular" becomes "Full-time"
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  It creates no table, so there is nothing for supabase_rls_guard.sql to
--  do after it.
--
--  WHY. shift_categories is the category on a SESSION — what kind of hour
--  this was and how it is paid. It is not the same thing as a person's
--  employment type, and the two are independent on purpose: a full-time
--  instructor picking up a part-time session in their off hours is
--  ordinary, and is paid at the part-time flat rate for it.
--
--  The timesheets are now organised by this column: one section per
--  category, each with its own roster and its own totals. That makes the
--  category NAME a heading somebody reads, and "Regular" did not say what
--  it meant. "Full-time" does.
--
--  THE NAMES ARE ANTHONY'S, NOT THE CODE'S. Nothing anywhere matches on
--  these strings — the sections are built from whatever rows are in this
--  table, in sort_order. Renaming one here renames it on every sheet, and
--  adding one (Pool party, ABC hours) gives it a section of its own with
--  no deploy. That is the whole design, and it is why this file renames
--  the row rather than teaching any screen a new word.
--
--  THE HAZARD THIS ALSO CLOSES. supabase_attendance_phase1_migration.sql
--  seeds ('Regular', 'Part-time') with `on conflict (name) do nothing`.
--  Once Regular is renamed there is no longer a conflict on that name, so
--  re-running phase 1 — which is meant to be safe — would quietly insert a
--  SECOND category called Regular, and sessions would start landing in it.
--  So this file does not only rename: if both names are present it folds
--  the stray back in and retires it. Re-run this after any phase 1 re-run.
-- ════════════════════════════════════════════════════════════════════════

do $$
declare
  v_full uuid;
  v_reg  uuid;
  v_moved integer := 0;
begin
  select id into v_full from shift_categories where name = 'Full-time';
  select id into v_reg  from shift_categories where name = 'Regular';

  if v_reg is not null and v_full is null then
    -- The ordinary case: rename in place, so every session keeps its id
    -- and nothing has to be moved.
    update shift_categories set name = 'Full-time' where id = v_reg;

  elsif v_reg is not null and v_full is not null then
    -- Both present, which means phase 1 was re-run after the rename.
    -- Move the sessions onto the real one and retire the stray rather
    -- than deleting it: a category with history behind it is not
    -- something to remove, and is_active keeps it off the dropdown.
    update shifts set category_id = v_full where category_id = v_reg;
    get diagnostics v_moved = row_count;
    update shift_categories
       set is_active = false,
           name = 'Regular (merged into Full-time)'
     where id = v_reg;
    raise notice 'Folded a stray Regular back in: % session(s) moved.', v_moved;
  end if;
end $$;

notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- ONE statement: the SQL editor shows the result of the last one only.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'the categories, in the order the sheets use' as thing,
         coalesce((select string_agg(name || ' (' || n || ')', '  ·  '
                                     order by sort_order, name)
                     from (select c.name, c.sort_order,
                                  (select count(*) from shifts s
                                    where s.category_id = c.id) as n
                             from shift_categories c
                            where c.is_active) x), 'NONE') as detail
  union all
  select 2, 'is anything still called Regular?',
         case when exists (select 1 from shift_categories
                            where name = 'Regular' and is_active)
              then 'YES — the rename did not take. Tell Claude.'
              else 'no — it is Full-time now' end
  union all
  select 3, 'sessions that lost their category',
         (select count(*)::text from shifts
           where category_id is not null
             and category_id not in (select id from shift_categories))
      || ' — this must be 0'
  union all
  select 4, 'next',
         'Nothing to run after this. The timesheets read these names '
      || 'straight from this table, so the sections rename themselves.'
  ) z
 order by z.k;
