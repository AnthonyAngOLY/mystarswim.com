-- ════════════════════════════════════════════════════════════════════════
--  Remove one duplicate invoice that nets to nothing
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor.
--  SET THE TWO KEYS ON THE MARKED LINES BELOW first.
--
--  ┌──────────────────────────────────────────────────────────────────┐
--  │  THIS FILE DELETES, and deleting a financial document is not     │
--  │  something this system does. It is for ONE case: a document      │
--  │  raised in error, never sent to the customer, and already        │
--  │  reversed so that it accounts for nothing. See WHEN IT REFUSES.  │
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
--  WHY DELETE RATHER THAN VOID, THIS ONCE
--  Void is right when something happened and was then undone: the
--  document is part of the story and the story is worth keeping. Here
--  nothing happened. The customer paid once, by one method. The second
--  invoice, its receipt, the refund and the credit note are all records
--  of a keystroke, and the only reader they have is a family who would
--  reasonably read them as a demand for money they have already paid.
--
--  The refund is the tell. A refund where no money moved is not a
--  refund; it is a correction that was made with the wrong tool. There
--  is nothing to keep an audit trail OF.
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
  v_notes   integer := 0;
  v_lines   integer := 0;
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

  -- ─── 5. Remove it, deepest first ───────────────────────────────────
  -- credit_notes.invoice_id is ON DELETE RESTRICT, so the note has to go
  -- before the invoice can. The office's own delete button does not
  -- clear it and would fail here on the foreign key.
  begin
    delete from credit_notes where invoice_id = v_inv;
    get diagnostics v_notes = row_count;
  exception when undefined_table then
    -- supabase_refund_documents.sql has not been run here. There can be
    -- no credit note to clear, and that is not a reason to stop.
    v_notes := 0;
  end;

  begin
    delete from pending_credits where invoice_id = v_inv;
    get diagnostics v_pend = row_count;
  exception when undefined_table or undefined_column then v_pend := 0; end;

  delete from payments where invoice_id = v_inv;
  get diagnostics v_pays = row_count;

  delete from invoice_lines where invoice_id = v_inv;
  get diagnostics v_lines = row_count;

  delete from invoices where id = v_inv;

  insert into _dup values (5, 'removed',
    '1 invoice, ' || v_lines || ' line(s), ' || v_pays || ' receipt(s) including '
    || 'the refund, ' || v_notes || ' credit note(s)'
    || case when v_pend > 0 then ', ' || v_pend || ' pending credit(s)' else '' end);

  insert into _dup values (6, 'what she sees now',
    v_twin || ' and its receipt. One invoice, one payment, the method she '
    || 'actually used. Nothing to explain.');
end $$;

-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select k as "#", thing, detail from _dup order by k, detail;
