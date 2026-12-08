-- ════════════════════════════════════════════════════════════════════════
--  "That number is already linked to a different sign-in"
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor.
--  PUT THE NUMBER ON THE MARKED LINE BELOW first.
--
--  SAFE. It clears one account's link and nothing else. No account, no
--  swimmer, no credit, no history and no Supabase user is deleted. The
--  account goes back to unclaimed, and the next person who proves they
--  hold the number claims it on their next sign-in -- which is the same
--  thing that happens to a brand new family.
--
--  WHAT THE MESSAGE MEANS
--  claim_parent_account() links a signed-in user to the family whose
--  number they proved they hold, and refuses an account somebody else
--  already holds. That refusal is this sentence. It fires when
--  parent_accounts.auth_user_id is set to a DIFFERENT user than the one
--  signing in -- so the code arrives, it is accepted, and the app stops
--  at the last step.
--
--  Three ways an account ends up holding a stranger's id, and this file
--  tells you which one you have before it does anything:
--
--    THE OTHER PARENT.  A spouse or grandparent set it up first. Almost
--      always the answer on a real family, and almost never the answer
--      on an account the office made this week.
--
--    THE USER IS GONE.  The link points at a Supabase user that no
--      longer exists -- deleted from the Auth dashboard while testing,
--      usually. Signing in now mints a new id, which can never match the
--      old one, so the account refuses its own owner for ever. Nothing
--      in the app can recover from this and nothing says what happened.
--
--    THE TELCO REISSUED IT.  The number genuinely belonged to somebody
--      else, who claimed it, and has since given it up.
--
--  Unlinking is right in all three. In the first it costs the other
--  parent one sign-in; whoever next proves the number gets the family.
--
--  WHY A FILE AND NOT A BUTTON. There is no button. staff-guide.html has
--  told the front desk since it was written that "the office needs to
--  unlink it", and the office had no way to. This is that, until it is a
--  button.
-- ════════════════════════════════════════════════════════════════════════

create temp table if not exists _unlink (k int, thing text, detail text);
truncate _unlink;

do $$
declare
  -- ───────────────────────────────────────────────────────────────────
  --  ↓↓↓  THE NUMBER, the way it is typed into the app.              ↓↓↓
  v_phone text := '012-524 3477';
  --  ↑↑↑                                                            ↑↑↑
  -- ───────────────────────────────────────────────────────────────────
  v_e164   text;
  v_acct   uuid;
  v_name   text;
  v_n      integer;
  v_uid    uuid;
  v_exists boolean;
  v_theirs text;
begin
  -- The same three shapes the app accepts, so a number typed the way it
  -- is written is the number the accounts hold.
  v_e164 := case
    when v_phone like '+%' then '+' || regexp_replace(substr(v_phone, 2), '\D', '', 'g')
    when regexp_replace(v_phone, '\D', '', 'g') like '60%'
      then '+' || regexp_replace(v_phone, '\D', '', 'g')
    when regexp_replace(v_phone, '\D', '', 'g') like '0%'
      then '+60' || substr(regexp_replace(v_phone, '\D', '', 'g'), 2)
    else '+60' || regexp_replace(v_phone, '\D', '', 'g') end;

  insert into _unlink values (1, 'the number', v_e164);

  select count(*) into v_n from parent_accounts pa
   where pa.phone_primary = v_e164 or pa.phone_secondary = v_e164;

  if v_n = 0 then
    insert into _unlink values (2, 'the account',
      'NONE holds that number. Nothing has been changed. Check it against '
      || 'the Accounts screen -- the app matches on the exact stored form.');
    return;
  end if;
  if v_n > 1 then
    insert into _unlink values (2, 'the account',
      v_n || ' accounts hold that number, which is a different fault and one '
      || 'this file will not guess at. Nothing has been changed: the sign-in '
      || 'refuses it too, with "that number is on more than one account".');
    return;
  end if;

  select pa.id, pa.display_name, pa.auth_user_id
    into v_acct, v_name, v_uid
    from parent_accounts pa
   where pa.phone_primary = v_e164 or pa.phone_secondary = v_e164;

  insert into _unlink values (2, 'the account', v_name || '  (' || v_acct || ')');

  if v_uid is null then
    insert into _unlink values (3, 'the link',
      'ALREADY UNCLAIMED. Nothing has been changed, and nothing needed to be. '
      || 'If signing in still fails it is failing somewhere else -- read the '
      || 'exact sentence the app shows, because each one comes from its own '
      || 'line.');
    return;
  end if;

  -- Does the user the account is holding still exist, and what number
  -- does IT carry? This is what tells the three cases apart, and it is
  -- the question nothing in the app can ask.
  select true, coalesce(nullif(u.phone, ''), '(no phone on that user)')
    into v_exists, v_theirs
    from auth.users u where u.id = v_uid;

  insert into _unlink values (3, 'the link', 'held by ' || v_uid);
  insert into _unlink values (4, 'which case is it',
    case
      when not coalesce(v_exists, false) then
        'THE USER IS GONE. That id is not in auth.users any more -- deleted '
        || 'from the Auth dashboard, almost certainly while testing. Signing '
        || 'in mints a new id every time and it can never match this one, so '
        || 'the account was refusing its own owner for ever. Nothing in the '
        || 'app could have recovered from it.'
      when regexp_replace(coalesce(v_theirs, ''), '\D', '', 'g')
           = regexp_replace(v_e164, '\D', '', 'g') then
        'SOMEBODY HOLDS IT ON THE SAME NUMBER (' || v_theirs || '). On a real '
        || 'family that is the other parent, who set it up and forgot to say. '
        || 'Unlinking costs them one sign-in and no more.'
      else
        'HELD ON A DIFFERENT NUMBER (' || v_theirs || '). Either the account''s '
        || 'number was corrected after somebody had already claimed it, or the '
        || 'telco reissued it.'
    end);

  update parent_accounts set auth_user_id = null where id = v_acct;

  insert into _unlink values (5, 'done',
    'The account is unclaimed. Nothing was deleted: not the account, not a '
    || 'swimmer, not a credit, not the Supabase user. Sign in again and the '
    || 'next step will claim it.');
end $$;

-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select k as "#", thing, detail from _unlink order by k;
