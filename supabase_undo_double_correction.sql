-- ════════════════════════════════════════════════════════════════════════
--  Take back one credit that was put right twice
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor.
--
--  SAFE TO RE-RUN, AND SAFE TO RUN BY MISTAKE. It works the arithmetic
--  out for itself and does nothing unless the balance really is one too
--  high. Read WHY IT CHECKS, below — that is the whole point of this
--  file and the lesson from the one before it.
--
--  WHAT HAPPENED
--  Kuan Shao Cong's 30 November class was marked from the office twice,
--  two minutes apart, and took two credits for one lesson. That was
--  reported on 6 December.
--
--     30 Nov 16:37   -1   Marked from the office
--     30 Nov 16:39   -1   Marked from the office      <- the second one
--     30 Nov 18:12   +1   Un-marked, was attended
--     30 Nov 18:12   -1   Marked attended
--
--  It was then corrected TWICE.
--
--     06 Dec 21:50   +1   Credit returned from the office   <- by hand
--     07 Dec 13:52   -1   Marked attended  (the 7 December class)
--     07 Dec 16:09   +1   Correction: double deduction 30 Nov  <- by file
--
--  WHY THE FILE FIRED WHEN THE FAULT WAS ALREADY FIXED
--  Not carelessness, and worth understanding because it will happen
--  again otherwise. After the hand correction the balance went to 5.
--  The 7 December class then took one, putting it back to 4 — which is
--  exactly the number the original complaint was about. The correction
--  file checked only whether IT had run before, saw a balance of 4, and
--  did what it was told.
--
--  A correction that asks "have I run?" cannot see a fix somebody else
--  made. A correction that asks "does the arithmetic hold?" can.
--
--  WHY IT CHECKS, AND WHAT IT CHECKS
--  credits bought, less credits taken, plus credits put back, should
--  equal the number of classes that consume one. Attended takes one,
--  absent takes one, cancelled takes none. If that comes out right,
--  this file does NOTHING and says so. It only acts on a balance that
--  is exactly one too high, and it names the figures either way.
--
--  So running it twice is harmless: the second run finds the arithmetic
--  correct and stands down.
-- ════════════════════════════════════════════════════════════════════════

do $$
declare
  v_student  uuid;
  v_lt       uuid;
  v_bought   numeric;
  v_taken    numeric;
  v_back     numeric;
  v_consumed numeric;
  v_classes  integer;
  v_over     numeric;
  v_result   jsonb;
begin
  -- ─── Find the swimmer ───────────────────────────────────────────────
  select id into v_student from students where name = 'Kuan Shao Cong';

  if v_student is null then
    raise notice 'No swimmer named Kuan Shao Cong. Nothing has been changed.';
    return;
  end if;
  if (select count(*) from students where name = 'Kuan Shao Cong') > 1 then
    raise notice 'More than one swimmer of that name. Nothing has been changed — '
      'put the swimmer id in this file instead.';
    return;
  end if;

  select cp.lesson_type_id into v_lt
    from credit_purchases cp
   where cp.student_id = v_student
   group by cp.lesson_type_id
   order by count(*) desc
   limit 1;

  if v_lt is null then
    raise notice 'That swimmer has no credit history. Nothing has been changed.';
    return;
  end if;

  -- ─── The arithmetic, which is the guard ─────────────────────────────
  select coalesce(sum(case when credits_added > 0
                            and coalesce(source,'') not like 'attendance%'
                           then credits_added else 0 end), 0),
         coalesce(sum(case when credits_added < 0
                           then -credits_added else 0 end), 0),
         coalesce(sum(case when credits_added > 0
                            and coalesce(source,'') like 'attendance%'
                           then credits_added else 0 end), 0)
    into v_bought, v_taken, v_back
    from credit_purchases
   where student_id = v_student;

  select count(*) into v_classes
    from weekly_session_students wss
    join weekly_sessions ws on ws.id = wss.session_id
   where wss.student_id = v_student
     and ws.cancelled_at is null
     and coalesce(wss.attendance_status, 'pending') in ('attended','absent');

  v_consumed := v_taken - v_back;
  v_over     := v_classes - v_consumed;

  raise notice 'Bought %, taken %, put back % -> consumed %, against % class(es).',
    v_bought, v_taken, v_back, v_consumed, v_classes;

  if v_over = 0 then
    raise notice 'The arithmetic holds: every class has exactly one credit behind '
      'it. NOTHING HAS BEEN CHANGED.';
    return;
  end if;

  if v_over <> 1 then
    raise notice 'The balance is out by %, not by one. This file only handles the '
      'one-credit case it was written for, so NOTHING HAS BEEN CHANGED. Run '
      'supabase_credit_timeline.sql and look at what moved.', v_over;
    return;
  end if;

  -- ─── Take the one credit back ───────────────────────────────────────
  -- Through credit_move, so the ledger row and the balance move
  -- together. p_confirm is true because the question credit_move asks
  -- is about taking a credit from somebody who has none, and this
  -- swimmer has five.
  v_result := credit_move(
    v_student, v_lt, -1, true,
    'Correction reversed: the 30 Nov 2026 double deduction was put right twice, '
    || 'once by hand from the office on 6 December and once by '
    || 'supabase_fix_kuan_shao_cong_credit.sql on 7 December. One of the two '
    || 'credits is taken back here. The swimmer is not out of pocket: '
    -- COUNTED, NOT TYPED. This sentence was written on 7 December and
    -- said "4 classes attended, 4 remaining", which was true that day.
    -- The file then sat unrun while the swimmer kept coming to class, so
    -- by the time anybody reached for it the sentence was false -- and it
    -- is written into the ledger, permanently, as the centre's own
    -- account of what it did. A correction that misstates the figures is
    -- worse than no note.
    || trim(to_char(v_bought,  'FM999990')) || ' credit(s) bought, '
    || trim(to_char(v_classes, 'FM999990')) || ' class(es) taken, '
    || trim(to_char(v_bought - v_classes, 'FM999990')) || ' remaining.');

  if coalesce((v_result ->> 'ok')::boolean, false) is not true then
    raise exception 'The credit was NOT taken back: %',
      coalesce(v_result ->> 'error', v_result::text);
  end if;

  raise notice 'One credit taken back. Balance is now %', v_result ->> 'balance';
end $$;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
with t as (select id from students where name = 'Kuan Shao Cong'),
m as (
  select coalesce(sum(case when credits_added > 0
                            and coalesce(source,'') not like 'attendance%'
                           then credits_added else 0 end), 0) as bought,
         coalesce(sum(case when credits_added < 0
                           then -credits_added else 0 end), 0) as taken,
         coalesce(sum(case when credits_added > 0
                            and coalesce(source,'') like 'attendance%'
                           then credits_added else 0 end), 0) as back,
         coalesce(sum(credits_added), 0)                       as net
    from credit_purchases where student_id in (select id from t)
),
c as (
  select count(*) as n
    from weekly_session_students wss
    join weekly_sessions ws on ws.id = wss.session_id
   where wss.student_id in (select id from t)
     and ws.cancelled_at is null
     and coalesce(wss.attendance_status,'pending') in ('attended','absent')
)
select part, item, detail from (

  select 1 as ord, 'result' as part, 'Balance now' as item,
         coalesce((select sum(b.remaining_balance)::text
                     from student_credit_balances b
                    where b.student_id in (select id from t)), 'no balance row') as detail

  union all
  select 2, 'result', 'The working',
         (select bought from m) || ' bought, ' || (select taken from m) || ' taken, '
      || (select back from m) || ' put back  =  ' || (select net from m)
      || '.   Against ' || (select n from c) || ' class(es) that take one.'

  union all
  select 3, 'result',
         case when (select taken - back from m) = (select n from c)
              then 'IT ADDS UP' else 'IT STILL DOES NOT ADD UP' end,
         case when (select taken - back from m) = (select n from c)
              then 'Every class has exactly one credit behind it, and the balance '
                || 'is what 8 bought less the classes taught comes to. Nothing '
                || 'further to do.'
              else 'Out by ' || ((select n from c) - (select taken - back from m))
                || '. Run supabase_credit_timeline.sql and read what moved, before '
                || 'changing anything else.' end

  union all
  -- COUNTED, NOT TYPED, for the same reason as the ledger note above.
  -- This sentence is the one somebody reads out to a parent, and it said
  -- "four lessons have been taught, and four remain" for as long as the
  -- file waited to be run. By the time it was, six had been taught and
  -- two remained. Reading a wrong figure to a customer is the one place
  -- a stale sentence costs something immediately.
  select 4, 'result', 'For the parent, if asked',
         'Nothing they paid for has been lost. '
      || (select bought from m) || ' credit(s) were bought, '
      || (select n from c) || ' lesson(s) have been taught, and '
      || ((select bought from m) - (select n from c)) || ' remain. The two '
      || 'corrections in the record are the centre putting right its own '
      || 'double-charge, and then removing the duplicate of that correction.'

) x order by ord;
