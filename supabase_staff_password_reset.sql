-- ════════════════════════════════════════════════════════════════════════
--  A coach who forgets their password gets themselves back in, by SMS
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES TABLES, so run supabase_rls_guard.sql after it. That is the
--  second half of the job, not optional.
--
--  DEPLOY ORDER
--    1. this file
--    2. supabase_rls_guard.sql
--    3. the staff-reset Edge Function
--    4. the apps
--  The Edge Function calls staff_reset_check() by name and gets
--  "permission denied" until this has run, which the app reports as
--  "we could not check that just now". The apps only show a link, so
--  3-before-4 is invisible rather than broken.
--
--  WHY
--  Until now a forgotten password was an errand: the coach rings the
--  office, somebody with the Centre Owner seat opens Users & Logins,
--  types a new password and reads it down the phone. That is a person
--  dictating a credential over a voice call, it only works in office
--  hours, and the coach who is locked out is standing at the poolside at
--  7am with a class in the water and an attendance register they cannot
--  open. Every one of those registers then gets marked late, from memory,
--  by somebody else.
--
--  Every crew member already has a mobile on their record -- it is
--  collected on the onboarding form -- and the centre already sends
--  one-time codes to parents over a registered Twilio long code. So the
--  coach proves the phone is theirs the same way a parent does, and then
--  chooses their own password. Nobody reads a password aloud again.
--
--  WHAT THIS FILE IS NOT
--  It is not a second way to SIGN IN. A code gets you as far as choosing
--  a password, and then you sign in with it like any other morning. The
--  distinction matters: a code that signed you straight in would make
--  every crew phone a permanent key to the attendance system, and a
--  phone is lost, lent and resold far more often than a password is
--  guessed.
--
--  THE CODE ITSELF IS SUPABASE'S, NOT OURS.
--  The Edge Function asks /auth/v1/otp for a code on the crew member's
--  number and later asks /auth/v1/verify whether the one they typed is
--  right. We never generate, store or compare a code. That is deliberate:
--  a six-digit secret in a table of our own is a thing to get wrong --
--  hashing, expiry, constant-time compare, replay -- and all four are
--  already right in the platform we are paying for. What this file owns
--  is the question Supabase cannot answer, which is whether this person
--  should be sent anything at all, and at whose expense.
--
--  Malaysia's rules make that question expensive to get wrong: every
--  message must carry the RM 0.00 prefix and the brand, and each one is
--  billed. An ungated send endpoint is somebody else's bill to run up.
-- ════════════════════════════════════════════════════════════════════════


do $$
begin
  if not exists (select 1 from information_schema.tables
                  where table_schema = 'public' and table_name = 'admin_employees') then
    raise exception 'There is no admin_employees table. Run supabase_hr_phase1_migration.sql first.';
  end if;
end $$;

-- The onboarding form has always collected it; this is here so the file
-- stands on its own and a database that somehow lacks the column gets it
-- rather than failing three statements later with "column phone does not
-- exist", which reads like a typo in this file.
alter table admin_employees add column if not exists phone text;


-- ─── 1. The caps, where the office can see them ─────────────────────────
-- Its own table rather than columns on parent_message_settings. Crew and
-- parents are different populations with different numbers -- there are
-- forty of one and hundreds of the other -- and a settings row called
-- "parent" holding the staff limits is the kind of thing that gets read
-- wrong at the exact moment somebody is trying to work out a bill.
create table if not exists staff_otp_settings (
  id              boolean primary key default true check (id),
  cooldown_sec    integer not null default 60,
  max_per_hour    integer not null default 5,
  max_per_day     integer not null default 8,
  max_bad_codes   integer not null default 6,
  updated_at      timestamptz not null default now()
);
insert into staff_otp_settings (id) values (true) on conflict (id) do nothing;

comment on table staff_otp_settings is
  'How often a crew member may ask for a password-reset code. One row, '
  'ever -- the primary key is a constant. Closed by design: read by the '
  'office, written by nobody but a migration or a hand-run update.';
comment on column staff_otp_settings.max_bad_codes is
  'Wrong codes against one number in an hour before the reset is refused. '
  'Six digits is a million guesses; this makes a brute force take longer '
  'than the code lives.';


-- ─── 2. Every request, allowed or not ───────────────────────────────────
-- The refusals are the half worth having. A run of them against staff
-- IDs that do not exist is what somebody poking at the endpoint looks
-- like, and it is invisible if only successes are written.
create table if not exists staff_otp_sends (
  id          uuid primary key default gen_random_uuid(),
  staff_id    text,
  crew_id     uuid references admin_employees(id) on delete set null,
  -- allowed | cooldown | hour_cap | day_cap | bad_codes
  --         | unknown_staff | no_login | no_phone | inactive | bad_request
  --         | code_ok | wrong_code
  outcome     text not null,
  phone       text,
  channel     text,
  sent_ok     boolean,
  error_text  text,
  at          timestamptz not null default now()
);

create index if not exists staff_otp_sends_phone_idx on staff_otp_sends (phone, at desc);
create index if not exists staff_otp_sends_staff_idx on staff_otp_sends (staff_id, at desc);
create index if not exists staff_otp_sends_at_idx    on staff_otp_sends (at desc);

comment on table staff_otp_sends is
  'Every request for a staff password-reset code, and every code typed '
  'back. outcome says whether a message was sent or why not; sent_ok '
  'says whether Twilio took it. Closed by design: the office reads it, '
  'and only the service role writes it.';


-- ─── 3. One way of writing a Malaysian mobile ───────────────────────────
-- The same three shapes the parent side accepts, so a number keyed into
-- the onboarding form as 012-524 3477, 0125243477 or +60125243477 is one
-- number here. Written as its own function because the crew row is typed
-- by whoever onboarded them and is not normalised on the way in.
create or replace function staff_phone_e164(p_raw text)
returns text
language sql immutable as $$
  select case
    when p_raw is null then ''
    when btrim(p_raw) like '+%'
      then '+' || regexp_replace(substr(btrim(p_raw), 2), '\D', '', 'g')
    when regexp_replace(p_raw, '\D', '', 'g') = '' then ''
    when regexp_replace(p_raw, '\D', '', 'g') like '60%'
      then '+' || regexp_replace(p_raw, '\D', '', 'g')
    when regexp_replace(p_raw, '\D', '', 'g') like '0%'
      then '+60' || substr(regexp_replace(p_raw, '\D', '', 'g'), 2)
    else '+60' || regexp_replace(p_raw, '\D', '', 'g')
  end
$$;

comment on function staff_phone_e164(text) is
  'A crew phone as Twilio wants it. Same three shapes the parent sign-in '
  'accepts, so one person typed two ways is one number.';


-- ─── 4. May this person be sent a code, and to what number? ─────────────
-- Everything decided here rather than in TypeScript: the lookup, the
-- caps, and the row that records the answer. One round trip, and one
-- place to read the rule.
--
-- IT ANSWERS IN FULL SENTENCES, AND NAMES THE REASON.
-- The parent side deliberately refuses an unknown number and an archived
-- family with the SAME words, because telling them apart lets somebody
-- learn which numbers are customers by trying them. That reasoning does
-- not carry over. A staff ID is not a phone number -- you cannot walk it
-- -- the population is forty people the office knows by name, and the
-- person reading the refusal is standing at a poolside needing to know
-- whether to ring the office or try their other number. Silence here
-- buys nothing and costs the register.
--
-- array_agg(...)[1], not min(). There is no min(uuid), and plpgsql
-- resolves function names when the body RUNS -- so a file using it
-- installs cleanly, the confirm block reports success, and the first
-- person to use it gets an error that reads like the service being down.
-- That has happened here before.
create or replace function staff_reset_check(p_staff_id text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_set    staff_otp_settings%rowtype;
  v_sid    text;
  v_n      integer;
  v_crew   uuid;
  v_auth   uuid;
  v_phone  text;
  v_status text;
  v_arch   timestamptz;
  v_last   timestamptz;
  v_hour   integer;
  v_day    integer;
  v_bad    integer;
  v_wait   integer;
  v_log    uuid;
  v_office constant text :=
    'Ring the office on 012 253 9655 and they will set you a new one.';
begin
  select * into v_set from staff_otp_settings limit 1;

  v_sid := nullif(btrim(coalesce(p_staff_id, '')), '');
  if v_sid is null then
    insert into staff_otp_sends (staff_id, outcome) values ('', 'bad_request');
    return jsonb_build_object('ok', false,
      'error', 'Type your staff ID first.');
  end if;

  select count(*), (array_agg(e.id))[1], (array_agg(e.auth_user_id))[1],
         (array_agg(e.phone))[1], (array_agg(e.status))[1],
         (array_agg(e.archived_at))[1]
    into v_n, v_crew, v_auth, v_phone, v_status, v_arch
    from admin_employees e
   where lower(btrim(coalesce(e.staff_id, ''))) = lower(v_sid);

  if v_n = 0 then
    insert into staff_otp_sends (staff_id, outcome) values (v_sid, 'unknown_staff');
    return jsonb_build_object('ok', false,
      'error', 'We do not have the staff ID "' || v_sid || '". Check it against '
            || 'the one you sign in with. ' || v_office);
  end if;

  -- Two people on one staff ID is a data fault, not a sign-in problem,
  -- and resetting either would be a guess about whose account to change.
  if v_n > 1 then
    insert into staff_otp_sends (staff_id, crew_id, outcome)
    values (v_sid, v_crew, 'bad_request');
    return jsonb_build_object('ok', false,
      'error', 'That staff ID is on two records, so we cannot tell which is '
            || 'yours. ' || v_office);
  end if;

  if v_arch is not null or lower(coalesce(v_status, 'active')) not in ('active', '') then
    insert into staff_otp_sends (staff_id, crew_id, outcome)
    values (v_sid, v_crew, 'inactive');
    return jsonb_build_object('ok', false,
      'error', 'That staff record is not active. ' || v_office);
  end if;

  if v_auth is null then
    insert into staff_otp_sends (staff_id, crew_id, outcome)
    values (v_sid, v_crew, 'no_login');
    return jsonb_build_object('ok', false,
      'error', 'There is no login on that staff ID yet, so there is no password '
            || 'to reset. ' || v_office);
  end if;

  v_phone := staff_phone_e164(v_phone);
  if length(regexp_replace(v_phone, '\D', '', 'g')) < 9 then
    insert into staff_otp_sends (staff_id, crew_id, outcome)
    values (v_sid, v_crew, 'no_phone');
    return jsonb_build_object('ok', false,
      'error', 'We have no mobile number on your record, so we cannot send you a '
            || 'code. ' || v_office);
  end if;

  -- ── The caps ──────────────────────────────────────────────────────
  -- Counted on the PHONE, not the staff ID. The number is what costs
  -- money and what a real person is bothered by; a staff ID is just the
  -- way in. Counting the other way round would let one number be sprayed
  -- from several IDs.
  --
  -- Only sends that actually went out count. A refusal costs nothing and
  -- must not use up the allowance a locked-out coach needs.
  select max(at) into v_last
    from staff_otp_sends
   where phone = v_phone and outcome = 'allowed';

  if v_last is not null
     and now() < v_last + make_interval(secs => coalesce(v_set.cooldown_sec, 60)) then
    v_wait := ceil(extract(epoch from
      (v_last + make_interval(secs => coalesce(v_set.cooldown_sec, 60)) - now())))::int;
    insert into staff_otp_sends (staff_id, crew_id, phone, outcome)
    values (v_sid, v_crew, v_phone, 'cooldown');
    return jsonb_build_object('ok', false, 'wait_sec', v_wait,
      'error', 'We have just sent one. Give it ' || v_wait
            || ' more second' || case when v_wait = 1 then '' else 's' end
            || ' — it can be slow to arrive.');
  end if;

  select count(*) filter (where at > now() - interval '1 hour'),
         count(*) filter (where at > now() - interval '24 hours')
    into v_hour, v_day
    from staff_otp_sends
   where phone = v_phone and outcome = 'allowed';

  if v_hour >= coalesce(v_set.max_per_hour, 5) then
    insert into staff_otp_sends (staff_id, crew_id, phone, outcome)
    values (v_sid, v_crew, v_phone, 'hour_cap');
    return jsonb_build_object('ok', false,
      'error', 'That is a lot of codes in one hour. Wait an hour, or ' || v_office);
  end if;

  if v_day >= coalesce(v_set.max_per_day, 8) then
    insert into staff_otp_sends (staff_id, crew_id, phone, outcome)
    values (v_sid, v_crew, v_phone, 'day_cap');
    return jsonb_build_object('ok', false,
      'error', 'We have sent as many codes as we can to that number today. '
            || v_office);
  end if;

  -- Wrong codes, counted on the same number. Without this the cooldown
  -- is the only thing between a six-digit secret and a script, and the
  -- cooldown only slows asking for codes, not typing them.
  select count(*) into v_bad
    from staff_otp_sends
   where phone = v_phone and outcome = 'wrong_code'
     and at > now() - interval '1 hour';

  if v_bad >= coalesce(v_set.max_bad_codes, 6) then
    insert into staff_otp_sends (staff_id, crew_id, phone, outcome)
    values (v_sid, v_crew, v_phone, 'bad_codes');
    return jsonb_build_object('ok', false,
      'error', 'Too many wrong codes against that number. Wait an hour, or '
            || v_office);
  end if;

  -- Allowed. The row goes in NOW, before the message is sent, so two
  -- requests arriving together cannot both read a count below the cap.
  -- staff_reset_sent() fills in how it went.
  insert into staff_otp_sends (staff_id, crew_id, phone, outcome)
  values (v_sid, v_crew, v_phone, 'allowed')
  returning id into v_log;

  -- `masked` is what the app is allowed to show. The whole number is
  -- returned too because the Edge Function has to hand it to Twilio, but
  -- the function does not pass that key on to the browser: printing a
  -- colleague's mobile on a screen anybody can reach by typing their
  -- staff ID is a directory, not a sign-in.
  return jsonb_build_object('ok', true,
    'staff_id', v_sid, 'crew_id', v_crew, 'auth_user_id', v_auth,
    'phone', v_phone,
    'masked', '•••• ' || right(regexp_replace(v_phone, '\D', '', 'g'), 3),
    'log_id', v_log,
    'cooldown_sec', coalesce(v_set.cooldown_sec, 60));
end $$;

comment on function staff_reset_check(text) is
  'May this staff ID be sent a password-reset code, and to what number? '
  'Applies the active-record rule, the has-a-login rule, the has-a-mobile '
  'rule and the four caps, and records the attempt either way. Called by '
  'the staff-reset Edge Function.';


-- ─── 5. And how the send went ───────────────────────────────────────────
create or replace function staff_reset_sent(
  p_log uuid, p_ok boolean, p_channel text default null, p_error text default null)
returns void
language sql security definer set search_path = public as $$
  update staff_otp_sends
     set sent_ok = p_ok, channel = p_channel,
         error_text = left(coalesce(p_error, ''), 500)
   where id = p_log;
$$;

comment on function staff_reset_sent(uuid, boolean, text, text) is
  'What Twilio was actually asked to do, against the row the gate wrote. '
  'Without it the log says a message was allowed and never whether it '
  'went -- which is the half that explains a bill.';


-- ─── 6. And whether the code they typed was right ───────────────────────
-- Separate from the send, because the thing being counted is different:
-- sends cost money, wrong codes are somebody guessing. Both land in one
-- table so that "what happened to this number" is one query.
create or replace function staff_reset_attempt(
  p_staff_id text, p_ok boolean, p_error text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_crew  uuid;
  v_phone text;
begin
  select (array_agg(e.id))[1], staff_phone_e164((array_agg(e.phone))[1])
    into v_crew, v_phone
    from admin_employees e
   where lower(btrim(coalesce(e.staff_id, ''))) = lower(btrim(coalesce(p_staff_id, '')));

  insert into staff_otp_sends (staff_id, crew_id, phone, outcome, error_text)
  values (btrim(coalesce(p_staff_id, '')), v_crew, v_phone,
          case when p_ok then 'code_ok' else 'wrong_code' end,
          left(coalesce(p_error, ''), 500));
end $$;

comment on function staff_reset_attempt(text, boolean, text) is
  'A code typed back, right or wrong. The wrong ones are what '
  'staff_reset_check() counts against max_bad_codes.';


-- ─── 7. Row security ────────────────────────────────────────────────────
-- Both tables hold numbers and sign-in history, so: the office reads
-- them, and nothing else touches them. The Edge Function holds the
-- service role and does not pass through policies at all.
alter table staff_otp_settings enable row level security;
alter table staff_otp_sends    enable row level security;

drop policy if exists staff_otp_settings_read on staff_otp_settings;
create policy staff_otp_settings_read on staff_otp_settings for select
  using (can_write_office());

drop policy if exists staff_otp_sends_read on staff_otp_sends;
create policy staff_otp_sends_read on staff_otp_sends for select
  using (can_write_office());

revoke all on staff_otp_settings from anon, authenticated;
revoke all on staff_otp_sends    from anon, authenticated;
grant select on staff_otp_settings to authenticated;
grant select on staff_otp_sends    to authenticated;

-- EXECUTE on a function is granted to PUBLIC by default, and revoking it
-- from PUBLIC takes it from service_role too -- which is the role the
-- Edge Functions run as. SECURITY DEFINER does not cover this: it decides
-- whose privileges the body runs WITH, not who may call it. That exact
-- mistake took the parent sign-in down once; the grant back is the fix
-- and it must stay below the revoke.
revoke all on function staff_reset_check(text)                      from public, anon, authenticated;
revoke all on function staff_reset_sent(uuid, boolean, text, text)  from public, anon, authenticated;
revoke all on function staff_reset_attempt(text, boolean, text)     from public, anon, authenticated;
grant execute on function staff_reset_check(text)                     to service_role;
grant execute on function staff_reset_sent(uuid, boolean, text, text) to service_role;
grant execute on function staff_reset_attempt(text, boolean, text)    to service_role;


notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- ONE statement. The Supabase SQL editor shows the result of the LAST
-- statement only, so a file ending in four selects reports one of them
-- and the other three are simply not there.
--
-- Counted from the base tables, never through staff_reset_check(): that
-- is gated on the service role and the SQL editor carries no JWT, so
-- calling it here would report a refusal and read as the file having
-- failed.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'crew who could reset their own password today' as thing,
         (select count(*)::text from admin_employees e
           where e.auth_user_id is not null
             and e.archived_at is null
             and lower(coalesce(e.status, 'active')) in ('active', '')
             and length(regexp_replace(staff_phone_e164(e.phone), '\D', '', 'g')) >= 9)
      || ' of '
      || (select count(*)::text from admin_employees e
           where e.auth_user_id is not null
             and e.archived_at is null
             and lower(coalesce(e.status, 'active')) in ('active', ''))
      || ' with a login. The rest have no usable mobile on their record and '
      || 'still have to ring the office — row 2 names them.' as detail
  union all
  select 2, 'who still has to ring the office',
         coalesce((select string_agg(coalesce(nullif(btrim(e.full_name), ''), '(no name)')
                                     || ' (' || coalesce(nullif(btrim(e.staff_id), ''), 'no staff ID') || ')',
                                     '  ·  ' order by e.full_name)
                     from admin_employees e
                    where e.auth_user_id is not null
                      and e.archived_at is null
                      and lower(coalesce(e.status, 'active')) in ('active', '')
                      and length(regexp_replace(staff_phone_e164(e.phone), '\D', '', 'g')) < 9),
                  'nobody — every active login has a mobile')
  union all
  select 3, 'the caps a number is held to',
         (select 'one code every ' || cooldown_sec || 's, '
              || max_per_hour || ' an hour, ' || max_per_day || ' a day, and '
              || max_bad_codes || ' wrong codes an hour before it stops'
            from staff_otp_settings limit 1)
  union all
  select 4, 'and the Edge Function may call them',
         case when has_function_privilege('service_role', 'staff_reset_check(text)', 'execute')
               and has_function_privilege('service_role', 'staff_reset_attempt(text, boolean, text)', 'execute')
              then 'yes — revoke-from-public did not take the grant off service_role'
              else 'STILL DENIED — the grant did not take. Tell Claude.' end
  union all
  select 5, 'next',
         'Run supabase_rls_guard.sql, then deploy the staff-reset Edge '
      || 'Function, then the apps. Nothing shows a Forgot password link '
      || 'until the apps go out, so this order is invisible rather than '
      || 'broken.'
  ) z
 order by z.k;
