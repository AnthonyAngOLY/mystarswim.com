-- ════════════════════════════════════════════════════════════════════════
--  One swimmer, every credit movement, and where the arithmetic parted
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. It READS ONLY. It
--  creates nothing, changes nothing and can be run as often as you like.
--
--  WHO IT IS ABOUT
--  Set at the top, in one place: the single line under THE SWIMMER. It
--  is currently set to LIM YU ZHE, the family whose duplicate invoice and
--  receipt were settled in December. It is not about any one swimmer --
--  change that line and it answers the same questions for anybody.
--
--  CHANGE THE LINE, NOT THE RUN. This file has twice been run with a
--  name left over from the swimmer before, which answers confidently
--  about the wrong child and reads exactly like an answer about the
--  right one. Section 1 prints the name it actually found, at the top of
--  the output: read it before you read anything else.
--
--  WHAT IT ANSWERS, IN THE ORDER ASKED
--    1  Who this is, and what they are enrolled on.
--    2  What was invoiced, what was paid, when, and by what method.
--    3  What credits were issued, from which payment, and when.
--    4  Every credit movement there has ever been, as a running balance.
--    5  Every class: scheduled, attended, absent, still unmarked.
--    6  Every replacement: asked for, placed, cancelled, or still hanging.
--    7  The arithmetic, with the difference named if there is one.
--
--  WHY THE LEDGER AND THE BALANCE ARE BOTH READ
--  credit_purchases is the ledger: one row for every credit that ever
--  moved, purchase and attendance alike. student_credit_balances is a
--  running total kept beside it so a screen does not have to add the
--  ledger up on every paint.
--
--  Two records of one number. Section 7 subtracts them. If they agree,
--  the balance on the screen is the truth and the explanation is in the
--  ledger -- a class marked, a credit never issued, a purchase entered
--  once instead of twice. If they DISAGREE, the screen is wrong and the
--  ledger is right, because the ledger is what was written at the time.
--
--  A NOTE ON WHAT CONSUMES A CREDIT
--  Both 'attended' and 'absent' take one. That is the centre's rule and
--  it is deliberate: the water was booked either way. Returning a mark
--  to 'pending' gives the credit back. A cancelled class takes nothing.
--  A training programme takes nothing -- it is bought by the month.
--
--  So a swimmer down a credit with nothing in the attendance list is
--  nearly always a class marked and then the row deleted, which section
--  4 shows and section 5 cannot.
--
--  EVERY TIME IN THIS FILE IS IPOH TIME. The database stores timestamps
--  with a zone and the SQL editor renders them in UTC, so a class marked
--  at ten to eleven in the morning prints as 02:50 and reads as nonsense
--  -- or worse, as a second discrepancy to chase. Each one here is
--  converted to Asia/Kuala_Lumpur, including the test for whether a
--  class has happened yet.
-- ════════════════════════════════════════════════════════════════════════

with
-- ─── THE SWIMMER ────────────────────────────────────────────────────────
-- By name. Change this one line to ask about somebody else. It matches
-- loosely and case-blind, so 'kuan shao' is enough; if two swimmers
-- match, section 1 lists both and you can narrow it.
params as (
  select 'Lim Yu Zhe'::text as swimmer_name
),

target as (
  select s.*
    from students s, params p
   where s.name ilike '%' || p.swimmer_name || '%'
),

-- The lesson types this swimmer holds a balance or a ledger row on.
-- Taken from the records rather than from the enrolment, because a
-- credit can sit against a lesson type somebody has since moved off,
-- and that credit is exactly the kind that goes missing.
lts as (
  select distinct lt_id from (
    select cp.lesson_type_id as lt_id from credit_purchases cp
     where cp.student_id in (select id from target)
    union
    select b.lesson_type_id from student_credit_balances b
     where b.student_id in (select id from target)
    union
    select e.lesson_type_id from student_enrollments e
     where e.student_id in (select id from target)
  ) u where lt_id is not null
),

-- ─── 4. The ledger, with a running balance down the page ───────────────
ledger as (
  select cp.id,
         cp.purchase_date,
         cp.created_at,
         cp.lesson_type_id,
         cp.credits_added,
         cp.source,
         cp.notes,
         sum(cp.credits_added) over (
           partition by cp.student_id, cp.lesson_type_id
           order by cp.purchase_date, cp.created_at, cp.id
           rows between unbounded preceding and current row) as running
    from credit_purchases cp
   where cp.student_id in (select id from target)
),

-- ─── 5. Every class this swimmer has ever been put in ──────────────────
classes as (
  select ws.week_start_date,
         (ws.week_start_date + (ws.weekday - 1))::date as class_date,
         ws.weekday,
         ws.start_minute,
         ws.duration_minutes,
         ws.cancelled_at,
         ws.cancelled_reason,
         ws.lesson_type_id,
         coalesce(wss.attendance_status, 'pending') as status,
         wss.is_replacement,
         wss.replacement_from,
         wss.marked_at,
         wss.remark
    from weekly_session_students wss
    join weekly_sessions ws on ws.id = wss.session_id
   where wss.student_id in (select id from target)
),

-- ─── 6. Replacements, from the record rather than from the leftovers ───
reqs as (
  select r.*
    from replacement_requests r
   where r.student_id in (select id from target)
),
hanging as (
  select rp.*
    from replacement_pending rp
   where rp.student_id in (select id from target)
),

-- ─── 7. The two totals that must agree ─────────────────────────────────
sums as (
  select
    (select coalesce(sum(credits_added), 0) from ledger)                     as ledger_net,
    -- POSITIVE IS NOT THE SAME AS PURCHASED. Un-marking a class puts a
    -- credit back, and it lands in the ledger as a +1 beside the +4 that
    -- somebody paid for. Added together they report nine credits bought
    -- when eight were, and hide the un-mark that is often the fault.
    (select coalesce(sum(credits_added), 0) from ledger
      where credits_added > 0 and coalesce(source, '') not like 'attendance%')
                                                                            as bought,
    (select coalesce(sum(credits_added), 0) from ledger
      where credits_added > 0 and coalesce(source, '') like 'attendance%')
                                                                            as returned,
    (select coalesce(-sum(credits_added), 0) from ledger
      where credits_added < 0)                                              as taken,
    (select count(*) from ledger
      where credits_added < 0)                                              as n_taken,
    (select count(*) from ledger
      where credits_added > 0 and coalesce(source, '') like 'attendance%')   as n_returned,
    (select coalesce(sum(b.remaining_balance), 0)
       from student_credit_balances b
      where b.student_id in (select id from target))                        as cache_balance,
    (select count(*) from classes where status = 'attended')                as n_attended,
    (select count(*) from classes where status = 'absent')                  as n_absent,
    (select count(*) from classes where status = 'pending'
       and cancelled_at is null
       and class_date < (now() at time zone 'Asia/Kuala_Lumpur')::date)       as n_unmarked_past,
    (select count(*) from classes where cancelled_at is not null)           as n_cancelled
),

-- Minutes to a clock time, so a row reads "Mon 10:00" the way the
-- screen does rather than "weekday 1, minute 600".
fmt as (
  select 1 as unused
)

-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  -- ── 0. Did we find anybody at all? ───────────────────────────────────
  -- A NAME THAT MATCHES NOBODY MUST NOT READ AS AN ANSWER. Without this
  -- row a typo returns every total as nil and the arithmetic reports
  -- "THE TWO AGREE" -- a confident, complete, entirely fictional report
  -- about a swimmer who was never found. It has to say so first.
  select 1 as ord, ''::text as sortkey, '0 · READ THIS FIRST' as part,
         'NO SWIMMER OF THAT NAME' as item,
         'Nothing matched the name at the top of this file, so every '
      || 'number below is nil because there is nobody to count -- not '
      || 'because anybody has no credits. Check the spelling, or use '
      || 'less of the name: the match is loose and case-blind, so '
      || '''kuan shao'' is enough.' as detail
   where not exists (select 1 from target)

  union all
  -- And the opposite: two swimmers matched, and everything below is the
  -- two of them added together, which is nobody's balance.
  select 2, '', '0 · READ THIS FIRST', 'MORE THAN ONE SWIMMER MATCHED',
         (select count(*)::text from target)
      || ' swimmers match that name and every figure below is all of them '
      || 'added together, which is not anybody''s balance. They are named '
      || 'in section 1. Put more of the name at the top of the file and '
      || 'run it again.'
   where (select count(*) from target) > 1

  union all
  -- ── 1. Who ───────────────────────────────────────────────────────────
  select 100 as ord, ''::text as sortkey, '1 · who' as part,
         t.name as item,
         'Swimmer id ' || t.id
         || ' · account ' || coalesce('AC-' || upper(left(replace(t.account_id::text,'-',''), 6)), 'none')
         || ' · guardian ' || coalesce(t.guardian_name, '—')
         || ' · ' || coalesce(t.guardian_phone, 'no phone')
         || ' · T&C ' || coalesce(to_char(t.tc_accepted_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY'), 'not accepted')
         || ' · ' || case when t.is_active is false then 'ARCHIVED' else 'active' end as detail
    from target t

  union all
  select 110, coalesce(lt.name, ''), '1 · who', 'Enrolled on',
         coalesce(lt.name, 'lesson type ' || e.lesson_type_id::text)
         || coalesce(' · package ' || pk.name, '')
         || ' · quantity ' || coalesce(e.quantity, 1)
    from student_enrollments e
    left join scheduler_lesson_types lt on lt.id = e.lesson_type_id
    left join packages pk on pk.id = e.package_id
   where e.student_id in (select id from target)

  -- ── 2. Money ─────────────────────────────────────────────────────────
  union all
  select 200, to_char(i.issue_date, 'YYYY-MM-DD'), '2 · money',
         'Invoice ' || coalesce(i.invoice_number, i.id::text),
         to_char(i.issue_date, 'DD Mon YYYY')
         || ' · RM ' || to_char(i.total_amount, 'FM999999990.00')
         || ' · paid RM ' || to_char(coalesce(i.amount_paid, 0), 'FM999999990.00')
         || ' · ' || upper(coalesce(i.status, 'draft'))
         || coalesce(' · ' || il.description, '')
    from invoices i
    join invoice_lines il on il.invoice_id = i.id
   where il.student_ids is not null
     and exists (select 1 from target t
                  where position(t.id::text in il.student_ids) > 0)

  union all
  select 210, to_char(pm.payment_date, 'YYYY-MM-DD'), '2 · money',
         'Receipt ' || coalesce(pm.receipt_number, pm.id::text),
         to_char(pm.payment_date, 'DD Mon YYYY')
         || ' · RM ' || to_char(pm.amount, 'FM999999990.00')
         || ' · ' || coalesce(pm.payment_method, 'method not recorded')
         || coalesce(' · ref ' || pm.reference_number, '')
         || coalesce(' · ' || pm.notes, '')
         || case when coalesce(pm.kind, '') = 'reversal' then ' · REVERSAL' else '' end
    from payments pm
    join invoices i on i.id = pm.invoice_id
    join invoice_lines il on il.invoice_id = i.id
   where il.student_ids is not null
     and exists (select 1 from target t
                  where position(t.id::text in il.student_ids) > 0)

  -- ── 3. Credits issued from those payments ────────────────────────────
  -- A payment does not credit anybody by itself. It raises a pending
  -- credit, and somebody presses Confirm. One left pending is a payment
  -- taken and credits never issued, which is this exact complaint.
  union all
  select 300, to_char(pc.created_at at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI'),
         '3 · credits issued', upper(coalesce(pc.status, 'pending')),
         coalesce(pc.credits_per_swimmer, 4) || ' credit(s)'
         || coalesce(' · ' || pc.description, '')
         || ' · raised ' || to_char(pc.created_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY')
         || case when pc.status = 'confirmed'
                 then ' · confirmed ' || coalesce(to_char(pc.confirmed_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY'), '?')
                 when pc.status = 'reversed'
                 then ' · reversed ' || coalesce(to_char(pc.reversed_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY'), '?')
                 else ' · STILL PENDING — these credits have not been issued' end
    from pending_credits pc
   where pc.student_id in (select id from target)

  -- ── 4. The ledger ────────────────────────────────────────────────────
  union all
  select 400, to_char(l.purchase_date, 'YYYY-MM-DD') || ' '
              || to_char(l.created_at at time zone 'Asia/Kuala_Lumpur', 'HH24:MI:SS'),
         '4 · ledger',
         to_char(l.purchase_date, 'DD Mon YYYY')
         || case when l.credits_added >= 0 then '  +' else '  ' end
         || l.credits_added,
         'balance after: ' || l.running
         || ' · ' || l.source
         || coalesce(' · ' || l.notes, '')
         || coalesce(' · ' || lt.name, '')
    from ledger l
    left join scheduler_lesson_types lt on lt.id = l.lesson_type_id

  union all
  select 410, '', '4 · ledger', 'NOTHING IN THE LEDGER',
         'No credit has ever been recorded for this swimmer, in either '
      || 'direction. If the screen shows a balance, it came from a row '
      || 'written straight into student_credit_balances rather than '
      || 'through a purchase.'
   where not exists (select 1 from ledger)

  -- ── 5. The classes ───────────────────────────────────────────────────
  union all
  select 500, to_char(c.class_date, 'YYYY-MM-DD') || ' '
              || lpad(c.start_minute::text, 5, '0'),
         '5 · classes',
         to_char(c.class_date, 'DD Mon YYYY (Dy)')
         || ' ' || to_char((c.start_minute || ' minutes')::interval, 'HH24:MI'),
         case when c.cancelled_at is not null
              then 'CLASS CANCELLED' || coalesce(' — ' || c.cancelled_reason, '')
                   || ' · no credit taken'
              when c.status = 'attended' then 'Attended · 1 credit taken'
              when c.status = 'absent'   then 'Absent · 1 credit taken (the water was booked)'
              when c.class_date < (now() at time zone 'Asia/Kuala_Lumpur')::date
                   then 'NOT MARKED — this class has passed and nobody marked it, '
                        || 'so no credit has been taken for it'
              else 'Scheduled · not yet' end
         || case when c.is_replacement
                 then ' · REPLACEMENT'
                      || coalesce(' from ' || c.replacement_from, '')
                 else '' end
         || coalesce(' · marked ' || to_char(c.marked_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon HH24:MI'), '')
         || coalesce(' · ' || c.remark, '')
    from classes c

  union all
  select 510, '', '5 · classes', 'NO CLASSES ON RECORD',
         'This swimmer is not in any weekly session, past or present.'
   where not exists (select 1 from classes)

  -- ── 6. Replacements ──────────────────────────────────────────────────
  union all
  select 600, to_char(r.requested_at at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI'),
         '6 · replacements',
         'Asked ' || to_char(r.requested_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY HH24:MI'),
         'for ' || coalesce(r.original_label, 'a class')
         || ' · ' || coalesce(round(r.notice_hours)::text || 'h notice', 'notice not recorded')
         || case when r.is_emergency then ' · EMERGENCY (under the '
                      || coalesce(r.policy_hours::text, '?') || 'h rule)' else '' end
         || ' · ' || upper(r.status)
         || case when r.status = 'placed'
                 then ' ' || coalesce(to_char(r.placed_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY'), '')
                 when r.status = 'pending'
                 then ' — STILL HANGING, no replacement class has been given'
                 else '' end
         || case when r.is_void then ' · VOIDED' || coalesce(': ' || r.void_reason, '') else '' end
    from reqs r

  union all
  select 610, to_char(h.week_start_date, 'YYYY-MM-DD'), '6 · replacements',
         'Hanging in the queue',
         'Week of ' || h.week_start_date
         || ' · out of ' || coalesce(h.original_session_label, 'a class')
         || ' · no replacement class placed. This swimmer is a replacement '
         || 'candidate and nothing has been taken from them for it.'
    from hanging h

  union all
  select 620, '', '6 · replacements', 'NO REPLACEMENTS',
         'Nothing has been asked for and nothing is hanging.'
   where not exists (select 1 from reqs) and not exists (select 1 from hanging)

  -- ── 7. The arithmetic ────────────────────────────────────────────────
  union all
  select 700, '', '7 · the arithmetic', 'Credits bought',
         '+' || s.bought || ' paid for, across the life of the account'
    from sums s
  union all
  -- NOT ALL OF THESE ARE UN-MARKINGS. This line used to call every
  -- positive attendance row one, and on an account where the office had
  -- corrected a double charge it read "3 un-markings" where only one
  -- class had been un-marked. Somebody reading it then goes looking for
  -- two un-markings that are not there -- in a report whose whole job is
  -- to explain how a balance was reached. Counted apart, and the ledger
  -- above names each one.
  select 702, '', '7 · the arithmetic', 'Credits put back',
         case when s.returned = 0 then 'none'
              else '+' || s.returned || ' returned across ' || s.n_returned
                || ' row(s): '
                || coalesce((select string_agg(x.what, ', ')
                      from (select case when cp.notes ilike '%un-mark%'
                                          then 'un-marked'
                                        when cp.notes ilike '%correction%'
                                          then 'a correction'
                                        else 'returned by the office' end as what
                              from credit_purchases cp
                             where cp.student_id in (select id from target)
                               and cp.credits_added > 0
                               and coalesce(cp.source, '') like 'attendance%'
                             order by cp.created_at) x), 'see the ledger above')
                || '. Section 4 names each one.' end
    from sums s
  union all
  select 710, '', '7 · the arithmetic', 'Credits taken',
         '-' || s.taken || ' across ' || s.n_taken || ' deduction(s)'
    from sums s
  union all
  select 712, '', '7 · the arithmetic', 'Net consumed',
         (s.taken - s.returned) || ' (taken ' || s.taken
      || ' less ' || s.returned || ' put back)'
    from sums s
  union all
  select 714, '', '7 · the arithmetic', 'Classes that consume a credit',
         (s.n_attended + s.n_absent) || ' · ' || s.n_attended || ' attended, '
      || s.n_absent || ' absent (both take one), '
      || s.n_cancelled || ' cancelled (take none)'
    from sums s
  union all
  -- ── THE QUESTION THE WHOLE FILE IS FOR ───────────────────────────────
  -- Every credit taken should answer to a class on the record. When it
  -- does not, this is the line that says so, and by how many -- rather
  -- than leaving somebody to count two columns and subtract.
  --
  -- A credit taken with no class behind it is the commonest cause of a
  -- balance one short, and it nearly always comes from the same place: a
  -- class marked, un-marked and marked again, where one of the marks
  -- never got its credit back.
  select 716, '', '7 · the arithmetic',
         case when (s.taken - s.returned) = (s.n_attended + s.n_absent)
              then 'CREDITS AND CLASSES AGREE'
              else 'CREDITS AND CLASSES DO NOT AGREE' end,
         case when (s.taken - s.returned) = (s.n_attended + s.n_absent)
              then 'Every credit taken answers to a class on the record. '
                || 'Whatever the balance is, it was not reached by taking '
                || 'a credit for a class that did not happen.'
              when (s.taken - s.returned) > (s.n_attended + s.n_absent)
              then ((s.taken - s.returned) - (s.n_attended + s.n_absent))
                || ' credit(s) MORE have been taken than there are classes to '
                || 'account for them. The balance is that many too LOW. Look at '
                || 'section 4 for a date carrying more deductions than section 5 '
                || 'has classes on it -- a class marked, un-marked and re-marked '
                || 'leaves a deduction behind when one of the marks never gave '
                || 'its credit back. Put it right with credit_move(), which writes '
                || 'a ledger row and moves the balance together. NOT adjust_credit(): '
                || 'that one checks for an office login and the SQL editor has none, '
                || 'so it refuses here.'
              else ((s.n_attended + s.n_absent) - (s.taken - s.returned))
                || ' class(es) have been marked with no credit taken for them, '
                || 'so the balance is that many too HIGH. Usually a class marked '
                || 'while the swimmer had no balance row, or marked by a path '
                || 'that did not go through credit_move().' end
    from sums s
  union all
  select 720, '', '7 · the arithmetic', 'Ledger says the balance is',
         s.ledger_net::text
    from sums s
  union all
  select 730, '', '7 · the arithmetic', 'The screen says',
         s.cache_balance::text
    from sums s
  union all
  select 740, '', '7 · the arithmetic',
         case when s.ledger_net = s.cache_balance
              then 'THE TWO AGREE' else 'THE TWO DISAGREE' end,
         case when s.ledger_net = s.cache_balance
              then 'The balance on the screen is what the ledger adds up to, so '
                || 'the screen is not wrong. If it is not the number expected, the '
                || 'answer is in section 3 or 4 above: a credit never issued, a '
                || 'purchase entered once instead of twice, or a class consumed '
                || 'that nobody expected to be.'
              else 'The running balance is out by '
                || (s.cache_balance - s.ledger_net)
                || ' against the ledger. The LEDGER is right — it was written at '
                || 'the time, one row per movement. The balance is a cache beside '
                || 'it and has drifted. Do not correct it by typing a number in: '
                || 'adjust_credit() writes a ledger row and moves the balance '
                || 'together, which is the only way the two stay honest.'
         end
    from sums s
  union all
  select 750, '', '7 · the arithmetic', 'Classes past and still unmarked',
         case when s.n_unmarked_past = 0
              then 'None. Every class that has happened has been marked.'
              else s.n_unmarked_past || '. Each is a class that happened and had '
                || 'no credit taken for it, because nobody marked it. Marking '
                || 'them now will take ' || s.n_unmarked_past || ' credit(s). '
                || 'That is the most common reason a balance looks one too high.'
         end
    from sums s

-- ORDERED BY WHEN IT HAPPENED, NOT BY HOW THE DATE IS SPELT. Sorting
-- the printed "18 Nov 2026" as text puts 05 December before it, which
-- turns a ledger into a list and loses the one thing a ledger is for.
) t order by ord, sortkey, item;
