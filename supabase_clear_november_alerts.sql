-- ════════════════════════════════════════════════════════════════════════
--  Clear November: the first month, settled in one go
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates nothing, so no row-security guard is needed with it.
--
--  WHY
--  November 2026 was the first month this system ran. Coaches did not
--  know the app yet, the check-out window was thirty minutes rather than
--  an hour, the no-check-in alert fired before anybody was even late,
--  and two of those were faults in the platform rather than in anybody's
--  timekeeping. Fifty-odd alerts came out of it and reviewing them one
--  at a time would be a day spent reaching the same answer every time.
--
--  Anthony's decision: settle the lot at no deduction and have the list
--  start honest in December.
--
--  WHAT IT DOES NOT DO, DELIBERATELY
--  Nothing is deleted, and no session changes. A cleared alert keeps its
--  kind, its date, the reason the coach gave and the minutes it was
--  raised over -- the Exceptions table in the report still shows every
--  one of them. What changes is that they stop being outstanding.
--
--  It touches only alerts that are still OPEN. One already settled keeps
--  whatever was decided about it, including a deduction: this is a
--  clearance, not a reversal.
--
--  THE DATES ARE LITERAL AND THERE ARE TWO OF THEM. Change both if you
--  ever want another month, and read the confirm block before you do --
--  a range typed once and used twice is how a clearance meant for one
--  month quietly settles a year.
--
--  BY THE SESSION'S DATE, NOT THE ALERT'S. An alert raised at one
--  minute past midnight on 1 December belongs to the 30 November session
--  that caused it, which is what "November" means to the office.
--
--  WHO CLEARED IT WILL READ AS BLANK, and that is the truth. The trigger
--  that stamps a name takes it from the signed-in person, and the SQL
--  editor has no session. The remark below is what says who and why.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── What is about to be cleared ────────────────────────────────────────
-- Kept so the confirm block can report it after the update has made it
-- untrue. A temp table, so it goes when the session does.
create temp table _clearing on commit drop as
select a.id, a.type, s.shift_date, s.crew_id
  from alerts a
  join shifts s on s.id = a.shift_id
 where a.status = 'open'
   and s.shift_date between date '2026-11-01' and date '2026-11-30';


update alerts a
   set status            = 'resolved',
       resolution_action = 'bulk_cleared',
       pay_treatment     = 'none',
       remark            = coalesce(
         a.remark,
         'Cleared in the November 2026 clean-up: first month on the system, '
         || 'coaches still learning it, and two platform faults of our own '
         || '(a 30-minute check-out window, and the no-check-in alert firing '
         || 'before anybody was late). Settled at no deduction by decision of '
         || 'the centre owner.'),
       resolved_at       = now()
  from _clearing c
 where a.id = c.id;


commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (
  select 1 as ord, 'cleared' as part, 'alerts settled at no deduction' as item,
         (select count(*)::text from alerts
           where resolution_action = 'bulk_cleared') as detail
  union all
  select 2, 'cleared', 'by kind',
         coalesce((select string_agg(k.t || ' × ' || k.n::text, '  ·  '
                                     order by k.n desc)
                     from (select a.type as t, count(*) as n
                             from alerts a
                            where a.resolution_action = 'bulk_cleared'
                            group by a.type) k), 'none')
  union all
  select 3, 'left open', 'November 2026',
         (select count(*)::text from alerts a join shifts s on s.id = a.shift_id
           where a.status = 'open'
             and s.shift_date between date '2026-11-01' and date '2026-11-30')
      || ' -- should be 0'
  union all
  select 4, 'left open', 'everything else, untouched',
         (select count(*)::text from alerts a join shifts s on s.id = a.shift_id
           where a.status = 'open'
             and s.shift_date not between date '2026-11-01' and date '2026-11-30')
      || ' alert(s) still outstanding, from December onward'
  union all
  -- NOTHING WAS LOST. The point of saying so here is that a clearance
  -- looks like a deletion from the outside, and somebody will ask.
  select 5, 'kept', 'the record of what happened',
         'Every cleared alert keeps its kind, its date, the coach''s reason and '
      || 'the minutes it was raised over. The report''s Exceptions table still '
      || 'lists all of them; they are simply no longer outstanding.'
  union all
  select 6, 'next', 'nothing',
         'No deploy. Refresh Attendance -> Alerts and November is off the open list.'
) t order by ord;
