-- ════════════════════════════════════════════════════════════════════════
--  Public holidays, so a day off can be told from a day not rostered
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES A TABLE, so run supabase_rls_guard.sql after it. That is
--  the second half of the job, not optional.
--
--  DEPLOY ORDER: this file FIRST, then the apps. The report reads the
--  table; without it every non-working day reads as a rest day, which is
--  what it did before this file and is wrong rather than broken.
--
--  WHY
--  The attendance report could say how many days somebody worked and how
--  many they were not rostered for. It could not say WHICH KIND of day
--  the second sort was, because nothing here recorded it -- so a public
--  holiday and an ordinary rest day went into one column named for what
--  it honestly was: "not rostered".
--
--  That matters beyond tidiness. Under the Employment Act 1955 s.60D an
--  employee is entitled to paid public holidays, and work ON one is paid
--  at a different rate again. A payroll that cannot see which days were
--  gazetted cannot apply either.
--
--  WHAT IS SEEDED, AND WHAT DELIBERATELY IS NOT
--  Only the holidays whose dates are FIXED and do not move: New Year,
--  Labour Day, National Day, Malaysia Day, Christmas. Those are the same
--  date every year and seeding them is safe.
--
--  THE MOVEABLE ONES ARE NOT SEEDED AND MUST BE ENTERED FROM THE GAZETTE.
--  Chinese New Year, the three Raya holidays, Deepavali, Wesak,
--  Thaipusam, Awal Muharram, Maulidur Rasul and the Sultan of Perak's
--  birthday all move, several of them on sightings announced weeks
--  beforehand. A seeded guess at one of those is worse than an empty
--  table: an empty table is visibly incomplete and somebody fills it,
--  whereas a wrong date is invisible and mis-pays everybody who worked
--  that day. The admin screen lists the ones still missing for the year.
--
--  PERAK, NOT KUALA LUMPUR. Star Swim operates in Ipoh. State holidays
--  differ, so `kind` records whether a row is national, Perak's, or a
--  closure the company declared itself.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── The list ───────────────────────────────────────────────────────────
create table if not exists public_holidays (
  id           uuid primary key default gen_random_uuid(),
  holiday_date date not null,
  name         text not null,
  -- national : gazetted for the whole federation
  -- state    : Perak only, which is the state we operate in
  -- company  : a closure the office declared, not a gazetted holiday
  kind         text not null default 'national',
  is_active    boolean not null default true,
  notes        text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid,
  constraint public_holidays_kind_valid
    check (kind in ('national','state','company')),
  -- ONE ROW PER DAY. Two entries for 1 January would count the day
  -- twice in a month's totals and the second would be invisible on a
  -- screen that lists by date.
  constraint public_holidays_one_per_day unique (holiday_date)
);

comment on table public_holidays is
  'Gazetted public holidays and company closures, so the attendance '
  'report can tell a public holiday from an ordinary rest day. Fixed-'
  'date holidays are seeded; the moveable ones are entered from the '
  'gazette each year, because a wrong date mis-pays everybody who '
  'worked it and nothing would say so.';
comment on column public_holidays.kind is
  'national | state (Perak) | company. State matters because we operate '
  'in Ipoh and Perak''s list is not the federal one.';


-- ─── The ones that never move ───────────────────────────────────────────
-- Five years forward, because a roster is written months ahead and an
-- empty next year reads as "no holidays" rather than "not entered yet".
do $$
declare
  y integer;
  v_from integer := extract(year from current_date)::integer;
begin
  for y in v_from .. v_from + 4 loop
    insert into public_holidays (holiday_date, name, kind) values
      (make_date(y,  1,  1), 'New Year''s Day',   'national'),
      (make_date(y,  5,  1), 'Labour Day',        'national'),
      (make_date(y,  8, 31), 'National Day',      'national'),
      (make_date(y,  9, 16), 'Malaysia Day',      'national'),
      (make_date(y, 12, 25), 'Christmas Day',     'national')
    on conflict (holiday_date) do nothing;
  end loop;
end $$;


-- ─── Who may change it ──────────────────────────────────────────────────
-- The same two seats the Settings screen is gated on. A holiday list is
-- a payroll input, not a preference.
create or replace function can_set_holidays()
returns boolean
language plpgsql stable security definer set search_path = public
as $$
declare v_role text;
begin
  begin
    v_role := auth.jwt() -> 'app_metadata' ->> 'ssb_role';
  exception when others then
    v_role := null;            -- service_role, or a direct SQL session
  end;
  return coalesce(v_role, '') in ('sysadmin', 'center_owner');
end $$;

comment on function can_set_holidays() is
  'May this seat edit the holiday calendar? sysadmin and centre owner '
  'only. It is a payroll input: a day added here changes what everybody '
  'who worked it is owed.';

-- Granted back to service_role BY NAME. "revoke all from public" also
-- takes EXECUTE from service_role -- the role the Edge Functions run as
-- -- and SECURITY DEFINER does not cover it: that decides whose
-- privileges the body runs WITH, not who may call it. This has cost this
-- project a live gate function once already.
revoke all on function can_set_holidays() from public, anon;
grant execute on function can_set_holidays() to authenticated, service_role;


-- ─── Row security ───────────────────────────────────────────────────────
-- Read by every signed-in seat, because the roster screen and the report
-- both draw it. Written by two.
alter table public_holidays enable row level security;

drop policy if exists public_holidays_read on public_holidays;
create policy public_holidays_read on public_holidays for select
  using (auth.uid() is not null);

drop policy if exists public_holidays_write on public_holidays;
create policy public_holidays_write on public_holidays for all
  using (can_set_holidays()) with check (can_set_holidays());

-- NOT "revoke all from public": that also takes the privilege from
-- service_role, which is the role the Edge Functions run as. The policy
-- above is what limits who may write; the grant only opens the door.
grant select on public_holidays to authenticated;
grant insert, update, delete on public_holidays to authenticated;

create index if not exists public_holidays_date_idx
  on public_holidays (holiday_date) where is_active;

notify pgrst, 'reload schema';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (
  select 1 as ord, 'seeded' as part,
         'fixed-date holidays, this year' as item,
         coalesce((select string_agg(to_char(holiday_date,'DD Mon') || ' ' || name,
                                     '  ·  ' order by holiday_date)
                     from public_holidays
                    where is_active
                      and extract(year from holiday_date) = extract(year from current_date)),
                  'NONE -- the seed did not run') as detail
  union all
  select 2, 'seeded', 'years covered',
         (select min(extract(year from holiday_date))::text || ' to '
              || max(extract(year from holiday_date))::text
            from public_holidays)
  union all
  -- THE POINT OF THE SCREEN. A list holding only the five fixed days is
  -- not a holiday calendar, and an office that does not know that will
  -- read the report's "public holidays" column as the whole truth.
  select 3, 'TO ENTER', 'still missing, and they move every year',
         'Chinese New Year (2 days) · Thaipusam · Hari Raya Aidilfitri (2) · '
      || 'Wesak · Agong''s birthday · Sultan of Perak''s birthday · '
      || 'Awal Muharram · Hari Raya Haji · Maulidur Rasul · Deepavali. '
      || 'Enter them from the gazette in Attendance -> Holidays. They are '
      || 'deliberately not seeded: a wrong date mis-pays everybody who '
      || 'worked that day and nothing would say so.'
  union all
  select 4, 'who may edit', 'sysadmin and centre owner',
         case when to_regprocedure('public.can_set_holidays()') is not null
              then 'can_set_holidays() installed' else 'MISSING' end
  union all
  select 5, 'row security', 'read by any signed-in seat, written by two',
         (select case when relrowsecurity then 'on, '
                   || (select count(*)::text from pg_policies
                        where tablename = 'public_holidays') || ' policies'
                      else 'OFF -- run supabase_rls_guard.sql now' end
            from pg_class where relname = 'public_holidays')
  union all
  select 6, 'next', 'this file created a table',
         'Run supabase_rls_guard.sql. That is the second half of the job.'
) t order by ord;
