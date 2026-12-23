-- ════════════════════════════════════════════════════════════════════════
--  The office can attach the certificate it was handed
-- ════════════════════════════════════════════════════════════════════════
--  Run this whole file in the Supabase SQL editor. Safe to re-run. It adds
--  ONE storage policy and nothing else -- no table, so no RLS guard is
--  needed beyond the one already on storage.objects.
--
--  WHAT WAS WRONG
--  leave-docs had three policies: a crew member may INSERT into the folder
--  named after their own crew id, may READ their own, and HR may read any
--  and delete any. There was no way for HR to PUT a file there.
--
--  That is only visible once you ask who actually holds an MC. A coach
--  applying through their own app cannot send without photographing it,
--  so their leave arrives with the document attached. But a session the
--  OFFICE marks as leave from the review screen -- the last-minute call,
--  which is most of them -- has no document, and the certificate arrives
--  later on WhatsApp, at the office, on a phone that is not the coach's.
--  Nobody could file it. The chase list on the Leave screen names those
--  rows and, until this policy exists, cannot be cleared.
--
--  THE FILE STILL GOES IN THE CREW MEMBER'S OWN FOLDER
--  leave_docs_own_read lets a coach read what is under their own crew id
--  and nothing else. So the office uploads to <crew_id>/..., exactly where
--  the coach would have put it, and the coach can still open their own
--  certificate afterwards. Uploading it anywhere else would hide it from
--  the one person entitled to see it.
--
--  WHY NO FUNCTION
--  leave_req_hr_write already covers ALL commands on leave_requests for
--  HR, so setting document_path needs nothing new. A function here would
--  be a second way to do what the table already allows, and a second way
--  is a second thing to keep in step.
-- ════════════════════════════════════════════════════════════════════════

drop policy if exists leave_docs_hr_insert on storage.objects;

create policy leave_docs_hr_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'leave-docs'
    and attendance_is_hr()
  );

comment on policy leave_docs_hr_insert on storage.objects is
  'HR may file a certificate handed in at the counter. The app writes it '
  'under the crew member''s own id so that leave_docs_own_read still lets '
  'them see it.';


-- ─── One statement, because the editor shows the last one only ──────────
select 'leave-docs' as bucket,
       p.polname as policy,
       case p.polcmd when 'r' then 'read' when 'a' then 'insert'
                     when 'w' then 'update' when 'd' then 'delete'
                     else 'all' end as allows,
       coalesce(pg_get_expr(p.polwithcheck, p.polrelid),
                pg_get_expr(p.polqual, p.polrelid)) as rule
  from pg_policy p
  join pg_class c on c.oid = p.polrelid
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'storage' and c.relname = 'objects'
   and coalesce(pg_get_expr(p.polqual, p.polrelid), '')
     || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') like '%leave-docs%'
 order by 3, 2;
