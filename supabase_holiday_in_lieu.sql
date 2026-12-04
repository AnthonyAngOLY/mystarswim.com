-- ════════════════════════════════════════════════════════════════════════
--  A day worked on a public holiday is a day owed back
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES A TABLE, so run supabase_rls_guard.sql after it. That is
--  the second half of the job, not optional.
--
--  RUN supabase_public_holidays.sql FIRST. This reads that calendar.
--
--  DEPLOY ORDER: this file FIRST, then the admin bundle.
--
--  WHY
--  The attendance report can already see that somebody worked a gazetted
--  holiday -- that was the point of telling holidays from rest days. What
--  it could not do is anything about it. Star Swim's arrangement is that
--  the day comes back as leave, and that arrangement lived in somebody's
--  memory: no entitlement moved, no record said where the extra day came
--  from, and a coach who queried their balance in November was arguing
--  from memory too.
--
--  So: an adjustments ledger, and the extra day as a row in it.
--
--  A LEDGER, NOT A NUMBER THAT GETS EDITED. The obvious shortcut is to
--  add a day to leave_entitlements.days_given and move on. It is wrong
--  for the reason every running total is wrong: next year nobody can say
--  why the allowance is 15 and not 14. Each adjustment is its own row,
--  with the date it came from and who granted it, and the allowance is
--  the sum. "Where did this come from" is then a question the database
--  can answer.
--
--  THE SAME LEDGER TAKES CARRY-FORWARD. Days brought forward from last
--  year are the same kind of fact -- an addition to this year's
--  allowance that has a reason -- so they go in the same table rather
--  than a second one that would drift out of step with it.
--
--  IDEMPOTENT PER DAY. One holiday worked is one day owed, however many
--  times somebody presses the button. A unique index says so, rather
--  than the screen remembering.
--
--  HALF A HOLIDAY IS HALF A DAY. The grant takes an amount, and the
--  screen offers the day's credit -- so a coach who taught one of two
--  sessions on Deepavali is owed half a day, by the same arithmetic the
--  report uses everywhere else.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── The ledger ─────────────────────────────────────────────────────────
create table if not exists leave_adjustments (
  id            uuid primary key default gen_random_uuid(),
  crew_id       uuid not null,
  leave_type_id uuid not null references leave_types(id),
  year          integer not null,
  days          numeric(5,1) not null,
  -- holiday_in_lieu : they worked a gazetted or company holiday
  -- carry_forward   : brought forward from the year before
  -- manual          : anything else the office decided, with a note
  kind          text not null default 'manual',
  -- The holiday that earned it, where there is one. This is what makes
  -- the grant idempotent and what lets a balance say where it came from.
  source_date   date,
  note          text,
  created_by    uuid,
  created_by_name text,
  created_at    timestamptz not null default now(),
  constraint leave_adjustments_kind_valid
    check (kind in ('holiday_in_lieu','carry_forward','manual')),
  constraint leave_adjustments_year_sane check (year between 2020 and 2100),
  -- Negative is allowed on purpose: an office that grants a day by
  -- mistake corrects it with a reversing row, so the ledger still reads
  -- as what happened rather than as what somebody wishes had.
  constraint leave_adjustments_not_zero check (days <> 0)
);

-- ONE DAY IN LIEU PER HOLIDAY, PER PERSON, EVER. The button can be
-- pressed twice, two people can press it at once, and a script can run
-- again; none of them adds a second day.
create unique index if not exists leave_adjustments_one_per_holiday
  on leave_adjustments (crew_id, source_date)
  where kind = 'holiday_in_lieu' and days > 0;

create index if not exists leave_adjustments_crew_idx
  on leave_adjustments (crew_id, year);

comment on table leave_adjustments is
  'Why somebody''s leave allowance is what it is. Days in lieu for working '
  'a public holiday, days carried forward, and anything else the office '
  'decided -- each as its own row with its reason, so next year the '
  'number can still be explained.';


-- ─── What the allowance actually is ─────────────────────────────────────
create or replace function leave_days_allowed(
  p_crew uuid, p_leave_type uuid, p_year integer
)
returns numeric
language sql stable security definer set search_path = public
as $$
  select coalesce((select days_given from leave_entitlements
                    where crew_id = p_crew and leave_type_id = p_leave_type
                      and year = p_year), 0)
       + coalesce((select sum(days) from leave_adjustments
                    where crew_id = p_crew and leave_type_id = p_leave_type
                      and year = p_year), 0);
$$;

comment on function leave_days_allowed(uuid, uuid, integer) is
  'The entitlement the office entered, plus every adjustment: days in '
  'lieu, carry-forward, corrections. This is the number a balance is '
  'measured against.';


-- ─── Granting the day ───────────────────────────────────────────────────
create or replace function grant_holiday_in_lieu(
  p_crew          uuid,
  p_date          date,
  p_days          numeric default 1,
  p_leave_type_id uuid    default null,
  p_note          text    default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_type uuid := p_leave_type_id;
  v_hol  text;
  v_kind text;
  v_id   uuid;
begin
  if not attendance_is_admin() then
    raise exception 'Only an admin, the centre owner or a sysadmin may grant a '
      'day in lieu.';
  end if;
  if coalesce(p_days, 0) <= 0 then
    raise exception 'A day in lieu is a positive amount.';
  end if;

  -- THE HOLIDAY HAS TO BE ON THE CALENDAR. Granting a day in lieu for a
  -- date nobody recorded as a holiday is how the calendar stops being
  -- the record of what the office observes.
  select name, kind into v_hol, v_kind
    from public_holidays where holiday_date = p_date and is_active;
  if v_hol is null then
    raise exception 'There is no holiday on % in the calendar. Add it in '
      'Attendance -> Holidays first, or this day in lieu has nothing behind it.',
      to_char(p_date, 'DD Mon YYYY');
  end if;

  -- Annual leave unless told otherwise: it is where a day in lieu goes.
  if v_type is null then
    select id into v_type from leave_types
     where upper(code) in ('AL','ANNUAL') and coalesce(is_active, true)
     order by sort_order limit 1;
    if v_type is null then
      raise exception 'There is no Annual leave type to add the day to. Say '
        'which kind of leave it should go to.';
    end if;
  end if;

  insert into leave_adjustments
    (crew_id, leave_type_id, year, days, kind, source_date, note,
     created_by, created_by_name)
  values (p_crew, v_type, extract(year from p_date)::integer, p_days,
          'holiday_in_lieu', p_date,
          coalesce(nullif(btrim(coalesce(p_note, '')), ''),
                   'Worked ' || v_hol || ' (' || v_kind || ')'),
          auth.uid(), attendance_actor_name())
  on conflict do nothing
  returning id into v_id;

  if v_id is null then
    return jsonb_build_object('ok', true, 'already', true, 'holiday', v_hol,
      'message', 'A day in lieu for ' || v_hol || ' is already on their record.');
  end if;

  return jsonb_build_object('ok', true, 'already', false, 'holiday', v_hol,
                            'days', p_days, 'adjustment_id', v_id);
end $$;


-- ─── Taking it back ─────────────────────────────────────────────────────
-- Deleted, not reversed, and this is the one place in this system where
-- that is right: a grant made by mistake five seconds ago is not a fact
-- about the year, and a reversing row would leave a balance explained by
-- two entries that cancel. Anything OLDER than the day it was made is
-- reversed instead, so a correction months later still reads as one.
create or replace function revoke_holiday_in_lieu(p_crew uuid, p_date date)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_row leave_adjustments%rowtype;
begin
  if not attendance_is_admin() then
    raise exception 'Only an admin, the centre owner or a sysadmin may do that.';
  end if;

  select * into v_row from leave_adjustments
   where crew_id = p_crew and source_date = p_date
     and kind = 'holiday_in_lieu' and days > 0;
  if not found then
    return jsonb_build_object('ok', true, 'removed', 0);
  end if;

  if v_row.created_at > now() - interval '1 day' then
    delete from leave_adjustments where id = v_row.id;
    return jsonb_build_object('ok', true, 'removed', 1, 'how', 'deleted');
  end if;

  insert into leave_adjustments
    (crew_id, leave_type_id, year, days, kind, source_date, note,
     created_by, created_by_name)
  values (v_row.crew_id, v_row.leave_type_id, v_row.year, -v_row.days,
          'manual', null,
          'Reverses the day in lieu for ' || to_char(p_date, 'DD Mon YYYY'),
          auth.uid(), attendance_actor_name());
  return jsonb_build_object('ok', true, 'removed', 1, 'how', 'reversed');
end $$;


-- ─── Who is owed one and has not had it ─────────────────────────────────
-- The screen's whole job in one query: every holiday somebody actually
-- worked, with what the day was worth and whether the day back has been
-- granted. Credited the same way the report credits a day -- a session
-- deducted in full is not a day worked, so it earns nothing.
--
-- "WORKED" IS A LIST OF STATUSES, NOT "NOT ABSENT". The first version of
-- this said `status not in ('absent','on_leave')`, which lets SCHEDULED
-- through -- so every session rostered on a future holiday read as a day
-- already worked. Run on 4 December it reported three days owed for
-- Christmas, three weeks away, and an office working down that list
-- would have granted leave for days nobody had worked yet and that any
-- of them might still be taken off.
--
-- The four below are the statuses that mean somebody was actually there.
-- A date guard sits beside them because a status is a thing a person can
-- set by hand, and a day that has not finished cannot have been worked.
create or replace function holidays_worked(p_from date, p_to date)
returns table (
  crew_id      uuid,
  shift_date   date,
  holiday      text,
  holiday_kind text,
  day_credit   numeric,
  granted_days numeric
)
language sql stable security definer set search_path = public
as $$
  with d as (
    select s.crew_id, s.shift_date,
           sum(extract(epoch from (s.end_time - s.start_time))) as rostered,
           sum(extract(epoch from (s.end_time - s.start_time))
               * attendance_pay_factor(s.pay_treatment))
             filter (where s.status in ('on_time','late','early_leave','incomplete'))
                                                                         as credited
      from shifts s
     where not s.is_void
       and s.shift_date between p_from and p_to
       and s.shift_date <= current_date
     group by s.crew_id, s.shift_date
  )
  select d.crew_id, d.shift_date, h.name, h.kind,
         round((coalesce(d.credited, 0) / nullif(d.rostered, 0))::numeric, 2),
         coalesce((select sum(a.days) from leave_adjustments a
                    where a.crew_id = d.crew_id
                      and a.source_date = d.shift_date
                      and a.kind = 'holiday_in_lieu'), 0)
    from d
    join public_holidays h
      on h.holiday_date = d.shift_date and h.is_active
   where coalesce(d.credited, 0) > 0
   order by d.shift_date, d.crew_id;
$$;


-- ─── The worker's own balance learns about it ───────────────────────────
-- The return type gains a column, which create or replace cannot do.
-- ADDED AT THE END, never inserted among the others: an installed phone
-- reads these by name out of JSON, so a new column at the end is
-- invisible to an old build and a reordered one is not.
drop function if exists get_my_leave_balances(integer);
create or replace function get_my_leave_balances(p_year integer default null)
returns table (code text, label text, requires_document boolean, is_paid boolean,
               cap_days numeric, days_given numeric, days_used numeric,
               days_available numeric, sort_order integer,
               days_in_lieu numeric, days_adjusted numeric)
language sql stable security definer set search_path = public
as $$
  with yr as (select coalesce(p_year, extract(year from current_date)::integer) as y),
       me as (select attendance_my_crew_id() as crew)
  select t.code, t.label, t.requires_document, t.is_paid,
         t.default_cap_days,
         -- days_given now MEANS the whole allowance, adjustments included,
         -- because that is the number a balance is measured against and
         -- an old build subtracting days_used from it must still be right.
         leave_days_allowed((select crew from me), t.id, (select y from yr)) as days_given,
         coalesce((
           select sum(r.days) from leave_requests r
            where r.crew_id = (select crew from me)
              and r.leave_type_id = t.id
              and r.status = 'approved'
              and extract(year from r.start_date) = (select y from yr)
         ), 0)::numeric as days_used,
         (leave_days_allowed((select crew from me), t.id, (select y from yr))
          - coalesce((
           select sum(r.days) from leave_requests r
            where r.crew_id = (select crew from me)
              and r.leave_type_id = t.id
              and r.status = 'approved'
              and extract(year from r.start_date) = (select y from yr)
         ), 0))::numeric as days_available,
         t.sort_order,
         coalesce((select sum(a.days) from leave_adjustments a
                    where a.crew_id = (select crew from me)
                      and a.leave_type_id = t.id and a.year = (select y from yr)
                      and a.kind = 'holiday_in_lieu'), 0)::numeric as days_in_lieu,
         coalesce((select sum(a.days) from leave_adjustments a
                    where a.crew_id = (select crew from me)
                      and a.leave_type_id = t.id and a.year = (select y from yr)
                      and a.kind <> 'holiday_in_lieu'), 0)::numeric as days_adjusted
    from leave_types t
   where coalesce(t.is_active, true)
   order by t.sort_order, t.label;
$$;


-- ─── Carrying days forward ──────────────────────────────────────────────
-- The same ledger, a different reason. Worth its own function rather
-- than a hand-written insert, for three things a hand-written insert
-- forgets: the gate, the audit of who did it, and the ceiling.
--
-- THE CEILING IS THE POINT. Carrying forward more than was left is not
-- a generous mistake, it is an invented entitlement -- and it is the
-- error a year-end does make, because the number is typed from a
-- spreadsheet beside the screen rather than read off the balance. So
-- the function works out what was actually unused and refuses more.
--
-- ONE CARRY PER PERSON PER TYPE PER YEAR, replaceable. Year-end is run
-- twice as often as not: somebody does it in December, a late leave
-- application lands, and it is run again. The second run must correct
-- the first rather than add to it.
create or replace function carry_leave_forward(
  p_crew          uuid,
  p_leave_type_id uuid,
  p_from_year     integer,
  p_days          numeric,
  p_note          text default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_left  numeric;
  v_to    integer := p_from_year + 1;
  v_label text;
  v_had   numeric;
begin
  if not attendance_is_admin() then
    raise exception 'Only an admin, the centre owner or a sysadmin may carry leave '
      'forward.';
  end if;
  if coalesce(p_days, 0) <= 0 then
    raise exception 'Carry forward a positive number of days, or nothing at all.';
  end if;

  select label into v_label from leave_types where id = p_leave_type_id;
  if v_label is null then raise exception 'No such leave type.'; end if;

  -- What was actually left at the end of that year: the allowance it
  -- ended with, less everything taken in it. Read, never typed.
  select leave_days_allowed(p_crew, p_leave_type_id, p_from_year)
       - coalesce((select days_taken_before from leave_entitlements
                    where crew_id = p_crew and leave_type_id = p_leave_type_id
                      and year = p_from_year), 0)
       - coalesce((select sum(r.days) from leave_requests r
                    where r.crew_id = p_crew
                      and r.leave_type_id = p_leave_type_id
                      and r.status = 'approved'
                      and extract(year from r.start_date) = p_from_year), 0)
    into v_left;

  if p_days > coalesce(v_left, 0) then
    raise exception 'Only % day(s) of % were left unused in %. Carrying % forward '
      'would invent entitlement nobody earned.',
      coalesce(v_left, 0), v_label, p_from_year, p_days;
  end if;

  -- Replace, do not add. Year-end gets run twice.
  select sum(days) into v_had from leave_adjustments
   where crew_id = p_crew and leave_type_id = p_leave_type_id
     and year = v_to and kind = 'carry_forward';
  delete from leave_adjustments
   where crew_id = p_crew and leave_type_id = p_leave_type_id
     and year = v_to and kind = 'carry_forward';

  insert into leave_adjustments
    (crew_id, leave_type_id, year, days, kind, source_date, note,
     created_by, created_by_name)
  values (p_crew, p_leave_type_id, v_to, p_days, 'carry_forward', null,
          coalesce(nullif(btrim(coalesce(p_note, '')), ''),
                   'Carried forward from ' || p_from_year),
          auth.uid(), attendance_actor_name());

  return jsonb_build_object('ok', true, 'days', p_days, 'into_year', v_to,
                            'unused_in_source_year', coalesce(v_left, 0),
                            'replaced', coalesce(v_had, 0));
end $$;

-- What is left unused, per person, so the screen can offer the number
-- rather than ask somebody to work it out.
create or replace function leave_unused(p_year integer)
returns table (crew_id uuid, leave_type_id uuid, code text, label text,
               allowed numeric, used numeric, unused numeric,
               carried_already numeric)
language sql stable security definer set search_path = public
as $$
  select e.crew_id, t.id, t.code, t.label,
         leave_days_allowed(e.crew_id, t.id, p_year) as allowed,
         (e.days_taken_before + coalesce((
            select sum(r.days) from leave_requests r
             where r.crew_id = e.crew_id and r.leave_type_id = t.id
               and r.status = 'approved'
               and extract(year from r.start_date) = p_year), 0))::numeric as used,
         (leave_days_allowed(e.crew_id, t.id, p_year)
          - e.days_taken_before
          - coalesce((select sum(r.days) from leave_requests r
                       where r.crew_id = e.crew_id and r.leave_type_id = t.id
                         and r.status = 'approved'
                         and extract(year from r.start_date) = p_year), 0))::numeric
           as unused,
         coalesce((select sum(a.days) from leave_adjustments a
                    where a.crew_id = e.crew_id and a.leave_type_id = t.id
                      and a.year = p_year + 1 and a.kind = 'carry_forward'), 0)::numeric
    from leave_entitlements e
    join leave_types t on t.id = e.leave_type_id
   where e.year = p_year
     and coalesce(t.is_active, true)
   order by t.sort_order, t.label;
$$;


-- ─── The office's own view learns about it too ──────────────────────────
-- COLUMNS APPENDED, NEVER INSERTED. create or replace view only permits
-- adding at the end, and the admin screen reads by name anyway.
--
-- days_given STAYS THE RAW ENTITLEMENT, which matters more than it
-- looks: it is the number the Leave dialog puts in an editable box and
-- writes straight back to leave_entitlements. Fold the adjustments into
-- it and the first person to open that dialog and tab out of the field
-- saves 15 as the entitlement -- and the day in lieu is then counted
-- twice, for ever, with nothing to say so.
--
-- So the allowance is its own column, and days_available is measured
-- against that.
create or replace view v_leave_balances with (security_invoker = true) as
with taken as (
  select r.crew_id, r.leave_type_id,
         extract(year from r.start_date)::integer as year,
         sum(r.days) as days
    from leave_requests r
   where r.status = 'approved'
   group by 1, 2, 3
),
adj as (
  select a.crew_id, a.leave_type_id, a.year,
         sum(a.days) as days,
         sum(a.days) filter (where a.kind = 'holiday_in_lieu') as lieu,
         sum(a.days) filter (where a.kind <> 'holiday_in_lieu') as other
    from leave_adjustments a
   group by 1, 2, 3
)
select e.crew_id,
       e.year,
       t.id    as leave_type_id,
       t.code,
       t.label,
       t.sort_order,
       t.requires_document,
       t.is_paid,
       e.days_given,
       (e.days_taken_before + coalesce(k.days, 0))::numeric(6,1) as days_used,
       (e.days_given + coalesce(j.days, 0) - e.days_taken_before
                     - coalesce(k.days, 0))::numeric(6,1)        as days_available,
       e.days_taken_before,
       coalesce(k.days, 0)::numeric(6,1)                         as days_used_here,
       -- The three new ones, at the end.
       coalesce(j.lieu,  0)::numeric(6,1)                        as days_in_lieu,
       coalesce(j.other, 0)::numeric(6,1)                        as days_adjusted,
       (e.days_given + coalesce(j.days, 0))::numeric(6,1)        as days_allowed
  from leave_entitlements e
  join leave_types t on t.id = e.leave_type_id
  left join taken k on k.crew_id = e.crew_id
                   and k.leave_type_id = e.leave_type_id
                   and k.year = e.year
  left join adj j on j.crew_id = e.crew_id
                 and j.leave_type_id = e.leave_type_id
                 and j.year = e.year;


-- ─── Row security ───────────────────────────────────────────────────────
alter table leave_adjustments enable row level security;

drop policy if exists leave_adjustments_admin on leave_adjustments;
create policy leave_adjustments_admin on leave_adjustments for all
  using (attendance_is_admin()) with check (attendance_is_admin());

-- A worker reads their own, and nobody else's. Where the extra day came
-- from is exactly the thing they are entitled to be able to check.
drop policy if exists leave_adjustments_own on leave_adjustments;
create policy leave_adjustments_own on leave_adjustments for select
  using (crew_id = attendance_my_crew_id());

grant select on leave_adjustments to authenticated;
grant insert, update, delete on leave_adjustments to authenticated;

revoke all on function grant_holiday_in_lieu(uuid, date, numeric, uuid, text) from public, anon;
revoke all on function revoke_holiday_in_lieu(uuid, date) from public, anon;
revoke all on function holidays_worked(date, date) from public, anon;
revoke all on function carry_leave_forward(uuid, uuid, integer, numeric, text) from public, anon;
revoke all on function leave_unused(integer) from public, anon;
grant execute on function carry_leave_forward(uuid, uuid, integer, numeric, text)
  to authenticated, service_role;
grant execute on function leave_unused(integer) to authenticated, service_role;
revoke all on function leave_days_allowed(uuid, uuid, integer) from public, anon;
revoke all on function get_my_leave_balances(integer) from public, anon;
grant execute on function grant_holiday_in_lieu(uuid, date, numeric, uuid, text)
  to authenticated, service_role;
grant execute on function revoke_holiday_in_lieu(uuid, date) to authenticated, service_role;
grant execute on function holidays_worked(date, date) to authenticated, service_role;
grant execute on function leave_days_allowed(uuid, uuid, integer) to authenticated, service_role;
grant execute on function get_my_leave_balances(integer) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (
  select 1 as ord, 'installed' as part, 'the adjustments ledger' as item,
         case when to_regclass('public.leave_adjustments') is not null
              then 'yes -- every extra day says where it came from'
              else 'MISSING' end as detail
  union all
  select 2, 'installed', 'grant a day in lieu',
         case when to_regprocedure(
                'public.grant_holiday_in_lieu(uuid,date,numeric,uuid,text)') is not null
              then 'yes -- once per holiday per person, however often it is pressed'
              else 'MISSING' end
  union all
  select 3, 'installed', 'who is owed one',
         case when to_regprocedure('public.holidays_worked(date,date)') is not null
              then 'yes -- holidays_worked(from, to)' else 'MISSING' end
  union all
  select 4, 'the phone', 'balances now carry the extra days',
         case when exists (select 1 from pg_proc p
                            where p.proname = 'get_my_leave_balances'
                              and 'days_in_lieu' = any(p.proargnames))
              then 'yes -- days_in_lieu and days_adjusted, added at the END so an '
                || 'installed build reading by name is unaffected'
              else 'MISSING' end
  union all
  select 5, 'owed right now, this year',
         'holidays worked with no day in lieu granted',
         -- NAMED. The first version listed the holiday once per row, so
         -- three different people owed a day for the same holiday read
         -- as the same holiday three times and looked like a bug in the
         -- query rather than three people.
         coalesce((select count(*)::text || ' day(s): '
                     || string_agg(to_char(w.shift_date,'DD Mon') || ' '
                                   || w.holiday || ' -- '
                                   || coalesce(e.full_name, 'unknown')
                                   || ' (' || w.day_credit || ')',
                                   ';  ' order by w.shift_date, e.full_name)
                     from holidays_worked(
                            make_date(extract(year from current_date)::int,1,1),
                            make_date(extract(year from current_date)::int,12,31)) w
                     left join admin_employees e on e.id = w.crew_id
                    where w.granted_days = 0), 'none')
  union all
  select 6, 'installed', 'carry days forward at year-end',
         case when to_regprocedure(
                'public.carry_leave_forward(uuid,uuid,integer,numeric,text)') is not null
              then 'yes -- capped at what was actually unused, and re-runnable'
              else 'MISSING' end
  union all
  select 7, 'next', 'this file created a table',
         'Run supabase_rls_guard.sql. Then the admin bundle, which gains '
      || 'Leave -> Days in lieu and a warning on the roster.'
) t order by ord;
