-- ════════════════════════════════════════════════════════════════════════
--  Ikan Do It! — confirming an entry, and paying for it
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the SQL editor of the IKAN PROJECT, after
--  supabase_ikan_schema.sql. Safe to re-run.
--
--  WHAT WAS MISSING
--  A parent could sign in, add their children and pick events, and then
--  the screen simply stopped. No way to say they had finished, nothing
--  telling them what to do next, nowhere to send money and nowhere to
--  put the slip. Everything existed except the half the parent needed.
--
--  THREE THINGS HERE
--   1. submitted_at on the account -- the moment a parent says "that is
--      everybody". It does not lock anything: they may still add a child
--      afterwards, and doing so is not an error. It is what tells the
--      office this entry is finished rather than half typed, which is
--      the difference between chasing somebody and leaving them alone.
--   2. The ikan-slips bucket, with the same folder rule as everything
--      else here: a slip goes under the ACCOUNT's own id, and that is
--      the only folder the account can read.
--   3. ikan_my_status(), one call that answers everything the portal
--      draws. A screen that asks six questions over a slow connection
--      shows six different things at six different moments.
--
--  AFTER THIS FILE, RUN supabase_rls_guard.sql. It creates no table, but
--  it adds storage policies, and the guard is what proves them.
-- ════════════════════════════════════════════════════════════════════════

alter table ikan_accounts add column if not exists submitted_at timestamptz;

comment on column ikan_accounts.submitted_at is
  'When the account holder said they had finished adding swimmers. Not a '
  'lock: they may still add one afterwards. It tells the office which '
  'entries are complete and which are still being typed.';


-- ─── Where a payment slip goes ──────────────────────────────────────────
--
-- Private. A transfer slip carries a name, a bank and an amount, and
-- there is no version of this where it is world-readable.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ikan-slips', 'ikan-slips', false, 5242880,
        array['application/pdf','image/jpeg','image/png','image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- The first folder of the name is the account id, and the policies key
-- on it. Same shape as the academy's leave-docs, and for the same
-- reason: a path is the only thing storage can police.
drop policy if exists ikan_slips_own_insert on storage.objects;
create policy ikan_slips_own_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'ikan-slips'
              and (storage.foldername(name))[1] = ikan_my_account_id()::text);

drop policy if exists ikan_slips_own_read on storage.objects;
create policy ikan_slips_own_read on storage.objects
  for select to authenticated
  using (bucket_id = 'ikan-slips'
         and ((storage.foldername(name))[1] = ikan_my_account_id()::text
              or ikan_is_admin()));

-- HR equivalent: the office may put one there too, for the slip that
-- arrives by WhatsApp rather than through the portal -- and may remove
-- one uploaded by mistake.
drop policy if exists ikan_slips_admin_write on storage.objects;
create policy ikan_slips_admin_write on storage.objects
  for insert to authenticated
  with check (bucket_id = 'ikan-slips' and ikan_is_admin());

drop policy if exists ikan_slips_admin_delete on storage.objects;
create policy ikan_slips_admin_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'ikan-slips' and ikan_is_admin());


-- ─── One call, one answer ───────────────────────────────────────────────
--
-- Everything the portal needs to decide what to show: who you are, what
-- you owe, what has been confirmed, where you are in the process, and
-- how to pay. SECURITY DEFINER because it reads ikan_settings for the
-- bank block, which no parent may read directly, and because the whole
-- point is that it answers about YOU and nobody else -- the account is
-- taken from the token, never from an argument.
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
       -- What the parent is told about their own payments. The scan
       -- columns are NOT here and must never be: what a machine read
       -- off a slip is for the office to check, and a system that tells
       -- a family their transfer looks short -- and is wrong -- has cost
       -- more than the minute it saved.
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
       'entries_close', s.entries_close,
       'fee_cents',     s.entry_fee_cents)
       from ikan_accounts a, ikan_settings s
      where a.id = ikan_my_account_id() and s.id)
  end;
$$;

revoke execute on function ikan_my_status() from public, anon, authenticated;
grant  execute on function ikan_my_status() to authenticated, service_role;


-- ════════════════════════════════════════════════════════════════════════
--  Confirm. One statement -- the editor shows the last result only.
-- ════════════════════════════════════════════════════════════════════════
select part, item, state from (
  select 1 as ord, 'column' as part, 'ikan_accounts.submitted_at' as item,
         case when exists (select 1 from information_schema.columns
                            where table_name = 'ikan_accounts'
                              and column_name = 'submitted_at')
              then 'added' else 'MISSING' end as state
  union all
  select 2, 'bucket', b.id,
         case when b.public then 'PUBLIC — ANYONE CAN READ A SLIP'
              else 'private, ' || (b.file_size_limit/1024/1024)::text || ' MB limit' end
    from storage.buckets b where b.id = 'ikan-slips'
  union all
  select 3, 'policy', p.polname,
         case p.polcmd when 'r' then 'read' when 'a' then 'insert'
                       when 'w' then 'update' when 'd' then 'delete' else 'all' end
    from pg_policy p join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'storage' and c.relname = 'objects'
     and p.polname like 'ikan_slips%'
  union all
  select 4, 'function', 'ikan_my_status',
         case when has_function_privilege('anon', 'public.ikan_my_status()', 'execute')
              then 'anon MAY call — WRONG'
              when not has_function_privilege('service_role', 'public.ikan_my_status()', 'execute')
              then 'service_role CANNOT call — WRONG'
              else 'signed-in only, as intended' end
  union all
  select 5, 'next', 'supabase_rls_guard.sql', 'run it after this file'
) x order by ord, item;
