-- ════════════════════════════════════════════════════════════════════════
--  Rest days you can manage, and that the roster knows about
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES A TABLE, so run supabase_rls_guard.sql after it. That is
--  the second half of the job and not optional: row security is the only
--  thing between the anon key — which is printed in every page we serve
--  — and this database. The guard's last query names anything left open.
--
--  WHAT THIS ADDS TO THE STANDING PATTERN
--  admin_employees.rest_days already holds the weekdays somebody is
--  normally off: Sarah on Fridays, Zoe on Mondays. That is the contract,
--  and it is right nearly always.
--
--  What it cannot say is "this week Zoe swapped her Monday for the
--  Thursday". A pattern of weekdays has no room for one week being
--  different, and a centre that covers for each other has those weeks
--  constantly. So:
--
--    crew_rest_overrides   one row per person per DATE, saying this
--                          particular day either IS a rest day or is NOT,
--                          whatever the weekday pattern says.
--
--  Two directions, because a swap is two facts and recording only one of
--  them leaves somebody with six working days or with two rests. Moving
--  Monday to Thursday is "Monday is NOT a rest this week" AND "Thursday
--  IS", and the screen writes both together.
--
--  WHY A DATE TABLE RATHER THAN A SECOND PATTERN. A rotating pattern can
--  always be written down as dates; dates cannot always be written down
--  as a pattern. The table takes whichever shape the centre turns out to
--  work in, including one that changes, without this file being revisited.
--
--  AND WHY THE SESSION CARRIES THE REASON
--  Rostering somebody onto their rest day is allowed — the office covers
--  gaps that way — but it is a decision, and in a month's time nobody
--  remembers whose. shifts.rest_day_reason holds the one line the
--  scheduler gives at the time, and the masterfile prints it beside the
--  yellow. A colour says that it happened; the reason says it was meant.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── 1. One day, one person, one answer ─────────────────────────────────
create table if not exists crew_rest_overrides (
  id         uuid primary key default gen_random_uuid(),
  crew_id    uuid not null references admin_employees(id) on delete cascade,
  on_date    date not null,
  -- true  = a rest day this once, though the pattern says a working day
  -- false = a working day this once, though the pattern says a rest
  is_rest    boolean not null,
  reason     text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- ONE ROW PER PERSON PER DAY. Two rows saying opposite things about
  -- one Tuesday is a question nothing can answer, and it would answer
  -- itself differently depending on which came back first.
  constraint crew_rest_overrides_one_per_day unique (crew_id, on_date)
);

create index if not exists crew_rest_overrides_date_idx
  on crew_rest_overrides (on_date);
create index if not exists crew_rest_overrides_crew_idx
  on crew_rest_overrides (crew_id, on_date);

comment on table crew_rest_overrides is
  'One day at a time, where it differs from the weekday pattern in '
  'admin_employees.rest_days. is_rest true = a rest this once; false = a '
  'working day this once. A swap writes both halves.';


-- ─── 2. The one place the question is answered ──────────────────────────
-- Both the reports and the roster ask "is this a rest day for this
-- person", and they must not each work it out. Two implementations of
-- one rule is how a screen and a payslip come to disagree about the same
-- Tuesday.
create or replace function crew_is_rest_day(p_crew uuid, p_date date)
returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce(
    -- The day itself wins, in whichever direction it was set.
    (select o.is_rest from crew_rest_overrides o
      where o.crew_id = p_crew and o.on_date = p_date),
    -- Otherwise the standing pattern, by ISO weekday: 1 = Monday.
    (select e.rest_days is not null
            and extract(isodow from p_date)::smallint = any(e.rest_days)
       from admin_employees e where e.id = p_crew),
    false);
$$;

comment on function crew_is_rest_day(uuid, date) is
  'The only place the rest-day question is answered. An override for '
  'that exact day wins; otherwise the weekday pattern; otherwise false. '
  'Reports and the roster both call it so they cannot disagree.';

-- Called by the website with the signed-in person's own JWT, and by the
-- Edge Functions as service_role. REVOKE FROM PUBLIC TAKES IT FROM
-- service_role TOO, which security definer does not put back: that
-- decides whose privileges the body runs with, not who may call it.
revoke all on function crew_is_rest_day(uuid, date) from public, anon;
grant execute on function crew_is_rest_day(uuid, date) to authenticated, service_role;


-- ─── 3. Why somebody was rostered onto their rest day ───────────────────
alter table shifts
  add column if not exists rest_day_reason text;

comment on column shifts.rest_day_reason is
  'What the scheduler said when rostering this session onto the worker''s '
  'rest day. Printed beside the highlight on the masterfile: the colour '
  'says it happened, this says it was meant.';


-- ─── 4. Who may read and change it ──────────────────────────────────────
alter table crew_rest_overrides enable row level security;

drop policy if exists cro_read  on crew_rest_overrides;
drop policy if exists cro_write on crew_rest_overrides;

-- Readable by anybody signed in to the website, because the roster tints
-- a rest day for whoever is looking at it. Changeable only by a seat
-- that may change the roster.
create policy cro_read on crew_rest_overrides for select
  using (is_website_login());
create policy cro_write on crew_rest_overrides for all
  using (can_write_office()) with check (can_write_office());

revoke all on crew_rest_overrides from anon;
grant select on crew_rest_overrides to authenticated;
grant insert, update, delete on crew_rest_overrides to authenticated;

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  select 1 as ord, '' as sortkey, 'ready' as part, 'What is in' as item,
         'crew_rest_overrides (one row per person per day), '
      || 'crew_is_rest_day(crew, date), and shifts.rest_day_reason.' as detail

  union all
  select 2, '', 'ready', 'Row security',
         case when exists (select 1 from pg_policies
                            where tablename = 'crew_rest_overrides')
              then 'On, with a read policy for anybody signed in and a write policy '
                || 'for the office. Run supabase_rls_guard.sql anyway — it is the '
                || 'second half of the job and it checks every other table too.'
              else 'NOT ON. Run supabase_rls_guard.sql now.' end

  union all
  select 3, '', 'the standing pattern', 'Set so far',
         (select count(*)::text from admin_employees
           where rest_days is not null and coalesce(status,'') <> 'archived')
      || ' of '
      || (select count(*)::text from admin_employees
           where coalesce(status,'') <> 'archived')
      || ' instructors have their usual rest days recorded.'

  union all
  select 4, '', 'next', 'Where to set them',
         'Attendance → Rest days. Set each person''s usual weekday there, and '
      || 'use the same screen to move one for a single week. The roster tints a '
      || 'rest day and asks for a reason before it will put a session on one.'

) t order by ord, sortkey;
