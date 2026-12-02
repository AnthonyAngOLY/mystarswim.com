-- ════════════════════════════════════════════════════════════════════════
--  An archived family is told the account is closed, and who to call
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  NOTHING ELSE TO DEPLOY. No app build, no Edge Function. The parent app
--  prints whatever sentence the server hands back and only moves to the
--  code screen when the server says known=true, so changing the sentence
--  in here changes what a parent reads and nothing else.
--
--  WHAT WAS WRONG
--  Archiving an account in the admin Accounts screen switches every
--  swimmer under it off. Both sign-in gates ask that same question, and
--  both answered an archived family the way they answer a stranger:
--
--    code path     "We do not have that number on file. Call the centre
--                   and we will add it."
--    password path "That number and password do not match. If this is
--                   your first time, or you have forgotten it, ask us
--                   for a code."
--
--  Both files said so in as many words, and both gave the same reason:
--  if archived and unknown read differently, somebody can learn which
--  numbers belong to Star Swim customers by trying them one at a time.
--
--  WHY THAT REASONING LOST
--  It bought very little. A CURRENT customer is already distinguishable
--  from a stranger -- one is sent a code, the other is told we do not
--  have the number. All the old silence protected was whether a number
--  USED to be a customer.
--
--  And it cost a great deal. A family we closed in March opens the app
--  in September and is told we have never heard of a number we have had
--  for two years. Nobody reads that and thinks "ah, archived". They
--  think the app is broken, or that we lost them -- and a family coming
--  back is precisely the one we want on the phone.
--
--  The password path was worse again: a browser that still remembers the
--  password puts them on that screen first, so the answer they get sends
--  them off hunting for a password that was never the problem.
--
--  WHAT THEY READ NOW, ON EITHER PATH
--    "That account is closed at the moment. Call us on 012 253 9655 and
--     we will open it again -- your swimmers, everything they have done
--     and any credit still on the account are all here waiting."
--
--  012 253 9655 is the class-enquiries line, which is the one that can
--  actually un-archive somebody and sell them a package.
--
--  A STRANGER'S ANSWER IS UNCHANGED. Only a number we hold, on an
--  account every one of whose swimmers is switched off, gets this.
--
--  known STAYS FALSE on the code path. known=true is what moves the app
--  to the code screen, and no code is being sent. The response gains
--  archived=true for anything that later wants to tell the two refusals
--  apart; nothing reads it today.
--
--  WHAT THIS FILE IS
--  Both functions re-created WHOLE, with only the archived branch and
--  the comments around it changed. It creates no table, so
--  supabase_rls_guard.sql is not needed with it.
--
--  BUILT ON THE LIVE DEFINITIONS, which are the ones in
--  supabase_signin_reset_attempts.sql, NOT the ones in
--  supabase_parent_signin_guard.sql or supabase_parent_password.sql.
--  Both functions are re-created there, and the later version carries
--  "and cleared_at is null" in the cap queries -- so rebuilding from the
--  earlier files would have installed cleanly and quietly undone the
--  cleared-row fix. Run this file AFTER supabase_signin_reset_attempts.sql.
-- ════════════════════════════════════════════════════════════════════════


-- ─── 1. The code path ───────────────────────────────────────────────────
create or replace function parent_signin_check(p_phone text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_set    parent_message_settings%rowtype;
  v_acct   uuid;
  v_n      integer;
  v_live   integer;
  v_last   timestamptz;
  v_hour   integer;
  v_day    integer;
  v_log    uuid;
  v_wait   integer;
  v_cool   integer;
  v_maxh   integer;
  v_maxd   integer;
  v_unknown constant text :=
    'We do not have that number on file. Call the centre and we will add it.';
begin
  select * into v_set from parent_message_settings limit 1;
  v_cool := coalesce(v_set.otp_cooldown_sec, 60);
  v_maxh := coalesce(v_set.otp_max_per_hour, 6);
  v_maxd := coalesce(v_set.otp_max_per_day, 10);

  if p_phone is null or length(regexp_replace(p_phone, '\D', '', 'g')) < 9 then
    insert into parent_otp_sends (phone, outcome)
    values (coalesce(p_phone, ''), 'bad_number');
    return jsonb_build_object('ok', false, 'known', false,
      'error', 'That does not look like a mobile number.');
  end if;

  -- array_agg, not min: Postgres has no min(uuid).
  select count(*), (array_agg(pa.id))[1] into v_n, v_acct
    from parent_accounts pa
   where parent_signin_phone(pa) = p_phone;

  if v_n = 0 then
    insert into parent_otp_sends (phone, outcome) values (p_phone, 'unknown_number');
    return jsonb_build_object('ok', false, 'known', false, 'error', v_unknown);
  end if;

  if v_n > 1 then
    insert into parent_otp_sends (phone, outcome) values (p_phone, 'two_accounts');
    return jsonb_build_object('ok', false, 'known', false,
      'error', 'That number is on two accounts, so we cannot tell which '
            || 'family it is. Call the centre and we will sort it out.');
  end if;

  -- Archived, in the sense the admin Accounts screen means it: archiving
  -- a parent switches every swimmer off, and this asks that same
  -- question back.
  --
  -- THIS USED TO ANSWER AS AN UNKNOWN NUMBER, ON PURPOSE. It does not
  -- any more. The old reasoning was that if archived and unknown read
  -- differently, somebody can learn which numbers belong to Star Swim
  -- customers by trying them one at a time.
  --
  -- What that bought was small. A CURRENT customer is already
  -- distinguishable from a stranger: one is sent a code, the other is
  -- told we do not have the number. All the old silence protected was
  -- whether a number USED to be a customer.
  --
  -- What it cost was not. A family closed in March opens the app in
  -- September and is told we have never heard of a number we have had
  -- for two years. Nobody reads that and concludes their account was
  -- archived; they conclude the app is broken, or that we lost them.
  -- Then they either ring in confused or, more often, do not ring at
  -- all -- and a family coming back is the one we most want on the
  -- phone.
  --
  -- A STRANGER'S ANSWER IS UNCHANGED. Only a number we actually hold,
  -- on an account every one of whose swimmers is switched off, gets
  -- the sentence below.
  select count(*) into v_live
    from students s
   where s.account_id = v_acct and s.is_active is not false;

  if v_live = 0 then
    insert into parent_otp_sends (phone, account_id, outcome)
    values (p_phone, v_acct, 'archived');
    -- known stays FALSE. known=true is what moves the app to the code
    -- screen, and no code is being sent. Only the sentence changes.
    return jsonb_build_object('ok', false, 'known', false,
      'archived', true,
      'error', 'That account is closed at the moment. Call us on 012 253 9655 '
    || 'and we will open it again -- your swimmers, everything they '
    || 'have done and any credit still on the account are all here '
    || 'waiting.');
  end if;

  select max(at) into v_last
    from parent_otp_sends
   where phone = p_phone and outcome = 'allowed' and cleared_at is null;

  if v_last is not null and now() < v_last + make_interval(secs => v_cool) then
    v_wait := ceil(extract(epoch from (v_last + make_interval(secs => v_cool) - now())))::int;
    insert into parent_otp_sends (phone, account_id, outcome)
    values (p_phone, v_acct, 'cooldown');
    return jsonb_build_object('ok', false, 'known', true, 'wait_sec', v_wait,
      'error', 'We have just sent one. Give it ' || v_wait
            || ' more second' || case when v_wait = 1 then '' else 's' end || '.');
  end if;

  select count(*) filter (where at > now() - interval '1 hour'),
         count(*) filter (where at > now() - interval '24 hours')
    into v_hour, v_day
    from parent_otp_sends
   where phone = p_phone and outcome = 'allowed' and cleared_at is null;

  if v_hour >= v_maxh then
    insert into parent_otp_sends (phone, account_id, outcome)
    values (p_phone, v_acct, 'hour_cap');
    return jsonb_build_object('ok', false, 'known', true,
      'error', 'That is a lot of codes. Wait an hour, or call the centre.');
  end if;

  if v_day >= v_maxd then
    insert into parent_otp_sends (phone, account_id, outcome)
    values (p_phone, v_acct, 'day_cap');
    return jsonb_build_object('ok', false, 'known', true,
      'error', 'We have sent as many codes as we can to that number today. '
            || 'Call the centre and we will sign you in.');
  end if;

  insert into parent_otp_sends (phone, account_id, outcome)
  values (p_phone, v_acct, 'allowed')
  returning id into v_log;

  return jsonb_build_object('ok', true, 'known', true,
    'phone', p_phone, 'account_id', v_acct, 'log_id', v_log,
    'cooldown_sec', v_cool);
end $$;

comment on function parent_signin_check(text) is
  'May this number be sent a sign-in code? Applies the active-number '
  'rule, the archived-account rule and the three caps, and records the '
  'attempt either way. An archived account is told so and given the '
  'number to call; an unknown one still is not. Called by the '
  'parent-signin Edge Function.';

revoke all    on function parent_signin_check(text) from public, anon, authenticated;
grant execute on function parent_signin_check(text) to service_role;


-- ─── 2. The password path, so the two cannot disagree ───────────────────
create or replace function parent_login_check(p_phone text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_set   parent_message_settings%rowtype;
  v_acct  uuid;
  v_n     integer;
  v_live  integer;
  v_fails integer;
  v_max   integer;
  -- One sentence for every refusal that is not about the password being
  -- wrong. An unknown number and a number with no account must be
  -- indistinguishable, or trying numbers tells you which ones are real.
  --
  -- AN ARCHIVED ACCOUNT IS NO LONGER ONE OF THEM. It gets its own
  -- sentence below, for the reasons set out at length over the code
  -- path in part 1. The two paths have to agree: a family whose
  -- password the browser still remembers meets THIS screen first, and
  -- "that number and password do not match" sends them off hunting for
  -- a password that was never the problem.
  v_no constant text :=
    'That number and password do not match. If this is your first time, '
    || 'or you have forgotten it, ask us for a code.';
begin
  select * into v_set from parent_message_settings limit 1;
  v_max := coalesce(v_set.password_max_fails, 5);

  if p_phone is null or length(regexp_replace(p_phone, '\D', '', 'g')) < 9 then
    return jsonb_build_object('ok', false, 'error', v_no);
  end if;

  select count(*), (array_agg(pa.id))[1] into v_n, v_acct
    from parent_accounts pa
   where parent_signin_phone(pa) = p_phone;

  if v_n <> 1 then
    insert into parent_otp_sends (phone, outcome) values (p_phone, 'password_no_account');
    return jsonb_build_object('ok', false, 'error', v_no);
  end if;

  select count(*) into v_live
    from students s
   where s.account_id = v_acct and s.is_active is not false;

  if v_live = 0 then
    insert into parent_otp_sends (phone, account_id, outcome)
    values (p_phone, v_acct, 'password_archived');
    return jsonb_build_object('ok', false, 'archived', true,
      'error', 'That account is closed at the moment. Call us on 012 253 9655 '
    || 'and we will open it again -- your swimmers, everything they '
    || 'have done and any credit still on the account are all here '
    || 'waiting.');
  end if;

  select count(*) into v_fails
    from parent_otp_sends
   where phone = p_phone
     and outcome = 'password_bad'
     and cleared_at is null
     and at > now() - interval '1 hour';

  if v_fails >= v_max then
    insert into parent_otp_sends (phone, account_id, outcome)
    values (p_phone, v_acct, 'password_locked');
    return jsonb_build_object('ok', false, 'must_use_code', true,
      'error', 'Too many tries. Ask us for a code instead — '
            || 'you can set a new password once you are in.');
  end if;

  return jsonb_build_object('ok', true, 'account_id', v_acct,
    'phone', p_phone, 'fails', v_fails, 'max_fails', v_max);
end $$;

comment on function parent_login_check(text) is
  'May this number attempt a password? Applies the active-number and '
  'archived-account rules and the wrong-password count. Says nothing '
  'about whether the number exists, except for an archived account, '
  'which is told so in the same words the code path uses.';

revoke all    on function parent_login_check(text) from public, anon, authenticated;
grant execute on function parent_login_check(text) to service_role;


-- ─── 3. Confirm ─────────────────────────────────────────────────────────
-- ONE statement. The Supabase SQL editor shows the result of the last
-- statement only, so a file that ends in three selects reports one of
-- them and silently drops the other two.
--
-- Counted off the base tables, not by calling the gates: both are
-- service_role only, and the SQL editor is not service_role, so a
-- confirm block that called them would come back empty and read as a
-- failure.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'the two gates' as thing,
         case when to_regprocedure('public.parent_signin_check(text)') is null
                or to_regprocedure('public.parent_login_check(text)') is null
              then 'MISSING -- read the errors above'
              else 'parent_signin_check() and parent_login_check() are '
                || 'both installed, and both now say the same thing to '
                || 'an archived family' end as detail
  union all
  select 2, 'families this changes the answer for',
         (select count(*)::text
            from parent_accounts pa
           where parent_signin_phone(pa) is not null
             and not exists (select 1 from students s
                              where s.account_id = pa.id
                                and s.is_active is not false))
      || ' archived accounts whose number we still hold. Until now each '
      || 'of them was told we had never heard of the number.'
  union all
  select 3, 'strangers, unchanged',
         'A number on no account still gets "We do not have that number '
      || 'on file." Nothing in this file touches that branch.'
  union all
  select 4, 'what they read now',
         'That account is closed at the moment. Call us on 012 253 9655 '
      || 'and we will open it again -- your swimmers, everything they '
      || 'have done and any credit still on the account are all here '
      || 'waiting.'
  union all
  select 5, 'next',
         'Nothing. No app build and no Edge Function redeploy: the app '
      || 'prints the sentence the server sends.'
  ) z
 order by z.k;
