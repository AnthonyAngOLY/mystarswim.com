-- ════════════════════════════════════════════════════════════════════════
--  One swimmer, everything that happened, in the order it happened
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. It READS ONLY. It
--  creates nothing and changes nothing. Run it as often as you like.
--
--  SET THE NAME ON ONE LINE, under THE SWIMMER below.
--
--  WHY THIS EXISTS AND NOT JUST THE AUDIT
--  supabase_swimmer_credit_audit.sql answers "does it add up". It groups
--  by kind — the money, the credits, the classes — which is right for
--  that question and useless for this one: "what happened between
--  Thursday and Sunday, and in what order".
--
--  This is the same facts on one timeline, to the minute, with nothing
--  grouped. A credit movement, a class being marked, a class being
--  un-marked, a correction: every one of them is a line, with the clock
--  reading beside it.
--
--  WHAT IT CAN SETTLE
--  Whether a swimmer attended another class between a report being run
--  and a correction being applied. Whether a credit was put back twice —
--  once by hand from the office and once by a file — which looks
--  identical to a missing deduction when you only see the totals.
--  Whether a class was marked, un-marked and marked again, and by whom.
--
--  THE DATE ON A LEDGER ROW IS THE DAY THE MARK WAS MADE, not the day
--  the class ran. credit_move stamps purchase_date with the Malaysian
--  date at the moment it writes. So a class on 2 December marked on 4
--  December is a 4 December ledger row, and the two will not line up by
--  eye. This file prints created_at, which is the real moment, and the
--  class date separately where it knows it.
--
--  EVERY TIME HERE IS IPOH TIME. The editor renders a timestamp in UTC,
--  which turns ten to eleven in the morning into 02:50 and reads either
--  as nonsense or as a second mystery to chase.
-- ════════════════════════════════════════════════════════════════════════

with
-- ─── THE SWIMMER ────────────────────────────────────────────────────────
params as (
  select 'Kuan Shao Cong'::text as swimmer_name
),

target as (
  select s.* from students s, params p
   where s.name ilike '%' || p.swimmer_name || '%'
),

-- ─── Every credit movement, with the moment it was written ─────────────
moves as (
  select cp.created_at                                   as at,
         cp.purchase_date                                as stamped,
         cp.credits_added                                as n,
         coalesce(cp.source, '')                         as source,
         coalesce(cp.notes, '')                          as notes
    from credit_purchases cp
   where cp.student_id in (select id from target)
),

-- ─── Every class, and when somebody marked it ──────────────────────────
-- marked_at is only written by mark_attendance -- the coach's app, and
-- the office's poolside screen. A class set through the session dialog
-- carries no marked_at, which is itself worth seeing: a blank here
-- beside a deduction in the ledger says which path was used.
marks as (
  select wss.marked_at                                        as at,
         (ws.week_start_date + (ws.weekday - 1))::date        as class_date,
         ws.start_minute                                      as mins,
         coalesce(wss.attendance_status, 'pending')           as status,
         coalesce(e.full_name, '')                            as who,
         ws.cancelled_at is not null                          as cancelled
    from weekly_session_students wss
    join weekly_sessions ws on ws.id = wss.session_id
    left join admin_employees e on e.id = wss.marked_by_crew_id
   where wss.student_id in (select id from target)
),

-- ─── And whatever the audit log holds about those sessions ─────────────
-- correct_shift_times and the leave corrections write here. It is the
-- only record of a roster that moved.
logs as (
  select al.at,
         al.table_name,
         al.action,
         coalesce(e.full_name, '')                            as who
    from audit_log al
    left join admin_employees e on e.id = al.actor
   where al.record_id in (
           select wss.session_id::text
             from weekly_session_students wss
            where wss.student_id in (select id from target))
      or al.record_id in (select id::text from target)
),

tz as (select 'Asia/Kuala_Lumpur'::text as z)

-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select happened, what, detail from (

  select 0 as ord, ''::text as sortkey,
         ''::text as happened,
         'NO SWIMMER OF THAT NAME' as what,
         'Nothing matched the name at the top of this file. Check the spelling, '
      || 'or use less of it — the match is loose and case-blind.' as detail
   where not exists (select 1 from target)

  union all
  select 1, '', '', 'TIMELINE FOR',
         (select string_agg(t.name || '  (balance now '
                   || coalesce((select sum(b.remaining_balance)::text
                                  from student_credit_balances b
                                 where b.student_id = t.id), '0') || ')', ' / ')
            from target t)
   where exists (select 1 from target)

  -- ── A credit moved ───────────────────────────────────────────────────
  union all
  select 5,
         to_char(m.at at time zone (select z from tz), 'YYYY-MM-DD HH24:MI:SS'),
         to_char(m.at at time zone (select z from tz), 'DD Mon  HH24:MI'),
         case when m.n > 0 then 'CREDIT BACK  +' || m.n
                           else 'CREDIT TAKEN  ' || m.n end,
         m.source || ' — ' || m.notes
      || case when m.stamped <> (m.at at time zone (select z from tz))::date
              then '   [ledger date ' || to_char(m.stamped, 'DD Mon') || ']'
              else '' end
    from moves m

  -- ── A class was marked ───────────────────────────────────────────────
  union all
  select 5,
         to_char(k.at at time zone (select z from tz), 'YYYY-MM-DD HH24:MI:SS'),
         to_char(k.at at time zone (select z from tz), 'DD Mon  HH24:MI'),
         'CLASS MARKED  ' || upper(k.status),
         'the ' || to_char(k.class_date, 'DD Mon') || ' '
      || to_char((k.mins || ' minutes')::interval, 'HH24:MI') || ' class'
      || case when k.who <> '' then '   by ' || k.who
              else '   from the office (no coach recorded)' end
    from marks k
   where k.at is not null

  -- A class standing as attended with NO mark time went through the
  -- session dialog rather than the register. Worth seeing: it is the
  -- path that used to take a credit twice.
  union all
  select 5,
         to_char(k.class_date, 'YYYY-MM-DD') || ' ~',
         to_char(k.class_date, 'DD Mon') || '  —',
         'CLASS IS  ' || upper(k.status),
         'the ' || to_char(k.class_date, 'DD Mon') || ' '
      || to_char((k.mins || ' minutes')::interval, 'HH24:MI') || ' class'
      || case when k.cancelled then '   CANCELLED' else '' end
      || '   no mark time recorded — set from the session dialog, not the register'
    from marks k
   where k.at is null
     and coalesce(k.status, 'pending') <> 'pending'

  -- ── Something was logged against them ────────────────────────────────
  union all
  select 5,
         to_char(g.at at time zone (select z from tz), 'YYYY-MM-DD HH24:MI:SS'),
         to_char(g.at at time zone (select z from tz), 'DD Mon  HH24:MI'),
         'LOGGED  ' || upper(g.action),
         'on ' || g.table_name
      || case when g.who <> '' then '   by ' || g.who else '' end
    from logs g

  -- ── And the sum of it ────────────────────────────────────────────────
  union all
  select 9, 'zzzz', '', 'WHERE THAT LEAVES IT',
         (select
            (select coalesce(sum(n), 0) from moves
              where n > 0 and source not like 'attendance%') || ' bought, '
         || (select coalesce(-sum(n), 0) from moves where n < 0) || ' taken, '
         || (select coalesce(sum(n), 0) from moves
              where n > 0 and source like 'attendance%') || ' put back  =  balance '
         || (select coalesce(sum(n), 0) from moves)
         || '.   Against '
         || (select count(*) from marks
              where status in ('attended','absent') and not cancelled)
         || ' class(es) that take one.')
   where exists (select 1 from moves)

-- ORDERED BY THE CLOCK, NOT BY KIND. Every event above carries the same
-- ord so the sort key decides: a credit moving, a class being marked and
-- a line in the log interleave the way they actually happened. Grouped
-- by kind they are three lists, and the question this file exists for --
-- what happened between Thursday and Sunday -- cannot be read off three
-- lists without a pencil.
) t order by ord, sortkey;
