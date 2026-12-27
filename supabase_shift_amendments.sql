-- ════════════════════════════════════════════════════════════════════════
--  Correcting a session after it has happened, on the record
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run.
--
--  IT CREATES A TABLE, so run supabase_rls_guard.sql after it. That is
--  the second half of the job and not optional.
--
--  WHY THIS EXISTS. The roster refused to edit a session once it had
--  started, and the reason it gave was a good one: editing history
--  quietly rewrites what an alert against that session was about. But
--  rostering mistakes are ordinary — the wrong category, the wrong
--  times — and they are usually found at month end, by which time every
--  session in the month has started. With no way to correct one, the
--  only options were to void a session that really happened, or to pay
--  from figures somebody knows are wrong.
--
--  What makes the correction safe is not refusing it. It is that:
--
--    * alerts already keep their own copy of the session, in
--      alerts.shift_snapshot, taken when the alert was raised. An
--      amendment cannot reach back and change what an alert was about,
--      because the alert is not reading the live row.
--    * every amendment is written here, before and after, with who did
--      it and why. A figure that changed can be explained to the person
--      whose pay it is.
--
--  So the rule is no longer "history cannot be edited". It is "history
--  can be corrected, by an admin, with a reason, and the correction is
--  itself a record".
--
--  WRITE-ONCE. There is no update policy and no delete policy, so
--  neither is possible through the API however the app is called. A
--  trail that can be edited is not a trail.
-- ════════════════════════════════════════════════════════════════════════

create table if not exists shift_amendments (
  id           bigint generated always as identity primary key,
  shift_id     uuid not null references shifts(id) on delete cascade,
  crew_id      uuid,
  shift_date   date,
  -- Why. Not optional: in a month's time the before/after says WHAT
  -- changed and only this says it was meant.
  reason       text not null check (btrim(reason) <> ''),
  edited_by    uuid,
  edited_by_name text,
  before_data  jsonb,
  after_data   jsonb,
  created_at   timestamptz not null default now()
);

create index if not exists shift_amendments_shift_idx
  on shift_amendments (shift_id, created_at desc);
-- The month-end question is "what was corrected in November", so the
-- date is indexed as well as the session.
create index if not exists shift_amendments_date_idx
  on shift_amendments (shift_date, created_at desc);

alter table shift_amendments enable row level security;

drop policy if exists shift_amendments_read on shift_amendments;
create policy shift_amendments_read on shift_amendments
  for select using (attendance_is_admin() or attendance_is_hr());

-- Only an admin writes one, and only alongside the edit it describes.
drop policy if exists shift_amendments_insert on shift_amendments;
create policy shift_amendments_insert on shift_amendments
  for insert with check (attendance_is_admin());

-- Deliberately no update and no delete policy.

grant select, insert on shift_amendments to authenticated;

notify pgrst, 'reload schema';


-- ─── What is now in place ───────────────────────────────────────────────
-- ONE statement: the SQL editor shows the result of the last one only.
select z.k as "#", z.thing, z.detail
  from (
  select 1 k, 'the table' as thing,
         case when to_regclass('public.shift_amendments') is null
              then 'MISSING — the file did not run'
              else 'shift_amendments, ' ||
                   (select count(*)::text from shift_amendments) || ' amendment(s) so far' end as detail
  union all
  select 2, 'who may read and write',
         coalesce((select string_agg(p.polname || ' (' ||
                    case p.polcmd when 'r' then 'read' when 'a' then 'insert'
                                  when 'w' then 'update' when 'd' then 'delete'
                                  else 'all' end || ')', '  ·  ' order by p.polname)
                     from pg_policy p join pg_class c on c.oid = p.polrelid
                    where c.relname = 'shift_amendments'), 'NO POLICIES — tell Claude')
  union all
  select 3, 'can a trail entry be changed afterwards?',
         case when exists (select 1 from pg_policy p join pg_class c on c.oid = p.polrelid
                            where c.relname = 'shift_amendments' and p.polcmd in ('w','d'))
              then 'YES — that is wrong, tell Claude'
              else 'no: there is no update policy and no delete policy' end
  union all
  select 4, 'next',
         'Run supabase_rls_guard.sql, then deploy the apps.'
  ) z
 order by z.k;
