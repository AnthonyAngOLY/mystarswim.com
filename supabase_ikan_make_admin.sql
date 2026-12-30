-- ════════════════════════════════════════════════════════════════════════
--  Make somebody an office account for the meet
-- ════════════════════════════════════════════════════════════════════════
--  ⚠ THE **IKAN** PROJECT'S SQL EDITOR, not the academy one.
--
--  EDIT ONE LINE — the phone number on the `who` line below — then run
--  the whole file. Safe to re-run, and safe to run for somebody who is
--  already an admin.
--
--  WHY THIS IS A FILE AND NOT FOUR CLICKS
--  The dashboard shows app_metadata on a user's Raw JSON tab and will
--  not let you edit it there: that tab is a viewer. Writing the claim is
--  a SQL job, and doing it by hand is how `provider` and `providers` get
--  overwritten by a bare {"ikan_role":"admin"} -- which breaks the
--  account's ability to sign in at all, on an account you have just
--  given the keys to.
--
--  So the update MERGES (`||`) rather than replaces, and the confirm
--  block prints what every admin's metadata now holds, so a flattened
--  one is visible rather than discovered at a poolside.
--
--  WHAT THE CLAIM DOES
--  ikan_is_admin() reads app_metadata.ikan_role out of the request's
--  JWT. Every one of the eleven ikan_ tables has an _admin_all policy
--  on that function, so this is not a label -- it is full read and write
--  over every family, every entry and every payment in the meet.
--
--  THEY MUST SIGN OUT AND IN AGAIN. The claim is baked into a token when
--  the token is issued. One handed out before this file ran does not
--  carry it, and the office screen will go on saying they are not an
--  office account until they get a fresh one. That is the single most
--  likely reason this looks like it did not work.
-- ════════════════════════════════════════════════════════════════════════

do $$
declare
  -- ── THE ONE LINE TO EDIT ──────────────────────────────────────────
  --  E.164, the way the auth table stores it: digits only, no +, no
  --  spaces. 012 524 3477 is 60125243477.
  who    text := '60125243477';
  -- ──────────────────────────────────────────────────────────────────
  uid    uuid;
  before jsonb;
begin
  select id, coalesce(raw_app_meta_data, '{}'::jsonb)
    into uid, before
    from auth.users
   where phone = who;

  if uid is null then
    raise exception
      'No auth user has the phone %. Sign in on the portal once first — '
      'that is what creates the user — then run this again. Digits only, no +.',
      who;
  end if;

  if before ? 'ikan_role' and before->>'ikan_role' = 'admin' then
    raise notice '% is already an office account. Nothing to change.', who;
    return;
  end if;

  -- MERGE, never replace. `||` keeps provider and providers, which are
  -- what the account signs in with.
  update auth.users
     set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
                             || '{"ikan_role":"admin"}'::jsonb
   where id = uid;

  raise notice 'Done. % is an office account. Sign out and in again.', who;
end $$;


-- ─── Confirm ────────────────────────────────────────────────────────────
--  ONE statement: the SQL editor shows the last one only. Every office
--  account the meet has, and the whole of each one's metadata — so a
--  claim written over the top of `provider` shows up here rather than at
--  a poolside.
select
  u.phone,
  u.raw_app_meta_data->>'ikan_role'                    as role,
  case when u.raw_app_meta_data ? 'provider'
       then 'ok' else 'LOST — this account cannot sign in' end as sign_in,
  u.raw_app_meta_data                                   as all_of_it,
  u.last_sign_in_at,
  -- An office account with a family hanging off it is not wrong, but it
  -- is worth knowing: their own entry is in the list they administer.
  coalesce((select a.full_name from ikan_accounts a where a.auth_user_id = u.id),
           '— no family account —')                     as also_a_parent
  from auth.users u
 where u.raw_app_meta_data->>'ikan_role' = 'admin'
 order by u.phone;
