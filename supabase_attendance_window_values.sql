-- ════════════════════════════════════════════════════════════════════════
--  The two settings the last file did not actually move
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--  It creates no table, so no row-security guard is needed with it.
--
--  RUN supabase_attendance_windows.sql FIRST. This finishes its job.
--
--  WHAT WENT WRONG
--  That file moved each setting only if it still held the value the file
--  was replacing -- "set grace to 10 where grace is 5" -- so that a
--  re-run could not walk over a later decision by the office. The idea
--  is right. The assumption was not: it assumed this database still held
--  the shipped defaults, and it does not.
--
--  reason_edit_window_min was 5, not 2. So the clause matched nothing
--  and the window stayed at five minutes while the confirm block, the
--  phone and the hand-off all said a day. Anthony asked for 24 hours. He
--  is getting five minutes.
--
--  So this file sets that one OUTRIGHT. Re-running it re-applies what he
--  asked for, which is the correct behaviour for a file whose whole
--  purpose is to carry a decision he made.
--
--  AND THE ONE THAT MATTERS MORE
--  no_checkin_alert_min on this database is 5. Grace is now 10. The
--  office is therefore told "nobody has checked in" FIVE MINUTES BEFORE
--  THE COACH IS EVEN LATE.
--
--  It is not cosmetic. A coach who taps at eight minutes past is on
--  time -- late_min is 0, no late alert is raised -- but the scan has
--  already raised a no_checkin against them, and the punch function then
--  closes it with resolution_action = 'checked_in_late'. The record ends
--  up saying a punctual coach checked in late, and somebody in the
--  office spent the three minutes in between wondering where they were.
--
--  Raising grace to 10 is what exposed it. At five minutes of grace the
--  two were equal and the alert landed exactly as the grace expired,
--  which was tight but not wrong.
--
--  THE FIX IS A FLOOR, NOT A FIXED NUMBER. greatest() keeps a larger
--  setting if the office has chosen one, and lifts a too-small one to
--  five minutes past the end of grace -- which is the gap the shipped
--  defaults had (15 against 10... in fact against 5, so a ten-minute
--  gap; five is the tighter, more useful choice now that grace is
--  longer). A check constraint then makes the mistake unrepeatable:
--  an alert threshold below grace is refused by the database, not by
--  whoever happens to read the settings screen next.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── 1. A day to explain, as asked ──────────────────────────────────────
-- Set, not matched. See the header: matching is what left it at five.
update attendance_settings set reason_edit_window_min = 1440 where id;


-- ─── 2. The office is not told before the coach is late ─────────────────
-- A floor, so an office that has deliberately set this wider keeps it.
update attendance_settings
   set no_checkin_alert_min = greatest(no_checkin_alert_min, grace_min + 5)
 where id;


-- ─── 3. And it cannot drift back ────────────────────────────────────────
-- Added AFTER the update above, because a constraint the current row
-- violates refuses to install and takes the whole file with it.
--
-- Written as >= rather than >: equal means the alert lands the moment
-- grace expires, which is tight but honest. Below is the broken case.
alter table attendance_settings
  drop constraint if exists attendance_settings_alert_after_grace;
alter table attendance_settings
  add constraint attendance_settings_alert_after_grace
  check (no_checkin_alert_min >= grace_min);

comment on constraint attendance_settings_alert_after_grace
  on attendance_settings is
  'The no-check-in alert cannot be raised before the coach is even late. '
  'With grace at 10 and this at 5, a coach who tapped at 8 minutes past '
  'was on time and still had an alert raised and then closed against '
  'them as "checked in late".';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (
  select 1 as ord, 'setting' as part, 'late after' as item,
         grace_min || ' min of grace' as detail
    from attendance_settings where id
  union all
  select 2, 'setting', 'office told of no check-in',
         no_checkin_alert_min || ' min after the start'
    from attendance_settings where id
  union all
  select 3, 'check', 'the alert comes after grace, not before',
         case when (select no_checkin_alert_min >= grace_min
                      from attendance_settings where id)
              then 'yes, by ' || (select no_checkin_alert_min - grace_min
                                    from attendance_settings where id) || ' min'
              else 'NO -- a punctual coach will be alerted on' end
  union all
  select 4, 'setting', 'reason may be changed for',
         case when reason_edit_window_min >= 1440
              then (reason_edit_window_min / 1440) || ' day(s)'
              else reason_edit_window_min || ' min -- NOT the day that was asked for' end
    from attendance_settings where id
  union all
  select 5, 'guard', 'an alert before grace is now refused',
         case when exists (select 1 from pg_constraint
                            where conname = 'attendance_settings_alert_after_grace')
              then 'yes' else 'NO' end
  union all
  select 6, 'next', 'nothing further in SQL',
         'The punch function and the phone build are deployed elsewhere -- '
      || 'the Edge Functions editor and Netlify. Neither is SQL.'
) t order by ord;
