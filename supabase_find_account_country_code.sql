-- ════════════════════════════════════════════════════════════════════════
--  A '+' means that country. No '+' means Malaysia.
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It
--  replaces two functions and creates one. No table, so no RLS guard is
--  needed -- though running supabase_rls_guard.sql never hurts.
--
--  WHAT WAS WRONG
--  find_account() compared phone numbers by their LAST NINE DIGITS and
--  nothing else. For Malaysia that is right and generous: a parent types
--  012-345 6001, we hold +60123456001, and the nine digits that are
--  actually the number agree. The country code is simply discarded.
--
--  Discarded is the problem. A Singapore number, +65 9123 4567, is
--  reduced to the same kind of nine digits, so the country it belongs to
--  stops being part of the comparison -- and two numbers from different
--  countries that happen to end the same way become one number.
--
--  THE RULE, AND IT IS THE ONE SIGN-IN ALREADY USES
--  Both sides go through one rule and are then compared whole. A
--  leading '+' is a statement about which country and is honoured.
--  Without one the number is read as Malaysian, because here it almost
--  always is: 012-345 6001, 0123456001, 60123456001 and +60123456001
--  all become +60123456001.
--
--  So nothing a Malaysian family does today behaves differently -- every
--  spelling of their own number still finds them. What changes is that a
--  number belonging to another country stops being able to answer for
--  one of ours, and that somebody abroad can be told, truthfully, that
--  typing their number with the + will find them.
--
--  THE ACCOUNT NUMBER IS READ THE SAME WAY
--  It is quoted off a receipt, over a counter, into a phone. TAN-7391,
--  tan 7391 and TAN7391 are one account number and all three are now
--  accepted. The stored form is unchanged.
--
--  WHAT THIS DOES NOT TOUCH
--  Sign-in. That matches on ss_normalise_phone(), which deliberately
--  returns null for anything that is not a Malaysian mobile, and is a
--  separate decision recorded in supabase_parent_accounts_migration.sql.
--  phone_tail() is left in place, unchanged, because other things may
--  yet read it -- but find_account() no longer calls it at all.
-- ════════════════════════════════════════════════════════════════════════


-- ─── 1. One number, written the way the world writes it ─────────────────
-- The same rule as e164() in the parent-signin Edge Function, in SQL.
-- Deliberately NOT ss_normalise_phone(), which nulls anything foreign:
-- that is correct for an OTP and wrong for looking a family up.
create or replace function phone_e164(p_phone text)
returns text
language sql immutable as $$
  select case
    -- They said which country. Believe them.
    when btrim(coalesce(p_phone, '')) like '+%'
      then nullif('+' || regexp_replace(p_phone, '[^0-9]', '', 'g'), '+')
    when regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') = ''
      then null
    -- 60... is already Malaysia with its code on.
    when regexp_replace(p_phone, '[^0-9]', '', 'g') like '60%'
      then '+' || regexp_replace(p_phone, '[^0-9]', '', 'g')
    -- 012... is Malaysia with a trunk zero.
    when regexp_replace(p_phone, '[^0-9]', '', 'g') like '0%'
      then '+60' || substr(regexp_replace(p_phone, '[^0-9]', '', 'g'), 2)
    else '+60' || regexp_replace(p_phone, '[^0-9]', '', 'g')
  end;
$$;

comment on function phone_e164(text) is
  'A phone number in E.164. A leading + is honoured as the country the '
  'caller named; without one the number is taken to be Malaysian. Used '
  'to look a family up, not to sign them in.';


-- ─── 2. However the account number was copied down ──────────────────────
create or replace function account_no_key(p_no text)
returns text
language sql immutable as $$
  -- Letters and digits only, upper case, hyphen put back where the
  -- stored form has it. 'tan 7391', 'TAN7391' and 'TAN-7391' all land
  -- on 'TAN-7391'; anything that is not that shape is returned as the
  -- caller typed it, upper-cased, and will simply not be found.
  select case
    when upper(regexp_replace(coalesce(p_no, ''), '[^A-Za-z0-9]', '', 'g'))
         ~ '^[A-Z]{2,4}[0-9]{4}$'
      then regexp_replace(
             upper(regexp_replace(p_no, '[^A-Za-z0-9]', '', 'g')),
             '^([A-Z]{2,4})([0-9]{4})$', '\1-\2')
    else upper(btrim(coalesce(p_no, '')))
  end;
$$;

comment on function account_no_key(text) is
  'An account number as a parent reproduces it from a receipt, mapped '
  'onto the stored TAN-7391 form.';


-- ─── 3. Finding a family, now with the country in the comparison ────────
create or replace function find_account(p_account_no text, p_phone text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  a       parent_accounts;
  v_no    text;
  v_e164  text;
begin
  v_no   := account_no_key(p_account_no);
  v_e164 := phone_e164(p_phone);

  if v_no = '' or v_e164 is null then
    return jsonb_build_object('ok', false,
      'error', 'Enter the account number and a phone number on the account.');
  end if;

  select * into a from parent_accounts where account_no = v_no;

  -- BOTH SIDES THROUGH THE SAME RULE, and then compared whole.
  --
  -- The last nine digits used to be the comparison, which made the
  -- country code invisible: +65 9123 4567 and a Malaysian number ending
  -- the same way were one number. Normalising both sides instead costs
  -- a Malaysian family nothing -- 012-345 6001, 0123456001, 60123456001
  -- and +60123456001 all become +60123456001 -- and it stops two
  -- countries sharing an identity.
  --
  -- What it does ask of somebody abroad is the '+'. Without one their
  -- number is read as Malaysian, because here it almost always is.
  if a.id is null
     or not (phone_e164(a.phone_primary)   is not distinct from v_e164
          or phone_e164(a.phone_secondary) is not distinct from v_e164) then
    -- ONE SENTENCE BOTH WAYS, still. "No such account" and "that is not
    -- the phone we have" are two sentences to somebody guessing and one
    -- to somebody who has genuinely mistyped.
    return jsonb_build_object('ok', false,
      'error', 'That account number and phone number do not go together. '
            || 'Check both, or carry on as a new family and we will join them up.');
  end if;

  return jsonb_build_object('ok', true,
    'account_id', a.id,
    'account_no', a.account_no,
    'display_name', a.display_name,
    'children', coalesce((select jsonb_agg(s.name order by s.name)
                            from students s where s.account_id = a.id
                             and s.is_active is not false), '[]'::jsonb));
end $$;

-- Unchanged from supabase_account_numbers.sql, and restated because a
-- create or replace does not carry the grants of the body it replaced on
-- a database where this file is run on its own.
revoke all on function find_account(text, text) from public, anon;
grant execute on function find_account(text, text) to authenticated;
do $$
begin
  execute 'grant execute on function find_account(text, text) to service_role';
exception when undefined_object then
  raise notice 'no service_role here; nothing to grant';
end $$;


-- ─── 4. One statement, because the editor shows the last one only ───────
select 'phone' as part,
       w.typed as item,
       case when phone_e164(w.typed) is null then 'not a number'
            else phone_e164(w.typed) end
       || case when btrim(w.typed) like '+%'
               then ' - the country was named, so it is matched as given'
               else ' - no country named, so read as Malaysian' end as detail
  from (values ('012-345 6001'), ('0123456001'), ('+60123456001'),
               ('+65 9123 4567'), ('+44 7700 900123')) as w(typed)
union all
select 'account number', w.typed, account_no_key(w.typed)
  from (values ('TAN-7391'), ('tan 7391'), ('TAN7391'), ('not-a-number'))
       as w(typed)
union all
select 'ready', 'find_account',
       'Both sides go through the rule above and are then compared WHOLE. '
    || 'The last nine digits are no longer compared by anything: a '
    || 'Malaysian family is unaffected because every spelling of their '
    || 'number lands on the same +60 form, and two countries can no '
    || 'longer share one identity.'
 order by 1 desc, 2;
