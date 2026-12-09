-- ════════════════════════════════════════════════════════════════════════
--  Put a deleted invoice back, as a cancelled one
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run: it
--  refuses the moment the invoice number exists again.
--  SET THE FIELDS ON THE MARKED LINES BELOW first.
--
--  WHY THIS EXISTS
--  INV-202612-822 was removed outright, along with its two receipts, on
--  the reasoning that nothing had happened: a duplicate raised when a
--  payment method was mis-keyed, never sent to the customer, reversed
--  the same afternoon. That reasoning holds for a scratch record. It is
--  the wrong reasoning for a NUMBERED FINANCIAL DOCUMENT.
--
--  A tax invoice series is expected to run unbroken, because the
--  sequence is the control -- an unbroken run is what shows nothing was
--  taken out between two numbers. A gap with no record is the weakest
--  position there is: "we deleted it" cannot be evidenced, where "it is
--  cancelled, and here is why" documents itself. Malaysian records run
--  to seven years, and under LHDN e-invoicing a cancellation is a STATE
--  carrying a reason, not a removal.
--
--  Nothing that happened here was dishonest and every figure reconciles.
--  It is simply an unnecessary question to leave open.
--
--  WHAT IT PUTS BACK
--  The invoice, at its own number and date, marked VOID with a reason.
--  Both receipt numbers, carrying the amounts they carried: the cash
--  receipt and the reversal that cancelled it. They net to nothing, so
--  the sequence closes and the arithmetic is unchanged.
--
--  AND THE FAMILY STILL SEES NOTHING. supabase_parent_hide_void.sql
--  hides a void invoice from the family, and its receipts with it,
--  whatever is recorded against it. That is what makes this safe to restore: the record comes back
--  for the office and the auditor, not for the customer.
--
--  WHAT IT CANNOT PUT BACK
--  The credit note's number, which is not recorded anywhere now. It is
--  deliberately not reinvented: a made-up number in a numbered series is
--  the fault this file exists to undo. The void IS the cancellation, and
--  a credit note against an invoice that nets to zero adds nothing to
--  it. If the note's number is ever needed, it is a gap with a reason
--  rather than a gap with none.
--
--  The invoice line is copied from the twin, because the two were
--  duplicates of each other and the twin is the surviving description of
--  what was being charged for.
-- ════════════════════════════════════════════════════════════════════════

create temp table if not exists _restore (k int, thing text, detail text);
truncate _restore;

do $$
declare
  -- ───────────────────────────────────────────────────────────────────
  --  ↓↓↓  The invoice to put back, and the twin to copy it from.     ↓↓↓
  v_number  text := 'INV-202612-822';
  v_twin    text := 'INV-202612-823';
  v_issued  date := date '2026-12-08';
  --  The two receipts that were on it, in the order they happened.
  v_rct_pay text := 'RCT-202612-821';   -- the cash receipt
  v_rct_rev text := 'RCT-202612-823';   -- the reversal that cancelled it
  v_amount  numeric := 100.00;
  v_method  text := 'cash';
  v_reason  text := 'Raised in error: payment method mis-keyed. Reissued as '
                 || 'INV-202612-823. Never sent to the customer; no money moved.';
  --  ↑↑↑                                                            ↑↑↑
  -- ───────────────────────────────────────────────────────────────────
  v_tw      invoices%rowtype;
  v_new     uuid;
  v_taken   text;
  v_cols    text;
begin
  -- ─── 1. Not if it is already there ─────────────────────────────────
  if exists (select 1 from invoices where invoice_number = v_number) then
    insert into _restore values (1, 'NOTHING HAS BEEN CHANGED',
      v_number || ' already exists. There is no gap to close.');
    return;
  end if;

  -- ─── 2. The twin has to be there to copy from ──────────────────────
  select * into v_tw from invoices where invoice_number = v_twin;
  if v_tw.id is null then
    insert into _restore values (1, 'NOTHING HAS BEEN CHANGED',
      'The twin ' || v_twin || ' is not there, so there is nothing to take the '
      || 'account and the line from. Check the number.');
    return;
  end if;

  -- ─── 3. Nor if either receipt number has since been used ───────────
  -- Re-using a receipt number would be a worse fault than the gap.
  select string_agg(receipt_number, ' and ') into v_taken
    from payments where receipt_number in (v_rct_pay, v_rct_rev);
  if v_taken is not null then
    insert into _restore values (1, 'NOTHING HAS BEEN CHANGED',
      v_taken || ' has since been issued to something else. Re-using a receipt '
      || 'number is worse than the gap it would close. Nothing has been written.');
    return;
  end if;

  -- ─── 4. The invoice, cancelled ─────────────────────────────────────
  -- amount_paid is nought because the two receipts net to nought. The
  -- totals are the twin's, because the two were the same charge.
  insert into invoices
    (invoice_number, account_id, account_name, account_phone, account_email,
     branch_id, issue_date, due_date, total_amount, amount_paid, status,
     voided_at, void_reason)
  values
    (v_number, v_tw.account_id, v_tw.account_name, v_tw.account_phone,
     v_tw.account_email, v_tw.branch_id, v_issued, v_tw.due_date,
     v_amount, 0, 'void', now(), v_reason)
  returning id into v_new;

  insert into _restore values (2, 'the invoice',
    v_number || '  ·  ' || coalesce(v_tw.account_name, '(account)')
    || '  ·  RM ' || to_char(v_amount, 'FM999999990.00') || '  ·  VOID');

  -- ─── 5. Its line, copied from the twin ─────────────────────────────
  -- WHATEVER COLUMNS THE TABLE ACTUALLY HAS. The first version named
  -- them -- line_type, description, qty, unit_price, amount -- and died
  -- on the live database, because invoice_lines there has no qty and no
  -- unit_price. The test fixture has both, so the suite could not see
  -- it: the fixture was written from a different reading of the table
  -- than the one in front of the customer.
  --
  -- A copy has no business knowing what the columns are called. It
  -- takes every column except the two it is replacing, so it keeps
  -- working on a table that gains or loses one.
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
    into v_cols
    from information_schema.columns
   where table_schema = 'public'
     and table_name   = 'invoice_lines'
     and column_name not in ('id', 'invoice_id')
     and coalesce(is_generated, 'NEVER') = 'NEVER'
     and coalesce(identity_generation, '') = '';

  if v_cols is not null then
    execute format(
      'insert into invoice_lines (invoice_id, %s) '
      || 'select $1, %s from invoice_lines where invoice_id = $2',
      v_cols, v_cols) using v_new, v_tw.id;
  end if;

  insert into _restore values (3, 'the line',
    coalesce((select string_agg(description, '; ') from invoice_lines
               where invoice_id = v_new), '(the twin had none)')
    || '  — copied from ' || v_twin || ', which was the same charge.');

  -- ─── 6. Both receipt numbers, netting to nothing ───────────────────
  insert into payments (invoice_id, receipt_number, payment_date, amount,
                        payment_method, kind)
  values (v_new, v_rct_pay, v_issued,  v_amount, v_method, 'payment'),
         (v_new, v_rct_rev, v_issued, -v_amount, v_method, 'reversal');

  insert into _restore values (4, 'the receipts',
    v_rct_pay || ' RM ' || to_char(v_amount, 'FM999999990.00') || ' and '
    || v_rct_rev || ' RM -' || to_char(v_amount, 'FM999999990.00')
    || '  ·  net nil, so the sequence closes and nothing is accounted for.');

  insert into _restore values (5, 'what the family sees',
    case when exists (select 1 from pg_proc p
                       where p.proname = 'my_invoices'
                         and pg_get_functiondef(p.oid) like '%<> ''void''%')
         then 'Nothing. A cancelled invoice is hidden from the app, and its '
           || 'receipts with it. The record is back for the office and the '
           || 'auditor only.'
         else 'STILL VISIBLE TO HER. supabase_parent_hide_void.sql has not been '
           || 'run on this database, so this invoice will appear in her app as '
           || 'an outstanding bill for RM '
           || to_char(v_amount, 'FM999999990.00') || '. Run that file now.' end);

  insert into _restore values (6, 'not restored, on purpose',
    'The credit note''s number is not recorded anywhere and is not invented '
    || 'here -- a made-up number in a numbered series is the fault this file '
    || 'exists to undo. The void is the cancellation, and a credit note against '
    || 'an invoice netting to zero adds nothing to it.');
end $$;

-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select k as "#", thing, detail from _restore order by k, detail;
