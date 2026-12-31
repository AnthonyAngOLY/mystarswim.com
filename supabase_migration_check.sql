-- ════════════════════════════════════════════════════════════════════════
--  Which migrations has this database actually had?
-- ════════════════════════════════════════════════════════════════════════
--  Read-only. It creates nothing, changes nothing, and is safe to run any
--  time, on any database, as often as you like.
--
--  There is no migrations table — the files are run by hand in the SQL
--  editor — so this does not read a record of what was run. It looks for
--  what each file leaves behind: a table, a column, a function, or a
--  particular line inside a function that only one version of it has.
--  That is better than a record, because it answers the question you
--  actually have, which is not "did I run it" but "is it in".
--
--  WHAT THE ANSWERS MEAN
--    IN           the thing that file adds is present
--    NOT IN       it is not — run the file
--    SUPERSEDED   a later file replaced everything this one did, so
--                 there is nothing left to look for. Not a problem.
--    CHECK BY EYE  there is no object to find, either because the file
--                 only moves data or because what it changes does not
--                 exist on this database. The note says what instead.
--
--  One query, one result. Run it and paste the whole thing back.
-- ════════════════════════════════════════════════════════════════════════

with
col as (
  select table_name::text as t, column_name::text as c
    from information_schema.columns where table_schema = 'public'
),
fn as (
  -- src is prosrc, which holds ONLY the body between the $$ markers. A
  -- name in the RETURNS TABLE clause is not in it — it is a parameter
  -- name, and lives in proargnames. A probe that looked for a returned
  -- column inside src read as NOT IN forever, on a file that had been
  -- run. Hence args, for the cases where the signature is what changed.
  select p.proname::text as n,
         p.prosrc as src,
         coalesce(array_to_string(p.proargnames, ','), '') as args
    from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public'
),
-- Counting rows in a table that may not exist cannot be written straight:
-- the query is parsed before the guard can stop it, so a missing table is
-- an error rather than a 0. The statement is chosen first and run second.
cnt as (
  select n.what, (xpath('/row/c/text()', query_to_xml(n.q, false, true, '')))[1]::text::bigint as v
    from (values
      ('open_geofence', case when to_regclass('public.alerts') is null then 'select 0 as c'
         else 'select count(*) as c from alerts where type = ''geofence'' and status = ''open''' end),
      ('shifts',  case when to_regclass('public.shifts')  is null then 'select 0 as c'
         else 'select count(*) as c from shifts'  end),
      ('punches', case when to_regclass('public.punches') is null then 'select 0 as c'
         else 'select count(*) as c from punches' end),
      ('alerts',  case when to_regclass('public.alerts')  is null then 'select 0 as c'
         else 'select count(*) as c from alerts'  end),
      ('pools_unplaced', case when not exists (
           select 1 from information_schema.columns
            where table_schema='public' and table_name='pools'
              and column_name='location_id') then 'select 0 as c'
         else 'select count(*) as c from pools where location_id is null' end),

      -- ── The syllabuses, which are DATA and not objects ──────────────
      -- Four files install a ladder rather than a table, so there is no
      -- function or column to find: the rows they insert ARE the thing.
      -- Guarded like the rest, because grading_programs does not exist
      -- on a database that never ran supabase_grading_programs.sql and
      -- the query is parsed before any guard could stop it.
      ('syl_mas', case when to_regclass('public.grading_programs') is null then 'select 0 as c'
         else 'select count(*) as c from grading_programs where name ilike ''%BADGES%''' end),
      -- NOT `where name = 'Swim Passport'`. That is what this said, and
      -- it reported NOT IN on a database where the ladder was plainly
      -- installed, because the office had renamed the programme.
      --
      -- supabase_swim_starters_split.sql finds the same ladder by a
      -- milestone labelled '6', and says in a comment why: "the name is
      -- the office's to change ... a file that finds it by name stops
      -- working the day somebody does." This now asks the same question.
      --
      -- '6' is unambiguous: the Swim Passport labels its stages A, B and
      -- 1 to 6, and the only other ladder here labels its stages with
      -- creature names.
      --
      -- AND ERRING TOWARDS "IN" IS DELIBERATE. A false NOT IN tells
      -- somebody to re-run supabase_swim_passport_syllabus.sql, which
      -- looks the programme up BY NAME and creates a new one when it
      -- does not find it -- a second eight-stage ladder, with new
      -- milestone ids, while every tick a swimmer has stays on the old
      -- ones. A false IN costs nothing by comparison.
      ('syl_passport', case when to_regclass('public.grading_milestones') is null then 'select 0 as c'
         else 'select count(*) as c from grading_milestones where label = ''6''' end),
      ('syl_starters', case when to_regclass('public.grading_programs') is null then 'select 0 as c'
         else 'select count(*) as c from grading_programs where name = ''Swim Starters''' end),
      -- The passport's own wording, as the 30 November book prints it.
      --
      -- THIS MARKER WAS WRONG AND READ "IN" ON A DATABASE THAT HAD NEVER
      -- RUN THE FILE. It looked for 'Back float assisted, head on
      -- shoulder', which is stage A line 4 -- a line the original seed
      -- and the aligned version spell IDENTICALLY. A phrase that does
      -- not change cannot tell the two apart, so entry 87 reported IN
      -- off the seed alone, and the thirteen corrections the file makes
      -- were never checked by anything.
      --
      -- It now looks for a phrase ONLY the aligned version produces:
      -- the second task on level 3, raised from 10 metres to 15 meters.
      -- Both the distance and the spelling change on it, so the seed
      -- cannot satisfy it by accident.
      --
      -- (Levels carry the numbers -- A, B, 1 to 6. The tasks under them
      -- are an unnumbered list, so a task is named by its words and by
      -- the level it sits on, never by a number of its own.)
      ('syl_wording', case when to_regclass('public.grading_tasks') is null then 'select 0 as c'
         else 'select count(*) as c from grading_tasks
                where name = ''Swim on front 15 meters''' end),
      -- The wording the passport NO LONGER uses. This one is right when
      -- it is ZERO, which is why it is counted rather than looked for.
      ('syl_parent_left', case when to_regclass('public.grading_tasks') is null then 'select 0 as c'
         else 'select count(*) as c from grading_tasks
                where name ilike ''%with a parent%''
                   or coalesce(description, '''') ilike ''%with a parent%''' end),
      -- pg_cron lives in its own schema and is not installed everywhere.
      ('cron_reminders', case when to_regclass('cron.job') is null then 'select 0 as c'
         else 'select count(*) as c from cron.job
                where jobname like ''star-swim-%reminders''' end)
    ) as n(what, q)
),
chk (ord, file, adds, state) as (values

  -- ── Attendance ──────────────────────────────────────────────────────
  (1, 'supabase_attendance_phase1_migration.sql', 'the attendance tables and locations',
      case when to_regclass('public.attendance_settings') is not null
           then 'IN' else 'NOT IN' end),
  (2, 'supabase_attendance_phase2_auth_migration.sql', 'Supabase Auth accounts for logins',
      case when exists (select 1 from col where t='app_users' and c='auth_user_id')
           then 'IN' else 'NOT IN' end),
  (3, 'supabase_attendance_phase3_alerts_migration.sql', 'alerts, with a snapshot of the shift',
      case when exists (select 1 from col where t='alerts' and c='shift_snapshot')
           then 'IN' else 'NOT IN' end),
  (4, 'supabase_attendance_phase3b_reason_window.sql', 'a window for editing a reason',
      case when exists (select 1 from col where t='attendance_settings' and c='reason_edit_window_min')
           then 'IN' else 'NOT IN' end),
  (5, 'supabase_attendance_phase3c_void_closes_alerts.sql', 'voiding a shift closes its alerts',
      case when exists (select 1 from fn where n='attendance_close_alerts_on_void')
           then 'IN' else 'NOT IN' end),
  (6, 'supabase_attendance_phase4_password_change.sql', 'one password change, on the phone',
      case when to_regclass('public.attendance_password_state') is not null
           then 'IN' else 'NOT IN' end),
  (7, 'supabase_attendance_phase4b_absence_supersedes.sql', 'an absence closes its no-check-in',
      case when exists (select 1 from fn where n='attendance_scan_alerts'
                          and src like '%superseded_by_absence%')
           then 'IN' else 'NOT IN' end),
  (8, 'supabase_attendance_phase4c_reason_codes.sql', 'one-tap reasons',
      case when exists (select 1 from col where t='alerts' and c='worker_reason_code')
           then 'IN' else 'NOT IN' end),
  (9, 'supabase_alerts_raise_once.sql', 'a resolved alert is not raised again',
      case when exists (select 1 from fn where n='attendance_scan_alerts'
                          and src like '%not exists%')
           then 'IN' else 'NOT IN' end),
  (10, 'supabase_geofence_no_alert.sql', 'a refused check-in raises no alert',
      case when to_regclass('public.alerts') is null then 'NOT IN'
           when (select v from cnt where what='open_geofence') > 0
           then 'NOT IN' else 'IN' end),

  -- ── Leave ───────────────────────────────────────────────────────────
  (11, 'supabase_leave_phase1_migration.sql', 'leave types, allowances and requests',
      case when to_regclass('public.leave_types') is not null
           then 'IN' else 'NOT IN' end),
  (12, 'supabase_leave_phase2_migration.sql', 'applying for and deciding leave',
      case when exists (select 1 from fn where n='apply_for_leave')
           then 'IN' else 'NOT IN' end),
  (13, 'supabase_leave_phase3_hr_role.sql', 'the old hr_admin seat',
      'SUPERSEDED'),
  (14, 'supabase_leave_phase4_hr_on_phone.sql', 'rostering from the phone',
      case when exists (select 1 from fn where n='get_rosterable_crew')
           then 'IN' else 'NOT IN' end),
  (15, 'supabase_leave_phase5_one_credential.sql', 'one login for an office seat',
      'SUPERSEDED'),
  (16, 'supabase_leave_phase6_doc_retention.sql', 'how long medical certificates are kept',
      case when exists (select 1 from col where t='attendance_settings' and c='leave_doc_retention_months')
           then 'IN' else 'NOT IN' end),
  (17, 'supabase_leave_opening_balance.sql', 'leave already taken before this system',
      case when exists (select 1 from col where t='leave_entitlements' and c='days_taken_before')
           then 'IN' else 'NOT IN' end),
  (18, 'supabase_unpaid_leave_is_leave.sql', 'unpaid leave actually marked unpaid',
      case when exists (select 1 from fn where n='decide_leave' and src like '%is_unpaid_leave%')
           then 'IN' else 'NOT IN' end),

  -- ── Crew and HR ─────────────────────────────────────────────────────
  (19, 'supabase_crew_archive_migration.sql', 'archiving a leaver',
      case when exists (select 1 from col where t='admin_employees' and c='archived_at')
           then 'IN' else 'NOT IN' end),
  (20, 'supabase_crew_onboarding_migration.sql', 'the onboarding link and applications',
      case when to_regclass('public.crew_invites') is not null
           then 'IN' else 'NOT IN' end),
  (21, 'supabase_hr_phase1_migration.sql', 'crew files and probation',
      case when to_regclass('public.crew_documents') is not null
           then 'IN' else 'NOT IN' end),
  (22, 'supabase_hr_phase2_roles.sql', 'leave approval is the owner''s alone',
      case when exists (select 1 from fn where n='attendance_is_hr'
                          and src like '%center_owner%' and src not like '%administrator%')
           then 'IN' else 'NOT IN' end),
  (23, 'supabase_hr_phase3_separate_platforms.sql', 'website and attendance logins split apart',
      case when exists (select 1 from fn where n='my_login_kind')
           then 'IN' else 'NOT IN' end),
  (24, 'supabase_crew_delete_guard.sql', 'a record with history cannot be deleted',
      case when exists (select 1 from fn where n='crew_delete_or_explain')
           then 'IN' else 'NOT IN' end),
  (25, 'supabase_login_linkage_repair.sql', 'dead sign-in pointers cleared',
      -- The two versions of this function differ only in what they
      -- return: has_signed_in before, ready_to_link and last_login_at
      -- after. That is the signature, so it is args, not src.
      case when exists (select 1 from fn where n='office_logins_for_linking'
                          and args like '%ready_to_link%')
           then 'IN' else 'NOT IN' end),
  (26, 'supabase_roles_restructure.sql', 'the four seats as they are named now',
      case when exists (select 1 from fn where n='attendance_is_admin' and src like '%center_owner%')
           then 'IN' else 'NOT IN' end),

  -- ── Money and the website ───────────────────────────────────────────
  (27, 'supabase_voucher_amendments_migration.sql', 'the voucher amendment log',
      case when to_regclass('public.voucher_amendments') is not null
           then 'IN' else 'NOT IN' end),
  (28, 'supabase_voucher_amendments_writeonce.sql', 'that log made write-once',
      case when exists (select 1 from fn where n='amend_voucher')
           then 'IN' else 'NOT IN' end),
  (29, 'supabase_payment_methods_migration.sql', 'payment methods',
      case when to_regclass('public.payment_methods') is not null
           then 'IN' else 'NOT IN' end),
  (30, 'supabase_public_website_migration.sql', 'the public pricing and schedule',
      case when to_regclass('public.public_pricing') is not null
           then 'IN' else 'NOT IN' end),
  (31, 'supabase_marked_full_migration.sql', 'a session marked full',
      case when exists (select 1 from col where t='weekly_sessions' and c='marked_full')
           then 'IN' else 'NOT IN' end),
  (32, 'supabase_week_scope_migration.sql', 'sessions scoped to a week',
      case when exists (select 1 from col where t='weekly_sessions' and c='week_start_date')
           then 'IN' else 'NOT IN' end),
  (33, 'supabase_tc_digital_acceptance_migration.sql', 'signed terms on the intake form',
      case when exists (select 1 from col where t='tc_acceptances' and c='signature_name')
           then 'IN' else 'NOT IN' end),
  (34, 'supabase_rls_phase0_lock_app_users.sql', 'password hashes out of the browser''s reach',
      case when exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                         where n.nspname='public' and c.relname='app_users' and c.relrowsecurity)
           then 'IN' else 'NOT IN' end),

  -- ── Locking the older half of the system down ───────────────────────
  (35, 'supabase_rls_stage_a.sql', 'the scheduler''s tables closed to the public key',
      case when exists (select 1 from fn where n='is_website_login')
           then 'IN' else 'NOT IN' end),
  (36, 'supabase_rls_stage_b.sql', 'the intake form''s tables closed too',
      case when exists (select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                         where n.nspname='public' and c.relname='students' and c.relrowsecurity)
           then 'IN' else 'NOT IN' end),
  (37, 'supabase_roles_viewer_cs.sql', 'Timetable (view only) and Customer Service',
      case when exists (select 1 from fn where n='can_edit_sessions')
           then 'IN' else 'NOT IN' end),

  -- ── Seats and people ────────────────────────────────────────────────
  (38, 'supabase_scheduler_seat_changes.sql', 'Zoe schedules, Tony does not',
      case when exists (select 1 from app_users
                         where lower(username)='zoelim' and role='scheduler')
           then 'IN' else 'NOT IN' end),

  -- ── The parent app''s groundwork ────────────────────────────────────
  (39, 'supabase_parent_accounts_migration.sql', 'one account per family, by phone',
      case when to_regclass('public.parent_accounts') is not null
           then 'IN' else 'NOT IN' end),
  (40, 'supabase_parent_phone_international.sql', 'numbers with a country code, and the 60… fix',
      case when exists (select 1 from fn where n='ss_phones' and src like '%left(d, 2)%')
           then 'IN' else 'NOT IN' end),
  (41, 'supabase_parent_account_repair.sql', 'children whose account pointed at nothing',
      case when exists (select 1 from fn where n='ss_phone_looks_fake')
           then 'IN' else 'NOT IN' end),
  (42, 'supabase_instructor_pool_links.sql', 'the timetable joined to the attendance app',
      case when exists (select 1 from col where t='scheduler_instructors' and c='crew_id')
             and exists (select 1 from col where t='pools' and c='location_id')
           then 'IN' else 'NOT IN' end),
  (43, 'supabase_pool_location_links.sql', 'every pool placed at a location (SBIS Collab included)',
      case when not exists (select 1 from col where t='pools' and c='location_id')
             then 'NOT IN'
           when (select v from cnt where what='pools_unplaced') > 0
             then 'NOT IN'
           else 'IN' end),
  (44, 'supabase_invoice_account_link.sql', 'invoices joined to the family that owes them',
      case when exists (select 1 from col where t='invoices' and c='account_id')
           then 'IN' else 'NOT IN' end),

  -- ── The parent app itself ───────────────────────────────────────────
  (45, 'supabase_parent_messages.sql', 'messages, broadcasts, class reminders',
      case when to_regclass('public.parent_messages') is not null
             and exists (select 1 from fn where n='parent_render'
                                            and src like '%order by t.idx%')
           then 'IN' else 'NOT IN' end),
  (46, 'supabase_parent_app_reads.sql', 'what a parent may read: family, schedule, bills',
      case when exists (select 1 from fn where n='my_schedule')
           then 'IN' else 'NOT IN' end),
  (47, 'supabase_parent_account_claim.sql', 'a phone that signs in is matched to its account',
      case when exists (select 1 from fn where n='claim_parent_account')
           then 'IN' else 'NOT IN' end),
  (48, 'supabase_progress_notes.sql', 'coaches'' notes on a swimmer',
      case when to_regclass('public.student_progress_notes') is not null
           then 'IN' else 'NOT IN' end),

  -- ── Rostering and credits ───────────────────────────────────────────
  (49, 'supabase_roster_draft_live.sql', 'a roster week can be drafted before it goes live',
      case when to_regclass('public.roster_weeks') is not null
           then 'IN' else 'NOT IN' end),
  (50, 'supabase_class_credit_policy.sql', 'replacement policy, emergencies, negative credits',
      -- The table AND credit_move(), which is where the no-credit path
      -- lives: it writes the ledger row as 'attendance_unpaid' when a
      -- swimmer is marked with nothing left to spend. Entry 51 used to
      -- look for that string inside mark_attendance, which is the wrong
      -- function in the wrong file -- see the note there.
      case when to_regclass('public.class_policy_settings') is not null
             and exists (select 1 from fn where n='credit_move'
                                            and src like '%attendance_unpaid%')
           then 'IN' else 'NOT IN' end),
  (51, 'supabase_coach_roster.sql', 'the coach''s class list — run AFTER the file above',
      -- Three markers, because this file has been re-run twice and an old
      -- copy still leaves the functions behind. All three or it is not the
      -- version that is in the repo: the weekday fix, the draft gate, and
      -- the no-credit confirm.
      -- THE THIRD CONDITION USED TO BE `mark_attendance src like
      -- '%attendance_unpaid%'`, and it reported NOT IN on a database
      -- where this file was fully installed. That string is not in this
      -- file at all: the no-credit path moved into credit_move(), which
      -- supabase_class_credit_policy.sql owns and entry 50 now checks.
      --
      -- A marker has to test the file it is standing next to. This one
      -- was testing a neighbour's work, so it went false the day that
      -- neighbour refactored -- and what it then told somebody to do was
      -- re-create mark_attendance, a function every phone in the centre
      -- calls by name.
      case when exists (select 1 from fn where n='get_my_session_roster'
                                           and src like '%weekday - 1%'
                                           and src like '%roster_week_is_live%')
           then 'IN' else 'NOT IN' end),
  (52, 'supabase_refund_documents.sql', 'credit notes, refund references, proof of transfer',
      case when to_regclass('public.credit_notes') is not null
           then 'IN' else 'NOT IN' end),
  (53, 'supabase_roster_buddies_ahead.sql', 'who else is on, for tomorrow and after',
      -- Two markers: the new span function, and the draft gate on the
      -- old single-date one. The first without the second means an older
      -- copy of this file, which answered about unpublished weeks.
      case when exists (select 1 from fn where n='get_my_roster_buddies')
             and exists (select 1 from fn where n='get_my_shift_buddies'
                                            and src like '%roster_week_is_live%')
           then 'IN' else 'NOT IN' end),

  -- ── The parent sign-in ──────────────────────────────────────────────
  (54, 'supabase_parent_signin_guard.sql', 'who may ask for a code, how often, and what it cost',
      case when to_regclass('public.parent_otp_sends') is not null
             and exists (select 1 from fn where n='parent_signin_check')
           then 'IN' else 'NOT IN' end),
  (55, 'supabase_parent_password.sql', 'a password, so signing in stops costing a message',
      -- Run AFTER the file above: it builds on parent_otp_sends and on
      -- the settings columns that file adds.
      case when exists (select 1 from fn where n='parent_login_check')
             and exists (select 1 from fn where n='parent_login_record')
           then 'IN' else 'NOT IN' end),

  -- ── Talking to parents ──────────────────────────────────────────────
  (56, 'supabase_parent_messages_v2.sql', 'class reminders, absences, payments, replacements',
      case when exists (select 1 from fn where n='send_class_reminders')
             and exists (select 1 from fn where n='send_replacement_reminders')
           then 'IN' else 'NOT IN' end),
  (57, 'supabase_parent_messages_schedule.sql', 'the reminders run on their own, hourly',
      -- pg_cron, which lives in its own schema and is not installed
      -- everywhere. NOT IN here means the functions above exist and
      -- nothing is calling them, which looks exactly like a messaging
      -- system that has quietly stopped.
      case when coalesce((select v from cnt where what='cron_reminders'), 0) > 0
           then 'IN' else 'NOT IN' end),
  (58, 'supabase_attendance_correction.sql', 'a parent can say an absence is wrong',
      case when exists (select 1 from fn where n='parent_mark_corrected')
             and exists (select 1 from col where t='parent_messages' and c='flagged_at')
           then 'IN' else 'NOT IN' end),
  (59, 'supabase_parent_access_archived.sql', 'an archived family is signed out, not left holding the door',
      case when exists (select 1 from fn where n='parent_account_is_live')
           then 'IN' else 'NOT IN' end),
  (60, 'supabase_account_numbers.sql', 'an account number a parent can say over the phone',
      case when exists (select 1 from col where t='parent_accounts' and c='account_no')
             and exists (select 1 from fn where n='find_account')
           then 'IN' else 'NOT IN' end),

  -- ── Invoicing, money and the books ──────────────────────────────────
  (61, 'supabase_customer_ic_tin.sql', 'the IC and TIN an e-invoice is matched on',
      case when exists (select 1 from col where t='invoices' and c='account_tin')
             and exists (select 1 from col where t='students' and c='guardian_tin')
           then 'IN' else 'NOT IN' end),
  (62, 'supabase_money_audit_trail.sql', 'payments, invoices and lines under the audit trail',
      case when exists (select 1 from pg_trigger where tgname = 'payments_audit')
             and exists (select 1 from pg_trigger where tgname = 'invoices_audit')
           then 'IN' else 'NOT IN' end),
  (63, 'supabase_view_security_invoker.sql', 'a summary view shows YOUR hours, not everybody''s',
      -- What this file changes is WHOSE privileges the views read with,
      -- which is a reloption -- invisible in the rows they return, and
      -- the reason the bug it fixes is invisible too.
      --
      -- Three answers, not two. The views come from entry 1, so on a
      -- database that has not run that there is nothing here for this
      -- file to have done, and NOT IN would be a lie: it would read as
      -- work outstanding when the work does not apply.
      case when to_regclass('public.v_attendance_monthly') is null
           then 'CHECK BY EYE'
           when exists (
             select 1 from pg_class c join pg_namespace s on s.oid = c.relnamespace
              where s.nspname = 'public' and c.relkind = 'v'
                and c.relname = 'v_attendance_monthly'
                and array_to_string(c.reloptions, ',') like '%security_invoker=true%')
           then 'IN' else 'NOT IN' end),
  (64, 'supabase_fix_refunded_labels.sql', 'an invoice that was refunded says so',
      -- Data only: it rewrites a status on invoices that already exist.
      -- There is nothing left behind to find, and re-running it is
      -- harmless, so it is not worth guessing at.
      'CHECK BY EYE'),

  -- ── Programmes that are not lessons ─────────────────────────────────
  (65, 'supabase_terms_module.sql', 'Terms & Conditions, per branch and per programme',
      case when to_regclass('public.terms_defaults') is not null
             and exists (select 1 from fn where n='terms_for')
           then 'IN' else 'NOT IN' end),
  (66, 'supabase_programme_terms.sql', 'stated terms with fixed dates — retired',
      -- SUPERSEDED, and this entry did real damage before it said so.
      --
      -- supabase_training_months.sql (entry 68) DROPS programme_terms
      -- and current_term() on purpose: a swimmer's term is however many
      -- months they have bought, counted from when they started, so two
      -- families who joined in different months are not forced onto one
      -- centre-wide cycle.
      --
      -- So the table being absent is the finished state, and a marker
      -- looking for it reported NOT IN -- on a database that was exactly
      -- right. What that told somebody to do was run a retired file,
      -- which re-creates a table nothing reads.
      --
      -- AND IT WOULD NOT HAVE STOPPED. This entry sits above entry 68 in
      -- the order, so running the list top to bottom re-creates the
      -- table at 66 and drops it again at 68 -- and the next run says
      -- NOT IN once more. A marker that cannot ever be satisfied is
      -- worse than one that is merely wrong: it never stops asking.
      'SUPERSEDED'),
  (67, 'supabase_training_programmes.sql', 'training programmes, which are not lessons',
      case when exists (select 1 from col where t='scheduler_lesson_types' and c='programme_type')
           then 'IN' else 'NOT IN' end),
  (68, 'supabase_training_months.sql', 'for a training programme, a credit is a month',
      case when exists (select 1 from fn where n='add_training_months')
             and exists (select 1 from fn where n='training_standing')
           then 'IN' else 'NOT IN' end),
  (69, 'supabase_training_months_opening.sql', 'months already trained before this system',
      -- Data only, and a legitimate zero: a centre with no training
      -- swimmers has nothing to post. Counting rows would report NOT IN
      -- forever on a database where it had in fact been run.
      'CHECK BY EYE'),

  -- ── Health, and the phones in the wild ──────────────────────────────
  (70, 'supabase_health_declarations.sql', 'what the parent actually told us about the child',
      case when to_regclass('public.student_health_declarations') is not null
             and exists (select 1 from fn where n='health_for_student')
           then 'IN' else 'NOT IN' end),
  (71, 'supabase_client_gate.sql', 'a phone too old to be trusted with marking is told so',
      case when to_regclass('public.app_clients') is not null
             and exists (select 1 from fn where n='require_client_build')
           then 'IN' else 'NOT IN' end),

  -- ── The syllabus ────────────────────────────────────────────────────
  -- Run in this order. Several of these re-create the same functions,
  -- so a file out of order does not fail -- it silently reinstates an
  -- older answer, which is the whole reason this list is ordered.
  (72, 'supabase_grading_programs.sql', 'programmes, milestones, tasks, and what a child has done',
      case when to_regclass('public.grading_programs') is not null
             and to_regclass('public.student_task_marks') is not null
           then 'IN' else 'NOT IN' end),
  (73, 'supabase_grading_coach.sql', 'ticking a task, from the poolside',
      case when exists (select 1 from fn where n='mark_grading_task')
           then 'IN' else 'NOT IN' end),
  (74, 'supabase_grading_colours.sql', 'a colour per programme, and per level',
      case when exists (select 1 from col where t='grading_milestones' and c='colour')
           then 'IN' else 'NOT IN' end),
  (75, 'supabase_grading_stage_labels.sql', 'what the badge actually says: a label per level',
      case when exists (select 1 from col where t='grading_milestones' and c='label')
           then 'IN' else 'NOT IN' end),
  (76, 'supabase_grading_friendly_names.sql', 'the name a child reads, and the name the syllabus uses',
      case when exists (select 1 from col where t='grading_milestones' and c='formal_name')
           then 'IN' else 'NOT IN' end),
  (77, 'supabase_grading_bands.sql', 'one passport again, in three bands',
      case when exists (select 1 from col where t='grading_milestones' and c='band')
           then 'IN' else 'NOT IN' end),
  (78, 'supabase_grading_syllabus.sql', 'which syllabus a programme follows',
      case when exists (select 1 from col where t='grading_programs' and c='syllabus_name')
           then 'IN' else 'NOT IN' end),
  (79, 'supabase_grading_certificates.sql', 'who has a certificate waiting',
      case when exists (select 1 from fn where n='certificates_pending')
           then 'IN' else 'NOT IN' end),
  (80, 'supabase_grading_awards.sql', 'Self Rescue, Novice Swimmer, Competent Swimmer',
      case when exists (select 1 from col where t='grading_milestones' and c='award_name')
             and exists (select 1 from col where t='student_milestones' and c='award_claimed_at')
           then 'IN' else 'NOT IN' end),
  (81, 'supabase_grading_marked_by.sql', 'a tick says who made it',
      case when exists (select 1 from fn where n='acting_person_name')
           then 'IN' else 'NOT IN' end),
  (82, 'supabase_grading_roster_date.sql', 'the coaches'' class list had no badges',
      -- Both this and the file below fixed my_roster_grading, and
      -- supabase_syllabus_on_package.sql then re-wrote it to ask
      -- get_my_session_roster() instead -- so the date rule and the
      -- identity rule now live over there, and entry 51 is what checks
      -- them. Entry 90 checks that the delegation itself is in.
      'SUPERSEDED'),
  (83, 'supabase_grading_roster_identity.sql', 'still no badges: the wrong question about who',
      'SUPERSEDED'),

  -- ── The ladders themselves, which are DATA ──────────────────────────
  -- These install rows, not objects. The counts come from the cnt block
  -- at the top, guarded, because grading_programs does not exist on a
  -- database that has not run entry 72.
  (84, 'supabase_grading_mas_badges.sql', 'MAS BADGES — the seven-level Learn to Swim ladder',
      case when coalesce((select v from cnt where what='syl_mas'), 0) > 0
           then 'IN' else 'NOT IN' end),
  (85, 'supabase_swim_passport_syllabus.sql', 'Swim Passport — Star Swim''s own eight stages',
      case when coalesce((select v from cnt where what='syl_passport'), 0) > 0
           then 'IN' else 'NOT IN' end),
  (86, 'supabase_swim_passport_split.sql', 'the first split: Swim Starters out of the Passport',
      -- It made Swim Starters, and supabase_swim_starters_split.sql
      -- below made it again, differently -- closing the gap so Learn to
      -- Swim runs 1 to 6. Both leave a programme of the same name, so
      -- there is nothing here that tells the two apart. Entry 88 is the
      -- one to read.
      'SUPERSEDED'),
  (87, 'supabase_swim_passport_wording.sql', 'the platform says what the printed passport says',
      case when coalesce((select v from cnt where what='syl_wording'), 0) > 0
           then 'IN' else 'NOT IN' end),
  (88, 'supabase_swim_starters_split.sql', 'Swim Starters is its own syllabus; A and B leave the Passport',
      case when coalesce((select v from cnt where what='syl_starters'), 0) > 0
           then 'IN' else 'NOT IN' end),
  (89, 'supabase_syllabus_no_parent_wording.sql', 'wording the passport no longer uses',
      -- RIGHT WHEN IT IS ZERO. This file REMOVES a form of words, so
      -- there is nothing to find -- only something that should no longer
      -- be there. The second half of the test is that a ladder exists at
      -- all, or an empty database would read as done.
      case when coalesce((select v from cnt where what='syl_starters'), 0) = 0 then 'NOT IN'
           when coalesce((select v from cnt where what='syl_parent_left'), 0) = 0
           then 'IN' else 'NOT IN' end),

  -- ── What the syllabus grew into ─────────────────────────────────────
  (90, 'supabase_syllabus_on_package.sql', 'the syllabus moves from the lesson type to the package',
      -- Two markers. The column is what the office edits; the delegation
      -- is what stops my_roster_grading answering a different question
      -- from the class list it sits beside.
      case when exists (select 1 from col where t='packages' and c='grading_program_id')
             and exists (select 1 from fn where n='student_syllabus_id')
             and exists (select 1 from fn where n='my_roster_grading'
                                            and src like '%get_my_session_roster%')
           then 'IN' else 'NOT IN' end),
  (91, 'supabase_syllabus_package_none.sql', 'a package can say "no syllabus" and mean it',
      case when exists (select 1 from col where t='packages' and c='no_syllabus')
           then 'IN' else 'NOT IN' end),
  (92, 'supabase_syllabus_switch.sql', 'a swimmer who changes syllabus keeps the one they were on',
      case when exists (select 1 from fn where n='delete_grading_program')
             and exists (select 1 from fn where n='grading_program_swimmers')
           then 'IN' else 'NOT IN' end),
  (93, 'supabase_syllabus_task_videos.sql', 'a video against a task: what "good" looks like',
      case when exists (select 1 from col where t='grading_tasks' and c='video_url')
           then 'IN' else 'NOT IN' end),
  (94, 'supabase_syllabus_multi_track.sql', 'a swimmer can be on more than one syllabus at once',
      case when exists (select 1 from fn where n='student_syllabus_ids')
           then 'IN' else 'NOT IN' end),

  -- ── Certificates ────────────────────────────────────────────────────
  (95, 'supabase_certificates_to_issue.sql', 'every certificate that is owed, awards included',
      case when exists (select 1 from fn where n='certificates_to_issue')
           then 'IN' else 'NOT IN' end),
  (96, 'supabase_certificate_register.sql', 'issued, serialised, and then locked',
      case when to_regclass('public.certificates_issued') is not null
             and to_regclass('public.certificate_serials') is not null
             and exists (select 1 from fn where n='issue_certificate')
           then 'IN' else 'NOT IN' end),

  -- ── The crew, and getting back into the app ─────────────────────────
  (97, 'supabase_employment_types.sql', 'employment type becomes a list the office owns',
      case when to_regclass('public.employment_types') is not null
             and exists (select 1 from fn where n='employment_types_protect')
           then 'IN' else 'NOT IN' end),
  (98, 'supabase_staff_password_reset.sql', 'a coach resets their own password by SMS',
      case when to_regclass('public.staff_otp_sends') is not null
             and exists (select 1 from fn where n='staff_reset_check')
           then 'IN' else 'NOT IN' end),
  -- Both gates, not one. The file re-creates the pair so they cannot
  -- disagree, and running half of it is the failure worth catching.
  -- Marked on the phone number, which is in neither earlier version of
  -- either function -- not on the word "archived", which both of them
  -- have had all along.
  -- AND THE COLUMN BOTH BODIES READ. This entry reported IN for weeks
  -- while parent_otp_sends.cleared_at did not exist, so every sign-in
  -- raised at runtime and the app said "we could not check that just
  -- now". The functions really were installed and really did carry the
  -- right words; what they stood on was not there.
  --
  -- plpgsql resolves names when the body RUNS. A marker that reads the
  -- catalogue cannot see that, so where a body depends on a schema
  -- change made by a DIFFERENT file, the marker has to name it. The
  -- column comes from supabase_signin_cleared_at.sql (entry 120), which
  -- exists because the only other file that added it also re-creates
  -- both gates from their older bodies.
  (99, 'supabase_parent_archived_message.sql', 'an archived family is told so, and who to call',
      case when exists (select 1 from fn where n='parent_signin_check' and src like '%012 253 9655%')
             and exists (select 1 from fn where n='parent_login_check'  and src like '%012 253 9655%')
             and exists (select 1 from col where t='parent_otp_sends' and c='cleared_at')
           then 'IN' else 'NOT IN' end),
  -- CATALOG ONLY, like every other marker here, and that is not a style
  -- choice. A missing function or table is a PARSE error in Postgres,
  -- not a runtime one -- so a marker that read
  -- "terms_defaults.body <> ss_legal_name(body)" would make this whole
  -- file fail with "function ss_legal_name(text) does not exist" on the
  -- one database that most needs the answer: the one where the file has
  -- not been run. The check that no spelling has crept back lives in the
  -- file's own confirm block, where the function is certain to exist.
  (100, 'supabase_terms_legal_name.sql', 'the Terms name the company exactly, as SSM holds it',
      case when to_regprocedure('public.ss_legal_name(text)') is not null
           then 'IN' else 'NOT IN' end),
  -- Marked on the TRIGGER, not on the dropped constraint. A constraint
  -- that is absent is also absent on a database where this file has
  -- never run, so "it is gone" cannot tell the two apart -- it would
  -- read IN on an untouched project and the file would never be run.
  (101, 'supabase_attendance_review_accountability.sql',
        'a review needs no note, and records who made it',
      case when exists (select 1 from pg_trigger where tgname = 'alerts_stamp_resolver')
             and to_regprocedure('public.attendance_actor_name()') is not null
           then 'IN' else 'NOT IN' end),
  (102, 'supabase_module_visibility.sql', 'the office chooses which scheduler modules it uses',
      case when to_regclass('public.module_settings') is not null
             and to_regprocedure('public.can_set_modules()') is not null
           then 'IN' else 'NOT IN' end),
  -- Marked on the COLUMN, not on the values. grace_min being 10 is a
  -- setting an office may legitimately change back; checkout_window_min
  -- existing at all is what this file did, and nothing else adds it.
  (103, 'supabase_attendance_windows.sql',
        'an hour to tap out, a day to explain, and the two windows split apart',
      case when exists (select 1 from information_schema.columns
                         where table_schema = 'public'
                           and table_name   = 'attendance_settings'
                           and column_name  = 'checkout_window_min')
             and exists (select 1 from fn
                          where n = 'set_my_alert_reason' and src like '%reason_changed%')
           then 'IN' else 'NOT IN' end),
  -- Marked on the CONSTRAINT. The two settings this file writes are
  -- values an office may legitimately change; the constraint is the
  -- thing the file installs and nothing else adds.
  (104, 'supabase_attendance_window_values.sql',
        'the no-check-in alert cannot fire before the coach is even late',
      case when exists (select 1 from pg_constraint
                         where conname = 'attendance_settings_alert_after_grace')
           then 'IN' else 'NOT IN' end),
  (105, 'supabase_public_holidays.sql',
        'a public holiday can be told from an ordinary rest day',
      case when to_regclass('public.public_holidays') is not null
             and to_regprocedure('public.can_set_holidays()') is not null
           then 'IN' else 'NOT IN' end),
  -- EITHER ARITY COUNTS. supabase_last_minute_leave.sql appends a fourth
  -- argument and drops the three-argument version, which is the right way
  -- to add one -- so looking only for the old shape would report this
  -- file as missing the moment the newer one is run.
  (106, 'supabase_attendance_corrections.sql',
        'an absence can be marked as leave, and a mis-rostered session corrected',
      case when (to_regprocedure('public.mark_sessions_as_leave(uuid[],uuid,text)')
                   is not null
                 or to_regprocedure(
                      'public.mark_sessions_as_leave(uuid[],uuid,text,text)')
                   is not null)
             -- EITHER ARITY. supabase_roster_location_correction.sql appends
             -- a seventh argument and drops the six-argument version, which
             -- is the right way to add one -- so looking only for the old
             -- shape reports this file missing once the newer one is run.
             and (to_regprocedure(
                   'public.correct_shift_times(uuid,time,time,text,time,time)')
                   is not null
                  or to_regprocedure(
                   'public.correct_shift_times(uuid,time,time,text,time,time,uuid)')
                   is not null)
           then 'IN' else 'NOT IN' end),
  (107, 'supabase_holiday_in_lieu.sql',
        'a day worked on a public holiday comes back as leave, and says why',
      case when to_regclass('public.leave_adjustments') is not null
             and to_regprocedure('public.holidays_worked(date,date)') is not null
           then 'IN' else 'NOT IN' end),
  -- Data only, and it checks the arithmetic before it acts: run it when
  -- the sums already hold and it stands down.
  (115, 'supabase_undo_double_correction.sql',
        'One credit back off: the 30 Nov fault was corrected twice',
      'CHECK BY EYE'),
  -- A storage policy, not a function: HR may put a file in leave-docs.
  -- Until it is in, the Attach button on the Leave screen refuses with a
  -- row-security error and the chase list can never be cleared.
  (131, 'supabase_product_variants_backfill.sql',
         'groups the nine fins cards into two products with their sizes '
      || 'behind them. Data only, and it keys on SKU, so a second run '
      || 'finds nothing left to move. Nothing sold is touched: an invoice '
      || 'line is plain text written at the sale.',
      -- Derived, not a tick: a fins SKU still standing on a product of its
      -- own is a card that has not been grouped yet.
      case when to_regclass('public.product_variants') is null then 'NOT IN'
           when exists (select 1 from products
                         where sku in ('SF2729-PURP','SF2729-TFGB','SF3032-YLOW',
                                       'SF3032-DBHP','SF3335-LBDB','SF3638',
                                       'ESF3637-TCP','ESF3839-NGRN','ESF4041-BBSB'))
           then 'NOT IN' else 'IN' end),
  (130, 'supabase_product_variants.sql',
         'a product can have sizes and colours behind it: one Active Swim '
      || 'Fins card instead of six. A product with no variants is '
      || 'unchanged. CREATES A TABLE — run supabase_rls_guard.sql after it.',
      case when to_regclass('public.product_variants') is not null
           then 'IN' else 'NOT IN' end),
  (129, 'supabase_product_type_and_category.sql',
         'the shop can say whose stock a product is -- Star Swim''s own, or '
      || 'somebody else''s sold on their behalf for a margin -- and sort the '
      || 'catalogue by category as the range grows. Run it BEFORE the build '
      || 'that goes with it: without the columns, saving a product fails.',
      case when exists (select 1 from information_schema.columns
                         where table_schema = 'public' and table_name = 'products'
                           and column_name = 'supply_type')
           then 'IN' else 'NOT IN' end),
  (128, 'supabase_venue_retirement.sql',
         'hiding a pool asks what happens to the weeks that already '
      || 'happened, archiving a branch switches off everything tagged '
      || 'with it, and the public website stops advertising classes at a '
      || 'venue that has closed. Run it BEFORE the scheduler build that '
      || 'goes with it: without the column the Hide dialog cannot save.',
      -- Marked on the column, because that is the half the app calls.
      -- The view half is checked by the file's own confirm block.
      case when exists (select 1 from information_schema.columns
                         where table_schema = 'public' and table_name = 'pools'
                           and column_name = 'hide_history')
           then 'IN' else 'NOT IN' end),
  (127, 'supabase_shift_amendments.sql',
         'an admin can correct a session after it has happened — the wrong '
      || 'category, the wrong times — and every correction is written down '
      || 'with a reason. Alerts keep their own snapshot, so nothing already '
      || 'decided is rewritten.',
      case when to_regclass('public.shift_amendments') is not null
           then 'IN' else 'NOT IN' end),
  (126, 'supabase_shift_category_full_time.sql',
         'renames the Regular session category to Full-time, and folds back any '
      || 'stray Regular that a phase 1 re-run recreated. The timesheets are '
      || 'organised by these names, so they are a heading somebody reads.',
      -- The file's job is that no ACTIVE category is called Regular any
      -- more. Marking on 'Full-time exists' would read NOT IN forever on
      -- a database that never had a Regular to rename, and tell somebody
      -- to run a file that has nothing to do.
      case when exists (select 1 from shift_categories
                         where name = 'Regular' and is_active)
           then 'NOT IN' else 'IN' end),
  (125, 'supabase_leave_doc_office_upload.sql',
        'the office can file a certificate it was handed at the counter',
      case when exists (select 1 from pg_policy p
                         join pg_class c on c.oid = p.polrelid
                         join pg_namespace n on n.oid = c.relnamespace
                        where n.nspname = 'storage' and c.relname = 'objects'
                          and p.polname = 'leave_docs_hr_insert')
           then 'IN' else 'NOT IN' end),
  -- Reads only: one swimmer's credits and marks on a single timeline.
  -- RUN THIS ONE FIRST IF IT IS NOT IN. Nobody can sign in while it is
  -- missing -- not with a code, not with a password.
  (124, 'supabase_parent_account_number.sql',
        'a family can read their own account number off their own app',
      case when exists (select 1 from fn
                         where n = 'my_family' and src like '%account_no%')
           then 'IN' else 'NOT IN' end),
  (123, 'supabase_find_account_country_code.sql',
        'a + means that country, so a foreign number stops colliding with a Malaysian one',
      case when to_regprocedure('public.phone_e164(text)') is not null
            and to_regprocedure('public.account_no_key(text)') is not null
           then 'IN' else 'NOT IN' end),
  (122, 'supabase_roster_location_correction.sql',
        'a session rostered to the wrong pool can be moved, and its taps re-measured',
      case when to_regprocedure(
                'public.correct_shift_times(uuid,time,time,text,time,time,uuid)') is not null
           then 'IN' else 'NOT IN' end),
  (121, 'supabase_parent_hide_void.sql',
        'a cancelled invoice stops reading to the family as a bill they still owe',
      case when exists (select 1 from fn
                         where n = 'my_invoices' and src like '%<> ''void''%')
             and exists (select 1 from fn
                          where n = 'my_receipts' and src like '%<> ''void''%')
           then 'IN' else 'NOT IN' end),
  (120, 'supabase_signin_cleared_at.sql',
        'the column both sign-in gates read, which nothing had created',
      case when exists (select 1 from col where t='parent_otp_sends' and c='cleared_at')
           then 'IN' else 'NOT IN' end),
  (119, 'supabase_last_minute_leave.sql',
        'leave that counts against an entitlement, and unpaid leave that says how much',
      case when to_regprocedure(
                'public.mark_sessions_as_leave(uuid[],uuid,text,text)') is not null
           then 'IN' else 'NOT IN' end),
  (118, 'supabase_instructor_rates.sql',
        'what each instructor is paid: a monthly salary and a session rate',
      case when exists (select 1 from col where t='admin_employees' and c='session_rate')
           then 'IN' else 'NOT IN' end),
  (117, 'supabase_rest_day_module.sql',
        'rest days you can move for one week, and why somebody worked one',
      case when to_regclass('public.crew_rest_overrides') is not null
           then 'IN' else 'NOT IN' end),
  (116, 'supabase_rest_days_and_lumpsum.sql',
        'rest days per person, and a session paid as a lump sum',
      case when exists (select 1 from col where t='admin_employees' and c='rest_days')
           then 'IN' else 'NOT IN' end),
  (114, 'supabase_credit_timeline.sql',
        'What happened to one swimmer, in the order it happened',
      'CHECK BY EYE'),
  (113, 'supabase_location_short_codes.sql',
        'locations.short_code: what the masterfile grid prints',
      case when exists (select 1 from col where t='locations' and c='short_code')
           then 'IN' else 'NOT IN' end),
  -- Reads only: the same arithmetic as the audit, asked of everybody.
  (112, 'supabase_credit_drop_sweep.sql',
        'Every swimmer whose credits and classes do not add up',
      'CHECK BY EYE'),
  -- Data only, and bounded to one swimmer. It checks whether it has
  -- already been run and refuses to hand out a second credit.
  (111, 'supabase_fix_kuan_shao_cong_credit.sql',
        'One credit returned: the 30 Nov 2026 double deduction',
      'CHECK BY EYE'),
  -- Reads only: a diagnostic you run when a balance is questioned. It
  -- creates nothing, so there is nothing for this check to find.
  (110, 'supabase_swimmer_credit_audit.sql',
        'One swimmer: payments, credits, classes, and the arithmetic',
      'CHECK BY EYE'),
  -- Data only, and bounded to one month: it settles alerts that already
  -- exist and leaves nothing behind to find. Re-running it is harmless
  -- because it touches only OPEN ones, and by the time anybody re-runs
  -- it there are none left in range.
  (109, 'supabase_clear_november_alerts.sql',
        'November 2026 settled in one go, at no deduction',
      'CHECK BY EYE'),
  (108, 'supabase_alert_leave_kind.sql',
        'an alert settled as leave names which leave, on its pill',
      case when exists (select 1 from information_schema.columns
                         where table_schema = 'public' and table_name = 'alerts'
                           and column_name = 'leave_type_id')
           then 'IN' else 'NOT IN' end)
)
-- ════════════════════════════════════════════════════════════════════════
--  ONE RESULT, ON PURPOSE
-- ════════════════════════════════════════════════════════════════════════
--  This was three separate queries, and the Supabase SQL editor shows
--  only the last one — so the file list, which is the point of the whole
--  exercise, was never on screen. Twice the lock table came back instead
--  and read as the answer.
--
--  So it is one query now. Three parts, stacked, with the part column
--  saying which is which:
--
--    migration        the files, worst news first
--    trial data       what the go-live purge would clear
--    table security   row security, open ones first
--
--  Paste the whole thing back. It is long and that is fine.
-- ════════════════════════════════════════════════════════════════════════
select part, action, state, name, detail
  from (

    -- ── The files ───────────────────────────────────────────────────────
    select 1 as grp,
           case state when 'NOT IN' then 0 when 'CHECK BY EYE' then 1
                      when 'IN' then 2 else 3 end as sub,
           ord as ord,
           'migration'::text                                        as part,
           (case state when 'NOT IN' then '>>> RUN THIS' else '' end)::text as action,
           state::text                                              as state,
           file::text                                               as name,
           adds::text                                               as detail
      from chk

    union all

    -- ── What the purge would clear ──────────────────────────────────────
    -- Three zeros below mean either the purge has run or there was never
    -- anything to clear.
    --
    -- WHICH FILES ARE NOT IN THE LIST ABOVE, AND WHY
    -- Everything in the repository that installs something is in it. The
    -- rest are tools, and a tool has no "did I run it" to answer: you run
    -- it when you want the answer and the answer is the output. Listing
    -- them would put a permanent NOT IN beside files that are working
    -- exactly as intended.
    --
    --   this file, and the guard it is usually run with:
    --     supabase_migration_check.sql
    --     supabase_rls_guard.sql          run after ANY file that makes a
    --                                     table; its last query is the check
    --
    --   reports -- they read and print, and change nothing:
    --     supabase_accounts_audit.sql            the books, and what is wrong
    --     supabase_revenue_by_month.sql          billed / collected / owed
    --     supabase_revenue_reconcile.sql         where the Revenue figure comes from
    --     supabase_outstanding_truth.sql         does nobody owe us, or does the field only say so
    --     supabase_invoice_party_details.sql     what an invoice knows about who it bills
    --     supabase_invoice_receipt_pairing.sql   one receipt per invoice?
    --     supabase_attendance_gaps.sql           classes only one person can mark
    --     supabase_attendance_readiness.sql      can the coaches use the app this week
    --     supabase_parent_launch_readiness.sql   how many parents can actually get in
    --     supabase_parent_phone_worklist.sql     the list shrinking is the point
    --     supabase_syllabus_icons_check.sql      which roundels will load
    --     supabase_login_check.sql               why a Scheduler login is refused
    --     supabase_signin_diagnose.sql           why "we could not check that just now"
    --     supabase_wrong_pool_rehearsal.sql      drives one wrong-pool case here and
    --                                            deletes everything it built
    --
    --   one-off operations, run deliberately and not part of the schema:
    --     supabase_go_live_purge.sql             clears the trial attendance
    --     supabase_attendance_clear_test_data.sql  its predecessor
    --     supabase_signin_reset_attempts.sql     clears one number, for a demo
    --     supabase_parent_unlink_signin.sql      unclaims one account, by number
    --     supabase_purge_test_account.sql        removes one test account whole
    --     supabase_void_duplicate_invoice.sql    cancels one duplicate
    --     supabase_restore_void_invoice.sql      puts a deleted number back
    --     supabase_signin_test_account.sql       a number the sign-in will answer
    --
    --   ANOTHER DATABASE ENTIRELY -- not a tool, and not missing:
    --     supabase_ikan_schema.sql       the Ikan Do It! meet. It belongs to
    --                                    the separate Supabase project for the
    --                                    Perak Novice Swim Series, which is the
    --                                    whole point of that project: a sign-in
    --                                    code issued there cannot open
    --                                    mystarswim.com, because there is no
    --                                    shared auth for it to open. Listed
    --                                    here it would read NOT IN for ever
    --                                    against a database it was never meant
    --                                    to be in. It is run, not read -- see
    --                                    tests/sql.test.js.
    --     supabase_ikan_payment.sql      the same database: confirming an entry,
    --                                    the slips bucket, and the one call the
    --                                    portal draws itself from.
    --     supabase_ikan_make_admin.sql   the same database, and a tool: it writes
    --                                    ikan_role onto one auth user, which is
    --                                    what the office screen reads. Edited and
    --                                    run per person, so it has no marker.
    --     supabase_ikan_who_entered.sql  the same database, and read-only: the
    --                                    entry list, because there is no
    --                                    organiser screen yet. The role exists
    --                                    (ikan_is_admin) and nothing renders it.
    --     supabase_ikan_event_blurbs.sql the same database: the three events as
    --                                    the portal reads them. The 50 is swum
    --                                    in the 50 m pool, so it is one lap and
    --                                    no turn -- which had already gone out
    --                                    on a poster as two.
    --     supabase_ikan_signups_switch.sql the same database: 300 is the line on
    --                                    the poster, not a bolt on the door. The
    --                                    trigger had been refusing the 301st
    --                                    swimmer; now only the office's own
    --                                    switch closes sign-ups.
    --     supabase_ikan_edit_lock.sql    the same database: a family may fix a
    --                                    misspelt swimmer until the office
    --                                    locks edits, three days before.
    --     supabase_ikan_refunds.sql      the same database: money going back
    --                                    out, with the family's own
    --                                    confirmation that it landed, and
    --                                    the summary the start list is
    --                                    drawn from.
    --     supabase_ikan_portal_rooms.sql the same database: the three columns
    --                                    the portal's six rooms needed -- an
    --                                    announcement's weight, and a swim's
    --                                    time and stroke. Everything else those
    --                                    rooms read already existed.
    --
    --   a repair whose fix now lives in the file it repaired:
    --     supabase_fix_signin_grants.sql         supabase_parent_signin_guard.sql
    --                                            (entry 54) grants correctly now
    --
    -- ADDING A FILE HERE OR ABOVE IS PART OF WRITING IT. This list fell
    -- sixty files behind once, which is worse than having no list: it
    -- reported a short, confident answer rather than an obviously
    -- incomplete one.
    select 2,
           0,
           (case what when 'shifts' then 1 when 'punches' then 2 else 3 end),
           'trial data'::text,
           ''::text,
           ''::text,
           what::text,
           v::text
      from cnt
     where what in ('shifts','punches','alerts')

    union all

    -- ── Which tables are open to the public key ─────────────────────────
    -- Row security off means the anon key in every page we serve can read
    -- and write that table.
    select 3,
           (case when c.relrowsecurity then 1 else 0 end),
           0,
           'table security'::text,
           (case when c.relrowsecurity then '' else '>>> OPEN TO THE ANON KEY' end)::text,
           (case when c.relrowsecurity then 'locked' else 'open' end)::text,
           c.relname::text,
           ''::text
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'

  ) z
 order by grp, sub, ord, name;

-- ── Edge Functions are not in this list ─────────────────────────────────
-- Nothing in the database knows which Edge Functions are deployed, so no
-- query can answer it. Check them by eye in the dashboard, under Edge
-- Functions, where each one shows the date it was last deployed:
--
--   punch           has the draft-roster gate. If its last deploy is
--                   older than supabase_roster_draft_live.sql was run, a
--                   draft week is still punchable from the phone.
--   parent-signin   the parent app's gate, and the WhatsApp channel.
--   public-intake   the public intake form posts to this. Not deployed
--                   reads in the browser as "failed to fetch", which
--                   looks like a network fault and is not one.
--   login, staff-auth, admin-users, leave-docs-purge
--                   older, and unchanged for some time.
--
-- Anything deployed that is NOT in the list above is not in the repo.
-- Open it in the dashboard and find out what it is before deleting it.
