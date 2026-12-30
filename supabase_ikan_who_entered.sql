-- ════════════════════════════════════════════════════════════════════════
--  Who has entered Ikan Do It!, and what they owe
-- ════════════════════════════════════════════════════════════════════════
--  ⚠ THE **IKAN** PROJECT'S SQL EDITOR, not the academy one. Every name
--  in it starts ikan_.
--
--  READ-ONLY. It changes nothing, so run it as often as you like.
--
--  WHY THIS EXISTS
--  There is no organiser screen. The database has the role — an auth
--  user carrying app_metadata.ikan_role = 'admin' passes ikan_is_admin()
--  and every table has a policy for it — but nothing renders it, so
--  until one is built this query is the entry list.
--
--  IT COMPUTES THE MONEY RATHER THAN CALLING ikan_account_due_cents().
--  Those functions are SECURITY DEFINER with a guard in the body: they
--  answer only for the caller's own account or for an admin, and in the
--  SQL editor you are neither — you are the postgres role, with no JWT,
--  so ikan_is_admin() reads false and the function returns null. The
--  arithmetic is the same: the fee is per swimmer, flat, whether they
--  swim one event or three, and a withdrawn swimmer is not charged for.
--
--  ONE STATEMENT, because the SQL editor shows the result of the last
--  one only. One row per swimmer, newest entry first.
-- ════════════════════════════════════════════════════════════════════════

select
  ikan_ref(a.account_no, w.swimmer_no)              as ref,
  w.created_at::date                                 as entered_on,
  a.full_name                                        as entered_by,
  a.phone,
  a.email,
  w.full_name                                        as swimmer,
  w.sex,
  ikan_age(w.dob)                                    as age,
  coalesce(g.label, '—')                             as age_group,
  coalesce(w.club, '—')                              as club,
  -- The events, in running order, so the row reads the way the morning does.
  coalesce((select string_agg(e.label, ' · ' order by e.sort_order)
              from ikan_entries x join ikan_events e on e.id = x.event_id
             where x.swimmer_id = w.id and x.withdrawn_at is null), 'none yet')
                                                     as events,
  case when w.withdrawn_at is not null then 'WITHDRAWN'
       when w.checked_in_at is not null then 'checked in'
       else 'entered' end                            as swimmer_state,
  -- Money is per ACCOUNT, not per swimmer, so a family of three shows
  -- the same three figures on each of its rows. That is the truth of it:
  -- they pay once.
  'RM' || to_char(acct.due_cents  / 100.0, 'FM999990.00')  as account_due,
  'RM' || to_char(acct.paid_cents / 100.0, 'FM999990.00')  as account_paid,
  case when acct.paid_cents >= acct.due_cents and acct.due_cents > 0 then 'PAID'
       when acct.paid_cents > 0                                     then 'part paid'
       when acct.submitted > 0                                      then 'slip waiting'
       else 'unpaid' end                             as account_money,
  -- What the Water Buddy in that lane needs to know.
  coalesce(nullif(btrim(w.medical_note), ''), '—')   as medical_note,
  coalesce(w.emergency_name, '—')                    as emergency_name,
  coalesce(w.emergency_phone, '—')                   as emergency_phone,
  case when w.photo_consent then 'yes' else 'NO' end as photo_consent
from ikan_swimmers w
join ikan_accounts a on a.id = w.account_id
left join ikan_age_groups g on g.id = ikan_age_group_for(w.dob)
join lateral (
  select
    (select count(*) from ikan_swimmers s
      where s.account_id = a.id and s.withdrawn_at is null)
      * (select entry_fee_cents from ikan_settings where id)        as due_cents,
    coalesce((select sum(coalesce(p.confirmed_amount_cents, p.declared_amount_cents))
                from ikan_payments p
               where p.account_id = a.id and p.status = 'confirmed'), 0) as paid_cents,
    (select count(*) from ikan_payments p
      where p.account_id = a.id and p.status = 'submitted')         as submitted
) acct on true
order by w.created_at desc, a.account_no, w.swimmer_no;
