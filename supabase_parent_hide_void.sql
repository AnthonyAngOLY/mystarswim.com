-- ════════════════════════════════════════════════════════════════════════
--  A cancelled invoice is not a bill the family still owes
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It
--  replaces two read-only functions and creates no table, so
--  supabase_rls_guard.sql is not needed with it.
--
--  DEPLOY ORDER: this file, then the apps. Either way round works -- the
--  app change and this one fix different halves -- but the family stops
--  seeing a phantom debt the moment this runs.
--
--  WHAT WAS WRONG
--  my_invoices() returned every invoice that was not a draft, and the
--  parent app's card never printed the status. It took the total, took
--  what was paid, and showed the difference as money owed:
--
--      owed > 0 ? '<pill amber> RM x due' : '<pill green> Paid'
--
--  A VOID OR REFUNDED INVOICE HAS A TOTAL AND NOTHING PAID. So the one
--  document the office had cancelled was the one that appeared in the
--  family's app, in amber, as an outstanding bill -- for the exact
--  amount they had already handed over.
--
--  It was found on a duplicate raised by mistake and reversed the same
--  afternoon. But it was never about that pair: EVERY invoice ever
--  voided has been showing to that family as a debt, for as long as the
--  app has existed, and a parent reading it has no way to tell.
--
--  WHAT THIS CHANGES
--  A void invoice whose payments net to nothing is hidden from the
--  family altogether, and so are its receipts. Void means the office
--  says this document should not have been issued; there is nothing for
--  a customer to do with it but worry.
--
--  AND ONLY WHEN IT NETS TO NOTHING. If money is still accounted for
--  against a void invoice, something real happened and the family keeps
--  the right to see it. That is the whole of the condition, and it is
--  why this cannot quietly hide a payment somebody made.
--
--  A REFUNDED INVOICE IS NOT HIDDEN. A refund is a real event: money
--  came back, and a parent should be able to see that it did. What was
--  wrong there is the WORD, not the row -- it read "due" when it should
--  read "Refunded", and that is fixed in the app rather than here.
--
--  Nothing is granted or revoked. create or replace keeps the privileges
--  the functions already carry, which is deliberate: these are gated
--  inside by my_parent_account_id(), which is null for anybody who is
--  not signed in as a parent, and changing that gate is not this file's
--  business.
-- ════════════════════════════════════════════════════════════════════════

begin;

set local search_path = public, extensions;


-- ─── The bills ──────────────────────────────────────────────────────────
-- Restated whole, because this function has to be readable as a unit.
-- The only difference from supabase_parent_app_reads.sql is the last
-- condition.
create or replace function my_invoices()
returns table (
  id uuid, invoice_number text, issue_date date, due_date date,
  status text, total numeric, paid numeric, outstanding numeric
)
language sql stable security definer set search_path = public as $$
  select i.id::uuid, i.invoice_number::text, i.issue_date::date, i.due_date::date,
         i.status::text,
         coalesce(i.total_amount, 0)::numeric,
         coalesce(i.amount_paid, 0)::numeric,
         (coalesce(i.total_amount, 0) - coalesce(i.amount_paid, 0))::numeric
    from invoices i
   where i.account_id = my_parent_account_id()
     and my_parent_account_id() is not null
     -- A draft is the office still working. It is not a bill yet.
     and coalesce(i.status, '') <> 'draft'
     -- A VOID INVOICE THAT ACCOUNTS FOR NOTHING is a document the office
     -- has cancelled, and it was showing here as a debt. Hidden -- but
     -- only while nothing is accounted for against it, so this can never
     -- take a real payment out of a family's sight.
     and not (
       coalesce(i.status, '') = 'void'
       and coalesce((select sum(p.amount) from payments p
                      where p.invoice_id = i.id), 0) = 0
     )
   order by i.issue_date desc nulls last, i.invoice_number desc;
$$;

comment on function my_invoices() is
  'The family''s bills. Drafts are not bills yet. A void invoice that '
  'accounts for nothing is hidden: it was appearing as an outstanding '
  'debt for the full amount, because the card reads total minus paid '
  'and a cancelled invoice has nothing paid against it.';


-- ─── The receipts ───────────────────────────────────────────────────────
-- A refund is a negative payment in the same table, and it is shown as
-- one rather than hidden — a parent who was refunded should be able to
-- see that it happened.
--
-- What is NOT shown is a receipt belonging to an invoice the family can
-- no longer see. A receipt on its own, naming an invoice number that
-- appears nowhere, is worse than either showing both or showing neither.
create or replace function my_receipts()
returns table (
  id uuid, receipt_number text, payment_date date, amount numeric,
  method text, kind text, invoice_number text
)
language sql stable security definer set search_path = public as $$
  select pm.id::uuid, pm.receipt_number::text, pm.payment_date::date,
         coalesce(pm.amount, 0)::numeric, coalesce(pm.payment_method, '')::text,
         coalesce(pm.kind, 'payment')::text, i.invoice_number::text
    from payments pm
    join invoices i on i.id = pm.invoice_id
   where i.account_id = my_parent_account_id()
     and my_parent_account_id() is not null
     and not (
       coalesce(i.status, '') = 'void'
       and coalesce((select sum(p.amount) from payments p
                      where p.invoice_id = i.id), 0) = 0
     )
   order by pm.payment_date desc nulls last, pm.receipt_number desc;
$$;

comment on function my_receipts() is
  'The family''s receipts, refunds included — a parent who was refunded '
  'should see that it happened. Receipts on a hidden void invoice are '
  'left out, because a receipt naming an invoice that appears nowhere is '
  'worse than showing both or neither.';

notify pgrst, 'reload schema';

commit;


-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, BECAUSE THE EDITOR SHOWS THE LAST STATEMENT ONLY
-- ════════════════════════════════════════════════════════════════════════
select part, item, detail from (

  select 1 as ord, 'installed' as part, 'my_invoices and my_receipts' as item,
         case when (select count(*) from pg_proc p
                     where p.proname in ('my_invoices','my_receipts')
                       and pg_get_functiondef(p.oid) like '%= ''void''%') = 2
              then 'both carry the void rule'
              else 'ONE OR BOTH DID NOT TAKE. Read the error above; nothing '
                || 'below is reliable until they both do.' end as detail

  union all
  select 2, 'what was showing', 'cancelled invoices in families'' apps',
         (select count(*)::text from invoices i
           where coalesce(i.status, '') = 'void'
             and i.account_id is not null
             and coalesce((select sum(p.amount) from payments p
                            where p.invoice_id = i.id), 0) = 0)
      || ' of them, each as an outstanding bill for its full amount. '
      || 'Hidden from this moment.'

  union all
  select 3, 'still shown, on purpose', 'refunds',
         (select count(*)::text from invoices
           where coalesce(status, '') = 'refunded')
      || ' refunded invoice(s). A refund is a real event and a parent should '
      || 'see it. The APP change is what makes the pill read "Refunded" '
      || 'instead of "due" — without it these still read as a debt.'

  union all
  select 4, 'next', 'deploy the apps',
         'Netlify builds main. The parent app''s BUILD is bumped, so an '
      || 'installed phone picks up the new wording on its next open.'

) t order by ord;
