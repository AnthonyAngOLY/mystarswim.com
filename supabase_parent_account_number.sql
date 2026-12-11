-- ════════════════════════════════════════════════════════════════════════
--  The family's own account number, where the family can see it
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It
--  replaces one function and creates nothing, so there is no table and
--  no row security to add.
--
--  WHY
--  parent_accounts.account_no -- TAN-7391 -- is what the intake form
--  asks a returning family for, and what find_account() matches on. It
--  is printed on their receipts and nowhere else they look. A parent
--  adding a second child has to go and find a receipt.
--
--  Worse, it was not on the office's own Accounts screen either: that
--  showed a code built from the account's uuid, which looked exactly
--  like an account number and could not be used as one. So when a
--  parent rang up and asked, the answer they were given did not work.
--  The screen is fixed; this is the other half, which is the family
--  being able to read it off their own app without ringing at all.
--
--  THE CONTRACT
--  my_family() returns jsonb, so a key ADDED to it is invisible to a
--  phone running an older build -- it reads the keys it knows and
--  ignores the rest. Nothing is removed and nothing is renamed, which
--  is the rule for a function an installed app calls by name.
--
--  Built on the body in supabase_parent_access_archived.sql, which is
--  the newest one: it signs an archived family out rather than leaving
--  them holding the door, and that behaviour is carried here unchanged.
-- ════════════════════════════════════════════════════════════════════════

create or replace function my_family()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_acct uuid; v_out jsonb;
begin
  v_acct := my_parent_account_id();
  if v_acct is null then
    return jsonb_build_object('ok', false, 'error', 'Not signed in.');
  end if;

  if not parent_account_is_live(v_acct) then
    -- Not "your account was deleted", because it was not. Nothing is
    -- gone and the office can send them any of it.
    return jsonb_build_object(
      'ok', false,
      'archived', true,
      'error', 'This account is no longer active. Nothing has been lost — '
            || 'call the centre and we can send you invoices, receipts or '
            || 'your child''s progress whenever you need them.');
  end if;

  select jsonb_build_object(
    'ok', true,
    'account_id', pa.id,
    -- THE NEW KEY, and the only change in this file. Null until
    -- supabase_account_numbers.sql has handed this family a number,
    -- which the app treats as "nothing to show" rather than printing
    -- the word null at a parent.
    'account_no', pa.account_no,
    'name', coalesce(nullif(btrim(pa.display_name), ''), 'there'),
    'phone', parent_signin_phone(pa),
    'children', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name)
                        order by s.name)
        from students s
       where s.account_id = pa.id and s.is_active is not false), '[]'::jsonb),
    'unread', (select count(*) from parent_messages m
                where m.account_id = pa.id and m.read_at is null))
    into v_out
    from parent_accounts pa where pa.id = v_acct;
  return v_out;
end $$;

-- Restated exactly as supabase_parent_access_archived.sql has it, and
-- NOT a line more.
--
-- The first draft of this file added `revoke all ... from public, anon`,
-- which reads like tightening and is not: revoking from public takes
-- execute from service_role too, and SECURITY DEFINER does not put it
-- back -- that decides whose privileges the body runs with, not who may
-- call it. The suite caught it. A migration whose job is to add one key
-- to a return value has no business changing who may call the function.
grant execute on function my_family() to authenticated;


-- ─── One statement, because the editor shows the last one only ──────────
select 'account numbers' as part,
       count(*) filter (where account_no is not null)::text || ' of '
         || count(*)::text || ' families have one' as item,
       case when count(*) filter (where account_no is null) = 0
            then 'Every family can now read their number off their own app.'
            else count(*) filter (where account_no is null)::text
              || ' have none yet — run supabase_account_numbers.sql, which '
              || 'hands one to every account that is missing it.'
       end as detail
  from parent_accounts
union all
select 'my_family()', 'carries account_no',
       case when pg_get_functiondef(p.oid) like '%account_no%'
            then 'Yes. A phone on an older build ignores the new key, which '
              || 'is why adding one is safe.'
            else 'NO — the function did not take. Run this file again.' end
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'my_family'
 order by 1;
