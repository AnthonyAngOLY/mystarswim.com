-- ════════════════════════════════════════════════════════════════════════
--  What each instructor is paid: a salary, and a session rate
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It
--  adds two columns to a table that already exists and creates nothing,
--  so supabase_rls_guard.sql is not needed with it.
--
--  TWO FIGURES, BECAUSE TWO THINGS ARE PAID
--
--    monthly_salary  what a full-timer is paid for the month. Deductions
--                    come off it: an unpaid day, half a day, a session
--                    the office deducted.
--
--    session_rate    what ONE session is worth when it is paid on its
--                    own rather than out of the salary. This is the rate
--                    a rest day worked is paid at, and the rate a
--                    part-timer is paid at.
--
--  A person may have one, the other, or both. A full-timer who picks up
--  a session on their rest day has a salary AND a session rate, and gets
--  the session rate on top — which is the rule Anthony set.
--
--  NOTHING IS SEEDED. A guessed rate is worse than none, because it
--  looks deliberate and nothing would say it had been guessed.
--
--  ════════════════════════════════════════════════════════════════════
--  WHAT THIS DOES NOT DO, AND YOU SHOULD KNOW BEFORE RELYING ON IT
--  ════════════════════════════════════════════════════════════════════
--  IT KEEPS NO HISTORY. There is one rate per person, the current one.
--  Change somebody's rate in March and every report for January and
--  February changes with it, silently, because they are worked out from
--  whatever the column says today.
--
--  That is fine while the reports only FLAG what to pay — which is where
--  they are now; they name the sessions and leave the arithmetic to
--  whoever does payroll. It stops being fine the day a report prints a
--  ringgit figure that somebody files.
--
--  So before any report computes money from these, the rate needs a date
--  beside it — a small table of (person, rate, effective from) rather
--  than a column. That is a short piece of work and it is deliberately
--  not in this file, because doing it now would be building for a
--  requirement that has not arrived, and skipping it later would be a
--  wrong payslip.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


alter table admin_employees
  add column if not exists monthly_salary numeric(10,2);
alter table admin_employees
  add column if not exists session_rate   numeric(10,2);

-- Nought is not a rate. A person paid nothing has no rate recorded, and
-- NULL says that; a zero would read as a deliberate decision that
-- somebody works for free, and would compute silently into a payslip.
alter table admin_employees drop constraint if exists admin_employees_salary_positive;
alter table admin_employees add constraint admin_employees_salary_positive
  check (monthly_salary is null or monthly_salary > 0);

alter table admin_employees drop constraint if exists admin_employees_session_rate_positive;
alter table admin_employees add constraint admin_employees_session_rate_positive
  check (session_rate is null or session_rate > 0);

comment on column admin_employees.monthly_salary is
  'What a full-timer is paid for the month, in ringgit. Deductions come '
  'off it. NULL where somebody is not on a salary. No history is kept: '
  'changing it changes every past report too.';
comment on column admin_employees.session_rate is
  'What one session is worth when paid on its own rather than out of the '
  'salary — a rest day worked, or part-time cover. NULL where none has '
  'been agreed. No history is kept.';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  select 1 as ord, '' as sortkey, 'ready' as part, 'Both columns are in' as item,
         'admin_employees.monthly_salary and .session_rate. Nothing is set on '
      || 'anybody: a guessed rate looks deliberate and nothing would say it was '
      || 'a guess.' as detail

  union all
  select 2, coalesce(e.full_name,''), 'rates', coalesce(e.full_name, '(no name)'),
         coalesce('salary RM ' || to_char(e.monthly_salary, 'FM999999990.00'),
                  'no salary')
      || '  ·  '
      || coalesce('session RM ' || to_char(e.session_rate, 'FM999999990.00'),
                  'no session rate')
    from admin_employees e
   where coalesce(e.status, '') <> 'archived'

  union all
  select 3, '', 'next', 'Where to set them',
         'Crew → the instructor → Edit. A full-timer who covers a session on '
      || 'their rest day needs BOTH: the salary they are on, and the session rate '
      || 'that session is paid at on top.'

  union all
  select 4, '', 'next', 'Before any report prints money',
         'There is one rate per person and no history. Change a rate in March and '
      || 'January''s report changes with it. That is fine while the reports only '
      || 'name the sessions to pay — which is all they do today — and stops '
      || 'being fine the day one prints a figure somebody files. Ask for the dated '
      || 'version before that day.'

) t order by ord, sortkey;
