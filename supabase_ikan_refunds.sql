-- ════════════════════════════════════════════════════════════════════════
--  Ikan Do It! — withdrawals, refunds, and the paper trail behind them
-- ════════════════════════════════════════════════════════════════════════
--  ⚠ THE **IKAN** PROJECT'S SQL EDITOR, not the academy one.
--
--  RUN THE WHOLE FILE, EXACTLY AS IT IS. Safe to re-run.
--
--  ⚠ THIS FILE CREATES A TABLE. Run supabase_rls_guard.sql afterwards.
--     That is the second half of the job, not optional: row security is
--     the only thing between the anon key -- printed in every page we
--     serve -- and this database.
--
--  WHAT A REFUND IS HERE
--  The mirror of a payment, and it moves the other way: the office
--  transfers, the office attaches the slip, and THE FAMILY confirms it
--  landed. That last step is the one that matters. A refund the office
--  marks "done" and nobody ever received is the dispute this exists to
--  prevent, so `received_at` is written by the family and by nobody
--  else, and once it is written the row is closed to everybody.
--
--      requested  ──►  sent  ──►  received
--           └──► cancelled (the office, before it is sent)
--
--  WHY A TABLE AND NOT ANOTHER STATUS ON ikan_payments
--  A payment is money in with a slip the FAMILY uploaded. A refund is
--  money out with a slip the OFFICE uploaded, and a confirmation that
--  travels the opposite way. Folding the two into one row would mean
--  every query about money in has to remember to exclude money out, and
--  the first one that forgets reports a refunded entry as revenue.
--
--  HOW MUCH. ikan_account_due_cents() already counts LIVE swimmers only,
--  so withdrawing one drops what the account owes while what it has paid
--  stays put. paid - due, where positive, is the refund, and the
--  arithmetic was already there. Nothing stores the amount twice.
--
--  MOVING A PAID PLACE BETWEEN SIBLINGS NEEDS NO MACHINERY, and that is
--  worth knowing before anybody builds one. Money here is per ACCOUNT:
--  due is live swimmers x fee, paid is confirmed payments. A family
--  with one paid child and one unpaid child who withdraws the paid one
--  goes from due 240 / paid 120 to due 120 / paid 120 -- square, with
--  the surviving child covered, and no refund offered because paid-due
--  is zero. The office does not transfer anything; the arithmetic
--  already did.
--
--  THE CLOSING DATE IS A WALL, AND IT IS IN THE DATABASE.
--  Entries close, and after that a withdrawal does not earn a refund:
--  the lane was held, the programme was drawn around it and the shirt
--  was ordered. A rule that lived only in the office screen is one a
--  stray call skips, so the trigger refuses the insert and says why.
--  The office can still cancel a refund it raised by mistake.
-- ════════════════════════════════════════════════════════════════════════

create table if not exists ikan_refunds (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references ikan_accounts(id),
  -- Which withdrawal this answers. Null is allowed, for the refund that
  -- is not about one swimmer -- a double payment, say.
  swimmer_id    uuid references ikan_swimmers(id),
  amount_cents  integer not null check (amount_cents > 0),
  status        text not null default 'requested'
                check (status in ('requested', 'sent', 'received', 'cancelled')),
  reason        text,
  -- The office's own transfer slip, in the same private bucket a
  -- family's slip goes to. ikan_slips_admin_write already allows this.
  slip_path     text,
  admin_note    text,
  requested_at  timestamptz not null default now(),
  sent_at       timestamptz,
  received_at   timestamptz,
  created_at    timestamptz not null default now()
);

create index if not exists ikan_refunds_account on ikan_refunds(account_id);
create index if not exists ikan_refunds_open on ikan_refunds(status)
  where status in ('requested', 'sent');

comment on table ikan_refunds is
  'Money going back out, with the family''s own confirmation that it '
  'landed. received_at is written by the family and by nobody else.';


-- ─── What an account is owed back ───────────────────────────────────────
--  paid - due, where positive. Withdrawing a swimmer drops `due`, so
--  this falls out of arithmetic that already existed. Refunds already
--  SENT are taken off, or the same money is offered back twice.
create or replace function ikan_account_refund_due_cents(p_account uuid)
returns integer language sql stable security definer
set search_path = public, pg_temp as $$
  select case when p_account = ikan_my_account_id() or ikan_is_admin() then
    greatest(0,
      coalesce(ikan_account_paid_cents(p_account), 0)
      - coalesce(ikan_account_due_cents(p_account), 0)
      - coalesce((select sum(r.amount_cents)::int from ikan_refunds r
                   where r.account_id = p_account
                     and r.status in ('requested', 'sent', 'received')), 0))
  end;
$$;


-- ─── The wall ───────────────────────────────────────────────────────────
create or replace function ikan_refund_rules() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  closes date;
begin
  if tg_op = 'INSERT' then
    select entries_close into closes from ikan_settings where id;
    if closes is not null and current_date > closes then
      raise exception
        'Entries closed on %. A withdrawal after that does not earn a refund: '
        'the lane was held and the programme was drawn around it.',
        to_char(closes, 'DD Mon YYYY')
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  -- RECEIVED IS THE END. Once a family has said the money landed, the
  -- row is the record of that and nobody edits it -- not the office,
  -- not a stray call, not a second press of the same button.
  if old.received_at is not null then
    raise exception 'That refund is closed: % confirmed it received on %.',
      coalesce((select full_name from ikan_accounts a where a.id = old.account_id),
               'the family'),
      to_char(old.received_at, 'DD Mon YYYY')
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists ikan_refund_rules_t on ikan_refunds;
create trigger ikan_refund_rules_t before insert or update on ikan_refunds
  for each row execute function ikan_refund_rules();


-- ─── A swimmer is voided, never deleted ─────────────────────────────────
--  Nobody deletes a swimmer -- not a family, not the office, not a
--  stray call. A withdrawal is a record that somebody entered and then
--  did not swim, and that record is the point: it is what a refund
--  hangs off, what the entry list explains, and what answers a question
--  in March. A deleted row answers nothing.
--
--  The academy's rule, in the academy's words: void, do not delete. It
--  lives in the database rather than in a screen, because a
--  confirmation that only exists in JavaScript is one a stray call
--  skips.
create or replace function ikan_no_delete_swimmers() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  raise exception
    'A swimmer is withdrawn, not deleted. % entered this meet, and that '
    'stays on the record -- it is what a refund hangs off and what '
    'answers a question about them later. Set withdrawn_at instead.',
    old.full_name
    using errcode = 'check_violation';
end $$;

drop trigger if exists ikan_no_delete_swimmers_t on ikan_swimmers;
create trigger ikan_no_delete_swimmers_t before delete on ikan_swimmers
  for each row execute function ikan_no_delete_swimmers();

grant execute on function ikan_no_delete_swimmers() to service_role;


-- ─── Row security ───────────────────────────────────────────────────────
alter table ikan_refunds enable row level security;

drop policy if exists ikan_refunds_admin_all on ikan_refunds;
create policy ikan_refunds_admin_all on ikan_refunds
  for all to authenticated using (ikan_is_admin()) with check (ikan_is_admin());

drop policy if exists ikan_refunds_own on ikan_refunds;
create policy ikan_refunds_own on ikan_refunds
  for select to authenticated using (account_id = ikan_my_account_id());

-- A FAMILY MAY CONFIRM AND NOTHING ELSE. The policy keeps the row on
-- their own account; the trigger above keeps a confirmed one closed.
-- What stops them confirming money that was never sent is the `sent`
-- in the USING clause: there is nothing to confirm before that.
drop policy if exists ikan_refunds_own_confirm on ikan_refunds;
create policy ikan_refunds_own_confirm on ikan_refunds
  for update to authenticated
  using (account_id = ikan_my_account_id() and status = 'sent')
  with check (account_id = ikan_my_account_id() and status = 'received');

revoke all on ikan_refunds from anon;
grant execute on function ikan_account_refund_due_cents(uuid)
  to authenticated, service_role;
grant execute on function ikan_refund_rules() to service_role;


-- ─── What the office needs before it can draw a start list ──────────────
--  Admin only. One call, because five separate counts over a slow
--  connection is five numbers arriving at five different moments.
--
--  A SPOT IS CONFIRMED BY PAYMENT, not by signing up, and that is the
--  distinction the whole summary exists to draw.
create or replace function ikan_entry_summary() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when not ikan_is_admin() then null else jsonb_build_object(
    'capacity',        (select capacity from ikan_settings where id),
    'entries_close',   (select entries_close from ikan_settings where id),
    'signed_up',       (select count(*) from ikan_swimmers where withdrawn_at is null),
    -- Paid is per ACCOUNT, and a swimmer is confirmed when their account
    -- has covered what it owes. A family with two children and one
    -- fee's worth in is not half-confirmed; they are unpaid.
    'confirmed',       (select count(*) from ikan_swimmers w
                         where w.withdrawn_at is null
                           and ikan_account_locked(w.account_id)),
    'awaiting_payment',(select count(*) from ikan_swimmers w
                         where w.withdrawn_at is null
                           and not ikan_account_locked(w.account_id)),
    'withdrawn',       (select count(*) from ikan_swimmers where withdrawn_at is not null),
    'refunds',         jsonb_build_object(
                         'requested', (select count(*) from ikan_refunds where status = 'requested'),
                         'sent',      (select count(*) from ikan_refunds where status = 'sent'),
                         'received',  (select count(*) from ikan_refunds where status = 'received'),
                         'cents_out', coalesce((select sum(amount_cents)::int from ikan_refunds
                                                 where status in ('sent','received')), 0),
                         'cents_owed',coalesce((select sum(amount_cents)::int from ikan_refunds
                                                 where status = 'requested'), 0)),
    -- THE START LIST IS BUILT OFF THIS. Age group by event, live
    -- swimmers only, split by sex because the heats are.
    'by_group',        coalesce((
        select jsonb_agg(x order by x->>'event', x->>'group')
          from (select jsonb_build_object(
                   'event',   e.label,
                   'code',    e.code,
                   'group',   coalesce(g.label, 'ungrouped'),
                   'sort',    coalesce(g.sort_order, 999),
                   'boys',    count(*) filter (where w.sex = 'boy'),
                   'girls',   count(*) filter (where w.sex = 'girl'),
                   'total',   count(*),
                   'paid',    count(*) filter (where ikan_account_locked(w.account_id))) as x
                  from ikan_entries en
                  join ikan_swimmers w on w.id = en.swimmer_id
                  join ikan_events e on e.id = en.event_id
                  left join ikan_age_groups g
                         on g.id = ikan_age_group_for(w.dob)
                 where en.withdrawn_at is null and w.withdrawn_at is null
                 group by e.label, e.code, e.sort_order, g.label, g.sort_order) q),
        '[]'::jsonb))
  end;
$$;

grant execute on function ikan_entry_summary() to authenticated, service_role;


-- ─── Confirm ────────────────────────────────────────────────────────────
--  ONE statement: the SQL editor shows the last one only.
select 1 as part, 'the table' as what,
       (select count(*)::text from ikan_refunds) || ' refunds on file' as reads
union all
select 2, 'row security',
       (select case when c.relrowsecurity then 'on, '
                 || (select count(*)::text from pg_policy p where p.polrelid = c.oid)
                 || ' policies' else 'OFF — run supabase_rls_guard.sql NOW' end
          from pg_class c where c.relname = 'ikan_refunds')
union all
select 3, 'the wall',
       coalesce((select 'no refund may be raised after '
                        || to_char(entries_close, 'DD Mon YYYY')
                   from ikan_settings where id and entries_close is not null),
                'no closing date set, so nothing refuses a late refund')
union all
select 4, 'who may write what',
       'office: everything · family: confirm a sent refund, and nothing else'
union all
select 5, 'the summary',
       (ikan_entry_summary()->>'signed_up') || ' signed up · '
       || (ikan_entry_summary()->>'confirmed') || ' paid · '
       || (ikan_entry_summary()->>'awaiting_payment') || ' awaiting payment · '
       || (ikan_entry_summary()->>'withdrawn') || ' withdrawn'
order by part;
