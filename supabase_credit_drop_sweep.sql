-- ════════════════════════════════════════════════════════════════════════
--  Every swimmer whose credits and classes do not add up
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. It READS ONLY. It
--  creates nothing and changes nothing. Run it as often as you like.
--
--  WHAT IT IS LOOKING FOR
--  One swimmer was found a credit short: four credits taken for three
--  classes. This asks the same question of everybody at once.
--
--  THE ARITHMETIC, FOR EVERY SWIMMER
--      credits taken  -  credits put back   should equal   classes that
--                                                          consume one
--
--  Attended takes a credit. Absent takes a credit -- the water was
--  booked either way. Cancelled takes none. Un-marking a class puts one
--  back. So every deduction in the ledger should answer to a class on
--  the record, and this lists the swimmers where it does not.
--
--  WHICH WAY ROUND MATTERS, AND THEY ARE NOT THE SAME FAULT
--    SHORT  -- more taken than there are classes. The swimmer has been
--              charged for a lesson that is not on their record. This is
--              the one that costs a customer money and the one to fix.
--    OVER   -- classes marked with no credit taken. Usually a class
--              marked while the swimmer had no balance row at all, or
--              one marked before the credit rule moved into the
--              database. It costs the centre, not the customer.
--
--  WHAT IT CANNOT TELL YOU, AND SAYS SO
--  A class that was marked and then DELETED leaves its deduction behind
--  with no row to answer for it, and reads here exactly like a double
--  deduction. Both are worth looking at; they are not the same thing,
--  and this file does not pretend to tell them apart. Section 3 of
--  supabase_swimmer_credit_audit.sql, run on one name, does.
--
--  AND IT IS BLIND BEFORE THE LEDGER EXISTED. A centre that moved its
--  credit rule into the database part-way through has classes older than
--  any ledger row. Those swimmers read as OVER for a reason that is
--  history rather than a fault. The last line of the result says how
--  many classes are older than the first ledger row, so the number can
--  be read with that in mind.
-- ════════════════════════════════════════════════════════════════════════

with
-- ─── What the ledger says moved, per swimmer ───────────────────────────
-- Split three ways, because "positive" is not "bought": un-marking a
-- class returns a credit and lands beside a purchase as a plain +1.
led as (
  select cp.student_id,
         sum(case when cp.credits_added < 0
                  then -cp.credits_added else 0 end)                 as taken,
         sum(case when cp.credits_added > 0
                   and coalesce(cp.source,'') like 'attendance%'
                  then cp.credits_added else 0 end)                  as returned,
         sum(case when cp.credits_added > 0
                   and coalesce(cp.source,'') not like 'attendance%'
                  then cp.credits_added else 0 end)                  as bought,
         count(*) filter (where cp.credits_added < 0)                as n_taken,
         min(cp.purchase_date)                                       as first_move
    from credit_purchases cp
   group by cp.student_id
),

-- ─── What the classes say should have moved ────────────────────────────
cls as (
  select wss.student_id,
         count(*) filter (where coalesce(wss.attendance_status,'pending')
                                in ('attended','absent')
                            and ws.cancelled_at is null)             as consuming,
         count(*) filter (where coalesce(wss.attendance_status,'pending') = 'attended'
                            and ws.cancelled_at is null)             as attended,
         count(*) filter (where coalesce(wss.attendance_status,'pending') = 'absent'
                            and ws.cancelled_at is null)             as absent,
         min((ws.week_start_date + (ws.weekday - 1))::date)          as first_class
    from weekly_session_students wss
    join weekly_sessions ws on ws.id = wss.session_id
   group by wss.student_id
),

joined as (
  select s.id,
         s.name,
         coalesce(s.is_active, true)                                 as is_active,
         'AC-' || upper(left(replace(s.account_id::text,'-',''), 6)) as account_no,
         s.guardian_name,
         s.guardian_phone,
         coalesce(l.taken, 0)                                        as taken,
         coalesce(l.returned, 0)                                     as returned,
         coalesce(l.bought, 0)                                       as bought,
         coalesce(l.n_taken, 0)                                      as n_taken,
         coalesce(c.consuming, 0)                                    as consuming,
         coalesce(c.attended, 0)                                     as attended,
         coalesce(c.absent, 0)                                       as absent,
         l.first_move,
         c.first_class,
         (select coalesce(sum(b.remaining_balance), 0)
            from student_credit_balances b where b.student_id = s.id) as balance
    from students s
    left join led l on l.student_id = s.id
    left join cls c on c.student_id = s.id
),

-- (taken - returned) is what the ledger says was consumed. `consuming`
-- is what the class record says should have been. The gap is the fault.
gap as (
  select j.*,
         (j.taken - j.returned)                      as net_consumed,
         (j.taken - j.returned) - j.consuming        as diff
    from joined j
),

-- A swimmer with no ledger row and no class is simply new. Listing
-- every one of those would bury the handful that matter.
offenders as (
  select * from gap
   where diff <> 0
     and not (taken = 0 and returned = 0 and consuming = 0)
),

-- How much of this is history rather than fault.
blind as (
  select count(*) as n
    from weekly_session_students wss
    join weekly_sessions ws on ws.id = wss.session_id
   where coalesce(wss.attendance_status,'pending') in ('attended','absent')
     and (ws.week_start_date + (ws.weekday - 1))::date
         < coalesce((select min(purchase_date) from credit_purchases), date '1900-01-01')
),

tot as (
  select
    (select count(*) from offenders)                                  as n_off,
    (select count(*) from offenders where diff > 0)                   as n_short,
    (select count(*) from offenders where diff < 0)                   as n_over,
    (select coalesce(sum(diff), 0) from offenders where diff > 0)     as c_short,
    (select coalesce(-sum(diff), 0) from offenders where diff < 0)    as c_over,
    (select count(*) from students)                                   as n_students,
    (select n from blind)                                             as n_blind
)

-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  select 1 as ord, '' as sortkey, '1 · the answer' as part,
         case when t.n_off = 0 then 'NOTHING IS OUT' else 'SWIMMERS TO LOOK AT' end as item,
         case when t.n_off = 0
              then 'Every one of the ' || t.n_students || ' swimmers on file has credits '
                || 'and classes that add up. Nobody has been charged for a lesson that '
                || 'is not on their record.'
              else t.n_off || ' of ' || t.n_students || ' swimmers do not add up. '
                || t.n_short || ' are SHORT by ' || t.c_short || ' credit(s) between them '
                || '— charged for lessons not on their record, and the ones to put right. '
                || t.n_over || ' are OVER by ' || t.c_over || ' credit(s) — classes marked '
                || 'with no credit taken, which costs the centre rather than the customer.'
         end as detail
    from tot t

  union all
  select 2, '', '1 · the answer', 'Before the ledger existed',
         case when t.n_blind = 0
              then 'Every class on record is covered by the ledger, so nothing below '
                || 'is explained by history.'
              else t.n_blind || ' class(es) were taught before the first ledger row was '
                || 'written. Those classes have no deduction behind them and never will, '
                || 'so some of the OVER rows below are history rather than fault.'
         end
    from tot t

  -- ── SHORT: charged for a lesson not on the record ───────────────────
  union all
  select 100, lpad((1000 - o.diff)::text, 6, '0') || o.name,
         '2 · SHORT — charged too much', o.name,
         o.account_no || ' · ' || coalesce(o.guardian_name, 'no guardian on file')
      || coalesce(' · ' || o.guardian_phone, '')
      || ' · SHORT BY ' || o.diff || ' credit(s)'
      || ' · balance now ' || o.balance
      || ' · ' || o.n_taken || ' deduction(s) worth ' || o.taken
      || ', ' || o.returned || ' put back, against '
      || o.consuming || ' class(es) that take one ('
      || o.attended || ' attended, ' || o.absent || ' absent)'
      || case when o.is_active then '' else ' · ARCHIVED' end
    from offenders o
   where o.diff > 0

  -- ── OVER: classes marked with no credit taken ───────────────────────
  union all
  select 200, lpad((1000 + o.diff)::text, 6, '0') || o.name,
         '3 · OVER — classes with no credit taken', o.name,
         o.account_no || ' · ' || coalesce(o.guardian_name, 'no guardian on file')
      || ' · OVER BY ' || (-o.diff) || ' credit(s)'
      || ' · balance now ' || o.balance
      || ' · ' || o.taken || ' taken, ' || o.returned || ' put back, against '
      || o.consuming || ' class(es) that take one'
      || coalesce(' · first class ' || o.first_class, '')
      || coalesce(' · first ledger row ' || o.first_move, ' · no ledger row at all')
      || case when o.is_active then '' else ' · ARCHIVED' end
    from offenders o
   where o.diff < 0

  union all
  select 300, '', '4 · what to do next',
         case when t.n_short = 0 then 'Nothing is short' else 'For each SHORT swimmer' end,
         case when t.n_short = 0
              then 'No customer has been charged for a lesson that is not on their record.'
              else 'Run supabase_swimmer_credit_audit.sql with their name to see the '
                || 'ledger a row at a time and find the date carrying more deductions '
                || 'than it has classes. Then put the credit back with credit_move(), '
                || 'which writes a ledger row and moves the balance together — never by '
                || 'typing a number into the balance, which is how the two came apart.'
         end
    from tot t

) t order by ord, sortkey;
