-- ════════════════════════════════════════════════════════════════════════
--  Put back one credit taken from Kuan Shao Cong on 30 November 2026
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor.
--
--  SAFE TO RE-RUN. It checks first whether it has already been run, and
--  if it has it does nothing and says so. Running it twice does not give
--  two credits back.
--
--  WHY
--  The 30 November class was marked from the office twice. The office
--  screen worked out whether to take a credit by comparing against a
--  copy of the attendance taken when the session window was OPENED, not
--  against the database — so the second save believed the swimmer was
--  still unmarked and took a second credit for the same lesson.
--
--  The record for that day: three deductions and one credit returned,
--  for one class that was taught once.
--
--     30 Nov  -1  Marked from the office
--     30 Nov  -1  Marked from the office      <- the second one
--     30 Nov  +1  Un-marked, was attended
--     30 Nov  -1  Marked attended
--
--  Across the account: 8 credits bought, 5 taken, 1 put back — 4
--  consumed against 3 classes taught. One credit too many.
--
--  WHAT THIS PUTS RIGHT
--  The balance goes from 4 to 5, which is what 8 bought less 3 classes
--  comes to.
--
--  WHY credit_move AND NOT adjust_credit
--  adjust_credit() asks can_write_office() first, and the SQL editor is
--  not an office login — it is the postgres role with no JWT at all. It
--  would refuse. credit_move() is the engine underneath both the office
--  screen and the coach's phone, and it is what writes the ledger row
--  and moves the balance IN ONE GO. That matters: typing a number into
--  student_credit_balances would move the balance and leave the ledger
--  saying something different, which is the fault this whole exercise
--  was about.
--
--  THE CAUSE IS FIXED SEPARATELY, in the browser bundle: the office
--  screen now reads the live attendance from the database immediately
--  before it saves, instead of trusting a copy made when the window was
--  opened. This file only puts the one credit back.
-- ════════════════════════════════════════════════════════════════════════

do $$
declare
  v_student uuid;
  v_lt      uuid;
  v_already integer;
  v_result  jsonb;
begin
  -- ─── Find the swimmer, and refuse if the name is not unique ─────────
  select id into v_student
    from students
   where name = 'Kuan Shao Cong';

  -- NOTICE, NOT EXCEPTION, FOR ANYTHING THAT IS SIMPLY NOT FOUND.
  -- An exception aborts the file, so the result block at the foot never
  -- runs and the editor shows a red error instead of an explanation. A
  -- file that cannot find its subject has nothing to say except that,
  -- and it should say it in the result like everything else. Nothing is
  -- written on any of these paths either way.
  if v_student is null then
    raise notice 'No swimmer named Kuan Shao Cong. Nothing has been changed.';
    return;
  end if;
  if (select count(*) from students where name = 'Kuan Shao Cong') > 1 then
    raise notice 'More than one swimmer is named Kuan Shao Cong. Nothing has '
      'been changed — put the swimmer id in this file instead of the name.';
    return;
  end if;

  -- ─── And the lesson type the credit was taken from ──────────────────
  -- Read from the ledger rather than from the enrolment: a credit sits
  -- against the lesson type it was taken on, and somebody can have been
  -- moved since. Here they are the same, and this still refuses rather
  -- than guess if they ever are not.
  select cp.lesson_type_id into v_lt
    from credit_purchases cp
   where cp.student_id = v_student
   group by cp.lesson_type_id
   order by count(*) desc
   limit 1;

  if v_lt is null then
    raise notice 'That swimmer has no credit history at all, so there is '
      'nothing to put back. Nothing has been changed.';
    return;
  end if;
  if (select count(distinct lesson_type_id) from credit_purchases
       where student_id = v_student) > 1 then
    raise notice 'That swimmer has credits on more than one lesson type. '
      'Nothing has been changed — name the lesson type in this file.';
    return;
  end if;

  -- ─── Has this already been run? ─────────────────────────────────────
  -- Matched on the note, which nothing else writes. Re-running must not
  -- hand out a second credit.
  select count(*) into v_already
    from credit_purchases
   where student_id = v_student
     and notes like 'Correction: double deduction 30 Nov 2026%';

  if v_already > 0 then
    raise notice 'Already put right — this file has been run before. '
      'Nothing has been changed.';
    return;
  end if;

  -- ─── Put the credit back ────────────────────────────────────────────
  -- p_confirm is true because there is nothing to ask about: this hands
  -- a credit BACK, and the question credit_move asks is only ever about
  -- taking one from somebody who has none.
  v_result := credit_move(
    v_student, v_lt, 1, true,
    'Correction: double deduction 30 Nov 2026. The 30 November class was '
    || 'marked from the office twice and only one of the two credits was '
    || 'returned, so one credit was taken for a lesson that was taught once. '
    || 'Put back by the centre.');

  -- This one stays an exception. Everything above is "there is nothing
  -- to do here"; this is "the thing I was asked to do did not work",
  -- and that must stop the file rather than be reported as a result.
  if coalesce((v_result ->> 'ok')::boolean, false) is not true then
    raise exception 'The credit was NOT put back: %', coalesce(v_result ->> 'error', v_result::text);
  end if;

  raise notice 'One credit returned. Balance is now %', v_result ->> 'balance';
end $$;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  select 1 as ord, 'result' as part, 'Balance now' as item,
         coalesce((select sum(b.remaining_balance)::text
                     from student_credit_balances b
                     join students s on s.id = b.student_id
                    where s.name = 'Kuan Shao Cong'), 'no balance row') as detail

  union all
  select 2, 'result', 'The correction row',
         coalesce((select to_char(cp.purchase_date, 'DD Mon YYYY')
                     || '  +' || cp.credits_added || '  ' || cp.source
                     from credit_purchases cp
                     join students s on s.id = cp.student_id
                    where s.name = 'Kuan Shao Cong'
                      and cp.notes like 'Correction: double deduction%'
                    order by cp.created_at desc limit 1),
                  'NOT WRITTEN — read the messages above, nothing was changed')

  union all
  -- The same arithmetic the audit does, so this file proves its own work
  -- rather than asking anybody to go and check.
  select 3, 'result', 'Credits against classes',
         (select (sum(case when cp.credits_added < 0 then -cp.credits_added else 0 end)
                - sum(case when cp.credits_added > 0
                            and coalesce(cp.source,'') like 'attendance%'
                           then cp.credits_added else 0 end))::text
            from credit_purchases cp
            join students s on s.id = cp.student_id
           where s.name = 'Kuan Shao Cong')
      || ' credit(s) consumed against '
      || (select count(*)::text
            from weekly_session_students wss
            join weekly_sessions ws on ws.id = wss.session_id
            join students s on s.id = wss.student_id
           where s.name = 'Kuan Shao Cong'
             and ws.cancelled_at is null
             and coalesce(wss.attendance_status,'pending') in ('attended','absent'))
      || ' class(es) that take one. These should now be equal.'

  union all
  select 4, 'result', 'Next',
         'Nothing to deploy for this file. The CAUSE is fixed in the browser '
      || 'bundle — the office screen now reads the live attendance before it '
      || 'saves. Run supabase_credit_drop_sweep.sql to see whether any other '
      || 'swimmer was caught by the same thing.'

) t order by ord;
