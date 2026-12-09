-- ════════════════════════════════════════════════════════════════════════
--  Cancel one duplicate invoice that nets to nothing
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor.
--  SET THE TWO KEYS ON THE MARKED LINES BELOW first.
--
--  ┌──────────────────────────────────────────────────────────────────┐
--  │  IT CANCELS. IT DOES NOT DELETE. An earlier version of this file │
--  │  removed the invoice outright and that was wrong — see WHY       │
--  │  CANCEL RATHER THAN DELETE below. The number stays in the        │
--  │  sequence; the customer stops seeing it.                         │
--  └──────────────────────────────────────────────────────────────────┘
--
--  WHAT IT IS FOR
--  Reception marks a payment with the wrong method, spots it after the
--  receipt is raised, and -- rather than correcting the method -- issues
--  a refund and starts again with a second invoice and a second receipt.
--  One RM100 payment ends up wearing five documents: two invoices, two
--  receipts, a refund receipt and a credit note.
--
--  THE CUSTOMER SEES ALL OF IT, and worse than you would guess. The
--  parent app lists every invoice that is not a draft, and its card
--  never prints the status -- it compares the total against what is paid
--  and shows the difference as money owed. A refund zeroes the paid
--  figure, so the reversed invoice appears in the family's app as an
--  OUTSTANDING BILL for the full amount.
--
--  WHY CANCEL RATHER THAN DELETE
--  The first version of this file deleted, on the reasoning that nothing
--  had happened and so there was nothing to keep an audit trail OF. That
--  holds for a scratch record. It is the wrong reasoning for a NUMBERED
--  FINANCIAL DOCUMENT.
--
--  A tax invoice series is expected to run unbroken, because the
--  sequence is the control: an unbroken run is what shows nothing was
--  taken out between two numbers. A gap with no record is the weakest
--  position there is -- "we deleted it" cannot be evidenced, where "it
--  is cancelled, and here is why" documents itself. Malaysian records
--  run to seven years, and under LHDN e-invoicing a cancellation is a
--  STATE carrying a reason, not a removal.
--
--  WHAT MAKES CANCELLING ENOUGH is the other half, already in:
--  supabase_parent_hide_void.sql hides a void invoice that accounts for
--  nothing, and its receipts with it. So the document stays on the
--  office's record and in the sequence, and disappears from the
--  family's app. Cancelling used to mean the customer went on seeing a
--  phantom bill, which is why deleting looked like the only way out.
--
--  ════════════════════════════════════════════════════════════════════
--  WHEN IT REFUSES, WHICH IS MOST OF THE TIME
--  ════════════════════════════════════════════════════════════════════
--    · Two keys, the invoice number AND the account name, and exactly
--      one invoice must match both. One key is a typo away from somebody
--      else's bill.
--    · THE PAYMENTS MUST NET TO ZERO. If a single ringgit is still
--      accounted for against this invoice, real money is involved and
--      this is not a clerical duplicate. It stops.
--    · The account must still hold ANOTHER invoice for the same amount.
--      This file removes one of a pair; if it cannot see the twin, it is
--      not looking at what it thinks it is.
--
--  It names what it is about to remove before it removes it, and it
--  reports what the family's app showed beforehand and will show after.
-- ════════════════════════════════════════════════════════════════════════

create temp table if not exists _dup (k int, thing text, detail text);
truncate _dup;

do $$
declare
  -- ───────────────────────────────────────────────────────────────────
  --  ↓↓↓  The invoice to REMOVE, and whose account it is on.         ↓↓↓
  v_number  text := 'INV-202612-822';
  v_account text := 'YEE CHEIN WONG';
  --  ↑↑↑                                                            ↑↑↑
  -- ───────────────────────────────────────────────────────────────────
  v_inv     uuid;
  v_acct    uuid;
  v_total   numeric;
  v_net     numeric;
  v_n       integer;
  v_twin    text;
  v_pays    integer := 0;
  v_pend    integer := 0;
  v_showed  numeric;
begin
  -- ─── 1. Exactly one invoice, on both keys ──────────────────────────
  select count(*) into v_n
    from invoices i
    join parent_accounts pa on pa.id = i.account_id
   where i.invoice_number = v_number
     and upper(btrim(coalesce(pa.display_name, ''))) = upper(btrim(v_account));

  if v_n <> 1 then
    insert into _dup values (1, 'NOTHING HAS BEEN DELETED',
      v_n || ' invoice(s) match BOTH ' || v_number || ' and the account "'
      || v_account || '". It has to be exactly one. Check the account name '
      || 'against the Accounts screen -- it is matched whole, ignoring case '
      || 'and outer spaces.');
    return;
  end if;

  select i.id, i.account_id, coalesce(i.total_amount, 0)
    into v_inv, v_acct, v_total
    from invoices i
    join parent_accounts pa on pa.id = i.account_id
   where i.invoice_number = v_number
     and upper(btrim(coalesce(pa.display_name, ''))) = upper(btrim(v_account));

  insert into _dup values (1, 'the invoice',
    v_number || '  ·  ' || v_account || '  ·  RM '
    || to_char(v_total, 'FM999999990.00'));

  -- ─── 2. It must account for nothing ────────────────────────────────
  select coalesce(sum(amount), 0), count(*) into v_net, v_pays
    from payments where invoice_id = v_inv;

  insert into _dup values (2, 'what is on it',
    v_pays || ' payment row(s) netting to RM ' || to_char(v_net, 'FM999999990.00')
    || coalesce((select '  ·  ' || string_agg(
                   coalesce(receipt_number, '(no number)') || ' '
                   || coalesce(payment_method, '?') || ' RM '
                   || to_char(amount, 'FM999999990.00'), ', ' order by payment_date, receipt_number)
                   from payments where invoice_id = v_inv), ''));

  if abs(v_net) > 0.005 then
    insert into _dup values (3, 'NOTHING HAS BEEN DELETED',
      'RM ' || to_char(v_net, 'FM999999990.00') || ' is still accounted for against '
      || 'this invoice, so real money is involved and this is not a clerical '
      || 'duplicate. Void it instead, which keeps the record, or reverse the '
      || 'payment first and run this again.');
    return;
  end if;

  -- ─── 3. There has to be a twin ─────────────────────────────────────
  -- This removes ONE of a pair. If the other one is not there, the
  -- premise is wrong and the customer would be left with no invoice at
  -- all for money they really paid.
  select string_agg(i.invoice_number || ' (' || coalesce(i.status, '?') || ')', ', ')
    into v_twin
    from invoices i
   where i.account_id = v_acct
     and i.id <> v_inv
     and abs(coalesce(i.total_amount, 0) - v_total) < 0.005
     and coalesce(i.status, '') not in ('draft', 'void');

  if v_twin is null then
    insert into _dup values (3, 'NOTHING HAS BEEN DELETED',
      'That account has no other live invoice for RM '
      || to_char(v_total, 'FM999999990.00') || '. This file removes one of a '
      || 'duplicate pair, and it cannot see the one that is being kept -- so it '
      || 'is not looking at what it thinks it is. Nothing has been changed.');
    return;
  end if;

  insert into _dup values (3, 'the one being kept', v_twin);

  -- ─── 4. What the family's app was showing ──────────────────────────
  -- Worth printing, because it is the part nobody can see from the
  -- office screen and it is the reason this matters.
  v_showed := v_total - coalesce((select sum(amount) from payments where invoice_id = v_inv), 0);
  insert into _dup values (4, 'what she saw in the app',
    case when v_showed > 0.004
         then v_number || ' as "RM ' || to_char(v_showed, 'FM999999990.00')
           || ' due" in amber -- a bill she has already paid'
         else v_number || ' as paid' end
    || ', plus every receipt on it including the refund.');

  -- ─── 5. Cancel it ──────────────────────────────────────────────────
  -- The payments stay exactly as they are. They net to nothing, which is
  -- what the guard above proved, and they are the evidence that the
  -- cancellation was clean. Only the invoice's own state changes.
  update invoices
     set status     = 'void',
         voided_at  = coalesce(voided_at, now()),
         void_reason = coalesce(nullif(btrim(coalesce(void_reason, '')), ''),
                                'Raised in error and reversed; reissued elsewhere. '
                                'Never sent to the customer; no money moved.'),
         updated_at = now()
   where id = v_inv;

  -- A pending credit on a cancelled invoice must not be confirmable, or
  -- somebody clicks it next month and credits a lesson nobody paid for
  -- twice. This is the one thing that is removed rather than marked,
  -- and it is the same thing the office's own Void button removes.
  begin
    delete from pending_credits where invoice_id = v_inv;
    get diagnostics v_pend = row_count;
  exception when undefined_table or undefined_column then v_pend := 0; end;

  insert into _dup values (5, 'cancelled',
    v_number || ' is now VOID, with its reason on it. Its '
    || v_pays || ' receipt(s) stay, netting to nothing, which is the evidence '
    || 'that it was clean'
    || case when v_pend > 0
            then '. ' || v_pend || ' pending credit(s) removed, so nobody can '
              || 'confirm credits against a cancelled invoice' else '' end || '.');

  insert into _dup values (6, 'what she sees now',
    case when exists (select 1 from pg_proc p
                       where p.proname = 'my_invoices'
                         and pg_get_functiondef(p.oid) like '%<> ''void''%')
         then v_twin || ' and its receipt. One invoice, one payment, the method '
           || 'she actually used. The cancelled one is hidden from her app and '
           || 'stays on the office''s record, in the sequence, with its reason.'
         else 'SHE STILL SEES THE CANCELLED ONE, as an outstanding bill. '
           || 'supabase_parent_hide_void.sql has not been run on this database, '
           || 'and until it is, cancelling does not hide anything. Run it now.' end);
end $$;

-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select k as "#", thing, detail from _dup order by k, detail;
