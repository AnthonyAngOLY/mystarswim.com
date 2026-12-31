-- ════════════════════════════════════════════════════════════════════════
--  Ikan Do It! — a family may fix a name, until the office says stop
-- ════════════════════════════════════════════════════════════════════════
--  ⚠ THE **IKAN** PROJECT'S SQL EDITOR, not the academy one.
--
--  RUN THE WHOLE FILE, EXACTLY AS IT IS. Safe to re-run. It creates no
--  table, so there is nothing for supabase_rls_guard.sql afterwards.
--
--  WHAT THIS IS FOR
--  A misspelt child is worse than a misspelt parent: it is the name
--  called across a pool, and it is the name printed on a certificate.
--  `ikan_swimmers_own_edit` has always allowed a family to fix one and
--  nothing in the portal ever called it.
--
--  BUT NOT FOREVER. Three days before the meet the heats are drawn, the
--  lane cards are printed and the certificates are run off. A name
--  changed after that is a name that does not match the paper in a
--  marshal's hand, and an event changed after that is a swimmer missing
--  from a heat that has already been seeded.
--
--  So `ikan_settings.edits_open` is the office's switch, and the trigger
--  below is what makes it mean something. A family hits it; THE OFFICE
--  NEVER DOES -- pool-side corrections on the morning are exactly what
--  an organiser is for, and a lock that stopped them too would be a
--  lock the office had to keep turning off.
--
--  WHY A TRIGGER AND NOT A POLICY
--  A policy can refuse a row. It cannot explain itself, and `new row
--  violates row-level security policy` is not a sentence to show a
--  parent. The trigger refuses with words they can act on, including
--  the number to ring.
-- ════════════════════════════════════════════════════════════════════════

alter table ikan_settings
  add column if not exists edits_open boolean not null default true;

comment on column ikan_settings.edits_open is
  'While true a family may correct a swimmer''s name and change their '
  'events. The office turns it off once the heats are drawn — three '
  'days before, by the rule we publish. The office itself is never '
  'blocked by it.';


-- ─── The lock ───────────────────────────────────────────────────────────
create or replace function ikan_edits_open_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  open_now boolean;
  phone    text;
  -- ON A DELETE, `new` IS NULL -- and a BEFORE trigger that returns
  -- null CANCELS the row silently. Returning `new` on every path would
  -- have made every admin delete of an entry quietly do nothing, with
  -- no error anywhere. The suite caught it.
  keep     record := case when tg_op = 'DELETE' then old else new end;
begin
  -- The office is never locked out. Pool-side corrections on the
  -- morning of the meet are what an organiser is for.
  if ikan_is_admin() then return keep; end if;

  select s.edits_open, s.contact_phone into open_now, phone
    from ikan_settings s where s.id;

  if coalesce(open_now, true) then return keep; end if;

  -- WITHDRAWING IS NOT AN EDIT, and the lock must not trap somebody who
  -- only wants out. Saying "we are not coming" breaks no heat sheet --
  -- the lane simply empties -- whereas a name or an event changed after
  -- the cards are printed does. So an update that touches nothing but
  -- withdrawn_at goes through whatever the switch says. Whether any
  -- money comes back is a different question, answered by the closing
  -- date in ikan_refunds.
  --
  -- THE TABLE TEST IS AN OUTER `if`, AND THAT IS NOT STYLE. One trigger
  -- function serves ikan_swimmers and ikan_entries, and plpgsql plans a
  -- condition as a single SQL expression -- so `new.club` written in
  -- the same `and` chain as the table name is resolved even when `new`
  -- is an ikan_entries row with no such column, and every insert of an
  -- entry died with "record new has no field club". `and` does not save
  -- you here; a separate statement does. The suite caught it.
  if tg_op = 'UPDATE' and tg_table_name = 'ikan_swimmers' then
    if new.full_name    is not distinct from old.full_name
       and new.dob        is not distinct from old.dob
       and new.sex        is not distinct from old.sex
       and new.club       is not distinct from old.club
       and new.account_id is not distinct from old.account_id then
      return keep;
    end if;
  end if;

  raise exception
    'Entries are locked for the meet: the heats are drawn and the lane '
    'cards are printed. Ring % and the office can still change it.',
    coalesce(phone, 'the organisers')
    using errcode = 'check_violation';
end $$;

drop trigger if exists ikan_swimmers_edit_lock_t on ikan_swimmers;
create trigger ikan_swimmers_edit_lock_t before update on ikan_swimmers
  for each row execute function ikan_edits_open_guard();

drop trigger if exists ikan_entries_edit_lock_t on ikan_entries;
create trigger ikan_entries_edit_lock_t before insert or update or delete on ikan_entries
  for each row execute function ikan_edits_open_guard();


-- ─── What the portal is told ────────────────────────────────────────────
--  edits_open rides on the same call the portal already makes, so a
--  locked portal needs no second question over a slow connection.
--  THE REFUND DEADLINE RIDES WITH IT: entries_close was already there,
--  and the portal needs it to say, before anybody withdraws, that a
--  refund is only possible before that date.
create or replace function ikan_my_status() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when ikan_my_account_id() is null then null else
    (select jsonb_build_object(
       'account_id',    a.id,
       'account_no',    a.account_no,
       'reference',     s.series_code || '-' || lpad(a.account_no::text, 4, '0'),
       'full_name',     a.full_name,
       'phone',         a.phone,
       'submitted_at',  a.submitted_at,
       'swimmers',      (select count(*) from ikan_swimmers w
                          where w.account_id = a.id and w.withdrawn_at is null),
       'due_cents',     ikan_account_due_cents(a.id),
       'paid_cents',    ikan_account_paid_cents(a.id),
       'locked',        ikan_account_locked(a.id),
       'edits_open',    s.edits_open,
       'entries_close', s.entries_close,
       'contact_phone', s.contact_phone,
       'refund_due_cents', ikan_account_refund_due_cents(a.id),
       'refunds',       coalesce((select jsonb_agg(jsonb_build_object(
                            'id', r.id, 'status', r.status,
                            'amount_cents', r.amount_cents,
                            'reason', r.reason,
                            'admin_note', r.admin_note,
                            'slip_path', r.slip_path,
                            'requested_at', r.requested_at,
                            'sent_at', r.sent_at,
                            'received_at', r.received_at)
                          order by r.created_at desc)
                        from ikan_refunds r where r.account_id = a.id), '[]'::jsonb),
       -- The scan columns are NOT here and must never be: what a machine
       -- read off a slip is for the office to check, and a system that
       -- tells a family their transfer looks short -- and is wrong --
       -- has cost more than the minute it saved.
       'payments',      coalesce((select jsonb_agg(jsonb_build_object(
                            'id', p.id, 'status', p.status,
                            'declared_cents', p.declared_amount_cents,
                            'confirmed_cents', p.confirmed_amount_cents,
                            'reference', p.reference,
                            'admin_note', p.admin_note,
                            'created_at', p.created_at)
                          order by p.created_at desc)
                        from ikan_payments p where p.account_id = a.id), '[]'::jsonb),
       'unread',        (select count(*) from ikan_messages m
                          where m.account_id = a.id and m.from_admin and m.read_at is null),
       'pay_to',        jsonb_build_object(
                            'bank_name', s.bank_name,
                            'account_name', s.bank_account_name,
                            'account_no', s.bank_account_no,
                            'qr_path', s.duitnow_qr_path),
       'fee_cents',     s.entry_fee_cents)
       from ikan_accounts a, ikan_settings s
      where a.id = ikan_my_account_id() and s.id)
  end;
$$;

revoke execute on function ikan_my_status() from public, anon, authenticated;
grant  execute on function ikan_my_status() to authenticated, service_role;
grant  execute on function ikan_edits_open_guard() to service_role;


-- ─── Confirm ────────────────────────────────────────────────────────────
--  ONE statement: the SQL editor shows the last one only.
select 1 as part, 'the switch' as what,
       case when (select edits_open from ikan_settings where id)
            then 'families MAY correct a name and change events'
            else 'locked — families may not; the office still can' end as reads
union all
select 2, 'what it locks',
       'ikan_swimmers (update) · ikan_entries (insert, update, delete) — for a '
       || 'family only'
union all
select 3, 'entries close',
       coalesce((select to_char(entries_close, 'DD Mon YYYY') from ikan_settings where id),
                'no date set')
union all
-- THIS LINE USED TO READ "edits_open false" AND IT MEANT NOTHING OF THE
-- KIND. It printed whether ikan_my_status() returned a row, which in the
-- SQL editor is always false because there is no signed-in parent to
-- answer about -- and it sat two rows under part 1 saying families MAY
-- edit. Two rows of one output contradicting each other is a confirm
-- block that costs more than it gives. It reports the column now, and
-- says separately that the function could not be asked here.
select 4, 'what the portal will read',
       'edits_open = '
       || (select edits_open::text from ikan_settings where id)
       || ' · ikan_my_status() cannot be asked from the SQL editor, which '
       || 'is not a signed-in parent — that is expected, not a fault'
order by part;
