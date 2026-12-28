-- ════════════════════════════════════════════════════════════════════════
--  Retiring a venue: the weeks that already happened, and the tag
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES NO TABLE, so supabase_rls_guard.sql is not part of this
--  job. It adds one column to a table that already has row security and
--  it replaces one view.
--
--  RUN THIS BEFORE THE SCHEDULER BUILD THAT GOES WITH IT. The Hide
--  dialog writes pools.hide_history. Without the column PostgREST
--  refuses the whole PATCH, so hiding a pool fails with a schema error
--  and the venue stays open -- which reads as the button not working.
--
--
--  WHY
--  Hiding a pool was one button and no questions, and it left two things
--  undone.
--
--  THE WEEKS THAT ALREADY HAPPENED. Hiding the water hid every class
--  ever taught in it, back to the first one, because the weekly grid
--  draws only the pools that are switched on. That is right for a venue
--  that was typed in by mistake and wrong for one that was a year of
--  lessons, and nothing asked which of the two it was. hide_history is
--  that answer, kept on the pool so it can be changed afterwards.
--
--  Its default is `true`, which is exactly what hiding a pool does
--  today. A column whose default quietly changes the behaviour of every
--  pool already hidden would be this file deciding something the office
--  has not been asked.
--
--  THE TAG. A branch is a venue's tag -- CENTRO -- and archiving one
--  took it out of the branch selector and nowhere else. The scheduler
--  now derives the rest: a pool, a programme or a package tagged to an
--  archived branch is not live, wherever it is read, and restoring the
--  branch brings all of it back because nothing was written on the way
--  down.
--
--  The public website was the one place the app could not fix on its
--  own. public_schedule_preview joins pools and branches purely to
--  print a branch name, and filters on neither -- so the homepage went
--  on advertising this week's classes at a pool that had been closed and
--  under a branch that had been archived. An anon key reads that view;
--  there is no scheduler in the way of it. Both are checked below.
-- ════════════════════════════════════════════════════════════════════════


-- ─── 1. What happens to the weeks that already happened ─────────────────
--  true  (the default) -- hiding the pool hides its classes everywhere,
--        past weeks included. What hiding a pool has always done.
--  false -- weeks that have FINISHED still show those classes; this week
--        and anything ahead of it do not.
alter table pools
  add column if not exists hide_history boolean not null default true;

comment on column pools.hide_history is
  'When this pool is hidden: true hides its classes in finished weeks too, '
  'false keeps those weeks browsable. Ignored while the pool is active.';


-- ─── 2. The public website stops advertising a closed venue ─────────────
--  Column list, names and order are unchanged from
--  supabase_marked_full_migration.sql, which is what lets `create or
--  replace` work at all. The two coalesce() guards in the where clause
--  are the whole change: a pool with no branch, and a session with no
--  pool, are both still public, which is how they behave today.
create or replace view public_schedule_preview as
select
  s.weekday,
  s.start_minute,
  lpad((s.start_minute/60)::text,2,'0') || ':' || lpad((s.start_minute%60)::text,2,'0')
    as start_time,
  lpad(((s.start_minute + coalesce(s.duration_minutes,60))/60)::text,2,'0') || ':' ||
  lpad(((s.start_minute + coalesce(s.duration_minutes,60))%60)::text,2,'0')
    as end_time,
  lt.name  as lesson_type,
  b.name   as branch,
  case
    when s.marked_full                                    then 'full'
    when cap.max_cap <= 0                                 then 'available'
    when cnt.booked >= cap.max_cap                        then 'full'
    when cnt.booked::numeric / cap.max_cap >= 0.8         then 'limited'
    else 'available'
  end as status
from weekly_sessions s
join public_schedule_settings ps
  on ps.id = 1 and ps.enabled
join scheduler_lesson_types lt
  on lt.id = s.lesson_type_id
 and lt.id = any(ps.visible_lesson_type_ids)
left join pools    p on p.id = s.pool_id
left join branches b on b.id = p.branch_id
left join lateral (
  select count(*)::int as booked
  from weekly_session_students w
  where w.session_id = s.id
) cnt on true
left join lateral (
  select (coalesce(lt.students_per_instructor,0)
          * greatest(1,(select count(*) from session_instructors si
                        where si.session_id = s.id)))::int as max_cap
) cap on true
where s.week_start_date = date_trunc('week',(now() at time zone 'Asia/Kuala_Lumpur'))::date
  and (cardinality(ps.visible_branch_ids) = 0 or b.id = any(ps.visible_branch_ids))
  -- A closed pool, or a pool under an archived branch, is not on offer.
  and coalesce(p.is_active, true)
  and coalesce(b.is_active, true)
order by s.weekday, s.start_minute;

grant select on public_schedule_preview to anon;


-- ─── 3. Confirm ─────────────────────────────────────────────────────────
--  ONE statement. The SQL editor shows the result of the last one only,
--  so a block that ends in three selects reports one of them and the
--  other two are simply not there.
select part, state from (
  select 1 as n, 'the column is there' as part,
         case when exists (
                select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'pools'
                   and column_name = 'hide_history')
              then 'yes' else 'MISSING — the Hide dialog will fail' end as state
  union all
  select 2, 'hidden pools keeping their history',
         coalesce((select string_agg(name, ', ' order by name) from pools
                    where is_active = false and hide_history = false),
                  'none — every hidden pool is hidden in past weeks too')
  union all
  select 3, 'the public schedule now checks both flags',
         case when (select count(*) from regexp_matches(
                      pg_get_viewdef('public_schedule_preview'::regclass),
                      'is_active', 'g')) >= 2
              then 'yes' else 'MISSING — rerun section 2' end
  union all
  select 4, 'classes this week at a closed venue (were public, now are not)',
         (select count(*)::text
            from weekly_sessions s
            left join pools    p on p.id = s.pool_id
            left join branches b on b.id = p.branch_id
           where s.week_start_date
                 = date_trunc('week',(now() at time zone 'Asia/Kuala_Lumpur'))::date
             and (p.is_active = false or b.is_active = false))
) q order by n;
