-- ─────────────────────────────────────────────────────────────────────────
-- Enough of the real database for the sign-in SQL to run against.
--
-- WHY THIS EXISTS
-- supabase_parent_signin_guard.sql and supabase_parent_password.sql were
-- reviewed by reading. Reading did not notice min(pa.id) on a uuid
-- column. Postgres has no min(uuid), and nothing says so until the
-- function is CALLED -- plpgsql resolves function names at run time, so
-- it installed cleanly, the confirm block reported success, and the
-- first parent to ask for a sign-in code got "we could not check that
-- just now" with the real reason buried in an Edge Function log.
--
-- The same shape of fault as the public-intake function using `db` before
-- `const db` ran: deployed, live, and dead on its newest path.
--
-- So: the smallest schema those two files touch, so they can be executed
-- here rather than read. Not a copy of the production database and not
-- trying to be -- every table is the columns the sign-in actually reads,
-- and nothing else.
-- ─────────────────────────────────────────────────────────────────────────

create extension if not exists pgcrypto;

-- Supabase's roles, which the files grant to.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

-- SUPABASE'S DEFAULT PRIVILEGES, which are not Postgres's.
--
-- A plain Postgres grants EXECUTE on a new function to PUBLIC and
-- nothing else. Supabase additionally sets ALTER DEFAULT PRIVILEGES so
-- that every function created in public is granted to anon,
-- authenticated and service_role BY NAME, the moment it is created.
--
-- The difference is not academic. supabase_ikan_schema.sql revoked
-- execute from PUBLIC on each of its functions and granted back only the
-- two meant for a stranger. Against this fixture, as it was, that passed
-- and the probe reported anon could call exactly two. Against the real
-- Supabase it left anon able to call all thirteen -- including the one
-- that returns a family's balance and the one that returns the bank
-- account -- because revoking PUBLIC does not touch an explicit grant to
-- anon. The test was not wrong about what it checked; it was checking a
-- database that does not exist.
--
-- So the fixture now grants the way Supabase does. A file that wants a
-- function kept from anon has to say so about anon.
alter default privileges in schema public
  grant execute on functions to anon, authenticated, service_role;
alter default privileges in schema public
  grant select, insert, update, delete on tables to anon, authenticated, service_role;

create table parent_accounts (
  id              uuid primary key default gen_random_uuid(),
  display_name    text,
  phone_primary   text,
  phone_secondary text,
  active_phone    text not null default 'primary'
                  check (active_phone in ('primary','secondary')),
  email           text,
  auth_user_id    uuid unique,
  last_login_at   timestamptz,
  created_at      timestamptz not null default now()
);

create or replace function parent_signin_phone(p parent_accounts)
returns text language sql immutable as $$
  select case when p.active_phone = 'secondary' then p.phone_secondary
              else p.phone_primary end;
$$;

create table students (
  id         uuid primary key default gen_random_uuid(),
  account_id uuid references parent_accounts(id),
  name       text,
  is_active  boolean default true
);

-- A one-row settings table, keyed on a boolean. That is the shape the
-- migrations prove it has: supabase_parent_messages.sql writes
-- `insert into parent_message_settings (id) values (true)` and
-- supabase_parent_messages_v2.sql reads `id` in a boolean context. This
-- stub said `id integer`, so all three of those files failed to install
-- here and could never be covered -- and the error blamed them, not the
-- stub. Guessing at a column's type is the same mistake as guessing at
-- its name.
create table parent_message_settings (
  id boolean primary key default true
);

-- Supabase's own auth table. parent_password_uptake counts how many
-- parents have set a password by reading encrypted_password here. The
-- has_table_privilege() guard around that read does not spare us: the
-- statement still has to PARSE, so auth.users must exist even where it
-- cannot be read.
create schema if not exists auth;
create table auth.users (
  id                 uuid primary key default gen_random_uuid(),
  phone              text,
  email              text,
  encrypted_password text
);

-- can_write_office() decides who may read the spend log. The real one
-- reads the JWT; here it is a switch a test flips, because what is being
-- tested is that the functions ask it, not how it answers.
create table _test_state (office boolean not null default true, crew uuid,
                          may_note boolean not null default true,
                          -- Whether this test is sitting in a seat that may
                          -- settle an alert, mark an absence as leave, or
                          -- correct a roster: sysadmin, centre owner or
                          -- administrator. A scheduler is NOT one, which is
                          -- the whole point of the gate, so it has to be
                          -- switchable rather than always true.
                          att_admin boolean not null default true,
                          -- The website seat a test is pretending to be.
                          -- Null means no JWT at all, which is the SQL
                          -- editor and the attendance app.
                          app_user uuid);
insert into _test_state (office) values (true);

create or replace function can_write_office() returns boolean
language sql stable as $$ select office from _test_state limit 1 $$;

-- The attendance side's own gate. In production it reads the JWT role and
-- falls back to a flag on the crew row; here it answers from _test_state,
-- because what is being tested is that a function ASKS it.
-- Phase 1's. A SQL function, so a missing one is a PARSE error in
-- anything that calls it -- which is why its absence here stopped a whole
-- migration installing rather than failing one query.
create or replace function attendance_pay_factor(p_treatment text)
returns numeric language sql immutable as $$
  select case p_treatment when 'full' then 0::numeric
                          when 'half' then 0.5::numeric
                          else 1::numeric end;
$$;

create or replace function attendance_is_admin() returns boolean
language sql stable as $$ select att_admin from _test_state limit 1 $$;
create or replace function attendance_is_hr() returns boolean
language sql stable as $$ select att_admin from _test_state limit 1 $$;

create or replace function is_website_login() returns boolean
language sql stable as $$ select true $$;

-- The project's own reading of a Malaysian mobile. reset_signin_attempts
-- normalises through it, so the fixture needs it.
create or replace function ss_normalise_phone(p_raw text)
returns text language plpgsql immutable as $$
declare d text;
begin
  if p_raw is null then return null; end if;
  d := regexp_replace(p_raw, '[^0-9]', '', 'g');
  if d = '' then return null; end if;
  if left(d, 2) = '60' then return '+' || d; end if;
  if left(d, 1) = '0'  then return '+60' || substr(d, 2); end if;
  return '+60' || d;
end $$;

-- Lesson types, which the grading module hangs a programme off.
create table if not exists scheduler_lesson_types (
  id         uuid primary key default gen_random_uuid(),
  name       text,
  is_active  boolean default true,
  sort_order integer default 0
);

-- A coach, as the attendance app knows them. The grading policies let a
-- crew member write marks, so the fixture needs the function that says
-- whether the caller is one.
create or replace function attendance_my_crew_id() returns uuid
language sql stable as $$ select crew from _test_state limit 1 $$;

-- Enough of the timetable for my_roster_grading to run against.
-- AS THE REAL TABLE IS SHAPED, which is the whole point. This stood as
-- `session_date date` -- a column the live weekly_sessions does not
-- have -- because my_roster_grading filtered on that name. So the
-- fixture was built to fit the function instead of the database, the
-- suite called the function happily, and in production every class list
-- raised "column ws.session_date does not exist" and the app, which
-- catches that call, drew no badges at all. A mock more capable than
-- the real thing cannot catch misuse.
--
-- The live table stores the week and the day; every other file derives
-- the date as (week_start_date + (weekday - 1)). weekday is 1-based
-- from the week start.
create table if not exists weekly_sessions (
  id uuid primary key default gen_random_uuid(),
  week_start_date date, weekday integer,
  start_minute integer, duration_minutes integer);
create table if not exists weekly_session_students (
  id uuid primary key default gen_random_uuid(), session_id uuid, student_id uuid);
-- package_id is nullable in the live table and that matters: a swimmer
-- enrolled without one has no package to carry a syllabus, which is why
-- the lesson type stays as the fallback.
create table if not exists student_enrollments (
  student_id uuid, lesson_type_id uuid, package_id uuid, quantity integer);

-- The scheduler's own. Columns taken from what app.js actually inserts
-- into it, not from what a function seemed to want.
create table if not exists packages (
  id uuid primary key default gen_random_uuid(),
  lesson_type_id uuid, branch_id uuid, name text,
  pax integer, amount numeric, billing_mode text, billing_count integer,
  is_group boolean, fallback_per_pax numeric,
  sort_order integer, is_active boolean not null default true);
create table if not exists admin_employees (
  id uuid primary key default gen_random_uuid(), full_name text);
-- What a crew member is employed as. Free text on the row, which is why
-- supabase_employment_types.sql has to seed the list from it as well as
-- from its own defaults: a value somebody typed or imported must not
-- drop off the list and change their record on the next save.
alter table admin_employees add column if not exists employment_type text;

-- The two tables acting_person_name() falls back to when there is no
-- crew id -- an instructor signed in at a desk, then any other website
-- seat. They are here because plpgsql resolves a table name when the
-- query RUNS: without them the function installs perfectly and raises
-- on the first tick somebody makes from the scheduler, which is the
-- exact shape of the min(uuid) fault this suite exists for.
-- crew_id is the ONLY thing joining the timetable's idea of a coach to
-- the attendance system's idea of the same person. my_roster_grading
-- used to ignore it and compare the two ids directly, which is never
-- true, so every coach's class list came back empty and read as "nobody
-- here is on a syllabus". The column is in the fixture because a test
-- that cannot tell the two ids apart cannot catch that.
create table if not exists scheduler_instructors (
  id uuid primary key default gen_random_uuid(), name text,
  crew_id uuid references admin_employees(id),
  app_user_id uuid, is_active boolean not null default true);
create table if not exists app_users (
  id uuid primary key default gen_random_uuid(), display_name text);

-- The foreign key is the point, not decoration. instructor_id holds a
-- scheduler_instructors id. An earlier probe rostered its coach by
-- writing a CREW id into this column -- the shape the broken function
-- wanted -- and passed. With the key declared, that insert is rejected
-- and the test says so instead of agreeing with the bug.
create table if not exists session_instructors (
  session_id uuid, instructor_id uuid references scheduler_instructors(id));

-- ─── get_my_session_roster: a STAND-IN, and the reason it is one ────────
-- The real one lives in supabase_coach_roster.sql and this suite does
-- not install it, because it stands on the whole attendance migration --
-- which opens `create extension postgis`, for one generated column
-- holding a geofence that no roster or syllabus query reads. Making
-- every run of this suite depend on PostGIS for that is a bad trade, so
-- the real function is still checked by reading. THAT IS A GAP AND IT IS
-- WRITTEN DOWN HERE rather than left to be discovered.
--
-- What this stand-in does NOT do is the thing that made it necessary.
-- It resolves the coach the way the database does -- through
-- scheduler_instructors.crew_id, the only column joining the
-- timetable's id for a person to the attendance system's id for the
-- same person. my_roster_grading used to compare those two ids
-- directly. A fixture that let that work is why the suite was content
-- while every coach's class list came up blank.
--
-- The column list is the real function's, in the real order, including
-- the fifteen columns nothing here fills. A stand-in narrower than the
-- thing it stands for is how the next caller reads a column that is not
-- there and finds out in production.
create or replace function get_my_session_roster(
  p_from date, p_to date, p_include_others boolean default false)
returns table (
  session_id uuid, session_date date, start_time time, end_time time,
  pool_name text, lesson_type text, coach_names text, is_mine boolean,
  is_cancelled boolean, row_id uuid, student_id uuid, student_name text,
  is_replacement boolean, replacement_from text, attendance_status text,
  remark text, credits_left numeric, marked_by text, marked_by_me boolean,
  is_training boolean)
language plpgsql stable as $f$
declare v_me uuid := attendance_my_crew_id(); v_uid uuid;
begin
  begin
    v_uid := (auth.jwt() -> 'app_metadata' ->> 'app_user_id')::uuid;
  exception when others then v_uid := null;
  end;
  if v_me is null and v_uid is null and not can_write_office() then return; end if;
  return query
  select ws.id, (ws.week_start_date + (ws.weekday - 1))::date,
         (ws.start_minute * interval '1 minute')::time,
         ((ws.start_minute + coalesce(ws.duration_minutes, 60)) * interval '1 minute')::time,
         null::text, null::text, null::text, true,
         false, wss.id, wss.student_id, null::text,
         false, null::text, 'pending'::text,
         null::text, null::numeric, null::text, false,
         false
    from weekly_sessions ws
    join weekly_session_students wss on wss.session_id = ws.id
   where (ws.week_start_date + (ws.weekday - 1))::date between p_from and p_to
     and (can_write_office() or exists (
           select 1 from session_instructors si
             join scheduler_instructors sc on sc.id = si.instructor_id
            where si.session_id = ws.id
              and ((v_me is not null and sc.crew_id = v_me)
                or (v_uid is not null and sc.app_user_id = v_uid))));
end $f$;

-- A token, as the functions read one. Supabase's auth.jwt() raises when
-- there is none, and the functions all catch that -- so the default here
-- raises too, or the no-login path would never be the one under test.
create or replace function auth.jwt() returns jsonb
language plpgsql stable as $$
declare v uuid;
begin
  select app_user into v from _test_state limit 1;
  if v is null then
    raise exception 'no JWT';
  end if;
  return jsonb_build_object('app_metadata',
           jsonb_build_object('app_user_id', v::text));
end $$;

-- The one check that decides who may tick. The real one asks whether
-- this person was rostered to that child's water; here it is a switch,
-- because what is under test is that the functions ASK it.
create or replace function can_note_on_student(p_student uuid) returns boolean
language sql stable as $$ select coalesce((select may_note from _test_state limit 1), true) $$;

-- What the parent app reads through. The real one resolves the signed-in
-- auth user; here it is the first account, because what is under test is
-- what my_family does with the answer.
create or replace function my_parent_account_id() returns uuid
language sql stable as $$ select id from parent_accounts order by created_at limit 1 $$;

create table if not exists parent_messages (
  account_id uuid, read_at timestamptz);

insert into parent_message_settings (id) values (true);


-- ═══════════════════════════════════════════════════════════════════════
--  The rest of the schema this project was built on top of
-- ═══════════════════════════════════════════════════════════════════════
--  105 migration files, and for a long time this suite could install 21
--  of them. The other 84 were checked by reading -- which is how
--  my_roster_grading came to filter on a weekly_sessions.session_date
--  that does not exist, install cleanly, and leave every coach's class
--  list silently without badges.
--
--  Most of those 84 were not blocked by anything interesting. They
--  needed the tables that predate this repository: the ones no
--  migration here creates because they were already there. Those are
--  below.
--
--  EVERY COLUMN HERE IS ONE A MIGRATION IN THIS REPOSITORY ACTUALLY
--  ASKS FOR. None is invented to make a file install. That rule is the
--  point: the fault this suite missed came from a fixture shaped to fit
--  the code instead of the database, and a stand-in that is more
--  forgiving than the real thing cannot catch anything.
--
--  Types are deliberately plain. What is under test is whether the SQL
--  can resolve a name and run, not whether a numeric has the right
--  scale.

-- ─── The tables the migrations extend but never create ─────────────────
alter table students add column if not exists account_id uuid;
alter table students add column if not exists guardian_name text;
alter table students add column if not exists guardian_phone text;
alter table students add column if not exists guardian_email text;
alter table students add column if not exists guardian_ic text;
alter table students add column if not exists guardian_tin text;
alter table students add column if not exists created_at timestamptz default now();

alter table parent_accounts add column if not exists account_no text;
alter table parent_accounts add column if not exists email text;
alter table parent_accounts add column if not exists phone_secondary text;
alter table parent_accounts add column if not exists auth_user_id uuid;

alter table admin_employees add column if not exists staff_id text;
alter table admin_employees add column if not exists auth_user_id uuid;
alter table admin_employees add column if not exists archived_at timestamptz;
alter table admin_employees add column if not exists probation_until date;

alter table app_users add column if not exists username text;
alter table app_users add column if not exists is_active boolean not null default true;
alter table app_users add column if not exists role text;
alter table app_users add column if not exists auth_user_id uuid;
alter table app_users add column if not exists last_login_at timestamptz;

alter table scheduler_lesson_types add column if not exists branch_id uuid;
alter table scheduler_lesson_types add column if not exists students_per_instructor integer;
alter table scheduler_lesson_types add column if not exists default_pool_id uuid;

alter table weekly_sessions add column if not exists lesson_type_id uuid;
alter table weekly_sessions add column if not exists pool_id uuid;
-- The public schedule projection joins the lesson type off the session
-- itself, not off the enrolment rows.
alter table weekly_sessions add column if not exists lesson_type_id uuid;
alter table weekly_sessions add column if not exists cancelled_at timestamptz;
alter table weekly_sessions add column if not exists cancelled_reason text;

alter table weekly_session_students add column if not exists attendance_status text default 'pending';
alter table weekly_session_students add column if not exists remark text;
alter table weekly_session_students add column if not exists is_replacement boolean default false;
alter table weekly_session_students add column if not exists replacement_from text;
alter table weekly_session_students add column if not exists student_name text;
alter table weekly_session_students add column if not exists marked_by_crew_id uuid;
alter table weekly_session_students add column if not exists lesson_type_id uuid;

alter table session_instructors add column if not exists id uuid default gen_random_uuid();

-- ─── Tables no migration in this repository creates ────────────────────
create table if not exists branches (
  id uuid primary key default gen_random_uuid(),
  name text, code text, is_active boolean not null default true);

create table if not exists pools (
  id uuid primary key default gen_random_uuid(),
  name text, branch_id uuid, location_id uuid, capacity integer,
  is_active boolean not null default true);

-- The shop's catalogue. Shaped from the live table, which no migration in
-- this repository creates -- it was made in the dashboard, so the columns
-- here are the ones a live PATCH actually meets.
create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  name text not null, price numeric, sku text, image_url text, description text,
  sort_order integer default 1, is_active boolean default true,
  created_at timestamptz default now());

create table if not exists invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number text, account_id uuid, account_name text, account_phone text,
  account_email text, account_ic text, account_tin text,
  branch_id uuid, issue_date date, due_date date,
  total_amount numeric, amount_paid numeric, status text,
  voided_at timestamptz, void_reason text,
  created_at timestamptz default now(), updated_at timestamptz);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid, receipt_number text, payment_date date, amount numeric,
  payment_method text, kind text, proof_path text,
  created_at timestamptz default now());

create table if not exists credit_purchases (
  id uuid primary key default gen_random_uuid(),
  student_id uuid, lesson_type_id uuid, credits_added integer,
  purchase_date date, source text);

create table if not exists invoice_settings (
  id integer primary key default 1,
  invoice_prefix text, receipt_prefix text, credit_note_prefix text);

create table if not exists tc_acceptances (
  id uuid primary key default gen_random_uuid(),
  student_id uuid, signature_name text, accepted_at timestamptz default now());

-- Supabase's own. The migrations read it to find the signed-in user;
-- here it answers from _test_state like auth.jwt() does, so a test can
-- be somebody or nobody.
create or replace function auth.uid() returns uuid
language sql stable as $$ select app_user from _test_state limit 1 $$;

-- ─── What the last few files still asked for ───────────────────────────
-- Each of these is a name a migration uses and nothing creates. Found
-- by installing all 84 and reading the error, one round at a time,
-- rather than by guessing at a schema.
alter table parent_messages add column if not exists id uuid default gen_random_uuid();
alter table parent_messages add column if not exists kind text;
alter table parent_messages add column if not exists title text;
alter table parent_messages add column if not exists body text;
alter table parent_messages add column if not exists created_at timestamptz default now();
alter table parent_messages add column if not exists dedupe_key text;
alter table parent_messages add column if not exists flagged_at timestamptz;

alter table payments add column if not exists reference_number text;
alter table admin_employees add column if not exists status text;
alter table branches add column if not exists terms_content text;
alter table credit_purchases add column if not exists created_at timestamptz default now();
alter table auth.users add column if not exists raw_app_meta_data jsonb default '{}'::jsonb;
alter table auth.users add column if not exists last_sign_in_at timestamptz;

-- THE PRECONDITION supabase_ikan_make_admin.sql STATES: somebody has
-- signed in on the portal once, which is what creates the auth user.
-- That file refuses outright when the number is not there -- rightly, or
-- a typo would read as success and nobody could get in -- so without
-- this row it cannot be installed here at all, and a tool that is only
-- ever checked by reading is the thing this suite exists to stop.
insert into auth.users (id, phone, raw_app_meta_data)
select '77777777-7777-7777-7777-777777777777', '60125243477',
       '{"provider":"phone","providers":["phone"]}'::jsonb
 where not exists (select 1 from auth.users where phone = '60125243477');

-- The second office account. supabase_ikan_make_admin.sql now carries a
-- LIST rather than one number, and it raises if any number on that list
-- has no auth user -- so every number in the file needs one here, or the
-- file refuses to install and the suite reads it as the file being
-- broken rather than the fixture being short.
insert into auth.users (id, phone, raw_app_meta_data)
select '77777777-7777-7777-7777-777777777778', '60123052040',
       '{"provider":"phone","providers":["phone"]}'::jsonb
 where not exists (select 1 from auth.users where phone = '60123052040');

-- ── invoice_lines, as the app actually writes it ───────────────────────
-- This table had `qty` and `unit_price`, and the live one has neither.
-- It was missing a dozen columns the app does write, including
-- sort_order (which every read orders by) and is_billable (which the
-- invoice total filters on).
--
-- Copied from the two insertRows('invoice_lines', ...) calls in app.js
-- rather than invented, because a fixture built to fit the code it
-- tests proves only that they agree with each other. The invented
-- columns let a file that named them pass this whole suite and then die
-- in the SQL editor on the customer's own database.
create table if not exists invoice_lines (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid, line_type text, description text,
  lesson_type_name text, lesson_type_id uuid,
  package_name text, package_id uuid,
  family_group_id uuid, family_group_name text,
  student_names text, student_ids text,
  amount numeric, quantity numeric default 1,
  is_billable boolean default true,
  credits_per_swimmer integer, billing_mode text,
  sort_order integer default 0);

create table if not exists student_credit_balances (
  student_id uuid, lesson_type_id uuid, remaining_balance numeric);

create table if not exists promos (
  id uuid primary key default gen_random_uuid(),
  title text, body text, is_active boolean not null default true,
  starts_on date, ends_on date, sort_order integer default 0);

-- Supabase's storage schema. Only the two objects the migrations touch.
create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key, name text, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text, name text, owner uuid,
  created_at timestamptz default now());

alter table app_users add column if not exists password_hash text;
alter table payments add column if not exists notes text;
alter table invoice_lines add column if not exists student_names text;
alter table credit_purchases add column if not exists months integer;

create table if not exists contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text, email text, phone text, body text,
  created_at timestamptz default now(), handled_at timestamptz);

-- Supabase splits an object path with this. One migration's policy uses
-- it, so without it that file installs nowhere.
create or replace function storage.foldername(name text) returns text[]
language sql immutable as $$ select string_to_array(coalesce(name,''), '/') $$;

alter table app_users add column if not exists password_salt text;
alter table invoice_lines add column if not exists sort_order integer default 0;
alter table credit_purchases add column if not exists notes text;

-- The settings columns the message migrations READ but never add --
-- they predate those files. Taken in one pass from every reference to
-- this table across the message and correction migrations, rather than
-- one error at a time: the list is the evidence, and a column added
-- only because an error named it is a column nobody has checked the
-- type of.
--
-- The migrations add their own on top of these; `if not exists` means
-- whichever runs first wins and the other is a no-op.
alter table parent_message_settings add column if not exists skip_cancelled boolean not null default true;
alter table parent_message_settings add column if not exists reminders_enabled boolean not null default true;
alter table parent_message_settings add column if not exists reminder_enabled boolean not null default true;
alter table parent_message_settings add column if not exists reminder_title text;
alter table parent_message_settings add column if not exists reminder_template text;
alter table parent_message_settings add column if not exists reminder_line_template text;
alter table parent_message_settings add column if not exists centre_name text;
alter table parent_message_settings add column if not exists send_at_time time;
alter table parent_message_settings add column if not exists quiet_start time;
alter table parent_message_settings add column if not exists quiet_end time;


-- ════════════════════════════════════════════════════════════════════════
--  The attendance tables the coach roster stands on
-- ════════════════════════════════════════════════════════════════════════
-- Lifted from supabase_attendance_phase1_migration.sql, not written from
-- what a function seemed to want. That migration cannot be run here: it
-- begins `create extension postgis`, for one generated column on
-- locations that holds the geofence, and making the whole suite depend on
-- PostGIS for a column no grading query touches is a bad trade.
--
-- So these are that file's own column definitions, with ONE departure,
-- named here because an unnamed departure is how the last two bugs got
-- out: locations.geog is left off. Nothing in the roster or syllabus path
-- reads it.
--
-- crew_id is uuid referencing admin_employees, which is what §8 of the
-- migration resolves it to on this shape of database.
-- One-row settings table, exactly as phase 1 declares it: the id is a
-- boolean so the check constraint can hold it to a single row. Guessing
-- at a column's type is the same mistake as guessing at its name.
-- THE REAL TABLE, NOT A STUB WITH ONE COLUMN. Phase 1 creates this with
-- "create table if not exists", so a fixture that got in first with only
-- `id` left every threshold column missing for the whole run -- and a
-- migration that reads grace_min then fails here for a reason that has
-- nothing to do with the migration. The columns and defaults below are
-- Phase 1's, copied.
create table if not exists attendance_settings (
  id                    boolean primary key default true,
  grace_min             integer not null default 5,
  checkin_window_min    integer not null default 30,
  no_checkin_alert_min  integer not null default 15,
  no_checkout_alert_min integer not null default 30,
  default_radius_m      integer not null default 300,
  buddy_overlap_min     integer not null default 30,
  timezone              text    not null default 'Asia/Kuala_Lumpur',
  retention_days        integer not null default 1095,
  -- Phase 3b's. Seeded at its original 2 so that the migration which
  -- raises it to a day is actually exercised, rather than finding the
  -- answer already there.
  reason_edit_window_min integer not null default 2,
  updated_at            timestamptz not null default now(),
  constraint attendance_settings_singleton check (id)
);
insert into attendance_settings (id) values (true) on conflict (id) do nothing;

create table if not exists locations (
  id         uuid primary key default gen_random_uuid(),
  name       text    not null,
  lat        double precision not null,
  lng        double precision not null,
  radius_m   integer not null default 300,
  is_active  boolean not null default true,
  notes      text,
  created_at timestamptz not null default now(),
  constraint locations_lat_range check (lat between -90 and 90)
);

-- ── The leave tables, as leave_phase1 shapes them ──────────────────────
-- Not here before, so any migration that touched leave failed in this
-- suite for a reason that had nothing to do with the migration. Copied
-- from supabase_leave_phase1_migration.sql rather than invented: a
-- fixture built to fit the code it tests proves only that they agree
-- with each other.
create table if not exists leave_types (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique,
  label             text not null,
  default_cap_days  numeric(5,1),
  requires_document boolean not null default false,
  is_paid           boolean not null default true,
  sort_order        integer not null default 0,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now()
);

create table if not exists leave_entitlements (
  id            uuid primary key default gen_random_uuid(),
  crew_id       uuid not null,
  leave_type_id uuid not null references leave_types(id),
  year          integer not null,
  days_given    numeric(5,1) not null default 0,
  -- supabase_leave_opening_balance.sql's: days already taken this year
  -- before this system was tracking them. Missing here, so any view that
  -- reads it failed in this suite against a table the live database does
  -- not have.
  days_taken_before numeric(5,1) not null default 0,
  note          text,
  updated_by    uuid,
  updated_at    timestamptz not null default now(),
  constraint leave_entitlements_days_nonneg check (days_given >= 0),
  constraint leave_entitlements_year_sane   check (year between 2020 and 2100),
  constraint leave_entitlements_unique      unique (crew_id, leave_type_id, year)
);

create table if not exists leave_requests (
  id            uuid primary key default gen_random_uuid(),
  crew_id       uuid not null,
  leave_type_id uuid not null references leave_types(id),
  start_date    date not null,
  end_date      date not null,
  days          numeric(4,1) not null,
  reason        text,
  status        text not null default 'pending',
  document_path text,
  applied_at    timestamptz not null default now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  cancelled_at  timestamptz,
  updated_at    timestamptz not null default now(),
  constraint leave_requests_status_valid check
    (status in ('pending','approved','rejected','cancelled')),
  constraint leave_requests_dates_sane check (end_date >= start_date),
  constraint leave_requests_days_positive check (days > 0)
);

create table if not exists shift_categories (
  id                       uuid primary key default gen_random_uuid(),
  name                     text not null unique,
  color                    text,
  counts_in_total_default  boolean not null default true,
  is_active                boolean not null default true,
  sort_order               integer not null default 0
);

create table if not exists shift_patterns (
  id          uuid primary key default gen_random_uuid(),
  weekday     smallint not null,
  start_time  time not null,
  end_time    time not null,
  location_id uuid not null references locations(id),
  category_id uuid not null references shift_categories(id),
  valid_from  date not null default current_date,
  valid_to    date,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  constraint shift_patterns_weekday_range check (weekday between 1 and 7),
  constraint shift_patterns_time_order check (end_time > start_time)
);

create table if not exists shifts (
  id              uuid primary key default gen_random_uuid(),
  crew_id         uuid references admin_employees(id),
  shift_date      date not null,
  start_time      time not null,
  end_time        time not null,
  location_id     uuid not null references locations(id),
  category_id     uuid not null references shift_categories(id),
  pattern_id      uuid references shift_patterns(id),
  status          text not null default 'scheduled',
  late_min        integer not null default 0,
  early_min       integer not null default 0,
  resolution      text,
  pay_treatment   text,
  is_unpaid_leave boolean not null default false,
  remark          text,
  is_void         boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint shifts_time_order check (end_time > start_time),
  -- 'on_leave' is leave_phase2's, and it was missing here: a session on an
  -- approved day of leave is kept on the roster and marked, because
  -- somebody still has to cover that pool. Without it in the fixture, any
  -- migration that marks leave failed in this suite on a constraint the
  -- live database does not have.
  constraint shifts_status_valid check (status in
    ('scheduled','on_time','late','early_leave','incomplete','absent',
     'geofence_flag','on_leave')),
  constraint shifts_pay_treatment_valid check (pay_treatment is null or pay_treatment in ('full','half','none')),
  constraint shifts_minutes_nonneg check (late_min >= 0 and early_min >= 0)
);

-- ── The three attendance tables the alerts module writes to ─────────────
-- As supabase_attendance_phase1_migration.sql creates them, including
-- punches_admin_needs_remark -- because the file under test DROPS that
-- constraint, and a drop against a constraint that was never there
-- proves nothing at all.
create table if not exists punches (
  id           uuid primary key default gen_random_uuid(),
  shift_id     uuid not null references shifts(id),
  crew_id      uuid references admin_employees(id),
  type         text not null,
  punched_at   timestamptz not null default now(),
  -- Phase 1's geofence columns. Absent here, so a function that records
  -- where a punch happened -- which every one of them does -- failed in
  -- this suite against a table the live database does not have.
  lat          double precision,
  lng          double precision,
  accuracy_m   double precision,
  distance_m   double precision,
  inside_fence boolean,
  accepted     boolean not null default true,
  source       text not null default 'worker',
  remark       text,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  constraint punches_type_valid check (type in ('in','out')),
  constraint punches_source_valid check (source in ('worker','admin')),
  constraint punches_admin_needs_remark
    check (source <> 'admin' or (remark is not null and length(btrim(remark)) > 0))
);

create table if not exists alerts (
  id                uuid primary key default gen_random_uuid(),
  shift_id          uuid not null references shifts(id),
  crew_id           uuid references admin_employees(id),
  type              text not null,
  raised_at         timestamptz not null default now(),
  status            text not null default 'open',
  resolution_action text,
  pay_treatment     text,
  remark            text,
  resolved_by       uuid,
  resolved_at       timestamptz,
  worker_reason     text,
  worker_reason_at  timestamptz,
  worker_reason_code text,
  shift_snapshot    jsonb,
  constraint alerts_status_valid check (status in ('open','resolved'))
);

create table if not exists audit_log (
  id          bigserial primary key,
  table_name  text not null,
  record_id   text not null,
  action      text not null,
  before_json jsonb,
  after_json  jsonb,
  actor       uuid,
  at          timestamptz not null default now()
);

-- pools.location_id is how supabase_coach_roster.sql gets from a class to
-- the shift that covers it. The pools stub above predates that file.
alter table pools add column if not exists location_id uuid references locations(id);

-- One of each, so a probe can roster somebody to a real class without
-- inventing a location first.
insert into locations (id, name, lat, lng)
  values ('10000000-0000-0000-0000-0000000010c0', 'Star Swim Ipoh', 4.5975, 101.0901)
  on conflict do nothing;
insert into shift_categories (id, name)
  values ('10000000-0000-0000-0000-0000000000ca', 'Teaching')
  on conflict do nothing;
update pools set location_id = '10000000-0000-0000-0000-0000000010c0'
 where location_id is null;


-- ─── What the credit audit reads, in the shape production holds it ─────
-- supabase_swimmer_credit_audit.sql walks a swimmer from the invoice to
-- the balance, so it touches more of the customer side than any
-- migration here does. These are the tables and columns it found
-- missing -- each one taken from where app.js writes it, which is the
-- contract production actually keeps, not from a guess at a schema.
--
-- replacement_pending is the queue a swimmer sits in between being
-- marked for replacement and being placed. replacement_requests (in
-- supabase_class_credit_policy.sql) is the RECORD of the asking; this
-- is the leftover that says they are still waiting.
create table if not exists replacement_pending (
  id uuid primary key default gen_random_uuid(),
  student_id uuid, week_start_date date, lesson_type_id uuid,
  original_session_label text, original_session_id uuid,
  created_at timestamptz default now());

-- A payment does not credit anybody by itself: it raises one of these
-- and somebody presses Confirm. One left pending is money taken and
-- credits never issued, which is a whole class of complaint.
create table if not exists pending_credits (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid, payment_id uuid, family_group_id uuid, student_id uuid,
  lesson_type_id uuid, package_id uuid, description text,
  credits_per_swimmer integer, status text default 'pending',
  confirmed_at timestamptz, reversed_at timestamptz,
  created_at timestamptz default now());

alter table invoice_lines add column if not exists student_ids text;
alter table invoice_lines add column if not exists is_billable boolean default true;
alter table invoice_lines add column if not exists credits_per_swimmer integer;
alter table invoice_lines add column if not exists lesson_type_id uuid;
alter table invoice_lines add column if not exists package_id uuid;
alter table invoice_lines add column if not exists quantity numeric;

alter table student_enrollments add column if not exists package_id uuid;
alter table student_enrollments add column if not exists quantity integer default 1;

alter table students add column if not exists tc_accepted_at timestamptz;
alter table students add column if not exists guardian_name text;
alter table students add column if not exists guardian_phone text;
alter table students add column if not exists account_id uuid;
alter table students add column if not exists is_active boolean default true;

alter table student_credit_balances add column if not exists initial_balance numeric;
alter table student_credit_balances add column if not exists updated_at timestamptz;

-- ONE BALANCE ROW PER SWIMMER PER LESSON TYPE, which production enforces
-- and the stub above did not. credit_move() upserts with
-- `on conflict (student_id, lesson_type_id)`, and without the constraint
-- that is not a slow path or a duplicate row -- it is an outright error,
-- "no unique or exclusion constraint matching the ON CONFLICT
-- specification", so every credit movement fails. A fixture that lets
-- two balance rows exist for one swimmer cannot test the function whose
-- whole job is to keep there being one.
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'student_credit_balances_student_lt_key') then
    alter table student_credit_balances
      add constraint student_credit_balances_student_lt_key
      unique (student_id, lesson_type_id);
  end if;
end $$;

-- supabase_coach_roster.sql adds these two and is not in FILES, so
-- nothing here would create them otherwise.
alter table weekly_session_students add column if not exists marked_by_crew_id uuid;
alter table weekly_session_students add column if not exists marked_at timestamptz;

-- replacement_requests belongs to supabase_class_credit_policy.sql,
-- which is also not in FILES. Only the columns the audit reads.
create table if not exists replacement_requests (
  id uuid primary key default gen_random_uuid(),
  student_id uuid, lesson_type_id uuid,
  original_session_id uuid, original_label text, original_class_at timestamptz,
  requested_at timestamptz not null default now(),
  recorded_at timestamptz not null default now(), recorded_by text,
  notice_hours numeric, is_emergency boolean not null default false,
  policy_hours integer,
  status text not null default 'pending',
  placed_session_id uuid, placed_at timestamptz,
  is_void boolean not null default false,
  voided_at timestamptz, voided_by text, void_reason text);
