-- ════════════════════════════════════════════════════════════════════════
--  Rest days, and the two things the masterfile colours in
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It
--  adds columns to two tables that already exist and creates nothing, so
--  supabase_rls_guard.sql is not needed with it.
--
--  WHY
--  The masterfile the office keeps by hand says two things in colour
--  that no table here records, so a generated copy could not say them
--  at all:
--
--    YELLOW  — a day that is the instructor's REST DAY and on which they
--              turned up anyway. In the hand-kept sheet the hours column
--              reads OFF and the venues are listed beside it, because
--              they were off and picked up part-time work.
--
--    PURPLE  — a special occasion: a session carrying a LUMP SUM paid on
--              top of the day, rather than by the hour.
--
--  Each is a fact about a person or a session. Neither is a rule about
--  what to do with it.
--
--  WHAT THIS FILE DELIBERATELY DOES NOT DECIDE
--  What SHOULD happen when somebody works their rest day — paid as a
--  part-timer, paid at a premium, owed a day back, or simply flagged for
--  the office — is a policy, and it has money attached. Writing a guess
--  at it into the database would make that guess the rule the moment
--  anybody ran a payroll off it.
--
--  So this records the fact and nothing else: the rest days somebody is
--  on, and whether a session carries a lump sum. The report can then say
--  "this was a rest day and they worked it" and "this one carries a lump
--  sum of RM x", which is what the grid needs to colour. The policy goes
--  in afterwards, once it has been decided, in a file of its own.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── 1. Which days somebody is normally off ─────────────────────────────
-- ISO weekdays, 1 = Monday through 7 = Sunday, matching shift_patterns
-- and weekly_sessions so that nobody has to convert between two numbering
-- schemes to answer one question. Postgres's own extract(isodow) is the
-- same numbering again.
--
-- AN ARRAY RATHER THAN A TABLE because this is a small, fixed, rarely
-- changing fact about a person, read on every row of a month grid. A
-- join table would be the right shape if rest days varied by week; they
-- do not, and a one-off change is a roster matter rather than a contract
-- one.
--
-- EMPTY IS NOT "NO REST DAYS". It means nobody has said yet, and the
-- grid treats it as unknown rather than as somebody who works seven days
-- a week. The difference matters: one is a fact, the other is a guess
-- that would paint a false colour on every Sunday.
alter table admin_employees
  add column if not exists rest_days smallint[];

alter table admin_employees drop constraint if exists admin_employees_rest_days_valid;
-- CARDINALITY, NOT array_length. array_length('{}', 1) is NULL, not 0,
-- so `between 1 and 7` came out NULL and a check that is NULL passes:
-- an empty array sailed through a constraint written to stop it. That
-- matters because '{}' and NULL would then both exist and mean
-- different things to nobody -- the reports read NULL as "not set", and
-- an empty array would read the same way by accident rather than by
-- rule. cardinality('{}') is 0 and fails the test properly.
alter table admin_employees add constraint admin_employees_rest_days_valid
  check (rest_days is null
         or (cardinality(rest_days) between 1 and 7
             and rest_days <@ array[1,2,3,4,5,6,7]::smallint[]));

comment on column admin_employees.rest_days is
  'ISO weekdays this person is normally off: 1 = Monday .. 7 = Sunday. '
  'NULL means nobody has said yet, which the reports show as unknown '
  'rather than as somebody who never rests. A session rostered on one of '
  'these days is work on a rest day, and the masterfile highlights it.';


-- ─── 2. A session paid as a lump sum ────────────────────────────────────
-- The "special occasion" the hand-kept sheet writes in purple: a gala, a
-- school event, a demonstration. The instructor is paid an agreed sum for
-- it ON TOP of the day, not by its hours.
--
-- THE HOURS STILL COUNT, and that is deliberate. The session was still
-- time at a pool: it belongs in the day's hours, in the week's total and
-- against the Employment Act limits, whatever it was paid. Leaving it out
-- of the hours because it is paid differently would quietly take an
-- eight-hour day under the limit.
alter table shifts
  add column if not exists lumpsum_amount numeric(10,2);

alter table shifts drop constraint if exists shifts_lumpsum_positive;
alter table shifts add constraint shifts_lumpsum_positive
  check (lumpsum_amount is null or lumpsum_amount > 0);

alter table shifts
  add column if not exists lumpsum_note text;

comment on column shifts.lumpsum_amount is
  'An agreed sum paid for this session ON TOP of the day, rather than by '
  'the hour: a gala, a school event, a demonstration. NULL for an '
  'ordinary session. The hours still count towards the day, the week and '
  'the Act''s limits -- it was still time at a pool.';
comment on column shifts.lumpsum_note is
  'What the lump sum was for, in a few words. Printed beside the amount '
  'on the masterfile and the worker''s own sheet.';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  select 1 as ord, '' as sortkey, 'ready' as part, 'Both columns are in' as item,
         'admin_employees.rest_days and shifts.lumpsum_amount / lumpsum_note. '
      || 'Nothing is set on anybody yet, which is the right starting point: a '
      || 'guessed rest day would paint a false colour on a real month.' as detail

  union all
  select 2, coalesce(e.full_name, ''), 'rest days', coalesce(e.full_name, '(no name)'),
         case when e.rest_days is null or array_length(e.rest_days, 1) is null
              then 'NOT SET — the reports will say so rather than assume'
              else array_to_string(array(
                     select case d when 1 then 'Mon' when 2 then 'Tue' when 3 then 'Wed'
                                   when 4 then 'Thu' when 5 then 'Fri' when 6 then 'Sat'
                                   else 'Sun' end
                       from unnest(e.rest_days) d order by d), ', ')
         end
    from admin_employees e
   where coalesce(e.status, '') <> 'archived'

  union all
  select 3, '', 'next', 'Set them',
         (select count(*)::text from admin_employees
           where rest_days is null and coalesce(status,'') <> 'archived')
      || ' person(s) have no rest days recorded. Set them in the admin app under '
      || 'Crew. Until then the masterfile cannot tell a rest day worked from an '
      || 'ordinary one, and leaves it uncoloured — which is honest, and is why '
      || 'nothing was seeded.'

  union all
  select 4, '', 'next', 'Still to be decided',
         'What SHOULD happen when somebody works a rest day — paid as a part-timer, '
      || 'paid at a premium, owed a day back in lieu, or just flagged — is a policy '
      || 'with money attached, and is not in this file. It records the fact so the '
      || 'reports can show it. The rule goes in once it is decided.'

) t order by ord, sortkey;
