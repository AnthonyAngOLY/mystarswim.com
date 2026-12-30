-- ════════════════════════════════════════════════════════════════════════
--  Ikan Do It! — the whole database, first file
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the SQL editor of the IKAN PROJECT. Safe to
--  re-run. It creates every table the meet needs, turns row security on
--  for all of them, and seeds the three events, the five age groups and
--  the one settings row.
--
--  ┌──────────────────────────────────────────────────────────────────┐
--  │  THIS IS NOT THE ACADEMY'S DATABASE.                             │
--  │  It belongs to the separate Supabase project created for the     │
--  │  Perak Novice Swim Series. Nothing here touches ssb-scheduler,   │
--  │  and a sign-in code issued here cannot open mystarswim.com --    │
--  │  not because code forbids it but because there is no shared      │
--  │  auth to forbid. That was the point of a second project.         │
--  │                                                                  │
--  │  So this file is NOT in supabase_migration_check.sql. That file  │
--  │  asks the academy's database what it holds, and would report     │
--  │  this one missing for ever.                                      │
--  └──────────────────────────────────────────────────────────────────┘
--
--  EVERY NAME IS PREFIXED ikan_. Two reasons. In the live project it
--  says at a glance what belongs to the meet. In tests/sql.test.js it
--  installs beside eighty academy migrations in one Postgres without a
--  single collision -- so the meet's SQL is RUN on every commit rather
--  than read, which is the only way the faults this repo has already
--  paid for get caught: min(uuid) that installs clean and dies on first
--  call, a revoke that quietly takes execute away from service_role.
--
--  WHO MAY DO WHAT
--    anon           nothing. Not one table. The public page reads the
--                   meet's details through ikan_public_info(), which
--                   returns what a flyer says and no more. The anon key
--                   is printed in every page we serve.
--    authenticated  their own account and nothing else: their swimmers,
--                   their entries, their payments, their messages.
--    admin          an auth user carrying app_metadata.ikan_role =
--                   'admin'. Anthony creates these in the dashboard;
--                   there is no sign-up path to one.
--    service_role   the Edge Functions. Bypasses row security, as it
--                   always does.
--
--  AFTER THIS FILE, RUN supabase_rls_guard.sql. Every table here is
--  created with row security on and policies written, but the guard is
--  what PROVES it -- and its last query names anything left open. A
--  table without it is readable by anyone who views source.
--
--  ── Records ──────────────────────────────────────────────────────────
--  Void, do not delete. A swimmer who pulls out is withdrawn_at, an
--  entry is withdrawn, a payment is voided. The entry list of a meet is
--  the record of who was there, and a deleted row answers no question
--  anybody asks afterwards.
-- ════════════════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;


-- ─── Who is asking ──────────────────────────────────────────────────────
--
-- ikan_is_admin() reads request.jwt.claims rather than auth.jwt().
-- auth.jwt() RAISES when there is no token, which is exactly the case a
-- policy meets most often -- the public page, with no session at all --
-- and a policy that raises is a page that breaks rather than a page that
-- shows less. current_setting(..., true) returns null instead.
create or replace function ikan_is_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb
      -> 'app_metadata' ->> 'ikan_role', '') = 'admin';
$$;

-- ikan_my_account_id() is NOT here, though it belongs with its sibling.
-- It reads ikan_accounts, and a SQL function's body is parsed the moment
-- it is created -- not, as in plpgsql, the moment it is called -- so a
-- version of this file that defined it up here failed to install at all
-- with "relation ikan_accounts does not exist". It is further down, the
-- other side of the tables.


-- ─── Settings: the things the office changes without a deploy ───────────
--
-- Keyed on a boolean so there can only ever be one row. The bank account
-- and the DuitNow QR live HERE and not in the repository: a payment
-- instrument does not belong in version control, and this way the
-- account can change without anybody deploying anything.
create table if not exists ikan_settings (
  id                 boolean primary key default true check (id),
  series_code        text        not null default 'IK2701',
  meet_name          text        not null default 'Ikan Do It!',
  meet_date          date,
  report_time        time,
  venue_name         text,
  venue_note         text,
  -- Age is taken by YEAR, as of this date. Not by birthday. A child who
  -- turns 9 at any point in 2027 swims in the 9-10 group.
  age_as_of          date        not null default date '2027-01-01',
  entry_fee_cents    integer     not null default 12000 check (entry_fee_cents >= 0),
  capacity           integer     not null default 300 check (capacity > 0),
  entries_close      date,
  registration_open  boolean     not null default true,
  contact_phone      text,
  bank_name          text,
  bank_account_name  text,
  bank_account_no    text,
  duitnow_qr_path    text,
  updated_at         timestamptz not null default now()
);

insert into ikan_settings (id) values (true) on conflict (id) do nothing;


-- ─── The three events ───────────────────────────────────────────────────
--
-- 'doit' is the third. It was 'race' until Anthony renamed it: Ikan Do
-- It reads aloud as "I can do it", which is the whole idea, and Ikan
-- Race does not. The CODE is what every other table joins on, so it is
-- the one thing that must not be renamed again casually.
create table if not exists ikan_events (
  id          uuid primary key default gen_random_uuid(),
  code        text    not null unique check (code in ('kick','swim','doit')),
  label       text    not null,
  distance_m  integer not null check (distance_m > 0),
  blurb       text,
  sort_order  integer not null default 0,
  is_active   boolean not null default true
);

insert into ikan_events (code, label, distance_m, sort_order, blurb) values
  -- A lap is one crossing of the pool, which is the word a parent who has
  -- never been to a meet reads correctly. The 50 is swum in the 50 m pool:
  -- one lap, no turn. The meet does not run on a single pool, and writing
  -- it as though it did is how a two-lap 50 reached a printed poster.
  ('kick','Ikan Kick!',25,1,
   'One lap, kicking, holding the kickboard handed out at the start. Any kick. No fins.'),
  ('swim','Ikan Swim!',25,2,
   'One lap unassisted. Any stroke at all. No board and no equipment.'),
  ('doit','Ikan Race!',50,3,
   'One lap of the 50 m pool, from the block or the deck. One recognisable stroke, '
   'without stopping, and no turn.')
on conflict (code) do update
  set label = excluded.label, distance_m = excluded.distance_m,
      blurb = excluded.blurb, sort_order = excluded.sort_order;


-- ─── Age groups ─────────────────────────────────────────────────────────
--
-- max_age null means "and over". The bands are a table and not a CASE in
-- some function because Anthony will change them, and changing them must
-- not mean changing code.
create table if not exists ikan_age_groups (
  id          uuid primary key default gen_random_uuid(),
  label       text    not null,
  min_age     integer not null,
  max_age     integer,
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  check (max_age is null or max_age >= min_age)
);

insert into ikan_age_groups (label, min_age, max_age, sort_order)
select v.label, v.min_age, v.max_age, v.sort_order
  from (values ('6 & under',0,6,1), ('7–8',7,8,2), ('9–10',9,10,3),
               ('11–12',11,12,4), ('13 & over',13,null,5))
       as v(label,min_age,max_age,sort_order)
 where not exists (select 1 from ikan_age_groups);


-- ─── Accounts ───────────────────────────────────────────────────────────
--
-- "Account", not "parent". A coach entering a squad of eleven is the
-- commonest multi-swimmer case there is, and calling them a parent in
-- the schema means calling them one on every screen afterwards.
create sequence if not exists ikan_account_no_seq start 1;

create table if not exists ikan_accounts (
  id            uuid primary key default gen_random_uuid(),
  auth_user_id  uuid unique,
  account_no    integer not null unique default nextval('ikan_account_no_seq'),
  full_name     text    not null,
  phone         text    not null unique,
  email         text,
  relationship  text    not null default 'parent'
                check (relationship in ('parent','guardian','coach','teacher','other')),
  created_at    timestamptz not null default now(),
  archived_at   timestamptz
);


-- ─── Swimmers ───────────────────────────────────────────────────────────
--
-- swimmer_no is the ordinal WITHIN the account -- the -1 on the end of
-- IK2701-0042-1. It is assigned once and never reused, so withdrawing
-- the second of three children does not renumber the third on a start
-- list that has already been printed.
create table if not exists ikan_swimmers (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid not null references ikan_accounts(id),
  swimmer_no      integer not null,
  full_name       text not null,
  dob             date not null,
  sex             text not null check (sex in ('boy','girl')),
  club            text,
  -- Not optional in practice, whatever the form says: this is a water
  -- event for children and somebody has to be reachable who is not in
  -- the queue for the toilets.
  emergency_name  text,
  emergency_phone text,
  -- Asthma, epilepsy, a hearing aid, autism. What the Water Buddy in
  -- that lane needs to know, which is what the "medically fit" tick is
  -- actually for.
  medical_note    text,
  water_confident boolean,
  -- Children are photographed at this meet. Default false, because a
  -- consent nobody gave is not consent.
  photo_consent   boolean not null default false,
  checked_in_at   timestamptz,
  withdrawn_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (account_id, swimmer_no)
);

create index if not exists ikan_swimmers_account on ikan_swimmers(account_id);


-- ─── Entries ────────────────────────────────────────────────────────────
--
-- One row per swimmer per event. result is what decides a medal: no
-- placings are kept, but somebody has to know who finished, or the
-- medal table at the end of the lane is guesswork.
create table if not exists ikan_entries (
  id              uuid primary key default gen_random_uuid(),
  swimmer_id      uuid not null references ikan_swimmers(id),
  event_id        uuid not null references ikan_events(id),
  program_item_id uuid,
  heat_no         integer,
  lane            integer,
  result          text check (result in ('finished','did_not_finish','no_show')),
  result_at       timestamptz,
  withdrawn_at    timestamptz,
  created_at      timestamptz not null default now(),
  unique (swimmer_id, event_id)
);

create index if not exists ikan_entries_swimmer on ikan_entries(swimmer_id);
create index if not exists ikan_entries_event on ikan_entries(event_id);


-- ─── The programme, and the heats inside it ─────────────────────────────
--
-- A programme item is one block of the morning: an event, a sex and an
-- age group, in running order. The heats inside it are not a table --
-- a heat is just (programme item, heat_no), carried on the entry. One
-- less thing to keep in step when a start list is regenerated.
--
-- locked_at is the moment it was printed. After that the heat and lane
-- on a sheet in a marshal's hand and the heat and lane in the database
-- are the same thing, and must stay so.
create table if not exists ikan_program_items (
  id            uuid primary key default gen_random_uuid(),
  order_no      integer not null,
  event_id      uuid not null references ikan_events(id),
  sex           text not null check (sex in ('boy','girl','mixed')),
  age_group_id  uuid references ikan_age_groups(id),
  lanes         integer not null default 6 check (lanes between 1 and 12),
  locked_at     timestamptz,
  created_at    timestamptz not null default now()
);


-- ─── Payments ───────────────────────────────────────────────────────────
--
-- THE SCAN IS ADMIN-ONLY AND IT NEVER DECIDES ANYTHING. scan_* is what
-- a machine read off the uploaded slip; it raises a flag for the office
-- and is not shown to the account holder and not used to confirm a
-- payment. A system that tells a parent their transfer looks short, and
-- is wrong, has cost more than the hour it saved.
create table if not exists ikan_payments (
  id                     uuid primary key default gen_random_uuid(),
  account_id             uuid not null references ikan_accounts(id),
  declared_amount_cents  integer check (declared_amount_cents >= 0),
  slip_path              text,
  reference              text,
  scan_amount_cents      integer,
  scan_reference         text,
  scan_at                timestamptz,
  scan_raw               jsonb,
  status                 text not null default 'submitted'
                         check (status in ('submitted','confirmed','rejected','voided')),
  confirmed_amount_cents integer,
  admin_note             text,
  decided_at             timestamptz,
  created_at             timestamptz not null default now()
);

create index if not exists ikan_payments_account on ikan_payments(account_id);


-- ─── Talking to the office ──────────────────────────────────────────────
create table if not exists ikan_messages (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references ikan_accounts(id),
  from_admin  boolean not null default false,
  author      text,
  body        text not null check (length(btrim(body)) > 0),
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);

create index if not exists ikan_messages_account on ikan_messages(account_id, created_at);

create table if not exists ikan_announcements (
  id           uuid primary key default gen_random_uuid(),
  title        text not null,
  body         text not null,
  published_at timestamptz,
  created_at   timestamptz not null default now()
);


-- ─── What the office did, and when ──────────────────────────────────────
create table if not exists ikan_audit (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor      uuid,
  action     text not null,
  table_name text not null,
  row_id     uuid,
  detail     jsonb
);


-- ─── Arithmetic everyone has to agree on ────────────────────────────────

-- The signed-in registrant's account, or null. SECURITY DEFINER because
-- it is called FROM the policies that guard ikan_accounts, and a reader
-- who cannot yet see their own row has to be able to find out which row
-- is theirs.
create or replace function ikan_my_account_id() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id from ikan_accounts a
   where a.auth_user_id = auth.uid() and a.archived_at is null
   limit 1;
$$;

-- Age by year, as of the settings date. Not by birthday.
create or replace function ikan_age(p_dob date) returns integer
language sql stable as $$
  select extract(year from s.age_as_of)::int - extract(year from p_dob)::int
    from ikan_settings s where s.id;
$$;

create or replace function ikan_age_group_for(p_dob date) returns uuid
language sql stable as $$
  select g.id from ikan_age_groups g
   where g.is_active
     and ikan_age(p_dob) >= g.min_age
     and (g.max_age is null or ikan_age(p_dob) <= g.max_age)
   order by g.sort_order
   limit 1;
$$;

-- IK2701-0042-1. The last two parts are what a marshal reads off a start
-- list; the series code is there so that series 2 and 3 reuse this
-- database rather than a copy of it.
-- SECURITY DEFINER, and that is not decoration. The body reads the
-- series code out of ikan_settings, and ikan_settings is readable by the
-- office alone because it holds the bank account. Without definer this
-- function returns NULL to every parent who calls it -- not an error, a
-- null, which reads on screen as a missing reference number rather than
-- as a permissions fault. It was caught only by driving it as a real
-- signed-in parent; called as service_role it answered perfectly.
create or replace function ikan_ref(p_account_no integer, p_swimmer_no integer)
returns text language sql stable security definer
set search_path = public, pg_temp as $$
  select s.series_code || '-' || lpad(p_account_no::text, 4, '0')
         || '-' || p_swimmer_no::text
    from ikan_settings s where s.id;
$$;

-- The fee is per SWIMMER, flat, whether they swim one event or three.
-- A withdrawn swimmer is not charged for.
-- THE ARGUMENT IS CHECKED, not trusted. These run as definer, so they
-- see every row; without the guard any signed-in person could pass
-- somebody else's account id and be told what that family owes and
-- whether they have paid. The id is not a secret -- it is on their own
-- reference number -- so the guard has to be in the body.
create or replace function ikan_account_due_cents(p_account uuid)
returns integer language sql stable security definer
set search_path = public, pg_temp as $$
  select case when p_account = ikan_my_account_id() or ikan_is_admin() then
    coalesce((select count(*) from ikan_swimmers w
               where w.account_id = p_account and w.withdrawn_at is null), 0)::int
    * (select entry_fee_cents from ikan_settings where id)
  end;
$$;

-- Confirmed money in, against this account.
create or replace function ikan_account_paid_cents(p_account uuid)
returns integer language sql stable security definer
set search_path = public, pg_temp as $$
  select case when p_account = ikan_my_account_id() or ikan_is_admin() then
    coalesce((select sum(coalesce(p.confirmed_amount_cents, p.declared_amount_cents))
                from ikan_payments p
               where p.account_id = p_account and p.status = 'confirmed'), 0)::int
  end;
$$;

-- An account is LOCKED once any payment against it is confirmed. From
-- then on the account holder may not add, change or remove a swimmer or
-- an event; the office can, on request, through the message thread.
create or replace function ikan_account_locked(p_account uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp as $$
  select exists (select 1 from ikan_payments p
                  where p.account_id = p_account and p.status = 'confirmed');
$$;

create or replace function ikan_entered_count() returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from ikan_swimmers where withdrawn_at is null;
$$;

create or replace function ikan_places_left() returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select greatest(0, (select capacity from ikan_settings where id) - ikan_entered_count());
$$;


-- Where to send the money. Signed-in only: ikan_settings itself is
-- readable by nobody but the office, because it holds the bank account,
-- and the anon key is printed in every page we serve. A parent who has
-- registered is not anon.
create or replace function ikan_payment_details() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when ikan_my_account_id() is not null or ikan_is_admin() then
    jsonb_build_object('bank_name', s.bank_name,
                       'account_name', s.bank_account_name,
                       'account_no', s.bank_account_no,
                       'duitnow_qr_path', s.duitnow_qr_path,
                       'amount_due_cents', ikan_account_due_cents(ikan_my_account_id()),
                       'amount_paid_cents', ikan_account_paid_cents(ikan_my_account_id()))
  end from ikan_settings s where s.id;
$$;


-- ─── The one thing the public page may ask ──────────────────────────────
--
-- What a flyer says, and nothing else. No bank details, no counts of
-- anything but places left. anon holds no privilege on any table in this
-- database; this function is the whole of its reach.
create or replace function ikan_public_info() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'series_code',       s.series_code,
    'meet_name',         s.meet_name,
    'meet_date',         s.meet_date,
    'report_time',       s.report_time,
    'venue_name',        s.venue_name,
    'venue_note',        s.venue_note,
    'entries_close',     s.entries_close,
    'entry_fee_cents',   s.entry_fee_cents,
    'age_as_of',         s.age_as_of,
    'capacity',          s.capacity,
    'places_left',       ikan_places_left(),
    'registration_open', s.registration_open and ikan_places_left() > 0
                         and (s.entries_close is null or current_date <= s.entries_close),
    'contact_phone',     s.contact_phone,
    'events', (select jsonb_agg(jsonb_build_object(
                        -- The id, because the portal writes ikan_entries
                        -- rows against it. The code is what a person
                        -- reads; the id is what the table joins on, and
                        -- without it the sign-up can add a swimmer and
                        -- then fail to give them any events.
                        'id', e.id,
                        'code', e.code, 'label', e.label,
                        'distance_m', e.distance_m, 'blurb', e.blurb)
                      order by e.sort_order)
                 from ikan_events e where e.is_active),
    'age_groups', (select jsonb_agg(jsonb_build_object(
                        'label', g.label, 'min_age', g.min_age, 'max_age', g.max_age)
                      order by g.sort_order)
                     from ikan_age_groups g where g.is_active))
  from ikan_settings s where s.id;
$$;


-- ─── The cap is 300, and it is the database that says so ────────────────
--
-- Not the screen. A counter in JavaScript is a counter two people can
-- pass at the same moment, and the first anyone hears of it is 301
-- swimmers at a 300-swimmer pool. The office can still go past it --
-- that is what pool-side entry IS -- but only as the office.
create or replace function ikan_capacity_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if ikan_is_admin() then return new; end if;
  if ikan_entered_count() >= (select capacity from ikan_settings where id) then
    raise exception 'Entries are full: % swimmers is the limit for this meet.',
      (select capacity from ikan_settings where id)
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists ikan_capacity_guard_t on ikan_swimmers;
create trigger ikan_capacity_guard_t before insert on ikan_swimmers
  for each row execute function ikan_capacity_guard();

-- swimmer_no is assigned here rather than by the caller, so two tabs
-- adding a child at once cannot both decide they are number 2.
create or replace function ikan_swimmer_no() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.swimmer_no is null then
    select coalesce(max(w.swimmer_no), 0) + 1 into new.swimmer_no
      from ikan_swimmers w where w.account_id = new.account_id;
  end if;
  return new;
end $$;

drop trigger if exists ikan_swimmer_no_t on ikan_swimmers;
create trigger ikan_swimmer_no_t before insert on ikan_swimmers
  for each row execute function ikan_swimmer_no();


-- ─── Row security ───────────────────────────────────────────────────────
--
-- On for every table, with policies written in the same file that
-- creates them. roster_weeks sat open for a week in the other database
-- because the two were done on different days.

alter table ikan_settings      enable row level security;
alter table ikan_events        enable row level security;
alter table ikan_age_groups    enable row level security;
alter table ikan_accounts      enable row level security;
alter table ikan_swimmers      enable row level security;
alter table ikan_entries       enable row level security;
alter table ikan_program_items enable row level security;
alter table ikan_payments      enable row level security;
alter table ikan_messages      enable row level security;
alter table ikan_announcements enable row level security;
alter table ikan_audit         enable row level security;

do $policies$
declare
  t text;
begin
  -- Admin may do anything, on everything. One loop rather than eleven
  -- near-identical policies typed out, because eleven typed-out policies
  -- is eleven chances to leave one off.
  foreach t in array array['ikan_settings','ikan_events','ikan_age_groups',
                           'ikan_accounts','ikan_swimmers','ikan_entries',
                           'ikan_program_items','ikan_payments','ikan_messages',
                           'ikan_announcements','ikan_audit']
  loop
    execute format('drop policy if exists %I on %I', t || '_admin_all', t);
    execute format(
      'create policy %I on %I for all to authenticated using (ikan_is_admin()) '
      || 'with check (ikan_is_admin())', t || '_admin_all', t);
  end loop;
end
$policies$;

-- Everybody signed in may read the shape of the meet: the events and
-- the bands. Neither says anything about a person.
drop policy if exists ikan_events_read on ikan_events;
create policy ikan_events_read on ikan_events
  for select to authenticated using (true);

drop policy if exists ikan_age_groups_read on ikan_age_groups;
create policy ikan_age_groups_read on ikan_age_groups
  for select to authenticated using (true);

-- NOT ikan_settings. It holds the bank account.

-- An account holder reads and edits their own row, and no other.
drop policy if exists ikan_accounts_own on ikan_accounts;
create policy ikan_accounts_own on ikan_accounts
  for select to authenticated using (auth_user_id = auth.uid());

drop policy if exists ikan_accounts_own_update on ikan_accounts;
create policy ikan_accounts_own_update on ikan_accounts
  for update to authenticated using (auth_user_id = auth.uid())
  with check (auth_user_id = auth.uid());

-- Claiming the account the OTP just created. Only for yourself, and only
-- once: auth_user_id is unique.
drop policy if exists ikan_accounts_claim on ikan_accounts;
create policy ikan_accounts_claim on ikan_accounts
  for insert to authenticated with check (auth_user_id = auth.uid());

drop policy if exists ikan_swimmers_own on ikan_swimmers;
create policy ikan_swimmers_own on ikan_swimmers
  for select to authenticated using (account_id = ikan_my_account_id());

-- Adding and changing a swimmer stops the moment money is confirmed.
drop policy if exists ikan_swimmers_own_write on ikan_swimmers;
create policy ikan_swimmers_own_write on ikan_swimmers
  for insert to authenticated
  with check (account_id = ikan_my_account_id()
              and not ikan_account_locked(account_id));

drop policy if exists ikan_swimmers_own_edit on ikan_swimmers;
create policy ikan_swimmers_own_edit on ikan_swimmers
  for update to authenticated
  using (account_id = ikan_my_account_id() and not ikan_account_locked(account_id))
  with check (account_id = ikan_my_account_id());

drop policy if exists ikan_entries_own on ikan_entries;
create policy ikan_entries_own on ikan_entries
  for select to authenticated
  using (exists (select 1 from ikan_swimmers w
                  where w.id = swimmer_id and w.account_id = ikan_my_account_id()));

drop policy if exists ikan_entries_own_write on ikan_entries;
create policy ikan_entries_own_write on ikan_entries
  for insert to authenticated
  with check (exists (select 1 from ikan_swimmers w
                       where w.id = swimmer_id
                         and w.account_id = ikan_my_account_id()
                         and not ikan_account_locked(w.account_id)));

drop policy if exists ikan_entries_own_edit on ikan_entries;
create policy ikan_entries_own_edit on ikan_entries
  for update to authenticated
  using (exists (select 1 from ikan_swimmers w
                  where w.id = swimmer_id
                    and w.account_id = ikan_my_account_id()
                    and not ikan_account_locked(w.account_id)))
  with check (exists (select 1 from ikan_swimmers w
                       where w.id = swimmer_id
                         and w.account_id = ikan_my_account_id()));

-- A payment can be sent and read, never edited. What the office decided
-- about it is the office's to write.
drop policy if exists ikan_payments_own on ikan_payments;
create policy ikan_payments_own on ikan_payments
  for select to authenticated using (account_id = ikan_my_account_id());

drop policy if exists ikan_payments_own_send on ikan_payments;
create policy ikan_payments_own_send on ikan_payments
  for insert to authenticated
  with check (account_id = ikan_my_account_id()
              and status = 'submitted'
              and confirmed_amount_cents is null
              and scan_amount_cents is null and scan_at is null);

drop policy if exists ikan_messages_own on ikan_messages;
create policy ikan_messages_own on ikan_messages
  for select to authenticated using (account_id = ikan_my_account_id());

drop policy if exists ikan_messages_own_send on ikan_messages;
create policy ikan_messages_own_send on ikan_messages
  for insert to authenticated
  with check (account_id = ikan_my_account_id() and from_admin = false);

drop policy if exists ikan_announcements_read on ikan_announcements;
create policy ikan_announcements_read on ikan_announcements
  for select to authenticated using (published_at is not null);

-- The programme, once it is locked, is what is pinned to the wall.
drop policy if exists ikan_program_read on ikan_program_items;
create policy ikan_program_read on ikan_program_items
  for select to authenticated using (locked_at is not null);


-- ─── Grants ─────────────────────────────────────────────────────────────
--
-- IT TAKES BOTH, AND I LEARNED THAT THE EXPENSIVE WAY -- twice.
--
-- First: plain Postgres grants EXECUTE on every new function to PUBLIC,
-- and anon inherits PUBLIC, so revoking from anon alone changes nothing.
-- The first version of this file did exactly that and the confirm block
-- still reported "anon MAY call" against all thirteen.
--
-- Then: revoking from PUBLIC alone is not enough EITHER, because
-- Supabase is not plain Postgres. It sets ALTER DEFAULT PRIVILEGES so
-- that every function created in public is granted to anon,
-- authenticated and service_role BY NAME the moment it is created, and
-- a revoke aimed at PUBLIC does not touch a grant aimed at anon. The
-- second version passed against a local Postgres and left ten functions
-- open on the live database -- the family balance and the bank account
-- among them. The local test was not wrong about what it checked; it was
-- checking a database that does not exist, and tests/sqlfixture.sql now
-- grants the way Supabase does so that it cannot happen again.
--
-- So: revoke from public AND anon AND authenticated, by name.
--
-- And then granted back by name. Revoking from PUBLIC also takes execute
-- from service_role, the role every Edge Function runs as, and SECURITY
-- DEFINER does not give it back: definer decides whose privileges the
-- body runs WITH, never who may call it. That exact mistake reached the
-- live database once already and the Edge Functions answered "we could
-- not check that just now".
--
-- The trigger functions are left alone deliberately. A trigger function
-- cannot be called as an ordinary function -- it raises -- and revoking
-- execute on one is a good way to break every insert instead.
do $grants$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure::text as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'ikan\_%'
       and p.prorettype <> 'trigger'::regtype
  loop
    execute format('revoke execute on function %s from public, anon, authenticated',
                   f.sig);
    -- And handed straight back to service_role. Revoking without this is
    -- the fault that reached the live database once already: the Edge
    -- Functions answered "we could not check that just now", and
    -- SECURITY DEFINER did not save them -- definer decides whose
    -- privileges the body runs WITH, never who may call it.
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end
$grants$;

-- Only this one is for a stranger. It returns what a flyer says.
grant execute on function ikan_public_info()  to anon, authenticated, service_role;
grant execute on function ikan_places_left()  to anon, authenticated, service_role;

-- Called from inside the policies, so the role being policed needs it.
grant execute on function ikan_is_admin()              to authenticated, service_role;
grant execute on function ikan_my_account_id()         to authenticated, service_role;
grant execute on function ikan_account_locked(uuid)    to authenticated, service_role;

grant execute on function ikan_account_due_cents(uuid)  to authenticated, service_role;
grant execute on function ikan_account_paid_cents(uuid) to authenticated, service_role;
grant execute on function ikan_payment_details()        to authenticated, service_role;
grant execute on function ikan_entered_count()          to authenticated, service_role;
grant execute on function ikan_age(date)                to authenticated, service_role;
grant execute on function ikan_age_group_for(date)      to authenticated, service_role;
grant execute on function ikan_ref(integer, integer)    to authenticated, service_role;

-- anon holds nothing on any table. Stated rather than assumed.
revoke all on ikan_settings, ikan_events, ikan_age_groups, ikan_accounts,
              ikan_swimmers, ikan_entries, ikan_program_items, ikan_payments,
              ikan_messages, ikan_announcements, ikan_audit
  from anon;


-- ════════════════════════════════════════════════════════════════════════
--  Confirm. ONE statement -- the editor shows the last one only, so a
--  file that ends in three selects reports one of them and the other two
--  are simply not there.
-- ════════════════════════════════════════════════════════════════════════
select part, item, state from (
  select 1 as ord, 'table' as part, c.relname as item,
         case when c.relrowsecurity then
                case when (select count(*) from pg_policy p where p.polrelid = c.oid) = 0
                     then 'RLS ON but NO POLICY — nobody can read it'
                     else 'RLS on, ' || (select count(*) from pg_policy p
                                          where p.polrelid = c.oid)::text || ' policies' end
              else 'OPEN — ANYONE WITH THE ANON KEY CAN READ AND WRITE IT' end as state
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'ikan\_%'
  union all
  select 2, 'function', p.proname,
         case when p.prorettype = 'trigger'::regtype then 'trigger only'
              when has_function_privilege('anon', p.oid, 'execute')
                then 'anon MAY call' else 'anon may not call' end
         || case when has_function_privilege('service_role', p.oid, 'execute')
                 then '' else '  ** service_role CANNOT **' end
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname like 'ikan\_%'
  union all
  select 3, 'seed', 'events', (select count(*)::text || ' rows' from ikan_events)
  union all
  select 3, 'seed', 'age groups', (select count(*)::text || ' rows' from ikan_age_groups)
  union all
  select 3, 'seed', 'settings', (select count(*)::text || ' row' from ikan_settings)
  union all
  select 4, 'next', 'supabase_rls_guard.sql',
         'run it after this file — it is the second half of the job'
) x order by ord, part, item;
