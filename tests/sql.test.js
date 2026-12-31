// ─────────────────────────────────────────────────────────────────────────
// The SQL, installed and called.
//
//   node tests/sqlmock.js &       (or let run.sh do it)
//   node tests/sql.test.js
//
// WHY
// Every other suite executes the thing it tests. The SQL was reviewed by
// reading, and in one afternoon reading let three faults through to a
// live database, each of which fails on the first call:
//
//   min(pa.id) on a uuid column. There is no min(uuid). plpgsql resolves
//   function names when the body RUNS, so the file installed cleanly,
//   every confirm block reported success, and the first parent to ask
//   for a sign-in code got "we could not check that just now" with the
//   real reason buried in an Edge Function log.
//
//   REVOKE ... FROM PUBLIC on the gate functions, which also removed
//   them from service_role, the role the Edge Functions run as. Nothing
//   about the file looks wrong; the Edge Function simply got "permission
//   denied" and could report only that it could not check.
//
// Neither is visible by reading. Both fail the moment the file is
// installed and called by the role that will call it. So the first
// assertion here is deliberately dull -- every file installs -- and the
// ones after it call what the file created and ask who may call it,
// because installing is the half that was never in doubt.
//
// ADDING A FILE TO `FILES` IS THE POINT. A migration not in that list is
// a migration still being checked by reading.
//
// EACH FILE IS PROBED THE MOMENT IT IS INSTALLED, not at the end. The
// first version of this suite installed everything and then asserted,
// and it did not catch min(uuid) at all -- because a later file
// re-creates parent_signin_check and the broken definition was
// overwritten before anything called it. Testing the end state tests
// only the last definition of each function. Every file here has to
// work on its own, on top of its stated prerequisites, which is also
// how Anthony runs them: one at a time, with the app in between.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BASE = process.env.SSB_PGDIR || '/var/tmp/ssb-sqltest';
const PORT = process.env.SSB_PGPORT || '55433';
const DB = 'ssbtest';

// In dependency order. Each is the whole file, exactly as Anthony runs
// it in the Supabase SQL editor -- not an extract, because an extract is
// a different file and the one he runs would stay unchecked.
// `probe` runs immediately after that file installs, against whatever
// exists at that point and nothing later. It is what makes this suite
// able to catch a fault a subsequent file would paper over.
// ─── Rostering a coach to a class, the way the database joins them ──────
// session_instructors.instructor_id holds a SCHEDULER_INSTRUCTORS id.
// scheduler_instructors.crew_id is the only thing tying that row to the
// attendance system's idea of the same person, which is what
// attendance_my_crew_id() returns.
//
// The probes this replaced wrote the crew id straight into
// instructor_id -- the shape my_roster_grading was wrongly asking for --
// and passed, while every coach's class list in Ipoh came up with no
// badges at all. A fixture that cannot tell the two ids apart cannot
// catch a function that confuses them, so the fixture now declares the
// foreign key and these helpers go through it.
const TEST_INSTRUCTOR = '33333333-3333-3333-3333-333333333333';
function rosterCoachToClass(sessionId, weekday) {
  const crew = q(`select crew from _test_state`);
  q(`insert into scheduler_instructors (id, name, crew_id)
       values ('${TEST_INSTRUCTOR}', 'Coach Sally', '${crew}')
       on conflict (id) do update set crew_id = excluded.crew_id;
     insert into weekly_sessions (id, week_start_date, weekday, start_minute, duration_minutes)
       values ('${sessionId}', date_trunc('week', current_date)::date, ${weekday}, 600, 50);
     insert into weekly_session_students (session_id, student_id)
       values ('${sessionId}', (select id from students limit 1));
     insert into session_instructors (session_id, instructor_id)
       values ('${sessionId}', '${TEST_INSTRUCTOR}')`);
}
function unrosterCoach(sessionId) {
  q(`delete from session_instructors where session_id='${sessionId}';
     delete from weekly_session_students where session_id='${sessionId}';
     delete from weekly_sessions where id='${sessionId}'`);
}

const FILES = [
  { file: 'supabase_parent_signin_guard.sql',
    probe: () => {
      // The exact fault that reached production: min(uuid) installs
      // cleanly and raises on the first call.
      const r = q(`select parent_signin_check('+60125243477')->>'ok'`);
      if (r !== 'true') throw new Error('the gate refuses a live family: ' + r);
      // And the other one. Checked HERE, per file, because a later file
      // grants it again -- so an end-of-run check passes while the file
      // Anthony actually ran leaves the app unable to send a code.
      mayCall('parent_signin_check(text)');
      mayCall('parent_signin_sent(uuid,boolean,text,text)');
    } },
  { file: 'supabase_parent_password.sql',
    probe: () => {
      const r = q(`select parent_login_check('+60125243477')->>'ok'`);
      if (r !== 'true') throw new Error('the password gate refuses a live family: ' + r);
      mayCall('parent_login_check(text)');
      mayCall('parent_login_record(text,boolean)');
    } },
  { file: 'supabase_parent_access_archived.sql',
    probe: () => {
      if (q(`select my_family()->>'ok'`) !== 'true')
        throw new Error('a live family cannot read their own app');
    } },
  { file: 'supabase_signin_reset_attempts.sql',
    probe: () => {
      // This file re-creates the gate. Its version has to answer too.
      if (q(`select parent_signin_check('+60125243477')->>'ok'`) !== 'true')
        throw new Error('the gate this file re-creates refuses a live family');
      // It re-creates the function, so it must re-grant it too.
      mayCall('parent_signin_check(text)');
      mayCall('parent_login_check(text)');
      if (!/^\{/.test(q(`select reset_signin_attempts('012-524 3477')::text`)))
        throw new Error('the reset does not answer');
    } },
  // Installed straight after the file that last re-creates these two,
  // because that is where the live definitions are. Rebuilt from
  // supabase_parent_signin_guard.sql instead, it would have installed
  // cleanly and quietly dropped the "and cleared_at is null" clauses.
  { file: 'supabase_parent_archived_message.sql',
    probe: () => {
      // An archived account: one we hold a number for, every swimmer
      // switched off. Made here and taken away again, so no later probe
      // that counts families sees it.
      q(`insert into parent_accounts (display_name, phone_primary)
           values ('Tan Wai Kit','+60123339655');
         insert into students (account_id, name, is_active)
           select id, 'Jun', false from parent_accounts
            where phone_primary='+60123339655'`);
      try {
        for (const fn of ['parent_signin_check', 'parent_login_check']) {
          const d = JSON.parse(q(`select ${fn}('+60123339655')`));
          if (d.ok !== false) throw new Error(fn + ' let an archived family in');
          if (d.archived !== true)
            throw new Error(fn + ' did not mark the refusal archived: ' + q(`select ${fn}('+60123339655')`));
          if (!/closed at the moment/.test(d.error) || !/012 253 9655/.test(d.error))
            throw new Error(fn + ' still hides the closure: ' + d.error);
          // The code path must not advance the app to the code screen:
          // known=true is what moves it, and no code is being sent.
          if (fn === 'parent_signin_check' && d.known !== false)
            throw new Error('an archived family was sent to the code screen');
        }
        // And a stranger's answer is untouched. This is the half of the
        // old reasoning that still holds.
        const un = JSON.parse(q(`select parent_signin_check('+60111111111')`));
        if (!/do not have that number/.test(un.error) || un.archived !== undefined)
          throw new Error('an unknown number no longer reads as unknown: ' + un.error);
        // The restated bodies must still carry the cleared-row fix from
        // supabase_signin_reset_attempts.sql. Read off the installed
        // source, not off the file, so a stale copy cannot pass.
        const src = q(`select pg_get_functiondef('public.parent_signin_check(text)'::regprocedure)
                           || pg_get_functiondef('public.parent_login_check(text)'::regprocedure)`);
        if ((src.match(/cleared_at is null/g) || []).length < 3)
          throw new Error('rebuilding these undid the cleared-row fix');
      } finally {
        q(`delete from parent_otp_sends
            where account_id in (select id from parent_accounts where phone_primary='+60123339655');
           delete from students
            where account_id in (select id from parent_accounts where phone_primary='+60123339655');
           delete from parent_accounts where phone_primary='+60123339655'`);
      }
      mayCall('parent_signin_check(text)');
      mayCall('parent_login_check(text)');
    } },
  // ── Removing one test account whole ─────────────────────────────────
  // THE MOST DANGEROUS FILE IN THE REPO. It deletes, it works out what
  // to delete by walking the foreign keys rather than from a list, and
  // it builds the deletes as text and executes them. Every one of those
  // choices is right and every one of them is unreadable: you cannot
  // look at a format() and know which rows it will take.
  //
  // So the probe builds a family three levels deep, puts a SECOND family
  // beside it, and insists the second one is untouched. A walk with a
  // predicate that is a shade too wide looks perfect on the account you
  // were watching.
  { file: 'supabase_purge_test_account.sql',
    probe: () => {
      const PH = '+60177770001', NO = 'AC-TEST01';
      const BY = '+60177770002', BYNO = 'AC-TEST02';
      // The file carries its two keys as literals, so the probe writes a
      // copy with its own. Everything else is the file as shipped.
      const run = (phone, acctno, force) => {
        const src = fs.readFileSync(
          path.join(WORK, 'supabase_purge_test_account.sql'), 'utf8')
          .replace("v_phone  text := '012-524 3477';", `v_phone  text := '${phone}';`)
          .replace("v_acctno text := 'AC-BEA67E';", `v_acctno text := '${acctno}';`)
          .replace('v_force  boolean := false;',
                   `v_force  boolean := ${force ? 'true' : 'false'};`);
        const f = path.join(WORK, 'purge_run.sql');
        fs.writeFileSync(f, src); fs.chmodSync(f, 0o644);
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f ${f}`);
        if (r.status !== 0)
          throw new Error('the file failed: '
            + (r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' | '));
        return r.stdout || '';
      };
      // A lesson type has to EXIST for the rows below to land. The first
      // draft of this probe selected one with `limit 1` from an empty
      // table, so every insert put in nothing, and the file sailed past
      // guards that had no history to find. The test passed the parts it
      // was not testing.
      // AND IT HAS TO GO AGAIN. The first version left this row behind,
      // and five grading probes further down the suite went red: each
      // picks a lesson type with `limit 1` and got an ungraded one this
      // file had invented. A probe that leaves anything in a shared
      // database is a probe that breaks tests which have nothing to do
      // with it.
      let LT = q(`select id from scheduler_lesson_types limit 1`);
      const ltMine = !LT;
      if (ltMine) LT = q(`insert into scheduler_lesson_types (name)
                          values ('Purge test') returning id`);
      const mk = (phone, no, name) => {
        const a = q(`insert into parent_accounts (display_name, phone_primary, account_no)
                       values ('${name}','${phone}','${no}') returning id`);
        const st = q(`insert into students (account_id, name, is_active)
                        values ('${a}','${name} Jr', true) returning id`);
        // One level out from the swimmer, and one from the account.
        q(`insert into student_credit_balances (student_id, lesson_type_id, remaining_balance)
             values ('${st}','${LT}', 3)`);
        q(`insert into parent_otp_sends (phone, account_id, outcome)
             values ('${phone}','${a}','allowed')`);
        q(`insert into auth.users (phone) values ('${phone.slice(1)}')`);
        if (q(`select count(*) from student_credit_balances
                where student_id = '${st}'`) !== '1')
          throw new Error('the probe built nothing to delete');
        return { a, st };
      };
      const alive = (a) => q(`select count(*) from parent_accounts where id = '${a}'`);

      q(`delete from parent_accounts where phone_primary in ('${PH}','${BY}')`);
      const T = mk(PH, NO, 'Test Family');
      const B = mk(BY, BYNO, 'Not This One');
      try {
        // ── BOTH KEYS, OR NOTHING ───────────────────────────────────
        // One key is a typo away from the wrong family. The right phone
        // with the wrong account number must do nothing at all.
        let out = run(PH, 'AC-NOPE', false);
        if (!/NOTHING HAS BEEN DELETED/.test(out))
          throw new Error('a mismatched account number did not stop it: ' + out);
        if (alive(T.a) !== '1')
          throw new Error('it deleted on one key, which is a typo away from a '
            + 'real family');

        // ── AND REAL HISTORY STOPS IT ───────────────────────────────
        // Deleting is the exception here; history is the point of the
        // system. An account with any must be refused until somebody
        // says so a second time.
        q(`insert into credit_purchases (student_id, lesson_type_id, credits_added, source)
             values ('${T.st}','${LT}', 4, 'test')`);
        out = run(PH, NO, false);
        if (!/NOTHING HAS BEEN DELETED/.test(out) || !/history/.test(out))
          throw new Error('an account with credit movements was deleted without '
            + 'a second word: ' + out);
        if (alive(T.a) !== '1') throw new Error('it deleted past its own refusal');

        // ── SAID TWICE, IT GOES, AND GOES WHOLE ─────────────────────
        out = run(PH, NO, true);
        if (alive(T.a) !== '0') throw new Error('the account is still there: ' + out);
        // students.account_id carries NO foreign key, so nothing in the
        // key walk reaches a swimmer from the account. Only the
        // column-name sweep does. A swimmer left behind would point at
        // an account that is not there and show up in no office screen.
        if (q(`select count(*) from students where id = '${T.st}'`) !== '0')
          throw new Error('the swimmer survived -- students.account_id has no '
            + 'foreign key, so only the column-name sweep reaches it');
        if (q(`select count(*) from student_credit_balances
                where student_id = '${T.st}'`) !== '0')
          throw new Error('a row two steps out from the account survived, which is '
            + 'the trace a hand-written list of tables leaves');
        if (q(`select count(*) from parent_otp_sends where phone = '${PH}'`) !== '0')
          throw new Error('the send log still points at the account');
        // THE HALF NOTHING ELSE REMOVES. Left behind, the number can
        // never be signed up cleanly again.
        if (q(`select count(*) from auth.users where phone = '${PH.slice(1)}'`) !== '0')
          throw new Error('the Supabase user survived, which is the whole reason '
            + 'this file exists rather than the office delete button');
        if (!/Nothing is left pointing at any of it/.test(out))
          throw new Error('it did not verify its own work: ' + out);

        // ── AND THE FAMILY NEXT TO IT IS UNTOUCHED ──────────────────
        if (alive(B.a) !== '1')
          throw new Error('it deleted a second account that was never named');
        if (q(`select count(*) from students where id = '${B.st}'`) !== '1')
          throw new Error("it deleted another family's swimmer");
        if (q(`select count(*) from auth.users where phone = '${BY.slice(1)}'`) !== '1')
          throw new Error("it deleted another family's Supabase user");
        if (q(`select count(*) from parent_otp_sends where phone = '${BY}'`) !== '1')
          throw new Error("it cleared another family's send log");
      } finally {
        q(`delete from credit_purchases where student_id in
             (select id from students where account_id in
               (select id from parent_accounts where phone_primary in ('${PH}','${BY}')))`);
        q(`delete from student_credit_balances where student_id in
             (select id from students where account_id in
               (select id from parent_accounts where phone_primary in ('${PH}','${BY}')))`);
        q(`delete from parent_otp_sends where phone in ('${PH}','${BY}')`);
        q(`delete from students where account_id in
             (select id from parent_accounts where phone_primary in ('${PH}','${BY}'))`);
        q(`delete from parent_accounts where phone_primary in ('${PH}','${BY}')`);
        q(`delete from auth.users where phone in ('${PH.slice(1)}','${BY.slice(1)}')`);
        if (ltMine) q(`delete from scheduler_lesson_types where id = '${LT}'`);
      }
    } },
  // ── Unlinking an account that holds a stranger's sign-in ────────────
  // A FILE WITH A NUMBER TYPED INTO IT IS STILL CODE. It normalises a
  // number three ways, tells three situations apart by asking auth.users
  // a question nothing in the app can ask, and then writes. Installing
  // cleanly proves none of that, and the one thing it must never do --
  // unlink the wrong family, or report the wrong reason and have the
  // office tell a parent something untrue -- is invisible from reading.
  //
  // The number inside the file is +60125243477, which is also the
  // suite's standing live family. So the probe borrows that account,
  // puts it through each case, and hands it back exactly as it was.
  { file: 'supabase_parent_unlink_signin.sql',
    probe: () => {
      const PH = '+60125243477';
      const run = () => {
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f `
          + path.join(WORK, 'supabase_parent_unlink_signin.sql'));
        if (r.status !== 0)
          throw new Error('the file failed: '
            + (r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' | '));
        return (r.stdout || '');
      };
      const linkOf = () => q(`select coalesce(auth_user_id::text,'')
                                from parent_accounts where phone_primary = '${PH}'`);
      const was = linkOf();
      let spouse = '', other = '';
      try {
        // ── NOTHING TO DO SAYS SO ───────────────────────────────────
        // Somebody will run it twice, or on an account that was never
        // the problem. The second run must not read as a second fault.
        q(`update parent_accounts set auth_user_id = null where phone_primary = '${PH}'`);
        if (!/ALREADY UNCLAIMED/.test(run()))
          throw new Error('an account with no link did not say it had nothing to do');

        // ── CASE ONE: THE USER IS GONE ──────────────────────────────
        // The one the app can never recover from: the link points at a
        // Supabase user deleted from the dashboard, so every sign-in
        // mints an id that cannot match.
        const ghost = q(`select gen_random_uuid()`);
        q(`update parent_accounts set auth_user_id = '${ghost}'
            where phone_primary = '${PH}'`);
        let out = run();
        if (!/THE USER IS GONE/.test(out))
          throw new Error('a link to a deleted user was not recognised: ' + out);
        if (linkOf() !== '') throw new Error('the account was not unlinked');

        // ── CASE TWO: THE OTHER PARENT ──────────────────────────────
        // A live user holding it on the SAME number. The office tells a
        // family this is their spouse, so getting it wrong puts a wrong
        // sentence in somebody's mouth.
        spouse = q(`insert into auth.users (phone) values ('${PH.slice(1)}')
                    returning id`);
        q(`update parent_accounts set auth_user_id = '${spouse}'
            where phone_primary = '${PH}'`);
        out = run();
        if (!/SAME NUMBER/.test(out))
          throw new Error('a live user on the same number was misreported: ' + out);
        if (linkOf() !== '') throw new Error('the account was not unlinked');
        // AND THE USER IS NOT DELETED. Unlinking is reversible; deleting
        // a Supabase user is not, and the file promises it does neither.
        if (q(`select count(*) from auth.users where id = '${spouse}'`) !== '1')
          throw new Error('the Supabase user was deleted, which this file promises '
            + 'it never does');

        // ── CASE THREE: HELD ON A DIFFERENT NUMBER ──────────────────
        other = q(`insert into auth.users (phone) values ('60199998888') returning id`);
        q(`update parent_accounts set auth_user_id = '${other}'
            where phone_primary = '${PH}'`);
        out = run();
        if (!/DIFFERENT NUMBER/.test(out))
          throw new Error('a link held on another number was misreported: ' + out);

        // ── AND IT TOUCHES NOBODY ELSE ──────────────────────────────
        // The fault it fixes is ONE account holding the wrong id. A file
        // that cleared every link while it was in there would look
        // identical on the account you were looking at.
        const bystander = q(`select gen_random_uuid()`);
        q(`insert into parent_accounts (display_name, phone_primary, auth_user_id)
             values ('Not This One', '+60199990000', '${bystander}')`);
        q(`update parent_accounts set auth_user_id = '${other}'
            where phone_primary = '${PH}'`);
        run();
        if (q(`select coalesce(auth_user_id::text,'') from parent_accounts
                where phone_primary = '+60199990000'`) !== bystander)
          throw new Error('it unlinked an account that was not the one named');
        q(`delete from parent_accounts where phone_primary = '+60199990000'`);
      } finally {
        // The standing live family goes back exactly as it was: every
        // later probe in this suite signs in as them.
        q(`update parent_accounts set auth_user_id = `
          + (was === '' ? 'null' : `'${was}'`)
          + ` where phone_primary = '${PH}'`);
        q(`delete from parent_accounts where phone_primary = '+60199990000'`);
        if (spouse) q(`delete from auth.users where id = '${spouse}'`);
        if (other)  q(`delete from auth.users where id = '${other}'`);
      }
    } },
  // ── The column both gates stand on, and nothing created ─────────────
  // THIS IS THE TEST THAT WOULD HAVE CAUGHT IT, and the reason there was
  // none is worth keeping. The suite installs
  // supabase_signin_reset_attempts.sql at FILES position 114, long
  // before the gates are probed, so parent_otp_sends.cleared_at has
  // always existed HERE. In the live database that file had not been
  // run -- it is filed as a one-off demo tool, not a migration -- and
  // both gates raised `column "cleared_at" does not exist` on every
  // sign-in for weeks. Every test passed throughout.
  //
  // The probe above this one checked that the bodies READ the column.
  // Nothing checked that the column was there. So this one takes it
  // away and insists both gates fall over.
  //
  // AND IT NEEDS A REAL ACCOUNT TO BITE. Both bodies return early for a
  // number they do not hold, and early again for one whose swimmers are
  // all switched off -- the cap queries are the first thing to touch
  // cleared_at. Which is why the live fault was invisible to anybody
  // testing with a made-up number: a stranger got a clean "we do not
  // have that number on file", and only real customers were locked out.
  { file: 'supabase_signin_cleared_at.sql',
    probe: () => {
      const PH = '+60123339611';
      q(`insert into parent_accounts (display_name, phone_primary)
           values ('Lim Siew Fong','${PH}');
         insert into students (account_id, name, is_active)
           select id, 'Mei', true from parent_accounts
            where phone_primary='${PH}'`);
      const hasCol = () => q(`select exists (select 1 from information_schema.columns
          where table_schema='public' and table_name='parent_otp_sends'
            and column_name='cleared_at')`);
      try {
        if (hasCol() !== 't')
          throw new Error('the file ran and the column is still not there');

        // ── TAKE IT AWAY ────────────────────────────────────────────
        q(`alter table parent_otp_sends drop column cleared_at`);
        for (const fn of ['parent_signin_check', 'parent_login_check']) {
          let raised = false, got = '';
          try { q(`select ${fn}('${PH}')`); }
          catch (e) { got = String(e.message); raised = /cleared_at/.test(got); }
          if (!raised)
            throw new Error(fn + ' answered with no cleared_at column, so this '
              + 'file guards nothing: ' + (got || 'it returned normally'));
        }

        // ── AND PUT IT BACK WITH THE FILE, not by hand ──────────────
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
          + path.join(WORK, 'supabase_signin_cleared_at.sql'));
        if (r.status !== 0)
          throw new Error('the file does not re-install: '
            + (r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' | '));
        if (hasCol() !== 't') throw new Error('the file did not restore the column');

        // Both gates answer again, and the code path gets as far as
        // saying yes -- which is the whole of what a parent needs.
        const out = JSON.parse(q(`select parent_signin_check('${PH}')`));
        if (out.ok !== true)
          throw new Error('the gate still will not pass a live account: '
            + JSON.stringify(out));
        const pw = JSON.parse(q(`select parent_login_check('${PH}')`));
        if (pw.ok !== true)
          throw new Error('the password gate still will not pass a live account: '
            + JSON.stringify(pw));

        // THE INDEX IS PART OF THE FILE, not an optimisation to lose.
        // Both gates run on every sign-in attempt, so this predicate is
        // the hot path of the parent app.
        if (q(`select count(*) from pg_indexes
                where tablename='parent_otp_sends'
                  and indexname='parent_otp_sends_live_idx'`) !== '1')
          throw new Error('the partial index on the cap predicate is missing');
      } finally {
        // Whatever went wrong above, the column goes back: every later
        // probe that touches a gate depends on it.
        q(`alter table parent_otp_sends add column if not exists cleared_at timestamptz`);
        q(`create index if not exists parent_otp_sends_live_idx
             on parent_otp_sends (phone, outcome, at desc) where cleared_at is null`);
        q(`delete from parent_otp_sends where phone = '${PH}';
           delete from students
            where account_id in (select id from parent_accounts where phone_primary='${PH}');
           delete from parent_accounts where phone_primary='${PH}'`);
      }
    } },
  // Installed before the grading chain so that can_note_on_student() --
  // the one check that decides who may tick -- is the REAL one from here
  // on, not the fixture's switch. Five functions came under test with
  // it: the suite had never executed this module at all, so a column
  // named wrongly in any of them would have reached a coach's phone the
  // way my_roster_grading did.
  // ── A cancelled invoice is not a bill ───────────────────────────────
  // NEITHER supabase_parent_app_reads.sql NOR supabase_refund_documents.sql
  // is installed here, and both were tried. The first re-creates
  // my_parent_account_id() with the real JWT-reading version, which
  // replaces the fixture's stub and makes every parent-facing probe in
  // this suite answer "not signed in". The second needs attendance_audit()
  // and would drag a third file in behind it.
  //
  // Neither is needed: the file under test restates my_invoices() and
  // my_receipts() WHOLE, so it stands on invoices, payments and
  // parent_accounts and nothing else. That is also why restating them
  // whole was the right shape.
  //
  // THE PARENT CARD NEVER PRINTED THE STATUS. It took the total, took
  // what was paid, and showed the difference as money owed -- so a void
  // invoice, which has a total and nothing paid against it, appeared in
  // the family's app in amber as a debt for the full amount. Every
  // invoice ever voided, on every account, for as long as the app has
  // existed.
  //
  // The guard that makes this safe is the one worth testing hardest: a
  // void invoice is hidden ONLY while its payments net to nothing. A
  // version that hid void invoices outright would pass every obvious
  // test and would take a real payment out of a family's sight.
  { file: 'supabase_parent_hide_void.sql',
    probe: () => {
      // The fixture's my_parent_account_id() is the OLDEST parent account,
      // so the test invoices have to hang off whatever it returns -- a new
      // account would not be the oldest, and would be invisible to the very
      // functions under test. If the suite has none left at this point,
      // make one and TAKE IT BACK AFTERWARDS.
      let acct = q(`select my_parent_account_id()`);
      const mine = !acct;
      if (mine) acct = q(`insert into parent_accounts (display_name, phone_primary)
                            values ('Void Test','+60177775001') returning id`);
      const mk = (num, status, total) => q(`insert into invoices
          (invoice_number, account_id, status, total_amount, amount_paid, issue_date)
          values ('${num}','${acct}','${status}',${total},0,current_date) returning id`);
      try {
        const live  = mk('T-LIVE',  'sent',  100);
        const voidZ = mk('T-VOIDZ', 'void',  100);
        const voidM = mk('T-VOIDM', 'void',  100);
        // The void one that still accounts for money. It must NOT hide.
        q(`insert into payments (invoice_id, receipt_number, amount, payment_method)
             values ('${voidM}','R-KEEP', 40, 'cash')`);
        // And one that nets to nothing: paid, then reversed.
        q(`insert into payments (invoice_id, receipt_number, amount, payment_method)
             values ('${voidZ}','R-A', 100, 'cash'),
                    ('${voidZ}','R-B', -100, 'cash')`);

        const nums = q(`select coalesce(string_agg(invoice_number, ',' order by invoice_number), '')
                          from my_invoices()`);
        if (!/T-LIVE/.test(nums))
          throw new Error('a live invoice stopped reaching the family: ' + nums);
        if (/T-VOIDZ/.test(nums))
          throw new Error('a cancelled invoice that accounts for nothing is still '
            + 'shown, and the card reads it as a bill for the full amount: ' + nums);
        // ANTHONY'S RULE: cancelled is cancelled, whatever is recorded
        // against it. An earlier version kept a money-holding void
        // visible so a real payment could not drop out of sight; that
        // worry was being answered in the wrong place. Showing a family
        // a cancelled document does not resolve a stray payment, it
        // just tells them the centre is confused. The file reports
        // those to the OFFICE instead, which is tested below.
        if (/T-VOIDM/.test(nums))
          throw new Error('a cancelled invoice is still shown to the family '
            + 'because money is recorded against it: ' + nums);

        // The receipts follow the invoice, both ways.
        const rec = q(`select coalesce(string_agg(receipt_number, ',' order by receipt_number), '')
                         from my_receipts()`);
        if (/R-A|R-B/.test(rec))
          throw new Error('receipts on a hidden invoice are still listed, naming an '
            + 'invoice number that appears nowhere: ' + rec);
        if (/R-KEEP/.test(rec))
          throw new Error('a receipt on a cancelled invoice is still listed: ' + rec);

        // ── AND THE OFFICE IS TOLD ──────────────────────────────────
        // The money has not stopped existing; it has stopped being the
        // customer's problem. If this file did not name it, hiding the
        // invoice would bury a stray payment where nobody looks.
        const rpt = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f `
          + path.join(WORK, 'supabase_parent_hide_void.sql'));
        if (rpt.status !== 0)
          throw new Error('the file does not re-run: '
            + (rpt.stderr || '').trim().split('\n').slice(-2).join(' | '));
        if (!/T-VOIDM/.test(rpt.stdout || ''))
          throw new Error('a cancelled invoice still holding RM40 was hidden from '
            + 'the family and named to nobody, so the money is buried: '
            + (rpt.stdout || '').slice(0, 300));
      } finally {
        // ONLY THE ROWS THIS PROBE MADE. The account is the suite's
        // standing family and other probes read it.
        q(`delete from payments where invoice_id in
             (select id from invoices where invoice_number in ('T-LIVE','T-VOIDZ','T-VOIDM'));
           delete from invoices where invoice_number in ('T-LIVE','T-VOIDZ','T-VOIDM')`);
        if (mine) q(`delete from parent_accounts where id = '${acct}'`);
      }
    } },

  // ── Cancelling one duplicate invoice ────────────────────────────────
  // THE FIRST VERSION OF THIS FILE DELETED, and that was the wrong call.
  // A tax invoice series is expected to run unbroken -- the sequence is
  // the control -- so a gap with no record is the weakest position
  // there is. It cancels now: the number stays, the reason goes on it,
  // and supabase_parent_hide_void.sql is what keeps it out of the
  // family's app. The two files are halves of one answer.
  //
  // Most of this probe is still about the refusals, because the case it
  // is for is narrow on purpose.
  { file: 'supabase_void_duplicate_invoice.sql',
    probe: () => {
      const run = (number, account) => {
        const src = fs.readFileSync(
          path.join(WORK, 'supabase_void_duplicate_invoice.sql'), 'utf8')
          .replace("v_number  text := 'INV-202612-822';", `v_number  text := '${number}';`)
          .replace("v_account text := 'YEE CHEIN WONG';", `v_account text := '${account}';`);
        const f = path.join(WORK, 'dup_run.sql');
        fs.writeFileSync(f, src); fs.chmodSync(f, 0o644);
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f ${f}`);
        if (r.status !== 0)
          throw new Error('the file failed: '
            + (r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' | '));
        return r.stdout || '';
      };
      const NAME = 'Dup Test Family';
      const acct = q(`insert into parent_accounts (display_name, phone_primary)
                        values ('${NAME}','+60177776001') returning id`);
      const other = q(`insert into parent_accounts (display_name, phone_primary)
                         values ('Not This Family','+60177776002') returning id`);
      const mk = (num, acctId, total) => q(`insert into invoices
          (invoice_number, account_id, status, total_amount, amount_paid, issue_date)
          values ('${num}','${acctId}','paid',${total},${total},current_date) returning id`);
      const statusOf = (num) => q(`select coalesce(status,'') from invoices
                                     where invoice_number = '${num}'`);
      try {
        const keep = mk('D-KEEP', acct, 100);
        const drop = mk('D-DROP', acct, 100);
        q(`insert into invoice_lines (invoice_id, description, amount)
             values ('${drop}','Lesson fee', 100)`);
        q(`insert into payments (invoice_id, receipt_number, amount, payment_method)
             values ('${drop}','D-R1', 100, 'cash'),
                    ('${drop}','D-R2', -100, 'cash')`);
        q(`insert into payments (invoice_id, receipt_number, amount, payment_method)
             values ('${keep}','D-R3', 100, 'duitnow')`);
        mk('D-OTHER', other, 100);

        // ── THE ACCOUNT NAME IS A KEY, NOT A LABEL ─────────────────
        let out = run('D-DROP', 'Some Other Name');
        if (!/NOTHING HAS BEEN DELETED/.test(out))
          throw new Error('the wrong account name did not stop it: ' + out);
        if (statusOf('D-DROP') !== 'paid')
          throw new Error('it acted on the invoice number alone, which is a typo '
            + "away from somebody else's bill");

        // ── MONEY STILL ACCOUNTED FOR STOPS IT ─────────────────────
        q(`update payments set amount = -60 where receipt_number = 'D-R2'`);
        out = run('D-DROP', NAME);
        if (!/NOTHING HAS BEEN DELETED/.test(out) || !/still accounted for/.test(out))
          throw new Error('an invoice still holding money was cancelled: ' + out);
        if (statusOf('D-DROP') !== 'paid') throw new Error('it acted past its own refusal');
        q(`update payments set amount = -100 where receipt_number = 'D-R2'`);

        // ── AND SO DOES HAVING NO TWIN ─────────────────────────────
        q(`update invoices set total_amount = 55 where invoice_number = 'D-KEEP'`);
        out = run('D-DROP', NAME);
        if (!/NOTHING HAS BEEN DELETED/.test(out) || !/no other live invoice/.test(out))
          throw new Error('it cancelled one of a pair with no pair in sight: ' + out);
        q(`update invoices set total_amount = 100 where invoice_number = 'D-KEEP'`);

        // ── AND WHEN ALL THREE HOLD, IT CANCELS ────────────────────
        out = run('D-DROP', NAME);
        if (statusOf('D-DROP') !== 'void')
          throw new Error('it did not cancel it: ' + out);

        // THE NUMBER STAYS. That is the whole of the change from the
        // version that deleted: an unbroken sequence is what shows
        // nothing was taken out between two numbers.
        if (q(`select count(*) from invoices where invoice_number = 'D-DROP'`) !== '1')
          throw new Error('the invoice was removed from the sequence, which is the '
            + 'fault this file was changed to stop making');
        if (q(`select count(*) from payments where receipt_number in ('D-R1','D-R2')`) !== '2')
          throw new Error('the receipts were removed, leaving gaps in the receipt '
            + 'series as well');
        if (!/[A-Za-z]/.test(q(`select coalesce(void_reason,'') from invoices
                                  where invoice_number = 'D-DROP'`)))
          throw new Error('it was cancelled with no reason on it, which is the one '
            + 'thing that makes a cancellation answerable');

        // ── AND IT TOUCHES NOTHING ELSE ────────────────────────────
        if (statusOf('D-KEEP') !== 'paid')
          throw new Error('it touched the invoice that was being KEPT');
        if (q(`select count(*) from payments where receipt_number = 'D-R3'`) !== '1')
          throw new Error("it cleared the kept invoice's receipt");
        if (statusOf('D-OTHER') !== 'paid')
          throw new Error("it reached into another family's account");
      } finally {
        q(`delete from payments where invoice_id in
             (select id from invoices where account_id in ('${acct}','${other}'));
           delete from invoice_lines where invoice_id in
             (select id from invoices where account_id in ('${acct}','${other}'));
           delete from invoices where account_id in ('${acct}','${other}');
           delete from parent_accounts where id in ('${acct}','${other}')`);
      }
    } },

  // ── Putting a deleted invoice back ──────────────────────────────────
  // It WRITES a financial document at a number that is supposed to be
  // gone, which is a thing to be wrong about only once. The guards are
  // the file: it refuses if the number is back, if the twin it copies
  // from is missing, and -- the one that matters most -- if either
  // receipt number has since been issued to something else. Re-using a
  // receipt number would be a worse fault than the gap it closes.
  { file: 'supabase_restore_void_invoice.sql',
    probe: () => {
      const run = () => {
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f `
          + path.join(WORK, 'supabase_restore_void_invoice.sql'));
        if (r.status !== 0)
          throw new Error('the file failed: '
            + (r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' | '));
        return r.stdout || '';
      };
      const NUM = 'INV-202612-822', TWIN = 'INV-202612-823';
      const R1 = 'RCT-202612-821', R2 = 'RCT-202612-823';
      const acct = q(`insert into parent_accounts (display_name, phone_primary)
                        values ('YEE CHEIN WONG','+60177777001') returning id`);
      const gone = () => q(`select count(*) from invoices where invoice_number = '${NUM}'`);
      try {
        // No twin yet: it must not invent an invoice out of nothing.
        if (!/NOTHING HAS BEEN CHANGED/.test(run()))
          throw new Error('it wrote an invoice with no twin to copy from');
        if (gone() !== '0') throw new Error('it wrote one anyway');

        const twin = q(`insert into invoices
            (invoice_number, account_id, account_name, status, total_amount,
             amount_paid, issue_date)
            values ('${TWIN}','${acct}','YEE CHEIN WONG','paid',100,100,
                    date '2026-12-08') returning id`);
        q(`insert into invoice_lines (invoice_id, description, amount)
             values ('${twin}','Personal LTS — December', 100)`);

        // ── THE RESTORE ────────────────────────────────────────────
        let out = run();
        if (gone() !== '1') throw new Error('nothing was put back: ' + out);
        if (q(`select status from invoices where invoice_number = '${NUM}'`) !== 'void')
          throw new Error('it came back as something other than cancelled');
        if (q(`select coalesce(amount_paid,-1)::text from invoices
                 where invoice_number = '${NUM}'`) !== '0')
          throw new Error('it came back claiming money was paid against it');
        // BOTH RECEIPT NUMBERS, netting to nothing. A restore that closed
        // the invoice gap and left the receipt gaps would be half a job.
        const recs = q(`select coalesce(string_agg(receipt_number, ',' order by receipt_number),'')
                          from payments where invoice_id =
                            (select id from invoices where invoice_number = '${NUM}')`);
        if (recs !== R1 + ',' + R2)
          throw new Error('the receipt numbers did not come back: ' + recs);
        const net = q(`select coalesce(sum(amount),999)::text from payments
                         where invoice_id = (select id from invoices
                                               where invoice_number = '${NUM}')`);
        if (Number(net) !== 0)
          throw new Error('the restored receipts net to ' + net + ', not nothing, so '
            + 'the arithmetic has been changed by putting a record back');
        if (!/[A-Za-z]/.test(q(`select coalesce(void_reason,'') from invoices
                                  where invoice_number = '${NUM}'`)))
          throw new Error('it came back cancelled with no reason, which is the whole '
            + 'point of putting it back rather than leaving a gap');
        // The line is copied from the twin, not invented.
        if (!/Personal LTS/.test(q(`select coalesce(string_agg(description,';'),'')
                                      from invoice_lines where invoice_id =
                                        (select id from invoices where invoice_number='${NUM}')`)))
          throw new Error('the line was not copied from the twin');

        // ── A COLUMN THE FIXTURE HAS AND THE LIVE TABLE DOES NOT ───
        // THIS IS THE FAULT THAT REACHED THE CUSTOMER'S DATABASE. The
        // first version named the columns it copied -- line_type,
        // description, qty, unit_price, amount -- and died on the live
        // invoice_lines, which has no qty and no unit_price. The fixture
        // has both, so this suite watched it pass and the error arrived
        // in the SQL editor instead.
        //
        // A fixture agreeing with the code proves the two agree, not
        // that either matches the table in front of the customer. So the
        // columns are taken away here and the copy has to survive it.
        q(`delete from payments where invoice_id =
             (select id from invoices where invoice_number = '${NUM}');
           delete from invoice_lines where invoice_id =
             (select id from invoices where invoice_number = '${NUM}');
           delete from invoices where invoice_number = '${NUM}';
           alter table invoice_lines add column if not exists qty numeric;
           alter table invoice_lines drop column sort_order`);
        try {
          out = run();
          if (gone() !== '1')
            throw new Error('the restore died on a table one column different from '
              + 'the fixture: ' + out);
          if (!/Personal LTS/.test(q(`select coalesce(string_agg(description,';'),'')
                                        from invoice_lines where invoice_id =
                                          (select id from invoices
                                            where invoice_number='${NUM}')`)))
            throw new Error('the line did not copy across a changed shape');
          if (q(`select count(*) from invoice_lines where qty is not null
                   and invoice_id = (select id from invoices
                                       where invoice_number = '${NUM}')`) === null)
            throw new Error('the added column was not carried');
        } finally {
          q(`alter table invoice_lines drop column if exists qty;
             alter table invoice_lines add column if not exists sort_order integer default 0`);
        }

        // ── RUN IT TWICE AND IT STANDS DOWN ────────────────────────
        out = run();
        if (!/already exists/.test(out))
          throw new Error('a second run did not stand down: ' + out);
        if (q(`select count(*) from payments where receipt_number = '${R1}'`) !== '1')
          throw new Error('a second run issued the receipt number again');

        // ── AND IT REFUSES A RECEIPT NUMBER NOW IN USE ─────────────
        // The one fault worse than the gap.
        q(`delete from payments where invoice_id =
             (select id from invoices where invoice_number = '${NUM}');
           delete from invoice_lines where invoice_id =
             (select id from invoices where invoice_number = '${NUM}');
           delete from invoices where invoice_number = '${NUM}';
           insert into payments (invoice_id, receipt_number, amount, payment_method)
             values ('${twin}','${R1}', 1, 'cash')`);
        out = run();
        if (!/NOTHING HAS BEEN CHANGED/.test(out) || !/since been issued/.test(out))
          throw new Error('it re-used a receipt number already in use: ' + out);
        if (gone() !== '0') throw new Error('it wrote the invoice anyway');
      } finally {
        q(`delete from payments where invoice_id in
             (select id from invoices where account_id = '${acct}');
           delete from invoice_lines where invoice_id in
             (select id from invoices where account_id = '${acct}');
           delete from invoices where account_id = '${acct}';
           delete from parent_accounts where id = '${acct}'`);
      }
    } },

  { file: 'supabase_progress_notes.sql',
    probe: () => {
      const stu = q(`select id from students limit 1`);
      const out = JSON.parse(q(`select add_progress_note('${stu}','A note from the suite.',null)`));
      if (out.ok !== true) throw new Error('a note could not be written: ' + JSON.stringify(out));
      if (!out.author) throw new Error('the note carries no author');
      const rows = q(`select count(*) from notes_for_student('${stu}')`);
      if (rows !== '1') throw new Error('the office cannot read it back: ' + rows);
      // The parent sees the same note, not a draft of it.
      if (q(`select count(*) from my_child_notes('${stu}')`) !== '1')
        throw new Error('the parent does not get the note the office just wrote');
      const v = JSON.parse(q(`select void_progress_note('${out.id}','test')`));
      if (v.ok !== true) throw new Error('it cannot be withdrawn: ' + JSON.stringify(v));
      if (q(`select count(*) from my_child_notes('${stu}')`) !== '0')
        throw new Error('a withdrawn note still reaches the parent');
      // Void, do not delete.
      if (q(`select count(*) from student_progress_notes`) !== '1')
        throw new Error('withdrawing deleted the row instead of marking it');
      q(`delete from student_progress_notes`);
    } },
  { file: 'supabase_grading_programs.sql',
    probe: () => {
      if (q(`select count(*) from grading_programs`) === '0')
        throw new Error('it seeded nothing');
      // The ladder read-back, which is what three screens draw from.
      q(`insert into scheduler_lesson_types (name, grading_program_id, sort_order)
           select 'Learn to Swim', id, 1 from grading_programs where name='Swim Passport';
         insert into student_enrollments (student_id, lesson_type_id)
           select (select id from students limit 1), (select id from scheduler_lesson_types limit 1)`);
      if (q(`select student_grading((select id from students limit 1))->>'graded'`) !== 'true')
        throw new Error('a child on a graded lesson type reads as ungraded');
    } },
  { file: 'supabase_grading_coach.sql',
    probe: () => {
      if (q(`select coach_student_grading((select id from students limit 1))->>'ok'`) !== 'true')
        throw new Error('a rostered coach cannot read the ladder');
      // The badge beside each swimmer on the class list. `label` goes
      // LAST: a phone reads these rows by key and ignores one it does
      // not know, but only because nothing before it moved.
      const cols = q(`select string_agg(t.n, ',' order by t.i)
                        from (select unnest(p.proargnames) n,
                                     generate_subscripts(p.proargnames,1) i
                                from pg_proc p
                               where p.proname='my_roster_grading') t
                       where t.n <> 'p_from' and t.n <> 'p_to'`);
      if (cols !== 'student_id,program_name,level_no,levels_total,label')
        throw new Error('the roster columns moved: ' + JSON.stringify(cols));
      // It reads grading_milestones.label, and plpgsql resolves column
      // names when the body RUNS. Without the column this file installs
      // cleanly and dies on the first class list, so: call it.
      q(`select count(*) from my_roster_grading(current_date, current_date + 6)`);

      // AND CALL IT WITH A CLASS IN FRONT OF IT. Calling it against an
      // empty timetable returns no rows whatever is wrong inside, which
      // is how it filtered on a ws.session_date that the live table does
      // not have: the suite was happy, and every coach's class list came
      // up with no badges and no error. So put a real session in the
      // week, roster this coach to it, and insist on a badge back.
      const SID = '11111111-1111-1111-1111-111111111111';
      rosterCoachToClass(SID, 1);
      const from = q(`select date_trunc('week', current_date)::date`);
      // AS A COACH, not as the office. can_write_office() short-circuits
      // the whole question of who this is, and with it left on the suite
      // never once asked the question that was being got wrong: the
      // office saw badges throughout while every coach saw none.
      q(`update _test_state set office = false`);
      let got, outside;
      try {
        got = q(`select count(*) from my_roster_grading('${from}', '${from}'::date + 6)`);
        // A class three weeks out must not bring a badge with it.
        q(`update weekly_sessions set week_start_date =
             date_trunc('week', current_date)::date + 21 where id='${SID}'`);
        outside = q(`select count(*) from my_roster_grading('${from}', '${from}'::date + 6)`);
      } finally {
        q(`update _test_state set office = true`);
        unrosterCoach(SID);
      }
      if (got !== '1')
        throw new Error('a coach rostered to a class with a graded swimmer in it got '
          + got + ' badges — this is what an empty class list looks like');
      if (outside !== '0')
        throw new Error('a class three weeks away was counted as this week: ' + outside);
      // The coach app signs in as `authenticated`, and a drop-and-create
      // drops the grants along with the function.
      if (q(`select has_function_privilege('authenticated',
               'public.my_roster_grading(date,date)', 'execute')`) !== 't')
        throw new Error('re-creating it lost the grant the coach app signs in with');
      if (q(`select has_function_privilege('anon',
               'public.my_roster_grading(date,date)', 'execute')`) === 't')
        throw new Error('anon can read the roster, and the anon key is in every page');
    } },
  { file: 'supabase_grading_certificates.sql',
    probe: () => {
      // Office only, and can_write_office() is true in the fixture.
      q(`select count(*) from certificates_pending()`);
    } },
  { file: 'supabase_grading_colours.sql',
    probe: () => {
      if (!q(`select colour from grading_programs where name='Swim Passport'`).startsWith('#'))
        throw new Error('no colour was set on a seeded programme');
    } },
  { file: 'supabase_grading_syllabus.sql',
    probe: () => {
      const cols = q(`select string_agg(column_name, ',' order by column_name)
                        from information_schema.columns
                       where table_schema='public' and table_name='grading_programs'
                         and column_name like 'syllabus%'`);
      if (cols !== 'syllabus_body,syllabus_name,syllabus_note,syllabus_url,syllabus_version')
        throw new Error('the syllabus columns are not all there: ' + JSON.stringify(cols));

      // The box is drawn as a link in three apps, and the office types
      // into it. A javascript: URL there is script running in every
      // parent's browser.
      const bad = psql(`-d ${DB} -tAc "update grading_programs `
                     + `set syllabus_url='javascript:alert(1)'"`);
      if (bad.status === 0)
        throw new Error('a javascript: URL was stored, and it is rendered as a link');
      const good = psql(`-d ${DB} -tAc "update grading_programs `
                      + `set syllabus_url='https://malaysiaaquatics.org.my/'"`);
      if (good.status !== 0) throw new Error('an ordinary https link was refused');
      q(`update grading_programs set syllabus_url = null`);

      // Nothing set on the graded programme: the key must be absent
      // rather than an object of five nulls, because the apps ask one
      // question of it, not five.
      const prog = () => q(`select student_grading((select id from students limit 1))`
                         + `->'program'->>'syllabus'`);
      if (prog() !== '') throw new Error('an uncredited programme reports a syllabus');

      const graded = q(`select p.name from grading_programs p
                         where exists (select 1 from scheduler_lesson_types lt
                                        where lt.grading_program_id = p.id) limit 1`);
      q(`update grading_programs set syllabus_body='Test Body', syllabus_name='Test Std',
                syllabus_version='9.9' where name='${graded}'`);
      const got = q(`select student_grading((select id from students limit 1))`
                  + `->'program'->'syllabus'->>'body'`);
      if (got !== 'Test Body')
        throw new Error('the syllabus does not reach the apps: ' + JSON.stringify(got));

      // The colours file added the columns but nothing ever carried them
      // out to a phone. This function is where that happens.
      if (!q(`select student_grading((select id from students limit 1))`
           + `->'program'->>'colour'`).startsWith('#'))
        throw new Error('the programme colour does not reach the apps');

      q(`update grading_programs set syllabus_body=null, syllabus_name=null,
                syllabus_version=null where name='${graded}'`);
      if (prog() !== '') throw new Error('clearing the fields left a syllabus behind');
    } },
  { file: 'supabase_grading_stage_labels.sql',
    probe: () => {
      if (q(`select count(*) from information_schema.columns
              where table_schema='public' and table_name='grading_milestones'
                and column_name='label'`) !== '1')
        throw new Error('the label column is not there');
      // It must reach the apps, or it is a column nobody can read.
      if (!/"label"/.test(q(`select student_grading((select id from students limit 1))::text`)))
        throw new Error('student_grading does not carry the label');

    } },
  { file: 'supabase_grading_mas_badges.sql',
    probe: () => {
      const n = q(`select count(*) from grading_milestones m
                     join grading_programs p on p.id=m.program_id
                    where p.name='MAS BADGES'`);
      if (n !== '7') throw new Error('expected 7 levels, found ' + n);
      const c = q(`select count(*) from grading_tasks t
                     join grading_milestones m on m.id=t.milestone_id
                     join grading_programs p on p.id=m.program_id
                    where p.name='MAS BADGES'`);
      if (c !== '45') throw new Error('expected 45 criteria, found ' + c);

      // It is a FOURTH programme. An earlier draft of this file renamed
      // Swim Passport into MAS BADGES, which silently moved every lesson
      // type already graded on it onto a syllabus nobody had chosen.
      const all = q(`select string_agg(name, ', ' order by sort_order, name)
                       from grading_programs`);
      if (all !== 'Water Discovery, Swim Passport, Advanced Program, MAS BADGES')
        throw new Error('the four programmes are not all there: ' + JSON.stringify(all));
      if (q(`select count(*) from grading_milestones m join grading_programs p
               on p.id=m.program_id where p.name='Swim Passport'`) === '0')
        throw new Error('Swim Passport lost its levels');
      // And nothing moved onto it. Which lesson type is graded on which
      // ladder is an office decision, in Settings -> Lesson Types.
      if (q(`select count(*) from scheduler_lesson_types lt
               join grading_programs p on p.id=lt.grading_program_id
              where p.name='MAS BADGES'`) !== '0')
        throw new Error('a lesson type was moved onto MAS BADGES by a migration');
      if (q(`select count(*) from scheduler_lesson_types lt
               join grading_programs p on p.id=lt.grading_program_id
              where p.name='Swim Passport'`) !== '1')
        throw new Error('the lesson type lost the programme it was pointed at');

      // Every level offers a certificate, as the Syllabus has it.
      if (q(`select count(*) from grading_milestones m join grading_programs p on p.id=m.program_id
              where p.name='MAS BADGES' and m.certificate`) !== '7')
        throw new Error('not every level offers a certificate');

      // The attribution, which is the whole point of the layer above.
      const cred = q(`select syllabus_body || ' / ' || syllabus_name || ' v' || syllabus_version
                        from grading_programs where name='MAS BADGES'`);
      if (!/^Malaysia Aquatics \/ BADGES/.test(cred))
        throw new Error('MAS BADGES credits nobody: ' + JSON.stringify(cred));
      if (!/not a MAS assessment|separate assessment/i.test(
            q(`select syllabus_note from grading_programs where name='MAS BADGES'`)))
        throw new Error('the note does not say what a badge here is NOT');

      // The artwork. A path typed wrong here is a broken image in three
      // apps and a confirm block that still says "installed", so the
      // files are checked on disk rather than taken on trust.
      const icons = q(`select string_agg(m.icon_path, ' ' order by m.level_no)
                         from grading_milestones m join grading_programs p
                           on p.id = m.program_id where p.name='MAS BADGES'`).split(' ')
                    .concat(q(`select icon_path from grading_programs where name='MAS BADGES'`));
      if (icons.length !== 8)
        throw new Error('expected 7 level roundels and a programme mark, got ' + icons.length);
      for (const ic of icons) {
        if (!ic.startsWith('/badges/'))
          throw new Error('an icon is not served from this site: ' + JSON.stringify(ic));
        if (!fs.existsSync(path.join(ROOT, ic.slice(1))))
          throw new Error(ic + ' is in the database and not in the repository');
      }
    } },
  { file: 'supabase_swim_passport_syllabus.sql',
    probe: () => {
      const n = q(`select count(*) from grading_milestones m
                     join grading_programs p on p.id=m.program_id
                    where p.name='Swim Passport'`);
      if (n !== '8') throw new Error('expected 8 stages, found ' + n);
      const c = q(`select count(*) from grading_tasks t
                     join grading_milestones m on m.id=t.milestone_id
                     join grading_programs p on p.id=m.program_id
                    where p.name='Swim Passport'`);
      if (c !== '68') throw new Error('expected 68 skills, found ' + c);

      // The placeholders are gone. They shipped as something to look at
      // while the module was built, and a ladder that still has Guppy on
      // it is one this file did not actually replace.
      if (q(`select count(*) from grading_milestones m
               join grading_programs p on p.id=m.program_id
              where p.name='Swim Passport'
                and m.name in ('Guppy','Tortoise','Crab')`) !== '0')
        throw new Error('a placeholder level survived');

      // The id is kept, so nothing has to be re-chosen in Settings.
      if (q(`select count(*) from scheduler_lesson_types lt
               join grading_programs p on p.id=lt.grading_program_id
              where p.name='Swim Passport'`) !== '1')
        throw new Error('the lesson type lost its programme');

      // The labels are what the child's sticker says, and the ordinal is
      // NOT the same thing: stage 1 is the third rung.
      const labs = q(`select string_agg(m.label, ',' order by m.level_no)
                        from grading_milestones m join grading_programs p
                          on p.id=m.program_id where p.name='Swim Passport'`);
      if (labs !== 'A,B,1,2,3,4,5,6')
        throw new Error('the stage labels are wrong: ' + JSON.stringify(labs));
      if (q(`select m.level_no from grading_milestones m join grading_programs p
               on p.id=m.program_id where p.name='Swim Passport' and m.label='1'`) !== '3')
        throw new Error('stage 1 is not the third rung, so the label buys nothing');

      // Attribution. The stage names are the YMCA framework's, and the
      // note is where that is said -- not in a SQL comment nobody reads.
      const body = q(`select syllabus_body from grading_programs where name='Swim Passport'`);
      if (body !== 'Star Swim') throw new Error('the syllabus is not credited to us: ' + body);
      if (!/YMCA/.test(q(`select syllabus_note from grading_programs where name='Swim Passport'`)))
        throw new Error('the note does not say where the stage structure came from');

      // The artwork, checked against the repository rather than trusted.
      const icons = q(`select string_agg(m.icon_path, ' ' order by m.level_no)
                         from grading_milestones m join grading_programs p
                           on p.id = m.program_id where p.name='Swim Passport'`).split(' ');
      if (icons.length !== 8) throw new Error('expected 8 stickers, got ' + icons.length);
      for (const ic of icons) {
        if (!ic.startsWith('/badges/ss-'))
          throw new Error('a sticker is not served from this site: ' + JSON.stringify(ic));
        if (!fs.existsSync(path.join(ROOT, ic.slice(1))))
          throw new Error(ic + ' is in the database and not in the repository');
      }
    } },
  { file: 'supabase_swim_passport_split.sql',
    probe: () => {
      // Ticks and earned stages must survive the move. Counted before
      // the file runs is not possible from here, so count what is on the
      // two halves together: the stages carry their ids across, so the
      // join still reaches every mark that existed.
      const starters = q(`select string_agg(m.label || ' ' || m.name, ',' order by m.level_no)
                            from grading_milestones m join grading_programs p
                              on p.id = m.program_id where p.name='Swim Starters'`);
      if (starters !== 'A Water Discovery,B Water Explorer')
        throw new Error('Swim Starters is not A and B: ' + JSON.stringify(starters));
      // The sticker reads "Water Explorer", so the level must too.
      if (q(`select count(*) from grading_milestones where name='Water Exploration'`) !== '0')
        throw new Error('a level still says Water Exploration, which no sticker says');

      const pass = q(`select string_agg(m.label || ':' || m.level_no, ',' order by m.level_no)
                        from grading_milestones m join grading_programs p
                          on p.id = m.program_id where p.name='Swim Passport'`);
      // Renumbered 1..6 with the labels unchanged: the gap A and B left
      // is closed, so the bar reads "3 of 6" and not "3 of 8".
      if (pass !== '1:1,2:2,3:3,4:4,5:5,6:6')
        throw new Error('the Passport did not close the gap: ' + JSON.stringify(pass));
      if (q(`select count(*) from grading_milestones m join grading_programs p
               on p.id=m.program_id where p.name='Swim Passport'`) !== '6')
        throw new Error('Swim Passport is not six stages');

      // Same book, said in both places, which is what tells a parent the
      // two ladders are halves of one passport.
      const credit = q(`select string_agg(p.syllabus_body || '/' || p.syllabus_name, '|'
                                 order by p.name)
                          from grading_programs p
                         where p.name in ('Swim Starters','Swim Passport')`);
      if (credit !== 'Star Swim/Swim Passport|Star Swim/Swim Passport')
        throw new Error('the two halves credit different things: ' + JSON.stringify(credit));

      // And a child's history survives a move between them.
      if (!/"also_earned"/.test(q(`select student_grading((select id from students limit 1))::text`)))
        throw new Error('student_grading dropped also_earned');
    } },
  { file: 'supabase_grading_bands.sql',
    probe: () => {
      // One ladder again, eight stages, in the printed chart's own three
      // groups. The split file ran first, so this also proves the fold
      // back in works on top of it.
      const lad = q(`select string_agg(m.band || '/' || m.label, ',' order by m.level_no)
                       from grading_milestones m join grading_programs p
                         on p.id = m.program_id where p.name='Swim Passport'`);
      if (lad !== 'Swim Starters/A,Swim Starters/B,Swim Basics/1,Swim Basics/2,'
                + 'Swim Basics/3,Swim Strokes/4,Swim Strokes/5,Swim Strokes/6')
        throw new Error('the banded ladder is wrong: ' + JSON.stringify(lad));

      // Swim Starters is empty and turned off, not deleted.
      if (q(`select count(*) from grading_milestones m join grading_programs p
               on p.id=m.program_id where p.name='Swim Starters'`) !== '0')
        throw new Error('Swim Starters still holds levels');
      if (q(`select coalesce(is_active::text,'?') from grading_programs
              where name='Swim Starters'`) !== 'false')
        throw new Error('the emptied programme was deleted or left on');

      // MAS BADGES keeps no bands, and must still count across its ladder.
      if (q(`select count(*) from grading_milestones m join grading_programs p
               on p.id=m.program_id where p.name='MAS BADGES' and m.band is not null`) !== '0')
        throw new Error('a programme with no bands was given some');

      // The count a parent reads is the BAND's. The fixture child holds
      // level 1 only, so Swim Starters reads 1 of 2 — not 1 of 8, which
      // is the number this whole change exists to stop showing.
      q(`update scheduler_lesson_types set grading_program_id =
           (select id from grading_programs where name='Swim Passport')`);
      const g = JSON.parse(q(`select student_grading((select id from students limit 1))`));
      if (!g.band) throw new Error('no band came back for a banded programme');
      if (g.band.total !== 2)
        throw new Error('the band total is the whole ladder: ' + JSON.stringify(g.band));
      if (g.band.total === g.levels_total)
        throw new Error('band and ladder totals are the same, so banding bought nothing');
      if (g.levels_total !== 8) throw new Error('the ladder is not eight stages');
      // The band is the one they are CLIMBING, not the one they finished.
      if (g.band.name !== 'Swim Starters')
        throw new Error('wrong band for a child part-way through the first: ' + g.band.name);
      if (g.milestones.some(m => !m.band))
        throw new Error('a stage came back with no band');
    } },
  { file: 'supabase_grading_awards.sql',
    probe: () => {
      // Eleven certificates on paper: eight stages and three awards.
      const awards = q(`select string_agg(m.label || '=' || m.award_name, ',' order by m.level_no)
                          from grading_milestones m join grading_programs p
                            on p.id = m.program_id
                         where p.name='Swim Passport' and m.award_name is not null`);
      if (awards !== '3=Self Rescue,4=Novice Swimmer,6=Competent Swimmer')
        throw new Error('the awards are not on 3, 4 and 6: ' + JSON.stringify(awards));
      if (q(`select count(*) from grading_milestones m join grading_programs p
               on p.id=m.program_id where p.name='Swim Passport'
                 and m.icon_path like '/badges/ss-%'`) !== '8')
        throw new Error('the stages do not all point at the redrawn roundels');

      // THE PUBLISHED CONTRACT. A phone still running the old build
      // calls claim_certificate with three arguments. That call must
      // still resolve, and must still mean the stage certificate.
      // There must be exactly ONE claim_certificate. `create or replace`
      // cannot change a signature -- it adds an overload -- and with two
      // of them a three-argument call is ambiguous and every installed
      // phone gets "could not choose a best candidate function".
      const n = q(`select count(*) from pg_proc where proname = 'claim_certificate'`);
      const args = q(`select string_agg(pronargs::text, ',' order by pronargs)
                        from pg_proc where proname = 'claim_certificate'`);
      if (n !== '1' || args !== '4')
        throw new Error('expected one 4-argument claim_certificate, found ' + n
          + ' with arities ' + args + ' — a 3-argument call from an installed '
          + 'phone is now ambiguous');

      // Earn stage 3 outright, then both pieces of paper.
      const st = q(`select id from students limit 1`);
      const ms3 = q(`select m.id from grading_milestones m join grading_programs p
                       on p.id=m.program_id where p.name='Swim Passport' and m.label='3'`);
      q(`insert into student_task_marks (student_id, task_id, marked_by_name)
           select '${st}', t.id, 'Coach Sally' from grading_tasks t
            where t.milestone_id = '${ms3}' on conflict do nothing`);
      if (q(`select count(*) from student_milestones
              where student_id='${st}' and milestone_id='${ms3}' and revoked_at is null`) !== '1')
        throw new Error('ticking every task did not activate the stage');

      // Three arguments: the stage certificate, as it has always meant.
      if (q(`select claim_certificate('${st}','${ms3}',true)->>'kind'`) !== 'certificate')
        throw new Error('a three-argument call no longer means the certificate');
      if (q(`select certificate_claimed_at is not null from student_milestones
              where student_id='${st}' and milestone_id='${ms3}'`) !== 't')
        throw new Error('the certificate was not recorded');
      if (q(`select award_claimed_at is null from student_milestones
              where student_id='${st}' and milestone_id='${ms3}'`) !== 't')
        throw new Error('handing over the certificate also marked the award given');

      // Four arguments: the award, recorded separately.
      if (q(`select claim_certificate('${st}','${ms3}',true,'award')->>'kind'`) !== 'award')
        throw new Error('the award could not be handed over');
      if (q(`select award_claimed_at is not null from student_milestones
              where student_id='${st}' and milestone_id='${ms3}'`) !== 't')
        throw new Error('the award was not recorded');

      // And a stage with no award refuses one.
      const ms1 = q(`select m.id from grading_milestones m join grading_programs p
                       on p.id=m.program_id where p.name='Swim Passport' and m.label='1'`);
      if (!/does not come with an award/i.test(
            q(`select claim_certificate('${st}','${ms1}',true,'award')->>'error'`)))
        throw new Error('a stage with no award handed one over anyway');

      // It reaches the apps.
      const g = JSON.parse(q(`select student_grading('${st}')`));
      const m3 = g.milestones.find(m => m.label === '3');
      if (!m3 || m3.award !== 'Self Rescue' || !m3.award_icon)
        throw new Error('the award does not reach the apps: ' + JSON.stringify(m3 && m3.award));
      if (!m3.award_claimed_at) throw new Error('the claim does not reach the apps');

      // Put the child back as they were. This probe had to earn a stage
      // outright to have anything to hand over, and the ladder steps
      // further down assume nobody has climbed anything yet — a probe
      // that leaves a child mid-ladder breaks six tests that are not
      // about awards at all.
      q(`delete from student_task_marks where student_id='${st}'
           and task_id in (select id from grading_tasks where milestone_id='${ms3}')`);
      q(`delete from student_milestones where student_id='${st}' and milestone_id='${ms3}'`);
      if (q(`select count(*) from student_milestones where student_id='${st}'`) !== '0')
        throw new Error('the probe left the child holding a stage');
    } },
  { file: 'supabase_grading_friendly_names.sql',
    probe: () => {
      const lad = q(`select string_agg(m.label || '=' || m.name, ',' order by m.level_no)
                       from grading_milestones m join grading_programs p
                         on p.id = m.program_id where p.name='Swim Passport'`);
      if (lad !== 'A=Water Discovery,B=Water Explorer,1=Starfish,2=Crab,3=Octopus,'
                + '4=Turtle,5=Whale,6=Ray')
        throw new Error('the ladder does not read as the certificates do: '
          + JSON.stringify(lad));
      // The syllabus name is kept, not thrown away — the chart still uses it.
      const formal = q(`select string_agg(m.label || '=' || m.formal_name, ',' order by m.level_no)
                          from grading_milestones m join grading_programs p
                            on p.id = m.program_id
                           where p.name='Swim Passport' and m.formal_name is not null`);
      if (formal !== '1=Water Acclimation,2=Water Movement,3=Water Stamina,'
                   + '4=Stroke Introduction,5=Stroke Development,6=Stroke Mechanics')
        throw new Error('the syllabus names were lost: ' + JSON.stringify(formal));
      // A and B already agree, so they must carry one name, not a duplicate.
      if (q(`select count(*) from grading_milestones m join grading_programs p
               on p.id=m.program_id where p.name='Swim Passport'
                 and m.label in ('A','B') and m.formal_name is not null`) !== '0')
        throw new Error('A or B was given a second name it does not have in print');
      // A rename must not disturb the awards, which hang off the same rows.
      if (q(`select count(*) from grading_milestones m join grading_programs p
               on p.id=m.program_id where p.name='Swim Passport'
                 and m.award_name is not null`) !== '3')
        throw new Error('the rename cost an award');
      // The band prefix is gone from the descriptions; band is its own column.
      if (q(`select count(*) from grading_milestones m join grading_programs p
               on p.id=m.program_id where p.name='Swim Passport'
                 and m.description like 'Swim %'`) !== '0')
        throw new Error('a description still repeats its band');

      // And both names reach the apps on the same stage.
      const g = JSON.parse(q(`select student_grading((select id from students limit 1))`));
      const m3 = g.milestones.find(m => m.label === '3');
      if (!m3 || m3.name !== 'Octopus' || m3.formal_name !== 'Water Stamina')
        throw new Error('stage 3 does not carry both names: '
          + JSON.stringify(m3 && [m3.name, m3.formal_name]));
    } },
  { file: 'supabase_swim_passport_wording.sql',
    probe: () => {
      // The printed passport is the authority. These are the lines that
      // were wrong, taken from the PDF Anthony sent, not from the seed.
      const line = (label, n) =>
        q(`select t.name from grading_tasks t
             join grading_milestones m on m.id = t.milestone_id
             join grading_programs p on p.id = m.program_id
            where p.name='Swim Passport' and m.label='${label}' and t.sort_order=${n}`);
      for (const [label, n, want] of [
        ['A', 8, 'Water entry assisted'],
        ['A', 9, 'Water exit assisted'],
        // B is the band where a child stops being held. The seed had it
        // as nine assisted skills; the book has ten, four unassisted.
        ['B', 6, 'Roll unassisted, back to front & front to back'],
        ['B', 7, 'Wall grab, unassisted'],
        ['B', 8, 'Monkey crawl unassisted, on edge, 2 meters'],
        ['B', 9, 'Water entry, unassisted'],
        ['B',10, 'Water exit, unassisted'],
        ['1', 2, 'Front glide assisted, to wall, 2 meters'],
        ['2', 2, 'Front glide 5 meters'],
        ['3', 2, 'Swim on front 15 meters'],
        ['3', 7, 'Jump, swim, turn, swim, grab 10 meters'],
        ['3', 8, 'Swim, float, swim 25 meters'],
        ['4', 4, 'Back crawl swim 15 meters'],
        ['6', 4, 'Back crawl pull & flip turn, 2 x 25 meters']]) {
        const got = line(label, n);
        if (got !== want)
          throw new Error(`stage ${label} line ${n} reads ${JSON.stringify(got)}, `
            + `the passport prints ${JSON.stringify(want)}`);
      }
      // Level 2's missing line, in the position the book puts it.
      if (line('2', 6) !== 'Water exit independently')
        throw new Error('Level 2 still has no "Water exit independently" at 6: '
          + JSON.stringify(line('2', 6)));
      if (line('2', 10) !== 'Swim, float, swim 5 meters')
        throw new Error('the four lines below it did not move down: '
          + JSON.stringify(line('2', 10)));
      const counts = q(`select string_agg(x.label || ':' || x.n, ' ' order by x.level_no)
                          from (select m.label, m.level_no,
                                       (select count(*) from grading_tasks t
                                         where t.milestone_id = m.id and t.is_active)::text n
                                  from grading_milestones m
                                  join grading_programs p on p.id = m.program_id
                                 where p.name='Swim Passport' and m.is_active) x`);
      if (counts !== 'A:9 B:10 1:9 2:10 3:8 4:8 5:8 6:8')
        throw new Error('the stages do not hold what the passport prints: ' + counts);
      // Nothing left in two spellings, nothing left calling it Backstroke.
      if (q(`select count(*) from grading_tasks t
               join grading_milestones m on m.id=t.milestone_id
               join grading_programs p on p.id=m.program_id
              where p.name='Swim Passport' and t.name like '%metres%'`) !== '0')
        throw new Error('a task still spells it "metres" while the book says "meters"');
      if (q(`select count(*) from grading_tasks t
               join grading_milestones m on m.id=t.milestone_id
               join grading_programs p on p.id=m.program_id
              where p.name='Swim Passport' and t.name ~ '^Backstroke'`) !== '0')
        throw new Error('a stroke is still called Backstroke; the chart says Back crawl');

      // THE PROGRAMME GETS RENAMED. "Swim Passport" became "Star Swim
      // Passport" in the admin screen the same afternoon this file
      // first ran -- there is a Rename button right beside the name.
      // Matching on the name would have refused on the next run and
      // sent the reader to the seed file, which on a renamed programme
      // builds a SECOND passport beside the first. So the file finds it
      // by its stages, and this proves it.
      q(`update grading_programs set name = 'Star Swim Passport'
          where id = '${q(`select id from grading_programs where name='Swim Passport'`)}'`);
      const renamed = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
                         + path.join(WORK, 'supabase_swim_passport_wording.sql'));
      const back = () => q(`update grading_programs set name = 'Swim Passport'
                             where name = 'Star Swim Passport'`);
      if (renamed.status !== 0) {
        back();
        throw new Error('the file refuses once the syllabus is renamed: '
          + (renamed.stderr || '').trim().split('\n').filter(l => /ERROR/.test(l))
              .slice(0, 1).join(' '));
      }
      const stillThere = q(`select count(*) from grading_programs
                             where name in ('Swim Passport','Star Swim Passport')`);
      back();
      if (stillThere !== '1')
        throw new Error('a renamed run produced a second passport: ' + stillThere);

      // Running it twice must not insert the line twice or shift again.
      // This is the fault the guard exists for and it is cheap to prove
      // here, where the failure names the file, rather than at the end.
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
         + path.join(WORK, 'supabase_swim_passport_wording.sql'));
      if (q(`select count(*) from grading_tasks t
               join grading_milestones m on m.id=t.milestone_id
               join grading_programs p on p.id=m.program_id
              where p.name='Swim Passport' and m.label in ('B','2')`) !== '20')
        throw new Error('a second run changed B or Level 2 — the file is not re-runnable');
      // The print spells it "uassisted" on two Stage B lines. The
      // database must not carry the typo onto every phone.
      if (q(`select count(*) from grading_tasks t
               join grading_milestones m on m.id=t.milestone_id
               join grading_programs p on p.id=m.program_id
              where p.name='Swim Passport' and t.name like '%uassisted%'`) !== '0')
        throw new Error('the artwork\u2019s "uassisted" was copied into the database');

      // Entry moved above exit by moving the ROWS. Writing the new names
      // over the old positions would have been one line shorter and
      // quietly wrong -- a child ticked for getting out and not in would
      // come back ticked for getting in and not out. So: the ids must
      // have travelled with their skill.
      const idOf = (label, like) =>
        q(`select t.id from grading_tasks t
             join grading_milestones m on m.id = t.milestone_id
             join grading_programs p on p.id = m.program_id
            where p.name='Swim Passport' and m.label='${label}'
              and t.name like '${like}%'`);
      const at = (id) => q(`select sort_order from grading_tasks where id='${id}'`);
      for (const [label, lo, hi] of [['A', 8, 9], ['B', 9, 10]]) {
        const entry = idOf(label, 'Water entry');
        const exit  = idOf(label, 'Water exit');
        if (!entry || !exit) throw new Error('stage ' + label + ' lost a water line');
        if (at(entry) !== String(lo) || at(exit) !== String(hi))
          throw new Error('stage ' + label + ' does not read entry then exit: entry at '
            + at(entry) + ', exit at ' + at(exit));
      }

      // The order alone cannot tell a row-move from a rename in place:
      // both end with "Water entry" at 8. So put stage A back the way it
      // was, tick the entry line, run the file again, and see which skill
      // the tick is on afterwards. A rename hands it to the exit line.
      {
        const entry = idOf('A', 'Water entry'), exit = idOf('A', 'Water exit');
        q(`update grading_tasks set sort_order = 9,
                  name = 'Water entry parent & child together' where id='${entry}';
           update grading_tasks set sort_order = 8,
                  name = 'Water exit parent & child together'  where id='${exit}';
           insert into student_task_marks (student_id, task_id, marked_by_name)
             values ((select id from students limit 1), '${entry}', 'Coach Sally')`);
        psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
           + path.join(WORK, 'supabase_swim_passport_wording.sql'));
        const ticked = q(`select t.name from student_task_marks k
                            join grading_tasks t on t.id = k.task_id
                           where k.student_id = (select id from students limit 1)
                             and k.removed_at is null`);
        const moved = at(entry);
        // Cleared BEFORE the assertions, not after. An earlier probe in
        // this suite threw between its tick and its cleanup and left the
        // fixture dirty, which failed six later steps for a reason none
        // of them named.
        q(`delete from student_task_marks
            where student_id = (select id from students limit 1)`);
        if (ticked !== 'Water entry assisted')
          throw new Error('the tick was handed to another skill by the reorder: '
            + JSON.stringify(ticked));
        if (moved !== '8')
          throw new Error('the entry row did not move, it was renamed over');
      }
    } },
  { file: 'supabase_syllabus_switch.sql',
    probe: () => {
      // grading_ladder is SECURITY DEFINER and takes a student id with
      // no ownership check of its own. Left executable by PUBLIC it
      // would be a way to read any child's ticks with the anon key,
      // which is printed in every page we serve.
      for (const role of ['anon', 'authenticated']) {
        if (q(`select has_function_privilege('${role}', 'public.grading_ladder(uuid,uuid)', 'execute')`) !== 'f')
          throw new Error(role + ' can call grading_ladder directly, which reads any '
            + 'child’s progress without asking whose child it is');
      }
      // And the wrappers still work, which is what proves the revoke did
      // not simply break the feature.
      if (q(`select has_function_privilege('authenticated', 'public.student_grading(uuid)', 'execute')`) !== 't')
        throw new Error('the revoke took student_grading with it');

      const sp  = q(`select id from grading_programs where name='Swim Passport'`);
      const mas = q(`select id from grading_programs where name='MAS BADGES'`);
      const stu = q(`select id from students limit 1`);
      const was = q(`select grading_program_id from scheduler_lesson_types limit 1`);
      q(`update scheduler_lesson_types set grading_program_id='${sp}'`);

      // ── 1. The word, and nothing but the word ──────────────────────
      // Aimed at an id that does not exist, deliberately. The first
      // draft of this pointed the capitals-and-spaces case at the real
      // Swim Passport, which at that moment had no ticks on it -- so the
      // assertion passed by DELETING THE SYLLABUS, and every step after
      // it failed. A test for a confirmation has to be written so that
      // the confirmation succeeding is not a catastrophe.
      const ghost = q(`select gen_random_uuid()`);
      if (q(`select delete_grading_program('${sp}','yes')->>'error'`)
            !== 'Type the word delete to confirm.')
        throw new Error('a syllabus was deletable without typing the word');
      if (q(`select delete_grading_program('${sp}','')->>'error'`)
            !== 'Type the word delete to confirm.')
        throw new Error('an empty confirmation got past the guard');
      // Typed in a hurry is still typed. " Delete " is the word, and
      // getting as far as "no such syllabus" is how we know it was read.
      if (q(`select delete_grading_program('${ghost}',' Delete ')->>'error'`)
            !== 'No such syllabus.')
        throw new Error('the word was rejected over capitals and spaces, '
          + 'which teaches people the confirmation is broken');
      if (q(`select count(*) from grading_programs where id='${sp}'`) !== '1')
        throw new Error('the word tests deleted the syllabus they were testing');

      // ── 2. Usage names what is pointed at it, and does not gate ────
      let u = JSON.parse(q(`select grading_program_usage('${sp}')`));
      if (!Array.isArray(u.lesson_types) || u.lesson_types.length < 1)
        throw new Error('usage did not name the lesson type using this syllabus: '
          + JSON.stringify(u));
      if (u.swimmers !== 0 || u.deletable !== true)
        throw new Error('an untaught syllabus is reported as in use: '
          + JSON.stringify([u.swimmers, u.deletable]));

      // ── 3. One tick and it is a record, not a draft ────────────────
      q(`insert into student_task_marks (student_id, task_id, marked_by_name)
           select '${stu}', t.id, 'Coach Sally' from grading_tasks t
            join grading_milestones m on m.id = t.milestone_id
           where m.program_id='${sp}' and m.label='A' and t.sort_order=1`);
      u = JSON.parse(q(`select grading_program_usage('${sp}')`));
      if (u.swimmers !== 1 || u.deletable !== false)
        throw new Error('a syllabus a child has been assessed on is still deletable');
      const refused = q(`select delete_grading_program('${sp}','delete')->>'error'`);
      if (!/1 swimmer\(s\) have progress/.test(refused || ''))
        throw new Error('the refusal does not say who it is protecting: '
          + JSON.stringify(refused));
      if (q(`select count(*) from grading_programs where id='${sp}'`) !== '1')
        throw new Error('it refused and deleted it anyway');

      // ── 4. Moving syllabus keeps the old one, in full ──────────────
      q(`update scheduler_lesson_types set grading_program_id='${mas}'`);
      const moved = JSON.parse(q(`select student_grading('${stu}')`));
      if (moved.program.name !== 'MAS BADGES')
        throw new Error('the swimmer did not move: ' + moved.program.name);
      if (!Array.isArray(moved.previous) || moved.previous.length !== 1)
        throw new Error('the syllabus they came off is not carried: '
          + JSON.stringify(moved.previous && moved.previous.length));
      const prev = moved.previous[0];
      if (prev.name !== 'Swim Passport')
        throw new Error('the wrong syllabus is remembered: ' + prev.name);
      if (!prev.last_seen)
        throw new Error('no date on the previous syllabus, so the app cannot say when');
      const pa = (prev.milestones || []).find(m => m.label === 'A');
      if (!pa || pa.done !== 1 || pa.total !== 9)
        throw new Error('the previous ladder lost its ticks: '
          + JSON.stringify(pa && [pa.done, pa.total]));
      if (!(pa.tasks || []).some(t => t.done))
        throw new Error('the tick is not readable on the stage it was made against');
      // Printed order, not done-first: a parent follows the book.
      if (pa.tasks[0].name !== 'Blow bubbles on surface, assisted')
        throw new Error('the previous ladder is not in printed order: '
          + pa.tasks[0].name);

      // ── 5. Reinstating it removes the remark, with nothing to undo ──
      q(`update scheduler_lesson_types set grading_program_id='${sp}'`);
      const back = JSON.parse(q(`select student_grading('${stu}')`));
      if (back.program.name !== 'Swim Passport')
        throw new Error('the swimmer did not come back');
      if ((back.previous || []).length !== 0)
        throw new Error('the old syllabus is still announced after it was reinstated: '
          + JSON.stringify(back.previous.map(p => p.name)));
      // And the current ladder is in printed order too.
      const cur = back.milestones.find(m => m.label === 'A');
      if (cur.tasks[0].name !== 'Blow bubbles on surface, assisted')
        throw new Error('the current ladder reorders itself around what is done');

      // ── 6. A syllabus nobody has used does delete ──────────────────
      q(`insert into grading_programs (name, sort_order) values ('Scratch Syllabus', 99);
         insert into grading_milestones (program_id, level_no, name)
           select id, 1, 'Scratch Stage' from grading_programs where name='Scratch Syllabus';
         insert into grading_tasks (milestone_id, name, sort_order)
           select m.id, 'Scratch Task', 1 from grading_milestones m
            join grading_programs p on p.id = m.program_id
           where p.name='Scratch Syllabus'`);
      const scr = q(`select id from grading_programs where name='Scratch Syllabus'`);
      const gone = JSON.parse(q(`select delete_grading_program('${scr}','delete')`));
      if (gone.ok !== true || gone.stages !== 1 || gone.tasks !== 1)
        throw new Error('deleting an unused syllabus did not work: ' + JSON.stringify(gone));
      if (q(`select count(*) from grading_programs where name='Scratch Syllabus'`) !== '0')
        throw new Error('it reported success and left the row');
      if (q(`select count(*) from grading_milestones where program_id='${scr}'`) !== '0')
        throw new Error('the stages outlived the syllabus');

      // ── 7. The way Anthony actually runs it: no JWT ────────────────
      // The Supabase SQL editor carries no token, so is_website_login()
      // and can_write_office() are both false. Every gate in this file
      // refuses there, which is correct -- and the file's own confirm
      // block has to read as "refused", not as "this is broken". The
      // first version of that block expected one exact sentence, got
      // the other correct refusal, and told him not to ship working
      // code. So: reproduce the editor here.
      // Restored in a finally, not after the assertions. The first
      // version of this threw on a sabotage run and left the database
      // with no website login and a tick on a fixture other steps read,
      // which failed three later steps for reasons none of them named.
      try {
      q(`create or replace function is_website_login() returns boolean
           language sql stable as $f$ select false $f$;
         update _test_state set office = false`);
      const noJwt = q(`select delete_grading_program('${sp}','yes')->>'error'`);
      if (noJwt !== 'Not allowed.')
        throw new Error('without a login the delete said: ' + JSON.stringify(noJwt));
      const usageOut = JSON.parse(q(`select grading_program_usage('${sp}')`));
      if (usageOut.ok !== false)
        throw new Error('usage answered a caller with no website login');
      // THE FILE ITSELF, run again with no login, and its real output
      // read. An earlier version of this check re-typed row 2's CASE
      // into the test and asserted on the copy -- which passed happily
      // while the file said something else entirely. A confirm block is
      // only checked by running the confirm block.
      const out = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f `
                     + path.join(WORK, 'supabase_syllabus_switch.sql'));
      const said = (out.stdout || '') + (out.stderr || '');
      if (out.status !== 0)
        throw new Error('the file will not install without a website login: '
          + said.trim().split('\n').slice(-2).join(' | '));
      if (/DID NOT REFUSE/.test(said))
        throw new Error('the confirm block cries wolf in the SQL editor — it reads '
          + 'as a failure while the guards are doing their job');
      if (!/refused outright/.test(said))
        throw new Error('the confirm block does not report the refusal it got: '
          + said.replace(/\n/g, ' | ').slice(0, 400));
      if (!/Swim Passport/.test(said))
        throw new Error('the usage row does not name the syllabuses: '
          + said.replace(/\n/g, ' | ').slice(0, 400));
      } finally {
        q(`create or replace function is_website_login() returns boolean
             language sql stable as $f$ select true $f$;
           update _test_state set office = true;
           delete from student_task_marks where student_id='${stu}';
           update scheduler_lesson_types set grading_program_id='${was}'`);
      }
      if (q(`select count(*) from student_task_marks where removed_at is null`) !== '0')
        throw new Error('this probe left ticks behind and the steps after it '
          + 'will assert against a dirty fixture');
    } },
  { file: 'supabase_swim_starters_split.sql',
    probe: () => {
      // Installed HERE, after the bands file has folded Swim Starters
      // back in, because that is the database Anthony is running it
      // against. Probed on the state it leaves behind.
      const stages = (name) => q(`select coalesce(string_agg(
             coalesce(m.label, m.level_no::text), ',' order by m.level_no), '')
           from grading_programs p join grading_milestones m on m.program_id = p.id
          where p.name = '${name}'`);
      if (stages('Swim Starters') !== 'A,B')
        throw new Error('Swim Starters does not hold exactly A and B: '
          + JSON.stringify(stages('Swim Starters')));
      const pass = q(`select p.name from grading_programs p
                        join grading_milestones m on m.program_id = p.id
                       where m.label = '6' limit 1`);
      if (stages(pass) !== '1,2,3,4,5,6')
        throw new Error('the Passport is not 1 to 6 with no gap: '
          + JSON.stringify(stages(pass)));
      // Renumbering is where this goes wrong silently: a descending loop
      // collides with the (program_id, level_no) unique index on its
      // first row, and an off-by-one leaves a gap nothing complains
      // about until a parent sees two stages called the same thing.
      const lv = q(`select coalesce(string_agg(m.level_no::text, ',' order by m.level_no), '')
                      from grading_programs p join grading_milestones m on m.program_id = p.id
                     where p.name = '${pass}'`);
      if (lv !== '1,2,3,4,5,6')
        throw new Error('the level numbers are ' + JSON.stringify(lv));

      // Swim Starters was turned off by the bands file. A revived
      // syllabus nobody can point a lesson type at is no use.
      if (q(`select is_active::text from grading_programs where name='Swim Starters'`) !== 'true')
        throw new Error('Swim Starters is still switched off');
      // And there must be ONE of it: the bands file leaves the row
      // behind on purpose, so creating a second with the same name is
      // the easy mistake.
      if (q(`select count(*) from grading_programs where name='Swim Starters'`) !== '1')
        throw new Error('there is more than one syllabus called Swim Starters');

      // The bands that were right stay; the one that was the whole
      // syllabus goes, or the name is printed twice on a two-stage
      // ladder.
      const bands = q(`select coalesce(string_agg(distinct coalesce(m.band,'—'), ',' order by coalesce(m.band,'—')), '')
                         from grading_programs p join grading_milestones m on m.program_id = p.id
                        where p.name = '${pass}'`);
      if (bands !== 'Swim Basics,Swim Strokes')
        throw new Error('the Passport bands are ' + JSON.stringify(bands));
      if (q(`select count(*) from grading_programs p join grading_milestones m on m.program_id=p.id
              where p.name='Swim Starters' and m.band is not null`) !== '0')
        throw new Error('Swim Starters still carries a band, so its name is printed twice');

      // NOTHING A COACH TICKED IS LOST is the promise in the header,
      // and the whole file is a pile of UPDATEs that could break it.
      const stu = q(`select id from students limit 1`);
      const msA = q(`select m.id from grading_programs p join grading_milestones m on m.program_id=p.id
                      where p.name='Swim Starters' and m.label='A'`);
      const task = q(`select id from grading_tasks where milestone_id='${msA}' and is_active limit 1`);
      if (task) {
        q(`insert into student_task_marks (student_id, task_id, marked_by_name)
             values ('${stu}', '${task}', 'probe')`);
        try {
          const held = q(`select count(*) from student_task_marks k
                            join grading_tasks t on t.id = k.task_id
                            join grading_milestones m on m.id = t.milestone_id
                            join grading_programs p on p.id = m.program_id
                           where k.student_id='${stu}' and k.removed_at is null
                             and p.name='Swim Starters'`);
          if (held !== '1')
            throw new Error('a tick on stage A does not read back under Swim Starters');
        } finally {
          q(`delete from student_task_marks where student_id='${stu}' and task_id='${task}'`);
        }
      }

      // THE CORRUPTION PATH, run for real. Re-running the passport
      // seeder after the split used to decide the ladder was missing --
      // its "already done?" check was pinned to level_no 8, and the
      // split renumbers the top stage to 6 -- so it deleted the six
      // stages that were there and seeded eight fresh ones beside the
      // two that had moved. Two stage As, one holding every tick and
      // one empty, and nothing on screen to tell them apart.
      const seeder = fs.readFileSync(
        path.join(ROOT, 'supabase_swim_passport_syllabus.sql'), 'utf8');
      q(seeder);
      if (stages('Swim Starters') !== 'A,B')
        throw new Error('re-seeding the passport changed Swim Starters to '
          + JSON.stringify(stages('Swim Starters')));
      if (stages(pass) !== '1,2,3,4,5,6')
        throw new Error('re-seeding the passport put stages back on it: '
          + JSON.stringify(stages(pass)));
      if (q(`select count(*) from grading_milestones m
               join grading_programs p on p.id = m.program_id
              where m.label = 'A' and p.syllabus_name = 'Swim Passport'`) !== '1')
        throw new Error('there is now more than one stage A under this passport, '
          + 'and only one of them has the ticks');

      // The lesson types move with it. This is done inside the file
      // rather than left as a note at the bottom, because the last time
      // it was left as a note it was never done: Swim Starters sat with
      // nobody pointed at it until the bands file folded it back in.
      const splitSql = fs.readFileSync(
        path.join(ROOT, 'supabase_swim_starters_split.sql'), 'utf8');
      const startId = q(`select id from grading_programs where name='Swim Starters'`);
      const passId = q(`select id from grading_programs where name='${pass}'`);
      q(`insert into scheduler_lesson_types (name, grading_program_id, sort_order)
           values ('Toddler Group', '${passId}', 91),
                  ('LTS Adult', '${passId}', 92)`);
      try {
        q(splitSql);
        const where = (n) => q(`select coalesce(p.name, 'NONE') from scheduler_lesson_types lt
                                  left join grading_programs p on p.id = lt.grading_program_id
                                 where lt.name = '${n}'`);
        if (where('Toddler Group') !== 'Swim Starters')
          throw new Error('a toddler lesson type was left on the six-stage ladder: '
            + where('Toddler Group') + ' — which is the whole thing this file is for');
        if (where('LTS Adult') !== pass)
          throw new Error('a Learn to Swim lesson type was dragged onto the toddler '
            + 'ladder: ' + where('LTS Adult'));
      } finally {
        q(`delete from scheduler_lesson_types where name in ('Toddler Group', 'LTS Adult')`);
      }
      void startId;

      // It re-creates no function. That is the reason this file exists
      // instead of re-running the October one, which would roll
      // student_grading() back four generations in silence.
      const src = fs.readFileSync(path.join(ROOT, 'supabase_swim_starters_split.sql'), 'utf8');
      if (/create\s+(or\s+replace\s+)?function/i.test(src))
        throw new Error('this file now creates a function, which is exactly what it '
          + 'exists not to do — a later file owns every one of them');
      // And the proof that matters: the newest student_grading is still
      // the one installed.
      if (!/'previous'/.test(q(`select prosrc from pg_proc where proname='student_grading'`)))
        throw new Error('student_grading has lost its previous-syllabus key, so '
          + 'something in this file rolled it back');
    } },
  { file: 'supabase_syllabus_no_parent_wording.sql',
    probe: () => {
      // The printed passport stopped describing A and B as parent-and-
      // child lessons; the database had not. A coach's pad and a
      // family's phone were describing a lesson Star Swim does not
      // teach.
      const stillSays = q(`select coalesce(string_agg(x.what, ' | '), '') from (
          select 'task: ' || t.name as what from grading_tasks t where t.name ilike '%parent%'
          union all
          select 'stage: ' || m.name from grading_milestones m
           where m.name ilike '%parent%' or coalesce(m.description,'') ilike '%parent%'
          union all
          select 'syllabus: ' || p.name from grading_programs p
           where coalesce(p.subtitle,'') ilike '%parent%'
              or coalesce(p.description,'') ilike '%parent%'
              or coalesce(p.syllabus_note,'') ilike '%parent%') x`);
      if (stillSays)
        throw new Error('something a coach or a family reads still names a parent: '
          + stillSays);

      // A tick hangs off the task's id, not its wording, so renaming one
      // cannot lose a mark. Proved rather than asserted.
      const t = q(`select id from grading_tasks where name ilike 'Water e%assisted%' limit 1`);
      if (!t) throw new Error('the entry/exit tasks are not named as the passport prints them');
      const stu = q(`select id from students limit 1`);
      q(`insert into student_task_marks (student_id, task_id, marked_by_name)
           values ('${stu}', '${t}', 'probe')`);
      try {
        q(`update grading_tasks set name = 'Water entry parent & child together'
            where id='${t}'`);
        const sql = fs.readFileSync(
          path.join(ROOT, 'supabase_syllabus_no_parent_wording.sql'), 'utf8');
        q(sql);
        const after = q(`select name from grading_tasks where id='${t}'`);
        if (/parent/i.test(after))
          throw new Error('re-running the file did not catch the old wording: ' + after);
        const kept = q(`select count(*) from student_task_marks
                         where task_id='${t}' and removed_at is null`);
        if (kept !== '1')
          throw new Error('renaming a task lost its tick, which is the one thing '
            + 'this must never do');
      } finally {
        q(`delete from student_task_marks where student_id='${stu}' and task_id='${t}'`);
      }
    } },
  { file: 'supabase_grading_roster_date.sql',
    probe: () => {
      // The hand-off file: it re-creates my_roster_grading on its own,
      // so a database already carrying the broken one is fixed without
      // re-running supabase_grading_coach.sql (which would also put the
      // older mark_grading_task back).
      // The FILTER, not the words. Looking for the column name anywhere
      // in the body matched the comment that explains the fix, so a
      // correct install reported itself broken -- and the file's own
      // confirm block had the same flaw, which would have told Anthony
      // the fix had not taken.
      if (/session_date\s+between/.test(q(`select prosrc from pg_proc
                                           where proname='my_roster_grading'`)))
        throw new Error('the file left the session_date filter in place');
      const SID = '22222222-2222-2222-2222-222222222222';
      rosterCoachToClass(SID, 3);
      const from = q(`select date_trunc('week', current_date)::date`);
      q(`update _test_state set office = false`);
      let row, outside;
      try {
        row = q(`select program_name || '|' || coalesce(level_no::text,'-')
                   || '|' || levels_total
                   from my_roster_grading('${from}', '${from}'::date + 6)`);
        // A class outside the week must not bring a badge with it.
        q(`update weekly_sessions set week_start_date = date_trunc('week', current_date)::date + 21
            where id='${SID}'`);
        outside = q(`select count(*) from my_roster_grading('${from}', '${from}'::date + 6)`);
      } finally {
        q(`update _test_state set office = true`);
        unrosterCoach(SID);
      }
      if (!row || !/\|/.test(row))
        throw new Error('a rostered coach still gets no badge: ' + JSON.stringify(row));
      if (outside !== '0')
        throw new Error('a class three weeks away was counted as this week, so the '
          + 'date filter is not filtering: ' + outside);
    } },
  { file: 'supabase_grading_marked_by.sql',
    probe: () => {
      const stu = q(`select id from students limit 1`);
      const task = q(`select t.id from grading_tasks t
                        join grading_milestones m on m.id = t.milestone_id
                        join grading_programs p on p.id = m.program_id
                       where p.id = (select grading_program_id
                                       from scheduler_lesson_types
                                      where grading_program_id is not null limit 1)
                       order by m.level_no, t.sort_order limit 1`);
      const crew = q(`select id from admin_employees where full_name='Coach Sally'`);
      const asWho = () => q(`select acting_person_name()`);
      try {
        // 1. A coach on the phone: their employee record.
        q(`update _test_state set crew='${crew}', app_user=null`);
        if (asWho() !== 'Coach Sally')
          throw new Error('a rostered coach is not named by their employee record: '
            + asWho());

        // 2. An instructor signed in at a desk instead. Same human, no
        //    crew id on this login, so the scheduler seat answers.
        q(`insert into app_users (display_name) values ('Front Desk')
             returning id`);
        const deskUid = q(`select id from app_users where display_name='Front Desk'`);
        q(`insert into scheduler_instructors (name, app_user_id)
             values ('Tony Instructor', '${deskUid}')`);
        q(`update _test_state set crew=null, app_user='${deskUid}'`);
        if (asWho() !== 'Tony Instructor')
          throw new Error('an instructor at a desk is not named by their seat: ' + asWho());

        // 3. The office: a website seat that is nobody's instructor.
        q(`insert into app_users (display_name) values ('Anthony')`);
        const officeUid = q(`select id from app_users where display_name='Anthony'`);
        q(`update _test_state set app_user='${officeUid}'`);
        if (asWho() !== 'Anthony')
          throw new Error('the office is still anonymous: ' + JSON.stringify(asWho())
            + ' — this is the whole point of the file');
        if (asWho() === 'the office')
          throw new Error('still the old placeholder');

        // 4. No login at all: the SQL editor. Named, but not as a person.
        q(`update _test_state set crew=null, app_user=null`);
        if (asWho() !== 'Star Swim')
          throw new Error('with no login it should fall back to Star Swim, got ' + asWho());

        // 5. And the tick itself carries it. The function could resolve
        //    the name perfectly and still store the old one.
        q(`update _test_state set app_user='${officeUid}'`);
        const out = JSON.parse(q(`select mark_grading_task('${stu}','${task}',true)`));
        if (out.ok !== true) throw new Error('the tick was refused: ' + JSON.stringify(out));
        if (out.by !== 'Anthony')
          throw new Error('the reply does not say who: ' + JSON.stringify(out.by));
        const stored = q(`select marked_by_name from student_task_marks
                           where student_id='${stu}' and task_id='${task}'
                             and removed_at is null`);
        if (stored !== 'Anthony')
          throw new Error('the mark was stored as ' + JSON.stringify(stored));

        // Un-ticking records who withdrew it, by the same rule.
        q(`update _test_state set app_user='${deskUid}'`);
        q(`select mark_grading_task('${stu}','${task}',false)`);
        const undone = q(`select removed_by_name from student_task_marks
                           where student_id='${stu}' and task_id='${task}'`);
        if (undone !== 'Tony Instructor')
          throw new Error('the withdrawal names nobody: ' + JSON.stringify(undone));
      } finally {
        q(`delete from student_task_marks where student_id='${stu}';
           delete from scheduler_instructors;
           delete from app_users;
           update _test_state set crew='${crew}', app_user=null`);
      }
    } },
  { file: 'supabase_grading_roster_identity.sql',
    probe: () => {
      // THE BUG THIS FILE IS FOR. my_roster_grading decided whose
      // children to badge with
      //
      //     si.instructor_id = v_me
      //
      // where instructor_id is a scheduler_instructors id and v_me is an
      // admin_employees id. Two id spaces, joined by
      // scheduler_instructors.crew_id, compared directly. Never true. So
      // every coach got an empty answer, which means "nobody here is on
      // a syllabus" -- a normal thing to be told -- and nothing anywhere
      // said a word for a week.
      const src = q(`select prosrc from pg_proc where proname='my_roster_grading'`);
      if (!/get_my_session_roster/.test(src))
        throw new Error('it no longer asks the roster who the coach is, so it is '
          + 'deciding that for itself again — which is the bug');
      if (/instructor_id\s*=\s*v_me/.test(src))
        throw new Error('the crew-id-against-timetable-id comparison is back');

      const SID = '44444444-4444-4444-4444-444444444444';
      rosterCoachToClass(SID, 2);
      q(`update _test_state set office = false`);
      let mine, unlinked, rejected = false;
      try {
        mine = q(`select count(*) from my_roster_grading(
                    date_trunc('week', current_date)::date,
                    date_trunc('week', current_date)::date + 6)`);
        // Unlink the coach from their crew record and the badges must go
        // — that link is the whole of the question this function asks.
        q(`update scheduler_instructors set crew_id = null where id='${TEST_INSTRUCTOR}'`);
        unlinked = q(`select count(*) from my_roster_grading(
                        date_trunc('week', current_date)::date,
                        date_trunc('week', current_date)::date + 6)`);
        // And the database itself must refuse the shape the old probe
        // used. If this insert succeeds, the fixture has stopped telling
        // the two ids apart and the test above proves nothing.
        try {
          q(`insert into session_instructors (session_id, instructor_id)
               values ('${SID}', (select crew from _test_state))`);
        } catch (e) { rejected = true; }
      } finally {
        q(`update _test_state set office = true`);
        unrosterCoach(SID);
        q(`delete from scheduler_instructors where id='${TEST_INSTRUCTOR}'`);
      }
      if (mine !== '1')
        throw new Error('a coach properly linked to their timetable row and rostered '
          + 'to a class with a graded swimmer got ' + mine + ' badges');
      if (unlinked !== '0')
        throw new Error('a coach with no crew link still got ' + unlinked
          + ' badges, so the link is not what is being checked');
      if (!rejected)
        throw new Error('a crew id went into session_instructors.instructor_id without '
          + 'complaint — the fixture no longer models the two id spaces, and the '
          + 'assertions above are worth nothing');

      if (q(`select has_function_privilege('authenticated',
               'public.my_roster_grading(date,date)', 'execute')`) !== 't')
        throw new Error('re-creating it lost the grant the coach app signs in with');
      if (q(`select has_function_privilege('anon',
               'public.my_roster_grading(date,date)', 'execute')`) === 't')
        throw new Error('anon can read the roster, and the anon key is in every page');
    } },
  { file: 'supabase_syllabus_task_videos.sql',
    probe: () => {
      const task = q(`select id from grading_tasks where is_active limit 1`);
      const stu  = q(`select id from students limit 1`);
      // A link with no scheme becomes a relative one and lands whoever
      // taps it on a 404 inside our own app -- a broken reference that
      // looks like a working one.
      let refused = false;
      try { q(`update grading_tasks set video_url='youtube.com/watch?v=x' where id='${task}'`); }
      catch (e) { refused = true; }
      if (!refused)
        throw new Error('an address with no http:// was accepted');
      try {
        q(`update grading_tasks set video_url='https://youtu.be/abc123' where id='${task}'`);
        // The ladder is where every screen gets its task list from, so
        // this one read covers the coaches' pad, the office panel and
        // the parent app at once.
        const got = q(`select t->>'video'
                         from jsonb_array_elements(
                                (select ms->'tasks' from jsonb_array_elements(
                                   grading_ladder('${stu}',
                                     (select m.program_id from grading_milestones m
                                       join grading_tasks t2 on t2.milestone_id = m.id
                                      where t2.id='${task}'))) ms
                                  where ms->'tasks' @> '[{"id":"${task}"}]'::jsonb)) t
                        where t->>'id' = '${task}'`);
        if (got !== 'https://youtu.be/abc123')
          throw new Error('the ladder does not hand the link out: ' + JSON.stringify(got));
        // Last key, not first. A phone running last month's build reads
        // these by key and ignores one it does not know -- but only
        // because nothing before it moved.
        const keys = q(`select string_agg(k, ',') from (
                          select jsonb_object_keys(t) k from jsonb_array_elements(
                            (select ms->'tasks' from jsonb_array_elements(
                               grading_ladder('${stu}',
                                 (select m.program_id from grading_milestones m
                                   join grading_tasks t2 on t2.milestone_id = m.id
                                  where t2.id='${task}'))) ms
                              where ms->'tasks' @> '[{"id":"${task}"}]'::jsonb)) t
                          where t->>'id' = '${task}') x`);
        for (const want of ['id', 'name', 'done', 'marked_at', 'marked_by', 'video'])
          if (!String(keys).split(',').includes(want))
            throw new Error('the task object lost the key ' + want + ': ' + keys);
      } finally {
        q(`update grading_tasks set video_url = null where id='${task}'`);
      }
      // A task with no video says so with a null, not by leaving the key
      // out: a client that tests for the key would then think the whole
      // feature was missing.
      const none = q(`select (t ? 'video')::text from jsonb_array_elements(
                        (select ms->'tasks' from jsonb_array_elements(
                           grading_ladder('${stu}',
                             (select m.program_id from grading_milestones m
                               join grading_tasks t2 on t2.milestone_id = m.id
                              where t2.id='${task}'))) ms
                          where ms->'tasks' @> '[{"id":"${task}"}]'::jsonb)) t
                       where t->>'id' = '${task}'`);
      if (none !== 'true')
        throw new Error('a task with no video drops the key entirely');

      // It reads a student id and does no ownership check of its own.
      if (q(`select has_function_privilege('anon',
               'public.grading_ladder(uuid,uuid)', 'execute')`) === 't')
        throw new Error('anon can call grading_ladder — that is every child\'s '
          + 'ticks to anyone holding the anon key, which is in every page we serve');
      if (q(`select has_function_privilege('service_role',
               'public.grading_ladder(uuid,uuid)', 'execute')`) !== 't')
        throw new Error('service_role lost it, so the Edge Functions answer '
          + '"we could not check that just now"');
    } },
  { file: 'supabase_syllabus_icons_check.sql',
    probe: () => {
      // Read-only: it creates nothing. What is worth checking is that
      // its verdicts are right, because the whole point of the file is
      // to tell Anthony which roundel will not load and why.
      //
      // The file itself is run, not a re-typed copy of its query. An
      // earlier test in this suite asserted on a copy of a CASE block
      // and passed while the file said something else.
      const sql = fs.readFileSync(path.join(ROOT, 'supabase_syllabus_icons_check.sql'), 'utf8');
      const ms = q(`select id from grading_milestones order by level_no limit 3`).split('\n');
      if (ms.length < 3) throw new Error('the fixture has fewer than three stages to mark up');
      // Put back exactly what was there. Three stages in the Swim
      // Passport carry real artwork and later steps read it; a probe
      // that tidies up by setting null is a probe that breaks the
      // steps after it for reasons that look nothing like its own.
      const was = ms.map(id => [id,
        q(`select coalesce(icon_path, '') from grading_milestones where id='${id}'`)]);
      try {
        q(`update grading_milestones set icon_path='/badges/ss-a-water-discovery.png' where id='${ms[0]}';
           update grading_milestones set icon_path='ss-a-water-discovery.png'          where id='${ms[1]}';
           update grading_milestones set icon_path='/badges/not-a-real-file.png'       where id='${ms[2]}'`);
        const out = q(sql);
        const line = (needle) => out.split('\n').filter(l => l.indexOf(needle) >= 0)[0] || '';
        const good = line('/badges/ss-a-water-discovery.png');
        const bucket = line('|ss-a-water-discovery.png|');
        const missing = line('not-a-real-file.png');
        if (!/fine — a file the website ships/.test(good))
          throw new Error('a path that IS shipped was not called fine: ' + good);
        // THE ONE THAT MATTERS. The same filename without the leading
        // slash is looked for in the Storage bucket instead, and loads
        // for nobody. One character, invisible in the admin screen.
        if (!/grading-icons/.test(bucket) || !/leading \/badges\//.test(bucket))
          throw new Error('a bare filename was not called out as a bucket key: ' + bucket);
        if (!/NOT IN \/badges\//.test(missing))
          throw new Error('a /badges/ path that is not in /badges/ was not flagged: ' + missing);
        // And a stage with no artwork is not reported as a fault: most
        // of them have none, and a check that cries wolf gets ignored.
        q(`update grading_milestones set icon_path = null where id='${ms[0]}'`);
        const none = q(sql).split('\n').filter(l => l.indexOf('|—|') >= 0)[0] || '';
        if (!/fine — no artwork/.test(none))
          throw new Error('a stage with no roundel was reported as a problem: ' + none);
      } finally {
        q(was.map(([id, v]) => `update grading_milestones set icon_path = `
            + (v ? `'${v.replace(/'/g, "''")}'` : 'null')
            + ` where id='${id}'`).join(';\n'));
      }
    } },
  { file: 'supabase_view_security_invoker.sql',
    probe: () => {
      // THE BELIEF THAT WAS WRONG, written down in the migration as a
      // comment and never executed:
      //
      //   "Views inherit the RLS of their base tables (they are not
      //    SECURITY DEFINER), so a worker reading these sees only their
      //    own shifts."
      //
      // They do not. A view reads its base tables as the view's OWNER,
      // and the owner is not subject to row security. So My summary
      // handed every signed-in coach every other coach's hours.
      //
      // The views themselves are not installed here -- they come from
      // the attendance and leave migrations, which this suite does not
      // run -- so what is proved is the mechanism and the standing
      // check, which is what would have caught it.
      q(`drop view if exists _probe_invoker; drop view if exists _probe_plain;
         drop table if exists _probe_rows; drop role if exists ssb_probe;
         create role ssb_probe nologin;
         create table _probe_rows (owner_name text, note text);
         insert into _probe_rows values ('somebody else', 'their hours');
         alter table _probe_rows enable row level security;
         create policy own on _probe_rows for select
           using (owner_name = current_user);
         create view _probe_plain as select * from _probe_rows;
         create view _probe_invoker with (security_invoker = true)
           as select * from _probe_rows;
         grant usage on schema public to ssb_probe;
         grant select on _probe_rows, _probe_plain, _probe_invoker to ssb_probe`);
      let plain, invoker;
      try {
        plain   = q(`set role ssb_probe; select count(*) from _probe_plain`);
        invoker = q(`set role ssb_probe; select count(*) from _probe_invoker`);
      } finally {
        q(`drop view if exists _probe_invoker; drop view if exists _probe_plain;
           drop table if exists _probe_rows;
           revoke usage on schema public from ssb_probe;
           drop role if exists ssb_probe`);
      }
      if (plain !== '1')
        throw new Error('a plain view suddenly respects row security — if that is '
          + 'true on this server the whole file is unnecessary, so check it rather '
          + 'than deleting this test: ' + plain);
      if (invoker !== '0')
        throw new Error('security_invoker did not apply the policy: ' + invoker
          + ' — this is the setting the fix depends on');

      // The standing check, and the one that catches the NEXT one: a
      // view over a per-person table that forgets this setting leaks
      // every row and looks completely normal doing it.
      const ALLOWED_OWNER_RIGHTS = ['public_schedule_preview'];
      const offenders = [];
      for (const f of fs.readdirSync(ROOT).filter(n => /^supabase_.*\.sql$/.test(n))) {
        // Comment lines go first. The explanatory note above
        // v_leave_balances begins "-- create or replace view can add
        // columns at the end", and the scanner read "can" as a view
        // nobody had secured — a check that cries wolf is a check that
        // gets switched off.
        const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
          .replace(/^[ \t]*--.*$/gm, '');
        const re = /create\s+(?:or\s+replace\s+)?view\s+([a-z_][a-z0-9_]*)([\s\S]{0,120})/gi;
        let m;
        while ((m = re.exec(text))) {
          const name = m[1].toLowerCase();
          if (ALLOWED_OWNER_RIGHTS.includes(name)) continue;
          if (!/security_invoker\s*=\s*true/i.test(m[2]))
            offenders.push(f + ' → ' + name);
        }
      }
      if (offenders.length)
        throw new Error('view(s) created without security_invoker, so row security on '
          + 'their base tables will not be consulted and every reader gets every row: '
          + offenders.join(', ') + '. Add `with (security_invoker = true)`, or add the '
          + 'name to ALLOWED_OWNER_RIGHTS here with a reason if it is meant to run as '
          + 'its owner the way the public timetable does.');
    } },
  { file: 'supabase_syllabus_on_package.sql',
    probe: () => {
      const PKG  = '55555555-5555-5555-5555-555555555555';
      const PKG2 = '66666666-6666-6666-6666-666666666666';
      const stu = q(`select id from students limit 1`);
      const lt  = q(`select id from scheduler_lesson_types
                      where grading_program_id is not null limit 1`);
      if (!lt) throw new Error('no graded lesson type in the fixture, so there is '
        + 'nothing to prove the fallback against');
      const was  = q(`select grading_program_id from scheduler_lesson_types where id='${lt}'`);
      const wasName = q(`select name from grading_programs where id='${was}'`);
      // Any other syllabus will do. Named by lookup rather than by
      // string so a rename somewhere else cannot quietly turn this probe
      // into a comparison of two nulls.
      const other = q(`select id from grading_programs where id <> '${was}'
                        order by sort_order nulls last, name limit 1`);
      const otherName = q(`select name from grading_programs where id='${other}'`);
      if (!other) throw new Error('only one syllabus exists, so nothing here can move');
      const prog = () => q(`select student_grading('${stu}')->'program'->>'name'`);
      const rerun = () => {
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
                       + path.join(WORK, 'supabase_syllabus_on_package.sql'));
        if (r.status !== 0)
          throw new Error('the file does not survive a second run: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
      };

      try {
        // ── 1. The column, and the key that keeps it honest ──────────
        if (q(`select count(*) from information_schema.columns
                where table_schema='public' and table_name='packages'
                  and column_name='grading_program_id'`) !== '1')
          throw new Error('the package has nowhere to carry a syllabus');
        if (q(`select count(*) from pg_constraint
                where conname='packages_grading_program_fkey'`) !== '1')
          throw new Error('a package can point at a syllabus id that does not exist');

        // ── 2. THE ONE THAT MATTERS. Nothing moved on the day it ran ──
        // This fixture's enrolment has no package at all, which is
        // exactly the case the lesson-type fallback exists for --
        // student_enrollments.package_id is nullable in the live table.
        // Without the fallback this swimmer's ladder would vanish, and
        // an empty answer from student_grading means "not on a
        // syllabus", which is a normal thing to be told. Nothing would
        // say a word.
        if (q(`select coalesce(package_id::text,'') from student_enrollments
                where student_id='${stu}'`) !== '')
          throw new Error('the enrolment already carries a package, so this is not '
            + 'testing the fallback at all');
        if (prog() !== wasName)
          throw new Error('a swimmer whose enrolment has no package lost their '
            + 'syllabus: expected ' + wasName + ', got ' + JSON.stringify(prog()));

        // ── 3. One function answers it, and both callers ask it ──────
        // The last time two functions worked this out in their own
        // words, every coach's class list came up blank for a week.
        if (q(`select coalesce(student_syllabus_id('${stu}')::text,'')`) !== was)
          throw new Error('the one function disagrees with the panel it feeds');
        for (const fn of ['student_grading', 'my_roster_grading']) {
          if (!/student_syllabus_id/.test(q(`select prosrc from pg_proc where proname='${fn}'`)))
            throw new Error(fn + ' works the syllabus out for itself again, so the '
              + 'badge and the ladder can disagree');
        }

        // ── 4. The package outranks the lesson type ──────────────────
        q(`insert into packages (id, lesson_type_id, name, grading_program_id)
             values ('${PKG}', '${lt}', 'Term of 8', '${other}');
           update student_enrollments set package_id='${PKG}' where student_id='${stu}'`);
        if (prog() !== otherName)
          throw new Error('the package was ignored: still on ' + JSON.stringify(prog()));
        if (q(`select name from grading_programs
                where id = student_syllabus_id('${stu}')`) !== otherName)
          throw new Error('the two answers parted company the moment they differed');

        // ── 5. A package that names none falls back, it does not blank ─
        q(`update packages set grading_program_id = null where id='${PKG}'`);
        if (prog() !== wasName)
          throw new Error('a package with no syllabus of its own took the swimmer off '
            + 'the ladder instead of falling back to the lesson type: '
            + JSON.stringify(prog()));

        // ── 6. Run it twice: it seeds the blank and spares the chosen ─
        // The seed is the whole reason nothing changes on the day it
        // runs, and a seed that overwrote would undo the office's work
        // every time the file was re-run.
        q(`insert into packages (id, lesson_type_id, name, grading_program_id)
             values ('${PKG2}', '${lt}', 'Trial', '${other}')`);
        rerun();
        if (q(`select coalesce(grading_program_id::text,'') from packages where id='${PKG}'`) !== was)
          throw new Error('re-running did not carry the lesson type down to a blank package');
        if (q(`select coalesce(grading_program_id::text,'') from packages where id='${PKG2}'`) !== other)
          throw new Error('re-running overwrote a syllabus somebody had already chosen '
            + 'on the package — every re-run would undo the office');

        // ── 7. The badge on the class list reads the package too ─────
        const SID = '77777777-7777-7777-7777-777777777777';
        q(`update packages set grading_program_id='${other}' where id='${PKG}'`);
        rosterCoachToClass(SID, 2);
        q(`update _test_state set office = false`);
        let badge;
        try {
          badge = q(`select program_name from my_roster_grading(
                       date_trunc('week', current_date)::date,
                       date_trunc('week', current_date)::date + 6)`);
        } finally {
          q(`update _test_state set office = true`);
          unrosterCoach(SID);
          q(`delete from scheduler_instructors where id='${TEST_INSTRUCTOR}'`);
        }
        if (badge !== otherName)
          throw new Error('the badge on the class list still reads the lesson type '
            + 'while the panel under the name reads the package: ' + JSON.stringify(badge));

        // ── 8. Who may ask ───────────────────────────────────────────
        // It takes a student id and checks nobody's ownership, like
        // grading_ladder. Left to PUBLIC it is a way to read any child's
        // placement with the anon key, which is printed in every page.
        if (q(`select has_function_privilege('anon',
                 'public.student_syllabus_id(uuid)', 'execute')`) === 't')
          throw new Error('anon can call student_syllabus_id');
        mayCall('student_syllabus_id(uuid)');
        if (q(`select has_function_privilege('authenticated',
                 'public.my_roster_grading(date,date)', 'execute')`) !== 't')
          throw new Error('re-creating my_roster_grading lost the grant the coach app '
            + 'signs in with');
        mayCall('student_grading(uuid)');

        // ── 9. The office is told what is actually pointing at it ────
        // Before this, usage named only lesson types. A syllabus
        // reached entirely through packages read as "nobody is on it",
        // which is the wrong thing to be told on a delete warning.
        const u = JSON.parse(q(`select grading_program_usage('${other}')`));
        if (!Array.isArray(u.packages))
          throw new Error('usage does not report packages at all');
        if (!u.packages.some(x => /Term of 8/.test(x.name || '')))
          throw new Error('a package pointing at this syllabus is not named: '
            + JSON.stringify(u.packages));
        // The key goes LAST so an old screen ignores it; everything that
        // was there before it must still be there.
        for (const k of ['lesson_types', 'stages', 'tasks', 'swimmers', 'awards'])
          if (!(k in u)) throw new Error('re-creating usage dropped ' + k);
      } finally {
        // Put the fixture back exactly as it was found. A later file
        // would otherwise see a swimmer on a syllabus nobody pointed
        // them at, and fail for a reason that looks nothing like its own.
        q(`update student_enrollments set package_id = null where student_id='${stu}';
           delete from packages where id in ('${PKG}','${PKG2}')`);
      }
    } },
  { file: 'supabase_syllabus_package_none.sql',
    probe: () => {
      const PKG = '88888888-8888-8888-8888-888888888888';
      const stu = q(`select id from students limit 1`);
      const lt  = q(`select id from scheduler_lesson_types
                      where grading_program_id is not null limit 1`);
      const was = q(`select grading_program_id from scheduler_lesson_types where id='${lt}'`);
      const wasName = q(`select name from grading_programs where id='${was}'`);
      const prog = () => q(`select coalesce(student_grading('${stu}')->'program'->>'name','')`);
      const rerun = () => {
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
                       + path.join(WORK, 'supabase_syllabus_package_none.sql'));
        if (r.status !== 0)
          throw new Error('the file does not survive a second run: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
      };

      try {
        // ── 1. One meaning, not three ────────────────────────────────
        // A nullable boolean here would read "no syllabus, maybe", and
        // every caller would have to coalesce it or take null for false
        // by accident.
        const col = q(`select is_nullable || '/' || coalesce(column_default,'none')
                         from information_schema.columns
                        where table_schema='public' and table_name='packages'
                          and column_name='no_syllabus'`);
        if (!/^NO\/false/.test(col))
          throw new Error('no_syllabus is not "not null default false": ' + col);

        // ── 2. NOTHING MOVED. The file migrates no package ───────────
        if (q(`select count(*) from packages where no_syllabus`) !== '0')
          throw new Error('running the file set the flag on something — it is '
            + 'supposed to add the option, not use it');
        if (prog() !== wasName)
          throw new Error('a swimmer with no package at all changed syllabus: '
            + JSON.stringify(prog()) + ' — the coalesce that keeps them on the '
            + 'lesson type has gone');

        // ── 3. The database refuses to hold both answers ─────────────
        // Not only the screen. A stray update or an import skips a
        // screen, and then two columns disagree with nothing to say
        // which wins.
        q(`insert into packages (id, lesson_type_id, name) values ('${PKG}', '${lt}', 'Holiday clinic')`);
        let refused = false;
        try {
          q(`update packages set no_syllabus = true, grading_program_id = '${was}'
              where id='${PKG}'`);
        } catch (e) { refused = true; }
        if (!refused)
          throw new Error('a package was allowed to name a syllabus AND refuse one');

        // ── 4. THE WHOLE POINT. It silences that enrolment ───────────
        q(`update packages set grading_program_id = null, no_syllabus = true where id='${PKG}';
           update student_enrollments set package_id='${PKG}' where student_id='${stu}'`);
        if (prog() !== '')
          throw new Error('a package set to grade nobody still handed the swimmer the '
            + 'lesson type\'s ladder: ' + JSON.stringify(prog()));
        if (q(`select coalesce(student_syllabus_id('${stu}')::text,'')`) !== '')
          throw new Error('the one function and the panel disagree about the refusal');

        // ── 5. Silent, not an eraser ─────────────────────────────────
        // A child in a Saturday clinic that grades nobody and a weekday
        // class that does is still on the weekday ladder. If the
        // refusal answered for the whole swimmer rather than dropping
        // that one enrolment, it would take the ladder off a child
        // nobody meant to touch.
        const LT2 = '99999999-9999-9999-9999-999999999999';
        q(`insert into scheduler_lesson_types (id, name, grading_program_id, sort_order)
             values ('${LT2}', 'Weekday LTS', '${was}', 50);
           insert into student_enrollments (student_id, lesson_type_id)
             values ('${stu}', '${LT2}')`);
        if (prog() !== wasName)
          throw new Error('one silent package took the swimmer off a ladder they are '
            + 'on through another enrolment entirely: ' + JSON.stringify(prog()));
        q(`delete from student_enrollments where lesson_type_id='${LT2}';
           delete from scheduler_lesson_types where id='${LT2}'`);
        if (prog() !== '')
          throw new Error('the cleanup did not put the swimmer back on the silent package');

        // ── 6. Twice, and it still says the same ─────────────────────
        rerun();
        if (q(`select count(*) from packages where no_syllabus and id='${PKG}'`) !== '1')
          throw new Error('re-running the file cleared a flag the office had set');
        if (prog() !== '')
          throw new Error('re-running put the swimmer back on a ladder they were '
            + 'deliberately taken off');

        // ── 7. Who may ask ───────────────────────────────────────────
        if (q(`select has_function_privilege('anon',
                 'public.student_syllabus_id(uuid)', 'execute')`) === 't')
          throw new Error('re-creating it gave anon the ability to read any child\'s '
            + 'placement, and the anon key is in every page we serve');
        mayCall('student_syllabus_id(uuid)');
        mayCall('student_grading(uuid)');
        if (q(`select has_function_privilege('authenticated',
                 'public.my_roster_grading(date,date)', 'execute')`) !== 't')
          throw new Error('the coach app lost its grant');
      } finally {
        q(`update student_enrollments set package_id = null where student_id='${stu}';
           delete from student_enrollments where lesson_type_id='99999999-9999-9999-9999-999999999999';
           delete from scheduler_lesson_types where id='99999999-9999-9999-9999-999999999999';
           delete from packages where id='${PKG}'`);
      }
    } },
  // The register builds its serial out of the family's account number,
  // so the file that creates account numbers has to have run. It was
  // never in this list, which meant the one column the serial depends on
  // was being checked by reading.
  { file: 'supabase_account_numbers.sql',
    probe: () => {
      const no = q(`select account_no from parent_accounts limit 1`);
      if (!/^[A-Z]{2,4}-[0-9]{4}$/.test(no))
        throw new Error('the family got no usable account number: ' + JSON.stringify(no));
      // Back-filled, not just offered to new rows. Every certificate
      // serial for a family that existed before this ran depends on it.
      if (q(`select count(*) from parent_accounts where account_no is null`) !== '0')
        throw new Error('an existing family was left without a number');
    } },
  // ── THE COUNTRY IS PART OF THE NUMBER ────────────────────────────────
  // Installed right after the file it replaces find_account() in, so the
  // probe below runs against the new body rather than the old one.
  // Must install AFTER supabase_parent_access_archived.sql, whose body
  // this one is built on: installed before it, that file would re-create
  // my_family() from the older body and silently drop the account number
  // again. The list is the order, so this entry's position IS the rule.
  // ── THE OFFICE CAN FILE WHAT IT WAS HANDED ───────────────────────────
  // leave-docs had an INSERT policy for a crew member's own folder and
  // nothing for HR, so a certificate handed in at the counter could not
  // be filed at all. The chase list on the Leave screen names exactly
  // those rows, and without this policy it can never be cleared.
  { file: 'supabase_leave_doc_office_upload.sql',
    probe: () => {
      const pol = q(`select coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
                       from pg_policy p
                       join pg_class c on c.oid = p.polrelid
                       join pg_namespace n on n.oid = c.relnamespace
                      where n.nspname = 'storage' and c.relname = 'objects'
                        and p.polname = 'leave_docs_hr_insert'`);
      if (!pol) throw new Error('the policy is not there, so the office still cannot '
        + 'file a certificate');
      if (!/leave-docs/.test(pol))
        throw new Error('the policy is not confined to the leave-docs bucket: ' + pol);
      if (!/attendance_is_hr/.test(pol))
        throw new Error('the policy does not check attendance_is_hr(), so it is not '
          + 'the office this lets in: ' + pol);
      // INSERT only. A policy that also granted update or delete here
      // would be a wider change than the one the file describes.
      const cmd = q(`select p.polcmd::text from pg_policy p
                       join pg_class c on c.oid = p.polrelid
                       join pg_namespace n on n.oid = c.relnamespace
                      where n.nspname='storage' and c.relname='objects'
                        and p.polname='leave_docs_hr_insert'`);
      if (cmd !== 'a')
        throw new Error('the policy covers ' + cmd + ', not insert alone');
      // Re-runnable: it drops itself first, and a second pass must leave
      // exactly one policy rather than failing on the duplicate name.
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
           + path.join(WORK, 'supabase_leave_doc_office_upload.sql'));
      const n = q(`select count(*) from pg_policy p
                     join pg_class c on c.oid = p.polrelid
                     join pg_namespace s on s.oid = c.relnamespace
                    where s.nspname='storage' and c.relname='objects'
                      and p.polname='leave_docs_hr_insert'`);
      if (n !== '1') throw new Error('running it twice left ' + n + ' copies of the policy');
    } },

  { file: 'supabase_parent_account_number.sql',
    probe: () => {
      const out = q(`select my_family()`);
      // Not signed in here, so the shape that comes back is the refusal.
      // What matters is that the body carries the key at all, and that
      // the archived-family behaviour it was built on survived.
      const src = q(`select prosrc from pg_proc where proname = 'my_family' limit 1`);
      if (!/account_no/.test(src))
        throw new Error('my_family() does not return the account number, so the '
          + 'family still cannot read it anywhere but a paper receipt');
      if (!/parent_account_is_live/.test(src))
        throw new Error('the archived-family check was dropped by rebuilding '
          + 'my_family() from an older body -- an archived family would be left '
          + 'holding the door again');
      if (!/jsonb_build_object/.test(src))
        throw new Error('my_family() no longer returns jsonb, so a key added to '
          + 'it is no longer invisible to a phone on an older build');
      if (!/Not signed in/.test(out) && !/ok/.test(out))
        throw new Error('my_family() did not answer at all: ' + out);
      // And it is still reachable by the role the app signs in as.
      mayCall('my_family()');
    } },

  { file: 'supabase_find_account_country_code.sql',
    probe: () => {
      const A = 'cc000000-0000-0000-0000-0000000000a1';
      const B = 'cc000000-0000-0000-0000-0000000000a2';
      try {
      q(`insert into parent_accounts (id, display_name, phone_primary, account_no)
           values ('${A}', 'Wong Family', '+60173811391', 'WONG-4821'),
                  ('${B}', 'Tan Family',  '+6591234567',  'TAN-7391')`);
      const find = (no, ph) => JSON.parse(q(
        `select find_account(${no === null ? 'null' : `'${no}'`}, '${ph}')`));

      // ── NOTHING A MALAYSIAN FAMILY DOES CHANGES ──────────────────
      // The trunk zero, the country code, the spaces somebody types --
      // all of it still finds them, exactly as it did before.
      for (const ph of ['0173811391', '017-381 1391', '+60173811391', '60173811391']) {
        const r = find('WONG-4821', ph);
        if (r.ok !== true)
          throw new Error('a Malaysian number written as "' + ph + '" stopped '
            + 'finding the family it belongs to: ' + JSON.stringify(r));
      }

      // ── THE ACCOUNT NUMBER AS IT COMES OFF A RECEIPT ─────────────
      for (const no of ['WONG-4821', 'wong-4821', 'wong 4821', 'WONG4821']) {
        if (find(no, '0173811391').ok !== true)
          throw new Error('"' + no + '" is the same account number written the '
            + 'way somebody reads it out, and it was not accepted');
      }

      // ── AND THE COUNTRY NOW COUNTS ───────────────────────────────
      // THE TWO NUMBERS BELOW COLLIDE ON THEIR LAST NINE DIGITS, which
      // is the whole point and was nearly missed: an earlier version of
      // this probe used two numbers that did not collide, so it passed
      // just as happily with the country thrown away. Check the digits
      // before trusting the assertion.
      //
      //   Singapore  +65 91234567  ->  6591234567  ->  tail 591234567
      //   Malaysia   0591234567    ->   591234567  ->  tail 591234567
      //
      // Same nine digits, two countries, and under the old rule one
      // account.
      const sg = '+6591234567', myLookalike = '0591234567';
      const tail = (p) => p.replace(/\D/g, '').slice(-9);
      if (tail(sg) !== tail(myLookalike))
        throw new Error('this probe is not testing what it says it is: '
          + sg + ' and ' + myLookalike + ' do not collide on their last nine '
          + 'digits, so throwing the country away would pass too');

      if (find('TAN-7391', sg).ok !== true)
        throw new Error('a Singapore number does not find its own account');
      const crossed = find('TAN-7391', myLookalike);
      if (crossed.ok === true)
        throw new Error('a Malaysian number was accepted against a Singapore '
          + 'account because the two end in the same nine digits -- which is '
          + 'exactly the collision the country code exists to prevent');
      // And the reverse: the Singapore number must not answer for a
      // Malaysian account that ends the same way.
      const C = 'cc000000-0000-0000-0000-0000000000a3';
      q(`insert into parent_accounts (id, display_name, phone_primary, account_no)
           values ('${C}', 'Lookalike Family', '${myLookalike}', 'LOOK-0001')`);
      if (find('LOOK-0001', myLookalike).ok !== true)
        throw new Error('a plain Malaysian number stopped finding its own account');
      if (find('LOOK-0001', sg).ok === true)
        throw new Error('a Singapore number answered for a Malaysian account');
      q(`delete from parent_accounts where id = '${C}'`);

      // ── AND IT STILL REFUSES ON EITHER ALONE ─────────────────────
      // The account number identifies; it does not authenticate.
      if (find('WONG-4821', '+60999999999').ok === true)
        throw new Error('the account number alone let somebody in');
      if (find('NOPE-0000', '0173811391').ok === true)
        throw new Error('a phone number alone let somebody in');
      // ONE SENTENCE BOTH WAYS. Two different refusals tell somebody
      // guessing which half they got right.
      const wrongNo = find('NOPE-0000', '0173811391').error;
      const wrongPh = find('WONG-4821', '+60999999999').error;
      if (wrongNo !== wrongPh)
        throw new Error('the two refusals read differently, which tells a '
          + 'guesser which half landed:\n  ' + wrongNo + '\n  ' + wrongPh);
      } finally {
        q(`delete from parent_accounts where id in ('${A}','${B}',
             'cc000000-0000-0000-0000-0000000000a3')`);
      }
    } },

  { file: 'supabase_certificates_to_issue.sql',
    probe: () => {
      const stu = q(`select id from students limit 1`);
      // A stage that carries BOTH -- its own certificate and a named
      // award. Level 3 is one in the real syllabus, and it is the case
      // the old function could not express: two pieces of paper, two
      // dates, two people who may or may not have handed them over.
      const ms = q(`select m.id from grading_milestones m
                      join grading_programs p on p.id = m.program_id
                     where m.certificate and m.award_name is not null
                     order by m.level_no limit 1`);
      if (!ms) throw new Error('no stage in the fixture carries both a certificate and '
        + 'an award, so this probe cannot test the thing the file is for');
      const title = q(`select award_name from grading_milestones where id='${ms}'`);

      try {
        q(`insert into student_milestones (student_id, milestone_id, achieved_at)
             values ('${stu}', '${ms}', now() - interval '30 days')
             on conflict do nothing`);

        const rows = () => JSON.parse(q(
          `select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) from certificates_to_issue() c
            where c.student_id='${stu}' and c.milestone_id='${ms}'`));

        // ── 1. TWO ROWS, not one. The whole point ────────────────────
        let r = rows();
        if (r.length !== 2)
          throw new Error('one stage carrying a certificate AND a named award produced '
            + r.length + ' row(s). The named awards — Self Rescue, Novice Swimmer, '
            + 'Competent Swimmer — are the ones a family frames, and the office list '
            + 'has never shown them.');
        const cert = r.find(x => x.kind === 'certificate');
        const award = r.find(x => x.kind === 'award');
        if (!cert || !award)
          throw new Error('the two rows are not one of each kind: '
            + JSON.stringify(r.map(x => x.kind)));
        if (award.title !== title)
          throw new Error('the award row is not named after the award: '
            + JSON.stringify([award.title, title]));
        // kind is what claim_certificate takes, passed through rather
        // than worked out in the screen from the row's wording.
        for (const k of ['certificate', 'award'])
          if (q(`select claim_certificate('${stu}','${ms}',true,'${k}')->>'ok'`) !== 'true')
            throw new Error('the kind this function reports is not one claim_certificate '
              + 'accepts: ' + k);

        // ── 2. They are marked SEPARATELY ────────────────────────────
        // Two pieces of paper reaching a family on two different days.
        q(`select claim_certificate('${stu}','${ms}',false,'award')`);
        r = rows();
        if (r.find(x => x.kind === 'certificate').claimed_at === null)
          throw new Error('un-marking the award un-marked the stage certificate too');
        if (r.find(x => x.kind === 'award').claimed_at !== null)
          throw new Error('the award did not come back onto the list');

        // ── 3. The old name is unchanged, in shape and in rows ───────
        // A browser tab left open since yesterday is still calling it.
        const cols = q(`select string_agg(t.n, ',' order by t.i)
                          from (select unnest(p.proargnames) n,
                                       generate_subscripts(p.proargnames,1) i
                                  from pg_proc p
                                 where p.proname='certificates_pending') t`);
        if (cols !== 'student_id,student_name,account_name,program_name,milestone_id,'
                   + 'level_no,milestone,achieved_at,claimed_at,claimed_by')
          throw new Error('certificates_pending changed shape, and an open tab reads it '
            + 'by key: ' + cols);
        const oldN = q(`select count(*) from certificates_pending() where student_id='${stu}'`);
        const newN = q(`select count(*) from certificates_to_issue()
                         where student_id='${stu}' and kind='certificate'`);
        if (oldN !== newN)
          throw new Error('the old name and the new one disagree about the stage '
            + 'certificates: ' + oldN + ' vs ' + newN);
        if (q(`select count(*) from certificates_pending() where student_id='${stu}'`) !== '1')
          throw new Error('the old name started returning award rows, which its caller '
            + 'would draw as stage certificates');

        // ── 4. An archived swimmer is not standing at the counter ────
        q(`update students set is_active = false where id='${stu}'`);
        if (q(`select count(*) from certificates_to_issue() where student_id='${stu}'`) !== '0')
          throw new Error('an archived swimmer is on the list of people to hand paper to');
        q(`update students set is_active = true where id='${stu}'`);

        // ── 5. Office only ───────────────────────────────────────────
        // It names every live swimmer and the family they belong to.
        if (q(`select has_function_privilege('anon',
                 'public.certificates_to_issue()', 'execute')`) === 't')
          throw new Error('anon can list every child and family in the school, and the '
            + 'anon key is printed in every page we serve');
        mayCall('certificates_to_issue()');
        q(`update _test_state set office = false`);
        const noOffice = q(`select count(*) from certificates_to_issue()`);
        q(`update _test_state set office = true`);
        if (noOffice !== '0')
          throw new Error('a caller who is not the office got ' + noOffice + ' rows');

        // ── 6. THE WAY ANTHONY ACTUALLY RUNS IT: no JWT ──────────────
        // The Supabase SQL editor carries no token, so can_write_office()
        // is false and this file's own function returns nothing. The
        // first version of the confirm block counted THROUGH the
        // function and printed "nobody is owed anything" -- plausible,
        // indistinguishable from an empty school, and false. He ran it
        // and got five zeros on a database that had certificates in it.
        //
        // The file itself is run again here and its real output read. An
        // earlier test of a different file re-typed the block's CASE into
        // the test and asserted on the copy, which passed happily while
        // the file said something else entirely. A confirm block is only
        // checked by running the confirm block.
        try {
          q(`create or replace function can_write_office() returns boolean
               language sql stable as $f$ select false $f$`);
          const out = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f `
                         + path.join(WORK, 'supabase_certificates_to_issue.sql'));
          const said = (out.stdout || '') + (out.stderr || '');
          if (out.status !== 0)
            throw new Error('the file will not install without office rights: '
              + said.trim().split('\n').slice(-2).join(' | '));
          if (!/NOT the office/.test(said))
            throw new Error('the confirm block does not say the reader is not the '
              + 'office, so its zeros read as an empty school: '
              + said.replace(/\n/g, ' | ').slice(0, 400));
          // And the counts must NOT have gone through the gated function.
          // The probe left one stage certificate and one award owed.
          if (/stage certificates still to issue\|0 of 0/.test(said))
            throw new Error('row 1 counted through the gated function again and reports '
              + 'an empty school: ' + said.replace(/\n/g, ' | ').slice(0, 400));
          if (/nobody is owed anything/.test(said))
            throw new Error('the file tells a reader with no JWT that nobody is owed a '
              + 'certificate, which is the exact false report this probe exists for: '
              + said.replace(/\n/g, ' | ').slice(0, 400));
        } finally {
          q(`create or replace function can_write_office() returns boolean
               language sql stable as $f$ select office from _test_state limit 1 $f$`);
        }
      } finally {
        q(`update _test_state set office = true;
           update students set is_active = true where id='${stu}';
           delete from student_milestones where student_id='${stu}' and milestone_id='${ms}'`);
      }
    } },
  { file: 'supabase_certificate_register.sql',
    probe: () => {
      const stu = q(`select id from students limit 1`);
      // A stage that really offers a certificate AND has artwork, so the
      // whole path is exercised rather than the error branch.
      const ms = q(`select m.id from grading_milestones m
                     where m.certificate and m.certificate_layout is not null
                       and exists (select 1 from grading_tasks t
                                    where t.milestone_id = m.id and t.is_active)
                     order by m.level_no limit 1`);
      if (!ms) throw new Error('no stage has certificate artwork, so nothing here can '
        + 'be printed — the seeding step did not take');
      const tasks = q(`select string_agg(id::text, ',') from grading_tasks
                        where milestone_id='${ms}' and is_active`).split(',');

      const tickAll = () => tasks.forEach(t =>
        q(`select mark_grading_task('${stu}','${t}',true)`));
      const clear = () => {
        q(`delete from certificates_issued where student_id='${stu}'`);
        q(`delete from student_task_marks where student_id='${stu}'`);
        q(`delete from student_milestones where student_id='${stu}'`);
      };

      try {
        clear();

        // ── 1. The artwork is attached, and to the right pages ───────
        const arts = q(`select count(*) from grading_milestones
                         where certificate_layout is not null`);
        const awards = q(`select count(*) from grading_milestones
                           where award_certificate_layout is not null`);
        if (Number(arts) < 8)
          throw new Error('only ' + arts + ' stage(s) have certificate artwork; the '
            + 'passport has eight');
        if (Number(awards) < 3)
          throw new Error('only ' + awards + ' award(s) have artwork; there are three');
        // Matched on the PRINTED label, not level_no. A and B moved to
        // their own syllabus and the numbers shifted under them; the
        // certificate still says 1.
        const one = q(`select certificate_layout->>'img' from grading_milestones
                        where label='1' and certificate_layout is not null limit 1`);
        if (one !== '/certs/lts-1-starfish.png')
          throw new Error('stage 1 does not point at the Starfish page: ' + one);
        const a = q(`select certificate_layout->>'img' from grading_milestones
                      where label='A' and certificate_layout is not null limit 1`);
        if (a !== '/certs/ss-a-water-discovery.png')
          throw new Error('stage A does not point at Water Discovery: ' + a);

        // ── 2. A draft is refused before the level is finished ───────
        let d = JSON.parse(q(`select certificate_draft('${stu}','${ms}')`));
        if (d.ok !== false || !/has not finished/.test(d.error || ''))
          throw new Error('it offers a certificate for a level nobody has finished: '
            + JSON.stringify(d));

        // ── 3. Finished: the draft fills itself in ───────────────────
        tickAll();
        d = JSON.parse(q(`select certificate_draft('${stu}','${ms}')`));
        if (d.ok !== true) throw new Error('no draft on a finished level: ' + JSON.stringify(d));
        if (!d.printed_name) throw new Error('the draft has no name to print');
        // The examiner falls back to whoever ticked the LAST task, not
        // to today's coach: the person who signs should be the person
        // who saw it.
        if (!d.examiner_name)
          throw new Error('the draft does not offer the coach who saw the last task');
        if (!d.issued_on)
          throw new Error('the draft does not offer the date the level was finished');
        if (!d.layout || !d.layout.img || !d.layout.name || !d.layout.serial)
          throw new Error('the draft carries no printable layout: ' + JSON.stringify(d.layout));

        // ── 4. Issuing it, and the shape of the serial ───────────────
        let r = JSON.parse(q(`select issue_certificate('${stu}','${ms}','certificate',
                                null, 'Coach Sally', null)`));
        if (r.ok !== true) throw new Error('it would not issue: ' + JSON.stringify(r));
        const ser = r.certificate.serial;
        // YYMM-CODEnnnn and nothing else. Short enough to read off a
        // sheet and say over a phone, which is the whole job of it: the
        // name is on the face of the certificate and the register
        // resolves a serial to a child in one lookup. The running
        // number is per SYLLABUS and never reset, so the month in front
        // is when that sheet went out rather than a counter that
        // restarts.
        if (!/^[0-9]{4}-[A-Z0-9]{2,6}[0-9]{4}$/.test(ser))
          throw new Error('the serial is not YYMM-CODEnnnn: ' + JSON.stringify(ser));
        if (ser.split('-').length !== 2)
          throw new Error('the serial still carries a part it was meant to drop: '
            + JSON.stringify(ser));
        const code = q(`select g.code from grading_programs g
                          join grading_milestones m on m.program_id = g.id
                         where m.id = '${ms}'`);
        if (!new RegExp('-' + code + '[0-9]{4}$').test(ser))
          throw new Error('the serial does not carry this syllabus\'s code (' + code
            + '): ' + JSON.stringify(ser));
        if (r.certificate.examiner_name !== 'Coach Sally')
          throw new Error('the examiner typed in was not the one recorded');

        // The old flag the coaches' pad and the parent app watch moves
        // too, or the certificate sits on the register and on the
        // "to issue" list at the same time.
        if (q(`select certificate_claimed_at is not null from student_milestones
                where student_id='${stu}' and milestone_id='${ms}'`) !== 't')
          throw new Error('issuing it left the certificate on the to-issue list');

        // ── 5. THE LOCK. The whole point of the feature ──────────────
        const un = JSON.parse(q(`select mark_grading_task('${stu}','${tasks[0]}',false)`));
        if (un.ok !== false || un.locked !== true)
          throw new Error('a coach took a tick back off a level whose certificate is in '
            + 'a family\'s hands: ' + JSON.stringify(un));
        if (!un.error.includes(ser))
          throw new Error('the refusal does not name the certificate, so nobody can act '
            + 'on it: ' + JSON.stringify(un.error));
        if (q(`select count(*) from student_task_marks
                where student_id='${stu}' and task_id='${tasks[0]}' and removed_at is null`) !== '1')
          throw new Error('it refused and removed the tick anyway');
        // Adding a tick is still fine: a task added to the syllabus
        // afterwards has to be tickable on a level already certified.
        const addBack = JSON.parse(q(`select mark_grading_task('${stu}','${tasks[0]}',true)`));
        if (addBack.ok !== true)
          throw new Error('the lock also blocks putting a tick ON, which it must not: '
            + JSON.stringify(addBack));

        // ── 6. The ladder says so, with the keys LAST ────────────────
        const prog = q(`select program_id from grading_milestones where id='${ms}'`);
        const lad = JSON.parse(q(`select grading_ladder('${stu}','${prog}')`));
        const row = lad.find(x => x.id === ms);
        if (!row) throw new Error('the stage vanished from the ladder');
        if (row.locked !== true || row.serial !== ser)
          throw new Error('the ladder does not carry the lock: '
            + JSON.stringify([row.locked, row.serial]));
        // The contract is NOT about literal key order -- jsonb stores keys
        // sorted by length then bytes, so "at the end" is a statement
        // about the object a client sees, not about the text. What an
        // older build actually depends on is that every key it already
        // reads is still there and still means what it meant. So that is
        // what is checked, name by name.
        for (const k of ['id','level_no','label','name','formal_name','band',
                         'description','icon','colour','certificate','award',
                         'award_icon','award_claimed_at','award_claimed_by',
                         'achieved_at','activated','certificate_claimed_at',
                         'certificate_claimed_by','total','done','tasks'])
          if (!(k in row))
            throw new Error('re-creating the ladder dropped `' + k + '`, which an '
              + 'installed phone reads by name: ' + Object.keys(row).join(','));
        for (const k of ['locked','serial','award_serial'])
          if (!(k in row)) throw new Error('the ladder does not carry `' + k + '`');
        // ONE SERIAL PER PIECE OF PAPER. A level can hold both a stage
        // certificate and a named award; they are two sheets with two
        // numbers. If the ladder reported one `serial` for the level,
        // issuing the award would put its number on the stage
        // certificate's button and a coach would quote the wrong sheet.
        if (row.award_serial !== null && row.award_serial === row.serial)
          throw new Error('the stage certificate and the award report the same serial');
        if (!(row.tasks || []).every(t => 'video' in t && 'marked_by' in t))
          throw new Error('a task lost a key the three apps read');

        // ── 7. Issuing twice is refused, and says what to do ─────────
        const again = JSON.parse(q(`select issue_certificate('${stu}','${ms}')`));
        if (again.ok !== false || !again.error.includes(ser))
          throw new Error('it issued a second certificate for the same level: '
            + JSON.stringify(again));

        // ── 8. A correction keeps the serial ─────────────────────────
        // Same sheet of paper, reprinted. A new serial would mean two
        // documents answering to one event.
        const id = r.certificate.id;
        const ed = JSON.parse(q(`select edit_certificate('${id}','Mira K','Coach Yong',null)`));
        if (ed.ok !== true) throw new Error('it would not take a correction: ' + JSON.stringify(ed));
        if (ed.certificate.serial !== ser)
          throw new Error('correcting a typo minted a new serial: ' + ed.certificate.serial);
        if (ed.certificate.printed_name !== 'Mira K' || ed.certificate.examiner_name !== 'Coach Yong')
          throw new Error('the correction did not take');
        if (!ed.certificate.edited_at)
          throw new Error('nothing records that it was edited');

        // ── 9. The register finds it, by serial however it is typed ──
        const find = (qq) => q(`select count(*) from certificates_register('${qq}')`);
        if (find(ser) !== '1') throw new Error('the register cannot find a serial typed in full');
        if (find(ser.replace(/-/g, '')) !== '1')
          throw new Error('a serial typed without the hyphens finds nothing, and that is '
            + 'how it gets typed off a sheet of paper');
        if (find(ser.toLowerCase()) !== '1') throw new Error('the search is case-sensitive');
        if (find('Coach Yong') !== '1') throw new Error('it cannot be found by examiner');
        if (find('Mira K') !== '1') throw new Error('it cannot be found by printed name');
        if (find('nobodyatall') !== '0') throw new Error('the search matches everything');

        // ── 10. Withdrawing it: the only way back ────────────────────
        const noWhy = JSON.parse(q(`select void_certificate('${id}','')`));
        if (noWhy.ok !== false || !/why/i.test(noWhy.error))
          throw new Error('a certificate was withdrawn with no reason given: '
            + JSON.stringify(noWhy));
        const v = JSON.parse(q(`select void_certificate('${id}','printed in error')`));
        if (v.ok !== true) throw new Error('it would not withdraw: ' + JSON.stringify(v));
        // Void, do not delete.
        if (q(`select count(*) from certificates_issued where id='${id}'`) !== '1')
          throw new Error('withdrawing deleted the row instead of marking it');
        if (q(`select void_reason from certificates_issued where id='${id}'`) !== 'printed in error')
          throw new Error('the reason was not kept');
        // The level unlocks, and the certificate goes back on the list.
        const un2 = JSON.parse(q(`select mark_grading_task('${stu}','${tasks[0]}',false)`));
        if (un2.ok !== true)
          throw new Error('withdrawing the certificate did not unlock the level: '
            + JSON.stringify(un2));
        q(`select mark_grading_task('${stu}','${tasks[0]}',true)`);
        if (q(`select certificate_claimed_at is null from student_milestones
                where student_id='${stu}' and milestone_id='${ms}'`) !== 't')
          throw new Error('a withdrawn certificate is still marked as handed over');
        // Out of the register by default, findable when asked for.
        if (q(`select count(*) from certificates_register('${ser}')`) !== '0')
          throw new Error('a withdrawn certificate is still in the live register');
        if (q(`select count(*) from certificates_register('${ser}', 200, true)`) !== '1')
          throw new Error('a withdrawn certificate cannot be looked up at all');

        // ── 11. Reissue gets a NEW serial, the old one stays spent ───
        const r2 = JSON.parse(q(`select issue_certificate('${stu}','${ms}','certificate',
                                   null,'Coach Sally',null)`));
        if (r2.ok !== true)
          throw new Error('it will not reissue after a withdrawal: ' + JSON.stringify(r2));
        if (r2.certificate.serial === ser)
          throw new Error('the reissue reused the withdrawn serial, so two sheets of '
            + 'paper answer to one name: ' + ser);

        // ── 12. Function-only, and SAYING so ─────────────────────────
        // Both tables are locked with no policy, which is safe but reads
        // as unfinished in supabase_rls_guard.sql. The guard has a
        // declared way to say "closed on purpose" -- the words in the
        // table comment -- and a table that is function-only has to use
        // it, or whoever runs the guard learns to skim past two rows
        // that are fine and will skim past the one that is not.
        for (const t of ['certificates_issued','certificate_serials']) {
          if (q(`select relrowsecurity from pg_class c
                   join pg_namespace n on n.oid=c.relnamespace
                  where n.nspname='public' and c.relname='${t}'`) !== 't')
            throw new Error(t + ' has no row security, and it holds every child\'s '
              + 'name beside their family number');
          if (q(`select count(*) from pg_policies
                  where schemaname='public' and tablename='${t}'`) !== '0')
            throw new Error(t + ' grew a policy. Every way in is meant to be a '
              + 'SECURITY DEFINER function that asks can_write_office() first; a '
              + 'policy is a second door that does not ask. If the policy is wanted, '
              + 'change this check deliberately rather than deleting it.');
          if (!/closed by design/i.test(
                q(`select coalesce(obj_description(c.oid,'pg_class'),'') from pg_class c
                     join pg_namespace n on n.oid=c.relnamespace
                    where n.nspname='public' and c.relname='${t}'`)))
            throw new Error(t + ' does not declare itself closed by design, so '
              + 'supabase_rls_guard.sql reports it as unfinished every run');
        }

        // ── 13. Who may ask ──────────────────────────────────────────
        for (const sig of ['certificates_register(text,integer,boolean)',
                           'certificate_for_print(uuid)',
                           'issue_certificate(uuid,uuid,text,text,text,date)',
                           'void_certificate(uuid,text)']) {
          if (q(`select has_function_privilege('anon','public.${sig}','execute')`) === 't')
            throw new Error('anon can call ' + sig + ', and the anon key is printed in '
              + 'every page we serve');
          mayCall(sig);
        }
        // mark_grading_task is a signed-in coach's call and has only ever
        // been granted to `authenticated` -- no Edge Function makes it.
        // Checked as it actually is rather than widened to match a
        // convenience here.
        if (q(`select has_function_privilege('authenticated',
                 'public.mark_grading_task(uuid,uuid,boolean,uuid)','execute')`) !== 't')
          throw new Error('re-creating it lost the grant the coaches\' pad signs in with');
        // The office gate is real, not decorative.
        q(`update _test_state set office = false`);
        const noOffice = q(`select count(*) from certificates_register(null)`);
        const editNo = q(`select edit_certificate('${id}','X',null,null)->>'error'`);
        q(`update _test_state set office = true`);
        if (noOffice !== '0')
          throw new Error('a caller who is not the office read the register');
        if (editNo !== 'Not allowed.')
          throw new Error('a caller who is not the office edited a certificate: ' + editNo);
      } finally {
        clear();
      }
    } },
  { file: 'supabase_employment_types.sql',
    probe: () => {
      try {
        // ── 1. The list the crew form will offer ─────────────────────
        const names = q(`select string_agg(name, '|' order by sort_order, name)
                           from employment_types where is_active`);
        for (const want of ['Full-time', 'Full-time (probation)', 'Part-time',
                            'Contract', 'Intern', 'Other'])
          if (!names.split('|').includes(want))
            throw new Error('the bundle used to offer "' + want + '" and the table '
              + 'does not: ' + names);

        // ── 2. THE TWO THE SYSTEM WRITES BY NAME ─────────────────────
        // set_probation() writes 'Full-time (probation)' onto the crew
        // row and confirm_probation() writes 'Full-time' back; the HR
        // screen lists who is on probation by comparing to that exact
        // string. Rename either and everyone on probation stops
        // appearing on the probation list -- which reads as nobody
        // being on probation, a sentence this system is entitled to say.
        if (q(`select count(*) from employment_types where is_system`) !== '2')
          throw new Error('expected exactly two protected types, got '
            + q(`select string_agg(name,'|') from employment_types where is_system`));

        // ── 3. And the DATABASE refuses it, not only the screen ──────
        // A screen can be skipped: a stray PATCH, an import, next
        // year's screen.
        const refuses = (sql, what) => {
          let threw = false;
          try { q(sql); } catch (e) { threw = true; }
          if (!threw) throw new Error('the database allowed ' + what);
        };
        refuses(`update employment_types set name = 'Probation'
                  where name = 'Full-time (probation)'`,
                'a protected type to be renamed');
        refuses(`delete from employment_types where name = 'Full-time'`,
                'a protected type to be deleted');
        refuses(`update employment_types set is_active = false where name = 'Full-time'`,
                'a protected type to be hidden');
        refuses(`update employment_types set is_system = false where name = 'Full-time'`,
                'the protection itself to be switched off, which is a way round all of it');
        // It is still a LIST, not a fixture: the ordinary rows move freely.
        q(`update employment_types set name = 'Casual' where name = 'Intern'`);
        if (q(`select count(*) from employment_types where name='Casual'`) !== '1')
          throw new Error('an ordinary type could not be renamed, so this is not a '
            + 'list the office owns');
        q(`update employment_types set name = 'Intern' where name = 'Casual'`);
        q(`delete from employment_types where name = 'Other'`);
        q(`insert into employment_types (name, sort_order) values ('Other', 6)`);

        // ── 4. Nothing already on a crew row falls off the list ──────
        q(`insert into admin_employees (full_name, employment_type)
             values ('Imported Person', 'Locum')`);
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
                       + path.join(WORK, 'supabase_employment_types.sql'));
        if (r.status !== 0)
          throw new Error('the file does not survive a second run: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
        if (q(`select count(*) from employment_types where name='Locum'`) !== '1')
          throw new Error('a value already on a crew row was not seeded, so that '
            + 'person\'s record changes the next time their form is saved');
        // The confirm block's row 4 is the same question; it must be 0.
        if (q(`select count(*) from admin_employees e
                where nullif(btrim(coalesce(e.employment_type,'')),'') is not null
                  and not exists (select 1 from employment_types t
                                   where t.name = btrim(e.employment_type))`) !== '0')
          throw new Error('a crew member holds a type that is not on the list');

        // ── 5. Row security ──────────────────────────────────────────
        if (q(`select relrowsecurity from pg_class c
                 join pg_namespace n on n.oid=c.relnamespace
                where n.nspname='public' and c.relname='employment_types'`) !== 't')
          throw new Error('employment_types has no row security');
        if (q(`select count(*) from pg_policies
                where schemaname='public' and tablename='employment_types'`) === '0')
          throw new Error('locked with no policy: the crew form reads this table '
            + 'directly, so nobody but the service role would see a single type');
      } finally {
        q(`delete from admin_employees where full_name = 'Imported Person';
           delete from employment_types where name = 'Locum'`);
      }
    } },
  { file: 'supabase_syllabus_multi_track.sql',
    probe: () => {
      const LT2 = 'aaaaaaaa-0000-0000-0000-000000000002';
      const PK1 = 'bbbbbbbb-0000-0000-0000-000000000001';
      const PK2 = 'bbbbbbbb-0000-0000-0000-000000000002';
      const stu = q(`select id from students limit 1`);
      const lt1 = q(`select id from scheduler_lesson_types
                      where grading_program_id is not null limit 1`);
      const sylA = q(`select grading_program_id from scheduler_lesson_types where id='${lt1}'`);
      const nameA = q(`select name from grading_programs where id='${sylA}'`);
      const sylB = q(`select id from grading_programs where id <> '${sylA}'
                       order by sort_order nulls last, name limit 1`);
      const nameB = q(`select name from grading_programs where id='${sylB}'`);
      const tracks = () => JSON.parse(q(`select coalesce(student_grading('${stu}')->'tracks','[]')`));
      const prev = () => JSON.parse(q(`select coalesce(student_grading('${stu}')->'previous','[]')`));

      try {
        // ── 1. TWO PACKAGES, SAME SYLLABUS → ONE LADDER ──────────────
        // The normal package and a three-month promotion package. They
        // must not give a swimmer two copies of one progression, and
        // they never did: progress is stored per (student, milestone),
        // not per package. This proves it rather than assuming it.
        q(`insert into packages (id, lesson_type_id, name, grading_program_id)
             values ('${PK1}', '${lt1}', 'Normal',   '${sylA}'),
                    ('${PK2}', '${lt1}', 'Promo 3M', '${sylA}');
           insert into student_enrollments (student_id, lesson_type_id, package_id)
             values ('${stu}', '${lt1}', '${PK1}'), ('${stu}', '${lt1}', '${PK2}')`);
        let t = tracks();
        if (t.length !== 1)
          throw new Error('two packages on the SAME syllabus gave ' + t.length
            + ' ladders. A normal package and a promotion are one progression.');
        if (t[0].name !== nameA)
          throw new Error('the one ladder is the wrong one: ' + t[0].name);
        if (t[0]['primary'] !== true)
          throw new Error('the only track is not marked primary');

        // ── 2. TWO LESSON TYPES, TWO SYLLABUSES → TWO LADDERS ────────
        // THE BUG. The second used to vanish from "current" and turn up
        // under "the syllabus they were on before" — about a class the
        // child goes to every week.
        q(`insert into scheduler_lesson_types (id, name, grading_program_id, sort_order)
             values ('${LT2}', 'Saturday Toddler', '${sylB}', 90);
           insert into student_enrollments (student_id, lesson_type_id)
             values ('${stu}', '${LT2}')`);
        t = tracks();
        if (t.length !== 2)
          throw new Error('a swimmer on two different syllabuses got ' + t.length
            + ' ladder(s): ' + JSON.stringify(t.map(x => x.name)));
        if (t[0].name !== nameA || t[1].name !== nameB)
          throw new Error('the tracks are not in lesson-type order, so the primary is '
            + 'not the one it has always been: ' + JSON.stringify(t.map(x => x.name)));
        if (t[0]['primary'] !== true || t[1]['primary'] !== false)
          throw new Error('more or fewer than one track is marked primary');
        if (!Array.isArray(t[1].milestones) || !t[1].milestones.length)
          throw new Error('the second track carries no ladder, so there is nothing to draw');

        // ── 3. "Previous" stops lying about it ───────────────────────
        // A ladder somebody is ON is not a ladder they came off. Give
        // the second syllabus a tick so it would qualify under the old
        // rule — real progress, not current — and it still must not
        // appear.
        const t2 = q(`select t.id from grading_tasks t
                        join grading_milestones m on m.id = t.milestone_id
                       where m.program_id='${sylB}' and t.is_active limit 1`);
        if (t2) {
          q(`insert into student_task_marks (student_id, task_id, marked_by_name)
               values ('${stu}', '${t2}', 'Coach Sally')`);
          const p = prev();
          if (p.some(x => x.id === sylB))
            throw new Error('a syllabus the swimmer is currently on is listed as one '
              + 'they were on before: ' + JSON.stringify(p.map(x => x.name)));
          if (p.some(x => x.id === sylA))
            throw new Error('the primary syllabus is listed as previous');
        }

        // ── 4. The badge still answers with ONE ──────────────────────
        // A class list has room for one. Two badges on one name would be
        // worse than either.
        const one = q(`select coalesce(student_syllabus_id('${stu}')::text,'')`);
        if (one !== t[0].id)
          throw new Error('the singular form and the first track disagree: '
            + one + ' vs ' + t[0].id);
        if (q(`select count(*) from student_syllabus_ids('${stu}')`) !== '2')
          throw new Error('the set does not hold both');

        // ── 5. The old keys still mean the primary ───────────────────
        // A phone on last month's build draws `program` and
        // `milestones` and knows nothing about tracks.
        const g = JSON.parse(q(`select student_grading('${stu}')`));
        if (g.program.name !== nameA)
          throw new Error('program stopped meaning the primary ladder: ' + g.program.name);
        if (!Array.isArray(g.milestones) || !g.milestones.length)
          throw new Error('milestones is empty, so an older build draws nothing');
        if (JSON.stringify(g.milestones) !== JSON.stringify(t[0].milestones))
          throw new Error('the primary track and the top-level milestones are different '
            + 'ladders, so two screens on one phone would disagree');

        // ── 6. Who may ask ──────────────────────────────────────────
        if (q(`select has_function_privilege('anon',
                 'public.student_syllabus_ids(uuid)','execute')`) === 't')
          throw new Error('anon can read any child\'s placement');
        mayCall('student_syllabus_ids(uuid)');
        mayCall('student_grading(uuid)');
      } finally {
        q(`delete from student_task_marks where student_id='${stu}';
           delete from student_milestones where student_id='${stu}';
           delete from student_enrollments
             where student_id='${stu}' and (package_id in ('${PK1}','${PK2}')
                                            or lesson_type_id='${LT2}');
           delete from packages where id in ('${PK1}','${PK2}');
           delete from scheduler_lesson_types where id='${LT2}'`);
      }
    } },

  // ── A coach who forgets their password gets themselves back in ────────
  // The gate decides who may be sent an SMS code, at whose expense, and
  // in what words. None of that is visible by reading: the caps are time
  // arithmetic, the refusals are full sentences, and the function is
  // SECURITY DEFINER behind a revoke-from-public that has taken the
  // privilege off service_role before, on this exact pattern.
  { file: 'supabase_staff_password_reset.sql',
    probe: () => {
      const CREW = 'eeeeeeee-0000-0000-0000-00000000000a';
      const CRW2 = 'eeeeeeee-0000-0000-0000-00000000000b';
      const set = (col, val) => q(`update staff_otp_settings set ${col} = ${val}`);
      const call = (sid) => JSON.parse(q(`select staff_reset_check('${sid}')`));
      const clear = () => q(`delete from staff_otp_sends`);
      const before = {
        cool: q(`select cooldown_sec from staff_otp_settings`),
        hour: q(`select max_per_hour from staff_otp_settings`),
        day:  q(`select max_per_day from staff_otp_settings`),
        bad:  q(`select max_bad_codes from staff_otp_settings`),
      };
      try {
        q(`insert into admin_employees (id, full_name, staff_id, phone, status,
                                        auth_user_id, archived_at)
           values ('${CREW}', 'Coach Reset', 'SS-900', '012-524 3477', 'Active',
                   '11111111-1111-1111-1111-111111111111', null)`);

        // ── 1. THE THREE SHAPES OF ONE NUMBER ────────────────────────
        // The crew row is typed by whoever onboarded them and is not
        // normalised on the way in, so 012-524 3477 and +60125243477
        // have to be one number -- otherwise the caps count two.
        for (const [raw, want] of [['012-524 3477', '+60125243477'],
                                   ['0125243477',   '+60125243477'],
                                   ['+60125243477', '+60125243477'],
                                   ['60125243477',  '+60125243477'],
                                   ['125243477',    '+60125243477']])
          if (q(`select staff_phone_e164('${raw}')`) !== want)
            throw new Error(`${raw} normalises to `
              + q(`select staff_phone_e164('${raw}')`) + ', not ' + want);

        // ── 2. The ordinary case, and what it is allowed to say ──────
        clear();
        const ok = call('SS-900');
        if (ok.ok !== true) throw new Error('an active coach with a login and a '
          + 'mobile was refused: ' + JSON.stringify(ok));
        if (ok.phone !== '+60125243477')
          throw new Error('the gate resolved the wrong number: ' + ok.phone);
        // THE MASK IS NOT THE NUMBER. Anyone can type a colleague's staff
        // ID, so what comes back to the browser must not be a directory.
        if (/\d{6}/.test(String(ok.masked)))
          throw new Error('the mask shows enough of the number to be the number: '
            + ok.masked);
        if (!String(ok.masked).endsWith('477'))
          throw new Error('the mask does not say which phone to look at: ' + ok.masked);
        if (!ok.log_id) throw new Error('nothing was logged, so the caps count nothing');
        if (q(`select outcome from staff_otp_sends where id='${ok.log_id}'`) !== 'allowed')
          throw new Error('the allowed row was not written before the send, so two '
            + 'requests at once could both pass the cap');

        // ── 3. Each refusal names its own reason ─────────────────────
        // Deliberately NOT the parent side's one-sentence-for-everything.
        // A staff ID cannot be walked the way a phone number can, and the
        // person reading this is at a poolside deciding whether to ring
        // the office or try their other number.
        clear();
        const unknown = call('SS-NOPE');
        if (unknown.ok !== false) throw new Error('an unknown staff ID was allowed');
        if (!/do not have the staff ID/i.test(unknown.error))
          throw new Error('an unknown staff ID is not told so: ' + unknown.error);

        q(`insert into admin_employees (id, full_name, staff_id, phone, status, auth_user_id)
           values ('${CRW2}', 'Coach Nologin', 'SS-901', '012-253 9655', 'Active', null)`);
        clear();
        const nologin = call('SS-901');
        if (nologin.ok !== false || !/no login/i.test(nologin.error))
          throw new Error('a crew member with no login is not told there is no '
            + 'password to reset: ' + JSON.stringify(nologin));

        q(`update admin_employees set auth_user_id='22222222-2222-2222-2222-222222222222',
                  phone='' where id='${CRW2}'`);
        clear();
        const nophone = call('SS-901');
        if (nophone.ok !== false || !/no mobile number/i.test(nophone.error))
          throw new Error('a crew member with no mobile is not told why no code '
            + 'arrives: ' + JSON.stringify(nophone));
        if (q(`select outcome from staff_otp_sends order by at desc limit 1`) !== 'no_phone')
          throw new Error('a refusal was not logged, and a run of refusals is what '
            + 'somebody poking at the endpoint looks like');

        q(`update admin_employees set archived_at = now() where id='${CREW}'`);
        clear();
        if (call('SS-900').ok !== false)
          throw new Error('an archived crew member can still reset their password');
        q(`update admin_employees set archived_at = null, status='Inactive' where id='${CREW}'`);
        if (call('SS-900').ok !== false)
          throw new Error('an inactive crew member can still reset their password');
        q(`update admin_employees set status='Active' where id='${CREW}'`);

        // ── 4. THE CAPS, counted on the NUMBER ───────────────────────
        // The phone is what costs money and what a real person is
        // bothered by. Counting per staff ID would let one number be
        // sprayed from several IDs.
        clear(); set('cooldown_sec', 60);
        if (call('SS-900').ok !== true) throw new Error('the first code was refused');
        const cooled = call('SS-900');
        if (cooled.ok !== false || !cooled.wait_sec)
          throw new Error('a second code straight away was allowed: '
            + JSON.stringify(cooled));
        if (!/more second/.test(cooled.error))
          throw new Error('the cooldown does not say how long to wait: ' + cooled.error);

        // A REFUSAL MUST NOT SPEND THE ALLOWANCE. Only outcome='allowed'
        // counts, or a locked-out coach burns their hourly cap on
        // messages nobody paid for and nobody received.
        if (q(`select count(*) from staff_otp_sends where outcome='allowed'`) !== '1')
          throw new Error('a refusal was counted as a send');

        clear(); set('cooldown_sec', 0); set('max_per_hour', 2);
        if (call('SS-900').ok !== true || call('SS-900').ok !== true)
          throw new Error('the hourly cap bit before it was reached');
        const capped = call('SS-900');
        if (capped.ok !== false || !/lot of codes/i.test(capped.error))
          throw new Error('the hourly cap did not bite: ' + JSON.stringify(capped));

        clear(); set('max_per_hour', 99); set('max_per_day', 2);
        call('SS-900'); call('SS-900');
        if (call('SS-900').ok !== false)
          throw new Error('the daily cap did not bite');

        // ── 5. WRONG CODES ARE COUNTED TOO ───────────────────────────
        // The cooldown slows asking for codes; it does nothing about
        // typing them. Without this the only thing between a six-digit
        // secret and a script is the code's own expiry.
        clear(); set('max_per_day', 99); set('max_bad_codes', 3);
        q(`select staff_reset_attempt('SS-900', false, 'bad')`);
        q(`select staff_reset_attempt('SS-900', false, 'bad')`);
        if (call('SS-900').ok !== true)
          throw new Error('two wrong codes already stopped a real reset');
        clear();
        for (let i = 0; i < 3; i++) q(`select staff_reset_attempt('SS-900', false, 'bad')`);
        const brute = call('SS-900');
        if (brute.ok !== false || !/wrong codes/i.test(brute.error))
          throw new Error('wrong codes are not counted, so the code can be guessed: '
            + JSON.stringify(brute));
        // And a RIGHT one is not held against them.
        clear();
        for (let i = 0; i < 5; i++) q(`select staff_reset_attempt('SS-900', true, null)`);
        if (call('SS-900').ok !== true)
          throw new Error('successful resets count towards the brute-force cap');

        // ── 6. The send log is filled in afterwards ──────────────────
        clear();
        const lg = call('SS-900');
        q(`select staff_reset_sent('${lg.log_id}'::uuid, false, 'sms', 'Twilio said no')`);
        if (q(`select sent_ok::text from staff_otp_sends where id='${lg.log_id}'`) !== 'false')
          throw new Error('staff_reset_sent did not record the failure, so the log '
            + 'says a message was allowed and never whether it went');

        // ── 7. WHO MAY CALL IT ───────────────────────────────────────
        // revoke-from-public takes EXECUTE off service_role as well, and
        // SECURITY DEFINER does not cover it: it decides whose privileges
        // the body runs WITH, not who may call it. This pattern took the
        // parent sign-in down once.
        mayCall('staff_reset_check(text)');
        mayCall('staff_reset_sent(uuid,boolean,text,text)');
        mayCall('staff_reset_attempt(text,boolean,text)');
        for (const sig of ['staff_reset_check(text)',
                           'staff_reset_attempt(text,boolean,text)'])
          if (q(`select has_function_privilege('anon', 'public.${sig}', 'execute')`) === 't')
            throw new Error('anon can call ' + sig + ', so the page we serve can '
              + 'spray codes at any staff ID');

        // ── 8. Row security on both new tables ───────────────────────
        for (const t of ['staff_otp_settings', 'staff_otp_sends']) {
          if (q(`select relrowsecurity from pg_class c join pg_namespace n
                   on n.oid=c.relnamespace
                  where n.nspname='public' and c.relname='${t}'`) !== 't')
            throw new Error(t + ' has no row security, and it holds staff mobile '
              + 'numbers and sign-in history');
          if (q(`select count(*) from pg_policies
                  where schemaname='public' and tablename='${t}'`) === '0')
            throw new Error(t + ' is locked with no policy');
        }

        // ── 9. It survives a second run ──────────────────────────────
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
                       + path.join(WORK, 'supabase_staff_password_reset.sql'));
        if (r.status !== 0)
          throw new Error('the file does not survive a second run: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
      } finally {
        q(`delete from staff_otp_sends;
           update staff_otp_settings set cooldown_sec=${before.cool},
                  max_per_hour=${before.hour}, max_per_day=${before.day},
                  max_bad_codes=${before.bad};
           delete from admin_employees where id in ('${CREW}', '${CRW2}')`);
      }
    } },

  // ── LAST, because it reads every file above ───────────────────────────
  // "Which migrations has this database actually had?" There is no
  // migrations table, so the answer is assembled by hand: each file gets
  // a marker somebody chose -- a table, a column, a function, or a string
  // inside a function body.
  //
  // A marker can be wrong in one direction that matters, and it is the
  // quiet one: NOT IN for a file that HAS been run, so the file is run
  // again. Most are idempotent and nothing happens. Some re-create a
  // function a later file replaced, and running one again silently
  // reinstates the older answer -- which is the exact shape of the
  // my_roster_grading bug that took a week to find.
  //
  // This suite is the only place that can catch a wrong marker, because
  // it is the only place where what was run is known for certain.
  // Neither of these was in this list, and the terms module is the
  // document parents sign. It has been checked by reading since the day
  // it was written.
  // A review no longer has to carry a note, so it has to carry a name.
  // Both halves are in one file on purpose: the first without the second
  // makes decisions anonymous AND unexplained at once.
  { file: 'supabase_attendance_review_accountability.sql',
    probe: () => {
      // §1 -- the database's own note gate is gone. Proved by doing the
      // thing it used to refuse, not by reading pg_constraint.
      const emp = q(`select id from admin_employees limit 1`);
      const sh = q(`insert into shifts (crew_id, shift_date, start_time, end_time,
                                        location_id, category_id)
                    select '${emp}', current_date, '09:00', '11:00',
                           (select id from locations limit 1),
                           (select id from shift_categories limit 1)
                    returning id`);
      q(`insert into punches (shift_id, crew_id, type, source, remark)
         values ('${sh}', '${emp}', 'out', 'admin', null)`);

      // §2 -- settling an alert stamps who did it, by name, from the
      // login. The fixture's auth.uid() answers from _test_state, so
      // pointing a worker row at it is what "signed in as" means here.
      // _test_state.app_user is what the fixture's auth.uid() answers
      // from, so setting it IS "signed in as" here.
      q(`update _test_state set app_user = coalesce(app_user, gen_random_uuid())`);
      const uid = q(`select auth.uid()`);
      if (!uid) throw new Error('the fixture has no signed-in user to attribute to');
      q(`update admin_employees set auth_user_id = '${uid}', full_name = 'Sally Lim Sze Nee'
          where id = '${emp}'`);
      const al = q(`insert into alerts (shift_id, crew_id, type)
                    values ('${sh}', '${emp}', 'no_checkout') returning id`);
      q(`update alerts set status = 'resolved', pay_treatment = 'none' where id = '${al}'`);
      const row = JSON.parse(q(`select row_to_json(x) from (
        select resolved_by_name, resolved_by, resolved_at from alerts where id = '${al}') x`));
      if (row.resolved_by_name !== 'Sally Lim Sze Nee')
        throw new Error('settling an alert recorded no name: ' + JSON.stringify(row));
      if (!row.resolved_by || !row.resolved_at)
        throw new Error('it named them but kept no id or time: ' + JSON.stringify(row));

      // AND THE NAME IS NOT THE CLIENT'S TO CHOOSE. The whole point of
      // deriving it in a trigger is that a browser cannot claim to be
      // somebody else -- but coalesce() keeps a value already supplied,
      // so an alert settled in one statement with a name attached must
      // not be able to smuggle one in.
      const al2 = q(`insert into alerts (shift_id, crew_id, type)
                     values ('${sh}', '${emp}', 'late') returning id`);
      q(`update alerts set status = 'resolved', resolved_by_name = 'Somebody Else'
          where id = '${al2}'`);
      const who = q(`select resolved_by_name from alerts where id = '${al2}'`);
      if (who === 'Somebody Else')
        throw new Error('a name supplied by the caller was kept, so the log records '
          + 'whoever asked rather than whoever acted');
      if (who !== 'Sally Lim Sze Nee')
        throw new Error('it discarded the claim but recorded nothing: ' + who);

      mayCall('attendance_actor_name()');
    } },
  { file: 'supabase_attendance_windows.sql',
    probe: () => {
      // §1 -- the numbers Anthony asked for are on the row, not just in
      // a column default somebody will read and believe.
      const set = JSON.parse(q(`select row_to_json(x) from (
        select grace_min, reason_edit_window_min, checkout_window_min,
               no_checkout_alert_min from attendance_settings where id) x`));
      if (set.grace_min !== 10)
        throw new Error('grace is ' + set.grace_min + ' minutes, not 10');
      if (set.reason_edit_window_min !== 1440)
        throw new Error('the reason window is ' + set.reason_edit_window_min
          + ' minutes, not a day');
      if (set.checkout_window_min !== 60)
        throw new Error('the tap window is ' + set.checkout_window_min + ', not 60');
      // THE SPLIT IS THE POINT. If these two are the same number the file
      // has not actually separated the tap window from the alert, and an
      // hour on one is an hour on the other -- which is the thing that
      // would let a check-in land an hour after a session ended.
      if (set.checkout_window_min === set.no_checkout_alert_min)
        throw new Error('the tap window and the alert threshold are still the '
          + 'same number, so nothing was split');

      // §2 -- a re-run must not walk over a later decision by the office.
      q(`update attendance_settings set grace_min = 7 where id`);
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_attendance_windows.sql')}`);
      if (q(`select grace_min from attendance_settings where id`) !== '7')
        throw new Error('re-running the file reset a value the office had changed');
      q(`update attendance_settings set grace_min = 10 where id`);

      // §3 -- the lock that makes a day-long window safe. Signed in as the
      // worker, because set_my_alert_reason answers to the caller.
      q(`update _test_state set app_user = coalesce(app_user, gen_random_uuid())`);
      const uid = q(`select auth.uid()`);
      const emp = q(`select id from admin_employees limit 1`);
      q(`update admin_employees set auth_user_id = '${uid}' where id = '${emp}'`);
      // attendance_my_crew_id() answers from _test_state.crew in this
      // fixture, so THIS is what "signed in as that coach" means here --
      // set_my_alert_reason refuses an alert that is not the caller's.
      q(`update _test_state set crew = '${emp}'`);
      const sh = q(`insert into shifts (crew_id, shift_date, start_time, end_time,
                                        location_id, category_id)
                    select '${emp}', current_date, '09:00', '11:00',
                           (select id from locations limit 1),
                           (select id from shift_categories limit 1)
                    returning id`);
      const al = q(`insert into alerts (shift_id, crew_id, type)
                    values ('${sh}', '${emp}', 'late') returning id`);

      q(`select set_my_alert_reason('${al}', 'Bus broke down', 'transport')`);
      // Still open, so a correction is allowed a day later -- which is the
      // whole change. Backdated past the OLD two minutes to prove the new
      // window is what is being read.
      q(`update alerts set worker_reason_at = now() - interval '40 minutes' where id = '${al}'`);
      q(`select set_my_alert_reason('${al}', 'Bus broke down on Jalan Sultan', 'transport')`);
      if (!/Jalan Sultan/.test(q(`select worker_reason from alerts where id = '${al}'`)))
        throw new Error('a correction 40 minutes later was refused, so the window '
          + 'is still the old two minutes');

      // §4 -- EVERY save leaves a trail. At two minutes a rewrite was a
      // typo; across a day it is a changed story.
      const trail = q(`select count(*) from audit_log
                        where table_name = 'alerts' and record_id = '${al}'
                          and action in ('reason_given','reason_changed')`);
      if (Number(trail) < 2)
        throw new Error('two saves left ' + trail + ' audit rows; a rewritten reason '
          + 'has to be recoverable');
      if (!/Bus broke down$/.test(q(`select before_json->>'worker_reason' from audit_log
                                      where record_id = '${al}' and action = 'reason_changed'
                                      order by at desc limit 1`)))
        throw new Error('the log kept no record of what the reason said before');

      // §5 -- settled is shut, whatever the clock says.
      q(`update alerts set status = 'resolved' where id = '${al}'`);
      let shut = false;
      try { q(`select set_my_alert_reason('${al}', 'Actually I overslept', 'other')`); }
      catch (e) { shut = /already reviewed/i.test(String(e.message)); }
      if (!shut)
        throw new Error('a reviewed alert still took a new reason -- the office can '
          + 'read one thing and find another, which is what the short window used '
          + 'to prevent');

      // §6 -- and the refusal when the window really has passed is a
      // sentence, not "The 1440 minutes ... have passed".
      const al2 = q(`insert into alerts (shift_id, crew_id, type)
                     values ('${sh}', '${emp}', 'no_checkout') returning id`);
      q(`select set_my_alert_reason('${al2}', 'Forgot', 'forgot')`);
      q(`update alerts set worker_reason_at = now() - interval '2 days' where id = '${al2}'`);
      let msg = '';
      try { q(`select set_my_alert_reason('${al2}', 'Changed my mind', 'other')`); }
      catch (e) { msg = String(e.message); }
      if (!/passed/.test(msg))
        throw new Error('an expired window did not refuse: ' + msg);
      if (/1440/.test(msg))
        throw new Error('the refusal counts in minutes a day at a time: ' + msg);
      if (!/1 day/.test(msg))
        throw new Error('the refusal does not say how long they had: ' + msg);

      callableByWorkerNotPublic('set_my_alert_reason(uuid, text, text)');
    } },
  { file: 'supabase_attendance_window_values.sql',
    probe: () => {
      // The fixture reached this file with the previous one's values, so
      // start it from the state the LIVE database was actually in: a
      // reason window the office had tuned to 5, and an alert threshold
      // below grace. That is the state this file exists for.
      const set = JSON.parse(q(`select row_to_json(x) from (
        select grace_min, no_checkin_alert_min, reason_edit_window_min
          from attendance_settings where id) x`));
      if (set.reason_edit_window_min !== 1440)
        throw new Error('the reason window is ' + set.reason_edit_window_min
          + ' minutes; a value the office had already tuned was left alone when '
          + 'it should have been set to the day that was asked for');
      if (set.no_checkin_alert_min < set.grace_min)
        throw new Error('the no-check-in alert fires at ' + set.no_checkin_alert_min
          + ' minutes while grace runs to ' + set.grace_min
          + ', so a punctual coach is alerted on');

      // §1 -- a window the office had set to something else is still
      // carried to a day. This is the exact miss: the previous file
      // matched on 2, found 5, and did nothing.
      q(`update attendance_settings set reason_edit_window_min = 5 where id`);
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_attendance_window_values.sql')}`);
      if (q(`select reason_edit_window_min from attendance_settings where id`) !== '1440')
        throw new Error('a window sitting at some other value was not carried to a day');

      // §2 -- the floor lifts a too-small threshold and leaves a larger
      // one alone, which is the difference between a floor and a number.
      q(`update attendance_settings set no_checkin_alert_min = grace_min
          where id`);                       // equal: legal, but no margin
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_attendance_window_values.sql')}`);
      const lifted = Number(q(`select no_checkin_alert_min - grace_min
                                 from attendance_settings where id`));
      if (lifted < 5)
        throw new Error('the alert was left ' + lifted + ' minutes past grace');
      q(`update attendance_settings set no_checkin_alert_min = 45 where id`);
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_attendance_window_values.sql')}`);
      if (q(`select no_checkin_alert_min from attendance_settings where id`) !== '45')
        throw new Error('a deliberately wide threshold was pulled back down; this is '
          + 'a floor, not a setting');

      // §3 -- and the database refuses the broken shape outright, so it
      // cannot come back through the settings screen or a stray update.
      let refused = false;
      try { q(`update attendance_settings set no_checkin_alert_min = 1 where id`); }
      catch (e) { refused = /alert_after_grace/.test(String(e.message)); }
      if (!refused)
        throw new Error('an alert threshold below grace was accepted, so a punctual '
          + 'coach can be alerted on again');

      // §4 -- raising grace past the threshold is refused too. That is
      // the direction this actually broke in: grace moved, the alert
      // did not.
      let refusedUp = false;
      try { q(`update attendance_settings set grace_min = 90 where id`); }
      catch (e) { refusedUp = /alert_after_grace/.test(String(e.message)); }
      if (!refusedUp)
        throw new Error('grace was raised past the alert threshold without complaint, '
          + 'which is exactly how this happened the first time');
    } },
  { file: 'supabase_attendance_corrections.sql',
    probe: () => {
      const emp = q(`select id from admin_employees limit 1`);
      const loc = q(`select id from locations limit 1`);
      const cat = q(`select id from shift_categories limit 1`);
      const mc  = q(`insert into leave_types (code, label, is_paid)
                     values ('MC','Medical leave', true)
                     on conflict (code) do update set label = excluded.label
                     returning id`);
      const mk = (d, st, en) => q(`insert into shifts
          (crew_id, shift_date, start_time, end_time, location_id, category_id, status)
          values ('${emp}', date '${d}', '${st}', '${en}', '${loc}', '${cat}', 'absent')
          returning id`);
      // Signed in as somebody the gate lets through.
      q(`update _test_state set app_user = coalesce(app_user, gen_random_uuid())`);
      q(`update _test_state set crew = '${emp}'`);
      q(`update admin_employees set auth_user_id = (select auth.uid()) where id = '${emp}'`);

      // ── HALF A DAY OF MC. Two equal sessions, one marked. ────────────
      const am = mk('2026-07-06','09:00','12:00');
      const pm = mk('2026-07-06','14:00','17:00');
      q(`insert into alerts (shift_id, crew_id, type) values ('${pm}','${emp}','absent')`);
      const out = JSON.parse(q(`select mark_sessions_as_leave(array['${pm}']::uuid[],
                                 '${mc}', 'Called in at noon')`));
      if (out.sessions !== 1) throw new Error('marked ' + out.sessions + ' sessions');
      if (Number(out.days) !== 0.5)
        throw new Error('one of two equal sessions is half a day, got ' + out.days);
      if (q(`select status from shifts where id = '${pm}'`) !== 'on_leave')
        throw new Error('the marked session is not on leave');
      if (q(`select status from shifts where id = '${am}'`) !== 'absent')
        throw new Error('marking the afternoon also moved the morning, which is the '
          + 'whole reason this works per session');
      const lr = JSON.parse(q(`select row_to_json(x) from (
        select days, status, source, start_date, end_date from leave_requests
         where crew_id = '${emp}' and leave_type_id = '${mc}'
         order by applied_at desc limit 1) x`));
      if (Number(lr.days) !== 0.5 || lr.status !== 'approved' || lr.source !== 'office_correction')
        throw new Error('the leave record is wrong: ' + JSON.stringify(lr));
      if (lr.start_date !== lr.end_date)
        throw new Error('a single day of MC was recorded as a range');
      // THE ALERT IS CLOSED, NOT DELETED. The log still shows nobody tapped in.
      const resolved = JSON.parse(q(`select row_to_json(x) from (
        select status, resolution_action from alerts where shift_id = '${pm}') x`));
      if (resolved.status !== 'resolved' || resolved.resolution_action !== 'marked_as_leave')
        throw new Error('the absence alert was not closed as leave: '
          + JSON.stringify(resolved));

      // ── A SESSION THAT WAS WORKED IS NOT LEAVE ───────────────────────
      const worked = mk('2026-07-07','09:00','12:00');
      q(`insert into punches (shift_id, crew_id, type, source, accepted)
         values ('${worked}','${emp}','in','worker', true)`);
      let refused = false;
      try { q(`select mark_sessions_as_leave(array['${worked}']::uuid[],'${mc}', null)`); }
      catch (e) { refused = /have a check-in/.test(String(e.message)); }
      if (!refused)
        throw new Error('a session somebody checked in to was marked as leave, which '
          + 'would sweep a morning they taught into the afternoon they missed');

      // ── UNDO: VOID, DO NOT DELETE ────────────────────────────────────
      const undone = JSON.parse(q(`select undo_session_leave(array['${pm}']::uuid[])`));
      if (undone.sessions !== 1) throw new Error('nothing was undone');
      if (q(`select status from shifts where id = '${pm}'`) !== 'scheduled')
        throw new Error('the session did not go back to scheduled, so the scan will '
          + 'never look at it again');
      if (q(`select status from leave_requests where crew_id = '${emp}'
               and source = 'office_correction' order by applied_at desc limit 1`)
          !== 'cancelled')
        throw new Error('the leave record was left standing, or deleted');

      // ── A SESSION ROSTERED WRONG ─────────────────────────────────────
      // Rostered 13:00-15:00, actually worked to 17:00. The tap-out window
      // shut at 16:00 so there is no check-out, and the hours credited are
      // two instead of four.
      const bad = q(`insert into shifts
          (crew_id, shift_date, start_time, end_time, location_id, category_id, status)
          values ('${emp}', date '2026-07-08', '13:00', '15:00', '${loc}', '${cat}',
                  'incomplete') returning id`);
      q(`insert into punches (shift_id, crew_id, type, source, accepted, punched_at)
         values ('${bad}','${emp}','in','worker', true,
                 (date '2026-07-08' + time '13:00') at time zone 'Asia/Kuala_Lumpur')`);
      q(`insert into alerts (shift_id, crew_id, type) values ('${bad}','${emp}','no_checkout')`);

      let noReason = false;
      try { q(`select correct_shift_times('${bad}'::uuid, '13:00', '17:00', '   ')`); }
      // Matched on the demand, not on the noun: the same function now corrects
      // the pool as well, so its message says 'session' where it once said 'times'.
      catch (e) { noReason = /Say why/.test(String(e.message)); }
      if (!noReason)
        throw new Error('a published roster was changed with no reason recorded');

      const fixed = JSON.parse(q(`select correct_shift_times('${bad}'::uuid,
        '13:00', '17:00', 'Rostered to 15:00 in error; the class runs to 17:00',
        null, '17:00')`));
      if (fixed.status !== 'on_time')
        throw new Error('after the correction the session reads ' + fixed.status);
      if (fixed.early_min !== 0 || fixed.late_min !== 0)
        throw new Error('the punches were not re-read against the new window: '
          + JSON.stringify(fixed));
      // THE POINT. Hours are credited from the roster, so this is the only
      // thing that actually pays the two hours back.
      const hrs = q(`select extract(epoch from (end_time - start_time))/3600
                       from shifts where id = '${bad}'`);
      if (Number(hrs) !== 4)
        throw new Error('the session is still ' + hrs + ' hours long, so the coach is '
          + 'still short the two hours they worked');
      if (q(`select status from alerts where shift_id = '${bad}'`) !== 'resolved')
        throw new Error('the no-check-out alert the wrong roster raised is still open');
      if (q(`select resolution_action from alerts where shift_id = '${bad}'`)
          !== 'roster_corrected')
        throw new Error('the alert was closed as something other than a correction');
      // The before and after are kept, because a roster that changes
      // silently is its own problem.
      const trail = q(`select before_json->>'end_time' from audit_log
                        where table_name = 'shifts' and record_id = '${bad}'
                          and action = 'times_corrected' limit 1`);
      if (!/15:00/.test(trail))
        throw new Error('the old times were not recorded: ' + trail);

      // A correction that does NOT answer an alert leaves it open.
      const stillLate = q(`insert into shifts
          (crew_id, shift_date, start_time, end_time, location_id, category_id,
           status, late_min)
          values ('${emp}', date '2026-07-09', '09:00', '11:00', '${loc}', '${cat}',
                  'late', 40) returning id`);
      q(`insert into punches (shift_id, crew_id, type, source, accepted, punched_at)
         values ('${stillLate}','${emp}','in','worker', true,
                 (date '2026-07-09' + time '09:40') at time zone 'Asia/Kuala_Lumpur')`);
      q(`insert into alerts (shift_id, crew_id, type) values ('${stillLate}','${emp}','late')`);
      q(`select correct_shift_times('${stillLate}'::uuid, '09:00', '12:00',
           'End time was wrong; the start was right')`);
      if (q(`select status from alerts where shift_id = '${stillLate}'`) !== 'open')
        throw new Error('a late alert was closed by a correction that did not make the '
          + 'session any less late -- the roster was wrong AND they were late, and '
          + 'closing both because one was fixed loses the second');

      callableByWorkerNotPublic('mark_sessions_as_leave(uuid[], uuid, text)');
      callableByWorkerNotPublic('correct_shift_times(uuid, time, time, text, time, time)');
      mayCall('correct_shift_times(uuid, time, time, text, time, time)');
      mayCall('mark_sessions_as_leave(uuid[], uuid, text)');
    } },
  // ── The roster can be wrong about WHERE ─────────────────────────────
  // The coach stands at the right pool, taps, and is told they are
  // kilometres from where they should be. The tap is refused and there
  // is nothing either side can do about it afterwards except hand-enter
  // a time the coach already supplied.
  //
  // What makes correcting the pool more than a label change is that the
  // coordinates are already on the punch row. So the distance can be
  // re-measured against the pool they SHOULD have been rostered to, and
  // the answer does not depend on anybody's word for where they were.
  { file: 'supabase_roster_location_correction.sql',
    probe: () => {
      const emp = q(`select id from admin_employees limit 1`);
      const cat = q(`select id from shift_categories limit 1`);
      q(`update _test_state set crew = '${emp}', att_admin = true`);
      // Two pools 2 km apart. The roster says WRONG; the coach is at RIGHT.
      const wrong = q(`insert into locations (name, lat, lng, radius_m)
                         values ('Wrong Pool', 4.6000, 101.1000, 150) returning id`);
      const right = q(`insert into locations (name, lat, lng, radius_m)
                         values ('Right Pool', 4.6180, 101.1000, 150) returning id`);
      const mk = () => q(`insert into shifts
          (crew_id, shift_date, start_time, end_time, location_id, category_id, status)
          values ('${emp}', date '2027-02-08', '09:00', '11:00', '${wrong}',
                  '${cat}', 'geofence_flag') returning id`);
      try {
        const sh = mk();
        // The tap the wrong fence refused: at Right Pool, measured against
        // Wrong Pool, so rejected. Exactly what the Edge Function writes.
        const pin = q(`insert into punches
            (shift_id, crew_id, type, source, accepted, inside_fence,
             lat, lng, distance_m, punched_at)
            values ('${sh}','${emp}','in','worker', false, false,
                    4.6180, 101.1000, 2000,
                    (date '2027-02-08' + time '09:00') at time zone 'Asia/Kuala_Lumpur')
            returning id`);
        q(`insert into alerts (shift_id, crew_id, type)
             values ('${sh}','${emp}','geofence')`);

        // ── A POOL THAT IS NOT A POOL IS REFUSED ──────────────────────
        let bad = false;
        try { q(`select correct_shift_times('${sh}'::uuid,'09:00','11:00','Wrong pool',
                   null, null, '00000000-0000-0000-0000-000000000000'::uuid)`); }
        catch (e) { bad = /No such pool/.test(String(e.message)); }
        if (!bad) throw new Error('a session was moved to a pool that does not exist');

        // ── AND SO IS ONE THE CENTRE HAS SWITCHED OFF ─────────────────
        const off = q(`insert into locations (name, lat, lng, is_active)
                         values ('Closed Pool', 4.6, 101.1, false) returning id`);
        let shut = false;
        try { q(`select correct_shift_times('${sh}'::uuid,'09:00','11:00','Wrong pool',
                   null, null, '${off}'::uuid)`); }
        catch (e) { shut = /switched off/.test(String(e.message)); }
        if (!shut) throw new Error('a session was rostered to a pool the centre is not using');

        // ── MOVING IT RE-MEASURES AND RESCUES THE TAP ─────────────────
        const out = JSON.parse(q(`select correct_shift_times('${sh}'::uuid,
          '09:00','11:00','Rostered to Wrong Pool in error; the class is at Right Pool',
          null, null, '${right}'::uuid)`));
        if (out.location_moved !== true)
          throw new Error('it did not report the pool moving: ' + JSON.stringify(out));
        if (q(`select location_id from shifts where id = '${sh}'`) !== right)
          throw new Error('the session is still on the wrong pool');
        // THE POINT. The tap was always good; it was measured from the
        // wrong point. Re-measured, it is inside, so it is accepted.
        const after = JSON.parse(q(`select row_to_json(x) from (
          select accepted, inside_fence, distance_m from punches where id = '${pin}') x`));
        if (after.inside_fence !== true)
          throw new Error('the tap was not re-measured against the corrected pool: '
            + JSON.stringify(after));
        if (Number(after.distance_m) > 5)
          throw new Error('re-measured to ' + after.distance_m + ' m from a pool the '
            + 'coach was standing on, so the arithmetic is wrong');
        if (after.accepted !== true)
          throw new Error('a tap refused only by the WRONG fence is still refused '
            + 'after the pool was corrected, so the office must still hand-enter a '
            + 'time the coach already gave: ' + JSON.stringify(after));
        if (out.punches_accepted !== 1)
          throw new Error('it did not report accepting the tap: ' + JSON.stringify(out));
        // And the session reads as worked, not flagged.
        if (q(`select status from shifts where id = '${sh}'`) === 'geofence_flag')
          throw new Error('the session is still flagged for the wrong place');
        if (q(`select status from alerts where shift_id = '${sh}'`) !== 'resolved')
          throw new Error('the geofence alert the wrong pool raised is still open');

        // ── A TAP THAT IS STILL OUTSIDE STAYS REFUSED ─────────────────
        // Moving a pool must not be a way to wave through a tap made
        // somewhere else entirely.
        const sh2 = mk();
        const far = q(`insert into punches
            (shift_id, crew_id, type, source, accepted, inside_fence,
             lat, lng, distance_m, punched_at)
            values ('${sh2}','${emp}','in','worker', false, false,
                    4.9000, 101.4000, 9000, now()) returning id`);
        q(`select correct_shift_times('${sh2}'::uuid,'09:00','11:00',
             'Moved to Right Pool', null, null, '${right}'::uuid)`);
        const stillOut = JSON.parse(q(`select row_to_json(x) from (
          select accepted, inside_fence from punches where id = '${far}') x`));
        if (stillOut.accepted === true || stillOut.inside_fence === true)
          throw new Error('a tap made kilometres away was accepted by moving the '
            + 'pool, which makes the fence worth nothing: ' + JSON.stringify(stillOut));

        // ── AND A TIMES-ONLY CORRECTION LEAVES THE POOL ALONE ─────────
        // Six arguments, as an installed phone still sends.
        const sh3 = mk();
        q(`select correct_shift_times('${sh3}'::uuid,'09:00','12:00','End time wrong')`);
        if (q(`select location_id from shifts where id = '${sh3}'`) !== wrong)
          throw new Error('a correction that named no pool moved one anyway');

        callableByWorkerNotPublic('correct_shift_times(uuid, time, time, text, time, time, uuid)');
        mayCall('correct_shift_times(uuid, time, time, text, time, time, uuid)');
      } finally {
        q(`delete from alerts where shift_id in
             (select id from shifts where location_id in ('${wrong}','${right}'));
           delete from punches where shift_id in
             (select id from shifts where location_id in ('${wrong}','${right}'));
           delete from shifts where location_id in ('${wrong}','${right}');
           delete from locations where name in ('Wrong Pool','Right Pool','Closed Pool')`);
      }
    } },

  // ── A READ-ONLY FILE, AND THE REASON IT IS STILL TESTED ──────────────
  // It creates nothing and changes nothing, so "does it install" is the
  // whole of what reading it can tell you. What reading cannot tell you
  // is whether `issue_date` is really called that, whether a timestamp
  // prints in Ipoh's clock or the server's, and whether a ledger sorts
  // by when it happened or by how the month is spelt. Each of those was
  // wrong in the first draft and none of them raises an error -- they
  // produce a confident, readable, incorrect answer, which is the worst
  // kind of fault in a file whose whole job is to settle an argument
  // about somebody's money.
  // ── The sweep, and the one-credit correction it points at ────────────
  // THE PAIR IS THE POINT. The sweep must find the fault, the fix must
  // clear it, and re-running the fix must not hand out a second credit.
  // Each on its own proves nothing: a sweep that finds everything and a
  // fix that credits endlessly would both pass a test of their own.
  //
  // The fixture is the live account, row for row, as the audit reported
  // it: eight credits bought, five taken, one put back, three classes
  // taught. One credit short.
  // ── The one column the masterfile grid stands on ─────────────────────
  // GT, KLABZ, PATZ. A month grid is one column pair per instructor and
  // there is no room for "Asia Pacific Garden Supplies (M) Sdn Bhd".
  // What the file has to get right is not the column -- it is the
  // uniqueness, because two pools sharing GT puts both their hours in
  // one column with no way to tell which, and nobody would see it.
  // ── The timeline, and the one thing it must not do ───────────────────
  // It exists to answer "what happened between Thursday and Sunday".
  // Grouped by kind it is three lists and answers nothing, so what is
  // under test is the ORDER: a credit moving, a class being marked and a
  // line in the log have to interleave by the clock.
  // ── A correction that checks the sums, not its own signature ─────────
  // The file before this one asked "have I run?" and so could not see a
  // fix somebody had already made by hand. It fired on a balance that
  // was already right and took it one too high. This one asks "does the
  // arithmetic hold?" instead, which is the only question that sees
  // every correction however it was made.
  //
  // So the probe runs it on a state that needs it, and then on the state
  // it leaves behind. Standing down the second time is the whole point.
  // ── The two facts the masterfile colours in ──────────────────────────
  // Rest days say which days somebody is normally off; a lump sum says a
  // session was paid as an agreed amount rather than by the hour. The
  // constraints are what matter here: a weekday outside 1..7 would
  // colour the wrong column of a month grid, and a nil or negative lump
  // sum would print as a payment that is not one.
  // ── What each instructor is paid ─────────────────────────────────────
  // Two figures and no history. The constraints are what matter: a nil
  // or negative rate would compute silently into a payslip and read as a
  // deliberate decision that somebody works for free, where NULL reads
  // as nobody having said yet -- which is the truth until the office
  // types one.
  { file: 'supabase_instructor_rates.sql',
    probe: () => {
      const E = (q(`select id from admin_employees limit 1`) || '').trim();
      if (!E) throw new Error('no crew row to test against');
      try {
        q(`update admin_employees set monthly_salary = 3200.50, session_rate = 45
            where id = '${E}'`);
        if (q(`select monthly_salary from admin_employees where id = '${E}'`) !== '3200.50')
          throw new Error('a salary did not store to two decimal places');
        if (q(`select session_rate from admin_employees where id = '${E}'`) !== '45.00')
          throw new Error('a session rate did not store to two decimal places');

        for (const col of ['monthly_salary', 'session_rate']) {
          for (const bad of ['0', '-10']) {
            let took = false;
            try { q(`update admin_employees set ${col} = ${bad} where id = '${E}'`);
                  took = true; } catch (_) {}
            if (took)
              throw new Error(col + ' accepted ' + bad + '. Nought is not a rate: it '
                + 'would read as a deliberate decision that somebody works for free, '
                + 'and compute into a payslip without anyone noticing. Absent is NULL.');
          }
        }

        // NULL IS HOW "NOT AGREED" IS SAID, and it has to be allowed or
        // every crew member would need a figure invented for them.
        q(`update admin_employees set monthly_salary = null, session_rate = null
            where id = '${E}'`);
        if (q(`select monthly_salary is null and session_rate is null
                 from admin_employees where id = '${E}'`) !== 't')
          throw new Error('a rate cannot be left unsaid');
      } finally {
        q(`update admin_employees set monthly_salary = null, session_rate = null
            where id = '${E}'`);
      }
    } },

  { file: 'supabase_rest_days_and_lumpsum.sql',
    probe: () => {
      const E = (q(`select id from admin_employees limit 1`) || '').trim();
      if (!E) throw new Error('no crew row to test against');
      const before = q(`select coalesce(rest_days::text, 'NULL')
                          from admin_employees where id = '${E}'`);
      try {
      // NULL IS NOT "WORKS EVERY DAY". It is "nobody has said", and the
      // reports lean on the difference: assuming no rest days would
      // paint a false colour on every Sunday of a real month.
      q(`update admin_employees set rest_days = null where id = '${E}'`);
      if (q(`select rest_days is null from admin_employees where id = '${E}'`) !== 't')
        throw new Error('rest_days cannot be left unsaid');

      q(`update admin_employees set rest_days = array[1,7]::smallint[] where id = '${E}'`);
      if (q(`select array_length(rest_days,1) from admin_employees where id = '${E}'`) !== '2')
        throw new Error('a two-day rest pattern did not store');

      // ISO weekdays, 1..7. An 8 or a 0 would land outside the grid.
      for (const bad of ['array[0]::smallint[]', 'array[8]::smallint[]',
                         'array[1,9]::smallint[]']) {
        let took = false;
        try { q(`update admin_employees set rest_days = ${bad} where id = '${E}'`);
              took = true; } catch (_) {}
        if (took)
          throw new Error(bad + ' was accepted as a rest day. Weekdays are 1 = Monday '
            + 'to 7 = Sunday, the same numbering as weekly_sessions, so that nobody '
            + 'has to convert between two schemes to answer one question.');
      }
      // An empty array is not a rest pattern either.
      let empty = false;
      try { q(`update admin_employees set rest_days = array[]::smallint[]
                where id = '${E}'`); empty = true; } catch (_) {}
      if (empty) throw new Error('an empty array was accepted; use NULL for "not set"');

      // ── The lump sum ──
      const sh = q(`select id from shifts limit 1`);
      if (sh) {
        q(`update shifts set lumpsum_amount = 250.00, lumpsum_note = 'School gala'
            where id = '${sh}'`);
        if (q(`select lumpsum_amount from shifts where id = '${sh}'`) !== '250.00')
          throw new Error('a lump sum did not store to two decimal places');
        for (const bad of ['0', '-50']) {
          let took = false;
          try { q(`update shifts set lumpsum_amount = ${bad} where id = '${sh}'`);
                took = true; } catch (_) {}
          if (took)
            throw new Error('a lump sum of ' + bad + ' was accepted. It would print as '
              + 'a payment that is not one; absent means no lump sum, and NULL says it.');
        }
        q(`update shifts set lumpsum_amount = null, lumpsum_note = null
            where id = '${sh}'`);
      }
      } finally {
        q(`update admin_employees set rest_days = `
          + (before === 'NULL' ? 'null' : `'${before}'::smallint[]`)
          + ` where id = '${E}'`);
      }
    } },

  // ── One day, one person, one answer ──────────────────────────────────
  // The resolver is the whole file. A roster that tints a day and a
  // payslip that counts it must not each work it out, because two
  // implementations of one rule is how a screen and a payslip come to
  // disagree about the same Tuesday.
  { file: 'supabase_rest_day_module.sql',
    probe: () => {
      const E = (q(`select id from admin_employees limit 1`) || '').trim();
      if (!E) throw new Error('no crew row to test against');
      const before = q(`select coalesce(rest_days::text, 'NULL')
                          from admin_employees where id = '${E}'`);
      const is = (d) => q(`select crew_is_rest_day('${E}', date '${d}')`);
      try {
      // Mondays off. 2026-11-02 is a Monday, 2026-11-05 a Thursday.
      q(`update admin_employees set rest_days = array[1]::smallint[] where id = '${E}';
         delete from crew_rest_overrides where crew_id = '${E}';`);
      if (is('2026-11-02') !== 't') throw new Error('the weekday pattern is not read');
      if (is('2026-11-05') !== 'f') throw new Error('a working day came back as a rest');

      // ── A SWAP IS TWO FACTS, and recording one leaves somebody with
      // six working days or with two rests.
      q(`insert into crew_rest_overrides (crew_id, on_date, is_rest, reason)
           values ('${E}', date '2026-11-02', false, 'Covering for Sally'),
                  ('${E}', date '2026-11-05', true,  'Moved from Monday');`);
      if (is('2026-11-02') !== 'f')
        throw new Error('a rest day moved away is still reading as a rest day');
      if (is('2026-11-05') !== 't')
        throw new Error('a rest day moved to a Thursday is not reading as one');
      // The week still has exactly one rest in it, which is the point of
      // writing both halves.
      const week = ['2026-11-02','2026-11-03','2026-11-04','2026-11-05',
                    '2026-11-06','2026-11-07','2026-11-08']
        .filter(d => is(d) === 't');
      if (week.length !== 1)
        throw new Error('the week has ' + week.length + ' rest days after a swap: '
          + week.join(', '));

      // ── ONE ROW PER PERSON PER DAY ──
      let twice = false;
      try {
        q(`insert into crew_rest_overrides (crew_id, on_date, is_rest)
             values ('${E}', date '2026-11-02', true)`);
        twice = true;
      } catch (_) {}
      if (twice)
        throw new Error('two rows were allowed for one person on one day. They can '
          + 'say opposite things, and the answer would depend on which came back '
          + 'first.');

      // Nobody with no pattern and no override has a rest day, and that
      // is false rather than null -- a null would make every caller
      // handle a third case that never means anything useful.
      q(`delete from crew_rest_overrides where crew_id = '${E}';
         update admin_employees set rest_days = null where id = '${E}';`);
      if (is('2026-11-02') !== 'f')
        throw new Error('somebody with nothing recorded came back as having a rest '
          + 'day, or as null');

      // ── THE ANON KEY MUST NOT BE ABLE TO ASK ──
      // It is printed in every page we serve, and this answers a
      // question about a named member of staff.
      if (q(`select has_function_privilege('anon', 'public.crew_is_rest_day(uuid,date)',
                                           'execute')`) === 't')
        throw new Error('crew_is_rest_day is callable with the anon key');
      // And the Edge Functions must be able to: revoke from public takes
      // it from service_role too, which security definer does not undo.
      if (q(`select has_function_privilege('service_role',
               'public.crew_is_rest_day(uuid,date)', 'execute')`) !== 't')
        throw new Error('service_role cannot call crew_is_rest_day, so an Edge '
          + 'Function would answer "we could not check that just now"');
      if (q(`select has_function_privilege('authenticated',
               'public.crew_is_rest_day(uuid,date)', 'execute')`) !== 't')
        throw new Error('the website cannot call crew_is_rest_day');

      // The table is locked.
      if (q(`select relrowsecurity from pg_class
              where relname = 'crew_rest_overrides'`) !== 't')
        throw new Error('crew_rest_overrides has no row security, and the anon key '
          + 'is printed in every page we serve');
      } finally {
        q(`delete from crew_rest_overrides where crew_id = '${E}';
           update admin_employees set rest_days = `
          + (before === 'NULL' ? 'null' : `'${before}'::smallint[]`)
          + ` where id = '${E}'`);
      }
    } },

  { file: 'supabase_undo_double_correction.sql',
    probe: () => {
      const K  = '64173480-0000-0000-0000-0000000000d7';
      const LT = '11111111-0000-0000-0000-0000000000ad';
      const run = () => {
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -F '|' -f `
          + path.join(WORK, 'supabase_undo_double_correction.sql'));
        if (r.status !== 0)
          throw new Error('the file did not run: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
        return ((r.stdout || '') + (r.stderr || '')).trim();
      };
      const bal = () => q(`select remaining_balance from student_credit_balances
                            where student_id = '${K}'`);
      // credit_move lives in supabase_class_credit_policy.sql, which needs
      // lesson_type_is_training from the training file. Neither is in
      // FILES, and this probe runs before the sweep's does, so it cannot
      // lean on that one having installed them.
      for (const f of ['supabase_training_programmes.sql',
                       'supabase_class_credit_policy.sql']) {
        const src = path.join(ROOT, f);
        if (!fs.existsSync(src)) throw new Error(f + ' is gone');
        const to = path.join(WORK, f);
        fs.copyFileSync(src, to); fs.chmodSync(to, 0o644);
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${to}`);
        if (r.status !== 0)
          throw new Error(f + ' would not install: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
      }
      if (q(`select count(*) from pg_proc where proname = 'credit_move'`) !== '1')
        throw new Error('credit_move is not installed, so nothing below is tested');
      try {
      // The live ledger: 8 bought, the 30 Nov fault, and the fault put
      // right TWICE. Four classes attended, balance 5, one too high.
      q(`insert into scheduler_lesson_types (id, name) values ('${LT}','Undo LTS')
           on conflict (id) do nothing;
         insert into students (id, name, is_active)
           values ('${K}', 'Kuan Shao Cong', true);
         insert into student_credit_balances (student_id, lesson_type_id,
                                              initial_balance, remaining_balance)
           values ('${K}', '${LT}', 8, 5);
         insert into credit_purchases (student_id, lesson_type_id, purchase_date,
                                       credits_added, source, notes)
           values ('${K}','${LT}', date '2026-11-18',  4, 'pending_credit_confirmed','Confirmed'),
                  ('${K}','${LT}', date '2026-11-30', -1, 'attendance','Marked from the office'),
                  ('${K}','${LT}', date '2026-11-30', -1, 'attendance','Marked from the office'),
                  ('${K}','${LT}', date '2026-11-30',  1, 'attendance','Un-marked, was attended'),
                  ('${K}','${LT}', date '2026-11-30', -1, 'attendance','Marked attended'),
                  ('${K}','${LT}', date '2026-12-04', -1, 'attendance','Marked from the office'),
                  ('${K}','${LT}', date '2026-12-04', -1, 'attendance','Marked from the office'),
                  ('${K}','${LT}', date '2026-12-04',  4, 'pending_credit_confirmed','Confirmed'),
                  ('${K}','${LT}', date '2026-12-06',  1, 'attendance','Credit returned from the office'),
                  ('${K}','${LT}', date '2026-12-07', -1, 'attendance','Marked attended'),
                  ('${K}','${LT}', date '2026-12-07',  1, 'attendance','Correction: double deduction 30 Nov 2026.');`);
      ['d1','d2','d3','d4'].forEach((sfx, i) => {
        q(`insert into weekly_sessions (id, week_start_date, weekday, start_minute,
                                        duration_minutes, lesson_type_id)
             values ('ccc00000-0000-0000-0000-0000000000${sfx}', date '2026-11-30',
                     ${i + 1}, 600, 60, '${LT}');
           insert into weekly_session_students (session_id, student_id, student_name,
                                                attendance_status)
             values ('ccc00000-0000-0000-0000-0000000000${sfx}', '${K}',
                     'Kuan Shao Cong', 'attended');`);
      });

      if (bal() !== '5') throw new Error('the fixture did not start at 5');
      const first = run();
      if (bal() !== '4')
        throw new Error('the balance did not come back to 4: it reads ' + bal());
      if (!/One credit taken back/.test(first))
        throw new Error('the file did not say what it did: ' + first);
      if (!/IT ADDS UP/.test(first))
        throw new Error('after the correction the sums still do not reconcile: ' + first);

      // THE LEDGER AND THE BALANCE MOVED TOGETHER. A file that wrote the
      // balance directly would pass everything above and fail here.
      const net = q(`select coalesce(sum(credits_added),0) from credit_purchases
                      where student_id = '${K}'`);
      if (Number(net) !== Number(bal()))
        throw new Error('the ledger says ' + net + ' and the balance ' + bal()
          + '. credit_move moves both or neither.');

      // ── RUN IT AGAIN: IT MUST STAND DOWN ──
      const second = run();
      if (bal() !== '4')
        throw new Error('a second run moved the balance again, to ' + bal()
          + '. The arithmetic was already right and the file had nothing to do.');
      if (!/NOTHING HAS BEEN CHANGED/.test(second))
        throw new Error('a second run did not say it was standing down: ' + second);

      // ── AND IT REFUSES A GAP IT WAS NOT WRITTEN FOR ──
      // Out by three is not this file's job, and guessing would be worse
      // than doing nothing. The gap has to be made in CLASSES against
      // deductions -- buying three more credits moves the balance and
      // not the reconciliation, which is the distinction the file turns
      // on and which this step got wrong the first time.
      ['e1','e2','e3'].forEach((sfx, i) => {
        q(`insert into weekly_sessions (id, week_start_date, weekday, start_minute,
                                        duration_minutes, lesson_type_id)
             values ('ccc00000-0000-0000-0000-0000000000${sfx}', date '2026-12-07',
                     ${i + 1}, 600, 60, '${LT}');
           insert into weekly_session_students (session_id, student_id, student_name,
                                                attendance_status)
             values ('ccc00000-0000-0000-0000-0000000000${sfx}', '${K}',
                     'Kuan Shao Cong', 'attended');`);
      });
      const before = bal();
      const wide = run();
      if (!/only handles the one-credit case/.test(wide))
        throw new Error('the file acted on a gap of three, which it was not written '
          + 'for: ' + wide);
      if (bal() !== before)
        throw new Error('it changed the balance anyway, from ' + before
          + ' to ' + bal());
      q(`delete from weekly_session_students where session_id in
           ('ccc00000-0000-0000-0000-0000000000e1',
            'ccc00000-0000-0000-0000-0000000000e2',
            'ccc00000-0000-0000-0000-0000000000e3');
         delete from weekly_sessions where id in
           ('ccc00000-0000-0000-0000-0000000000e1',
            'ccc00000-0000-0000-0000-0000000000e2',
            'ccc00000-0000-0000-0000-0000000000e3');`);
      } finally {
        q(`delete from weekly_session_students where student_id = '${K}';
           delete from weekly_sessions where id in ('ccc00000-0000-0000-0000-0000000000d1','ccc00000-0000-0000-0000-0000000000d2','ccc00000-0000-0000-0000-0000000000d3','ccc00000-0000-0000-0000-0000000000d4');
           delete from credit_purchases where student_id = '${K}';
           delete from student_credit_balances where student_id = '${K}';
           delete from students where id = '${K}';
           delete from scheduler_lesson_types where id = '${LT}';`);
      }
    } },

  { file: 'supabase_credit_timeline.sql',
    probe: () => {
      const K  = '64173480-0000-0000-0000-0000000000e1';
      const LT = '11111111-0000-0000-0000-0000000000ae';
      try {
      q(`insert into scheduler_lesson_types (id, name) values ('${LT}','Timeline LTS')
           on conflict (id) do nothing;
         insert into students (id, name, is_active)
           values ('${K}', 'Kuan Shao Cong', true);
         insert into student_credit_balances (student_id, lesson_type_id,
                                              initial_balance, remaining_balance)
           values ('${K}', '${LT}', 8, 5);
         insert into weekly_sessions (id, week_start_date, weekday, start_minute,
                                      duration_minutes, lesson_type_id)
           values ('ccc00000-0000-0000-0000-0000000000e1', date '2026-11-30', 1, 600, 60, '${LT}');
         insert into weekly_session_students (session_id, student_id, student_name,
                                              attendance_status, marked_at)
           values ('ccc00000-0000-0000-0000-0000000000e1', '${K}', 'Kuan Shao Cong',
                   'attended', timestamptz '2026-12-07 13:52+08');
         insert into credit_purchases (student_id, lesson_type_id, purchase_date,
                                       credits_added, source, notes, created_at)
           values ('${K}','${LT}', date '2026-11-18',  4, 'pending_credit_confirmed',
                   'Confirmed', timestamptz '2026-11-18 11:02+08'),
                  ('${K}','${LT}', date '2026-12-06',  1, 'attendance',
                   'Credit returned from the office', timestamptz '2026-12-06 16:40+08'),
                  ('${K}','${LT}', date '2026-12-07', -1, 'attendance',
                   'Marked attended', timestamptz '2026-12-07 13:52+08');`);

      const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -F '|' -f `
        + path.join(WORK, 'supabase_credit_timeline.sql'));
      if (r.status !== 0)
        throw new Error('the file did not run: '
          + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
      const lines = (r.stdout || '').trim().split('\n');
      const text = lines.join('\n');

      // ── IPOH TIME. 16:40 local is 08:40 UTC; printed in the server's
      // zone this file would place an afternoon correction in the
      // morning and put it on the wrong side of a lunchtime mark.
      if (!/06 Dec  16:40/.test(text))
        throw new Error('the timeline is not in Ipoh time: '
          + (text.match(/06 Dec\s+[0-9:]+/) || ['nothing'])[0]);

      // ── THE ORDER IS THE CLOCK, NOT THE KIND ──
      const at = (re) => lines.findIndex(l => re.test(l));
      const bought  = at(/CREDIT BACK  \+4/);
      const marked  = at(/CLASS MARKED/);
      const office  = at(/Credit returned from the office/);
      const taken   = at(/CREDIT TAKEN  -1/);
      if (bought < 0 || marked < 0 || office < 0 || taken < 0)
        throw new Error('the timeline is missing one of its four events: ' + text);
      // 18 Nov purchase, 6 Dec office return, 7 Dec mark — in that order,
      // with the class mark sitting between credit rows rather than in a
      // block of its own after them.
      if (!(bought < office && office < marked))
        throw new Error('the timeline is grouped by kind rather than ordered by the '
          + 'clock. A class mark on 7 December is listed before a credit returned on '
          + '6 December, which is the one thing this file exists to get right:\n' + text);

      // A swimmer who is not there must not read as an empty timeline.
      const src = fs.readFileSync(path.join(WORK, 'supabase_credit_timeline.sql'), 'utf8')
        .replace("'Kuan Shao Cong'::text as swimmer_name", "'Nobody Here'::text as swimmer_name");
      const f = path.join(WORK, 'tl_none.sql');
      fs.writeFileSync(f, src); fs.chmodSync(f, 0o644);
      const none = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f ${f}`);
      if (!/NO SWIMMER OF THAT NAME/.test(none.stdout || ''))
        throw new Error('a name matching nobody returns a blank timeline with no sign '
          + 'that nobody was found');
      } finally {
        q(`delete from weekly_session_students where student_id = '${K}';
           delete from weekly_sessions where id = 'ccc00000-0000-0000-0000-0000000000e1';
           delete from credit_purchases where student_id = '${K}';
           delete from student_credit_balances where student_id = '${K}';
           delete from students where id = '${K}';
           delete from scheduler_lesson_types where id = '${LT}';`);
      }
    } },

  { file: 'supabase_location_short_codes.sql',
    probe: () => {
      const L1 = 'a0000000-0000-0000-0000-0000000000c1';
      const L2 = 'a0000000-0000-0000-0000-0000000000c2';
      try {
      q(`insert into locations (id, name, lat, lng, short_code)
           values ('${L1}', 'Greentown Pool', 4.59, 101.09, 'GT');`);

      // ONE CODE, ONE POOL.
      let shared = false;
      try {
        q(`insert into locations (id, name, lat, lng, short_code)
             values ('${L2}', 'Another Pool', 4.60, 101.10, 'GT');`);
        shared = true;
      } catch (_) { /* refused, which is the point */ }
      if (shared)
        throw new Error('two pools were allowed the same code. Both their hours would '
          + 'land in one column of the masterfile with nothing to say which was which.');

      // Case does not make it a different pool.
      let cased = false;
      try {
        q(`insert into locations (id, name, lat, lng, short_code)
             values ('${L2}', 'Another Pool', 4.60, 101.10, 'gt');`);
        cased = true;
      } catch (_) {}
      if (cased)
        throw new Error('"gt" was accepted beside "GT" — case is not what tells two '
          + 'pools apart');

      // A RETIRED POOL DOES NOT HOLD ITS CODE HOSTAGE. It keeps the code
      // in its own history; the name is free for whatever replaces it.
      q(`update locations set is_active = false where id = '${L1}';
         insert into locations (id, name, lat, lng, short_code)
           values ('${L2}', 'Greentown Pool 2', 4.60, 101.10, 'GT');`);
      if (q(`select count(*) from locations where upper(short_code) = 'GT'`) !== '2')
        throw new Error('a retired pool blocked its code being reused');

      // Blank is allowed, and is the state every pool starts in: the
      // grid falls back to the full name, which is long but never wrong.
      q(`update locations set short_code = null where id = '${L2}'`);

      // Shape: a code is short and carries no padding.
      let tooLong = false;
      try {
        q(`update locations set short_code = 'FARTOOLONG' where id = '${L2}'`);
        tooLong = true;
      } catch (_) {}
      if (tooLong) throw new Error('a ten-character code was accepted');
      let padded = false;
      try {
        q(`update locations set short_code = ' GT ' where id = '${L2}'`);
        padded = true;
      } catch (_) {}
      if (padded)
        throw new Error('" GT " was accepted. A trailing space is exactly how one pool '
          + 'became five in the sheet this replaces.');
      } finally {
        q(`delete from locations where id in ('${L1}', '${L2}')`);
      }
    } },

  { file: 'supabase_credit_drop_sweep.sql',
    probe: () => {
      // credit_move lives in supabase_class_credit_policy.sql, which
      // needs lesson_type_is_training from the training file. Neither is
      // in FILES, so the probe installs them for itself.
      for (const f of ['supabase_training_programmes.sql',
                       'supabase_class_credit_policy.sql']) {
        const src = path.join(ROOT, f);
        if (!fs.existsSync(src)) throw new Error(f + ' is gone');
        const to = path.join(WORK, f);
        fs.copyFileSync(src, to); fs.chmodSync(to, 0o644);
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${to}`);
        if (r.status !== 0)
          throw new Error(f + ' would not install: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
      }
      if (q(`select count(*) from pg_proc where proname = 'credit_move'`) !== '1')
        throw new Error('credit_move is not installed, so nothing below is tested');

      const K  = '64173480-0000-0000-0000-00000000c0c0';
      const LT = '11111111-0000-0000-0000-0000000000aa';
      const AC = '23fc51aa-0000-0000-0000-00000000c0c0';
      const C1 = 'cccc0000-0000-0000-0000-0000000000c1';
      const C2 = 'cccc0000-0000-0000-0000-0000000000c2';
      const C3 = 'cccc0000-0000-0000-0000-0000000000c3';

      const mv = (d, n, note) =>
        `('${K}','${LT}', date '${d}', ${n}, '${n > 0 && !/^Un-/.test(note)
           ? 'pending_credit_confirmed' : 'attendance'}', '${note}')`;

      try {
      q(`insert into scheduler_lesson_types (id, name) values ('${LT}','Personal LTS')
           on conflict (id) do nothing;
         insert into parent_accounts (id) values ('${AC}') on conflict (id) do nothing;
         insert into students (id, name, account_id, guardian_name, guardian_phone, is_active)
           values ('${K}','Credit Sweep Fixture','${AC}','A Guardian','0120000000', true);
         insert into credit_purchases (student_id, lesson_type_id, purchase_date,
                                       credits_added, source, notes)
           values ${[mv('2026-11-18',  4, 'Confirmed'),
                     mv('2026-11-30', -1, 'Marked from the office'),
                     mv('2026-11-30', -1, 'Marked from the office'),
                     mv('2026-11-30',  1, 'Un-marked, was attended'),
                     mv('2026-11-30', -1, 'Marked attended'),
                     mv('2026-12-04', -1, 'Marked from the office'),
                     mv('2026-12-04', -1, 'Marked from the office'),
                     mv('2026-12-04',  4, 'Confirmed')].join(',')};
         insert into student_credit_balances (student_id, lesson_type_id,
                                              initial_balance, remaining_balance)
           values ('${K}','${LT}', 8, 4);
         insert into weekly_sessions (id, week_start_date, weekday, start_minute,
                                      duration_minutes, lesson_type_id)
           values ('${C1}', date '2026-11-30', 1, 600, 60, '${LT}'),
                  ('${C2}', date '2026-11-30', 3, 600, 60, '${LT}'),
                  ('${C3}', date '2026-11-30', 4, 600, 60, '${LT}');
         insert into weekly_session_students (session_id, student_id, student_name,
                                              attendance_status)
           values ('${C1}','${K}','Credit Sweep Fixture','attended'),
                  ('${C2}','${K}','Credit Sweep Fixture','attended'),
                  ('${C3}','${K}','Credit Sweep Fixture','attended');`);

      const sweep = () => {
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -F '|' -f `
          + path.join(WORK, 'supabase_credit_drop_sweep.sql'));
        if (r.status !== 0)
          throw new Error('the sweep did not run: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
        return (r.stdout || '').trim();
      };

      // ── IT FINDS HIM, AND SAYS WHICH WAY ROUND ──
      const before = sweep();
      if (!/SHORT BY 1 credit/.test(before))
        throw new Error('the sweep did not find a swimmer charged for a lesson that '
          + 'is not on their record: ' + before);
      if (!/Credit Sweep Fixture/.test(before))
        throw new Error('the sweep found something but does not name who');
      if (!/5 deduction\(s\) worth 5, 1 put back, against 3 class/.test(before))
        throw new Error('the sweep does not show the working: ' + before);
      // A swimmer who is simply new must not be listed, or the handful
      // that matter are buried.
      q(`insert into students (id, name) values
           ('64173480-0000-0000-0000-00000000c0c1','Brand New Swimmer');`);
      if (/Brand New Swimmer/.test(sweep()))
        throw new Error('a swimmer with no credits and no classes is listed as a fault');
      q(`delete from students where id = '64173480-0000-0000-0000-00000000c0c1'`);
      } finally {
        q(`delete from weekly_session_students where student_id = '${K}';
           delete from weekly_sessions where id in ('${C1}','${C2}','${C3}');
           delete from credit_purchases where student_id = '${K}';
           delete from student_credit_balances where student_id = '${K}';
           delete from students where id in ('${K}','64173480-0000-0000-0000-00000000c0c1');
           delete from parent_accounts where id = '${AC}';
           delete from scheduler_lesson_types where id = '${LT}';`);
      }
    } },

  // The correction itself, against the same story. It is kept apart from
  // the sweep's probe because what is under test here is different: that
  // it puts back exactly one credit, that it leaves the ledger and the
  // balance agreeing, and that running it twice is harmless.
  { file: 'supabase_fix_kuan_shao_cong_credit.sql',
    probe: () => {
      const LT = '11111111-0000-0000-0000-0000000000ab';
      const K  = '64173480-0000-0000-0000-00000000f1f1';
      const C1 = 'cccc0000-0000-0000-0000-0000000000f1';
      const C2 = 'cccc0000-0000-0000-0000-0000000000f2';
      const C3 = 'cccc0000-0000-0000-0000-0000000000f3';
      const run = () => {
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -F '|' -f `
          + path.join(WORK, 'supabase_fix_kuan_shao_cong_credit.sql'));
        if (r.status !== 0)
          throw new Error('the fix did not run: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
        return ((r.stdout || '') + (r.stderr || '')).trim();
      };
      try {
      // THE FILE NAMES ONE SWIMMER, so the fixture has to carry that
      // name. If the live swimmer is ever renamed this probe goes red,
      // which is right: the file would stop working too.
      q(`insert into scheduler_lesson_types (id, name) values ('${LT}','Personal LTS 2')
           on conflict (id) do nothing;
         insert into students (id, name, is_active)
           values ('${K}', 'Kuan Shao Cong', true);
         insert into credit_purchases (student_id, lesson_type_id, purchase_date,
                                       credits_added, source, notes)
           values ('${K}','${LT}', date '2026-11-18',  4, 'pending_credit_confirmed','Confirmed'),
                  ('${K}','${LT}', date '2026-11-30', -1, 'attendance','Marked from the office'),
                  ('${K}','${LT}', date '2026-11-30', -1, 'attendance','Marked from the office'),
                  ('${K}','${LT}', date '2026-11-30',  1, 'attendance','Un-marked, was attended'),
                  ('${K}','${LT}', date '2026-11-30', -1, 'attendance','Marked attended'),
                  ('${K}','${LT}', date '2026-12-04', -1, 'attendance','Marked from the office'),
                  ('${K}','${LT}', date '2026-12-04', -1, 'attendance','Marked from the office'),
                  ('${K}','${LT}', date '2026-12-04',  4, 'pending_credit_confirmed','Confirmed');
         insert into student_credit_balances (student_id, lesson_type_id,
                                              initial_balance, remaining_balance)
           values ('${K}','${LT}', 8, 4);
         insert into weekly_sessions (id, week_start_date, weekday, start_minute,
                                      duration_minutes, lesson_type_id)
           values ('${C1}', date '2026-11-30', 1, 600, 60, '${LT}'),
                  ('${C2}', date '2026-11-30', 3, 600, 60, '${LT}'),
                  ('${C3}', date '2026-11-30', 4, 600, 60, '${LT}');
         insert into weekly_session_students (session_id, student_id, student_name,
                                              attendance_status)
           values ('${C1}','${K}','Kuan Shao Cong','attended'),
                  ('${C2}','${K}','Kuan Shao Cong','attended'),
                  ('${C3}','${K}','Kuan Shao Cong','attended');`);

      const first = run();
      if (!/Balance now\|5/.test(first))
        throw new Error('the balance did not go from 4 to 5: ' + first);
      if (!/\+1  attendance/.test(first))
        throw new Error('no correction row was written to the ledger: ' + first);
      if (!/3 credit\(s\) consumed against 3 class\(es\)/.test(first))
        throw new Error('credits and classes still do not reconcile after the fix: '
          + first);

      // THE LEDGER AND THE BALANCE MOVED TOGETHER. Had the file typed a
      // number into the balance instead of going through credit_move,
      // this is the assertion that would catch it.
      const net = q(`select coalesce(sum(credits_added),0) from credit_purchases
                      where student_id = '${K}'`);
      const bal = q(`select remaining_balance from student_credit_balances
                      where student_id = '${K}'`);
      if (Number(net) !== Number(bal))
        throw new Error('the ledger says ' + net + ' and the balance says ' + bal
          + '. They must move together, which is the whole reason this goes '
          + 'through credit_move() rather than an update.');

      // RUN TWICE, CREDIT ONCE.
      const second = run();
      if (!/Already put right/.test(second))
        throw new Error('a second run did not recognise its own work: ' + second);
      if (!/Balance now\|5/.test(second))
        throw new Error('running it twice handed out a second credit — the balance '
          + 'is now ' + (second.match(/Balance now\|(\S+)/) || [])[1]);
      if (q(`select count(*) from credit_purchases where student_id = '${K}'
              and notes like 'Correction: double deduction%'`) !== '1')
        throw new Error('a second correction row was written');
      } finally {
        q(`delete from weekly_session_students where student_id = '${K}';
           delete from weekly_sessions where id in ('${C1}','${C2}','${C3}');
           delete from credit_purchases where student_id = '${K}';
           delete from student_credit_balances where student_id = '${K}';
           delete from students where id = '${K}';
           delete from scheduler_lesson_types where id = '${LT}';`);
      }
    } },

  { file: 'supabase_swimmer_credit_audit.sql',
    probe: () => {
      const LT = 'f0000000-0000-0000-0000-0000000000aa';
      const ST = 'f0000000-0000-0000-0000-0000000000d1';
      const AC = '23fc51aa-0000-0000-0000-0000000000d1';
      // A swimmer whose story is known in advance: RM200 for 4 credits,
      // one class attended, one absent, one cancelled, one past and
      // never marked, and a replacement still hanging. Four credits in,
      // two out, so the answer is 2.
      q(`insert into scheduler_lesson_types (id, name) values ('${LT}', 'Audit LTS')
           on conflict (id) do nothing;
         insert into parent_accounts (id) values ('${AC}') on conflict (id) do nothing;
         insert into students (id, name, account_id, guardian_name, guardian_phone,
                               tc_accepted_at, is_active)
           values ('${ST}', 'Audit Fixture Swimmer', '${AC}', 'A Guardian',
                   '0123456789', timestamptz '2026-11-18 10:00+08', true);
         insert into student_enrollments (student_id, lesson_type_id, quantity)
           values ('${ST}', '${LT}', 1);`);

      const INV = 'f0000000-0000-0000-0000-00000000aaa1';
      q(`insert into invoices (id, invoice_number, account_id, issue_date,
                               total_amount, amount_paid, status)
           values ('${INV}', 'INV-AUDIT', '${AC}', date '2026-11-18', 200, 200, 'paid');
         insert into invoice_lines (invoice_id, description, student_ids, amount,
                                    is_billable, credits_per_swimmer, lesson_type_id)
           values ('${INV}', 'Audit LTS 4 credits', '${ST}', 200, true, 4, '${LT}');
         insert into payments (invoice_id, receipt_number, payment_date, amount,
                               payment_method)
           values ('${INV}', 'RCP-AUDIT', date '2026-11-18', 200, 'bank_transfer');
         insert into pending_credits (invoice_id, student_id, lesson_type_id,
                                      credits_per_swimmer, status, confirmed_at, created_at)
           values ('${INV}', '${ST}', '${LT}', 4, 'confirmed',
                   timestamptz '2026-11-18 11:00+08', timestamptz '2026-11-18 10:30+08');`);

      // THE LEDGER, WITH DECEMBER AFTER NOVEMBER. Sorted as text,
      // "05 Dec 2026" comes before "18 Nov 2026" and the running
      // balance reads as nonsense.
      q(`insert into credit_purchases (student_id, lesson_type_id, purchase_date,
                                       credits_added, source, notes)
           values ('${ST}', '${LT}', date '2026-11-18',  4, 'pending_credit_confirmed', 'Confirmed'),
                  ('${ST}', '${LT}', date '2026-11-23', -1, 'attendance', 'Marked attended'),
                  ('${ST}', '${LT}', date '2026-12-05', -1, 'attendance', 'Marked absent');
         insert into student_credit_balances (student_id, lesson_type_id,
                                              initial_balance, remaining_balance)
           values ('${ST}', '${LT}', 4, 2);`);

      const S1 = 'f0000000-0000-0000-0000-0000000000a1';
      const S2 = 'f0000000-0000-0000-0000-0000000000a2';
      const S3 = 'f0000000-0000-0000-0000-0000000000a3';
      const S4 = 'f0000000-0000-0000-0000-0000000000a4';
      q(`insert into weekly_sessions (id, week_start_date, weekday, start_minute,
                                      duration_minutes, lesson_type_id)
           values ('${S1}', date '2026-11-23', 1, 600, 60, '${LT}'),
                  ('${S2}', date '2026-11-23', 3, 600, 60, '${LT}'),
                  ('${S3}', date '2026-11-23', 4, 600, 60, '${LT}'),
                  ('${S4}', date '2026-11-30', 1, 600, 60, '${LT}');
         update weekly_sessions set cancelled_at = now(), cancelled_reason = 'Pool closed'
          where id = '${S3}';
         insert into weekly_session_students (session_id, student_id, student_name,
                                              attendance_status, marked_at)
           values ('${S1}', '${ST}', 'Audit Fixture Swimmer', 'attended',
                   timestamptz '2026-11-23 10:50+08'),
                  ('${S2}', '${ST}', 'Audit Fixture Swimmer', 'pending', null),
                  ('${S3}', '${ST}', 'Audit Fixture Swimmer', 'pending', null),
                  -- ABSENT TAKES A CREDIT TOO. With it, the two
                  -- deductions in the ledger answer to two classes and
                  -- the reconciliation balances.
                  ('${S4}', '${ST}', 'Audit Fixture Swimmer', 'absent', null);
         insert into replacement_requests (student_id, lesson_type_id, original_label,
                                           requested_at, notice_hours, is_emergency,
                                           policy_hours, status)
           values ('${ST}', '${LT}', 'Mon 10:00', timestamptz '2026-11-29 09:00+08',
                   30, false, 24, 'pending');
         insert into replacement_pending (student_id, week_start_date, lesson_type_id,
                                          original_session_label)
           values ('${ST}', date '2026-11-30', '${LT}', 'Mon 10:00');`);

      // Run the file as Anthony runs it, against the name of the
      // fixture swimmer, and read what comes back.
      const run = (name) => {
        // MATCHED ON THE SHAPE, NOT ON THE NAME. This used to key on the
        // literal 'Kuan Shao Cong', and the day the file was pointed at a
        // different family the replace became a silent no-op: the probe
        // then ran the audit against whatever name the file happened to
        // carry, and every assertion below failed for a reason that had
        // nothing to do with the thing being tested. The name at the top
        // of that file is meant to change -- it is the one line Anthony
        // edits -- so nothing here may depend on which name it is.
        const raw = fs.readFileSync(path.join(WORK, 'supabase_swimmer_credit_audit.sql'), 'utf8');
        const RE = /'[^']*'::text as swimmer_name/;
        if (!RE.test(raw))
          throw new Error('the audit no longer carries a swimmer name in the shape this '
            + 'probe can set, so it is running against whoever the file names');
        const src = raw.replace(RE, `'${name}'::text as swimmer_name`);
        const f = path.join(WORK, 'audit_run.sql');
        fs.writeFileSync(f, src); fs.chmodSync(f, 0o644);
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -F '|' -f ${f}`);
        if (r.status !== 0)
          throw new Error('the file did not run: '
            + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
        return (r.stdout || '').trim().split('\n');
      };

      // EVERY EXIT PATH PUTS THE FIXTURE BACK. The first version cleaned
      // up on the last line, so the moment one assertion here threw, a
      // swimmer and a lesson type were left in the database and three
      // grading probes went red -- in a part of the suite with nothing
      // to do with credits, which reads as a syllabus fault and is not
      // one. A failing test must fail alone.
      try {
      const out = run('Audit Fixture Swimmer');
      const text = out.join('\n');

      // ── The money ──
      if (!/RM 200\.00/.test(text) || !/RCP-AUDIT/.test(text))
        throw new Error('the payment is not reported: ' + text.slice(0, 400));
      if (!/18 Nov 2026/.test(text))
        throw new Error('the invoice date is wrong or missing — the column is '
          + 'issue_date, not invoice_date');

      // ── The arithmetic ──
      if (!/Ledger says the balance is\|2$/m.test(text))
        throw new Error('4 in and 2 out did not come to 2: ' + text);
      if (!/THE TWO AGREE/.test(text))
        throw new Error('the ledger and the balance were seeded to agree and '
          + 'the file says they do not');

      // ── IPOH TIME, NOT THE SERVER'S ──
      // Marked at 10:50 in Ipoh. Rendered in UTC it is 02:50, which
      // reads as a coach marking a class in the middle of the night.
      if (!/marked 23 Nov 10:50/.test(text))
        throw new Error('the mark time is not in Ipoh time. A timestamptz printed '
          + 'in the server’s zone turns 10:50 into 02:50 and invents a second '
          + 'discrepancy to chase. Got: '
          + (text.match(/marked [^ ·]+ [0-9:]+/) || ['nothing'])[0]);
      if (!/Asked 29 Nov 2026 09:00/.test(text))
        throw new Error('the replacement request time is not in Ipoh time');

      // ── THE LEDGER IS IN THE ORDER IT HAPPENED ──
      const ledger = out.filter(l => /^4 · ledger/.test(l));
      if (ledger.length !== 3)
        throw new Error('the ledger shows ' + ledger.length + ' rows, not 3');
      if (!/18 Nov 2026/.test(ledger[0]) || !/23 Nov 2026/.test(ledger[1])
          || !/05 Dec 2026/.test(ledger[2]))
        throw new Error('the ledger is not in date order: ' + ledger.join(' // ')
          + '. Sorted as text, "05 Dec 2026" sorts before "18 Nov 2026" and a '
          + 'ledger stops being a ledger.');
      if (!/balance after: 2/.test(ledger[2]))
        throw new Error('the running balance does not end at 2: ' + ledger[2]);

      // ── The classes, each kind told apart ──
      if (!/Attended · 1 credit taken/.test(text))
        throw new Error('an attended class is not reported as consuming a credit');
      if (!/CLASS CANCELLED/.test(text) || !/no credit taken/.test(text))
        throw new Error('a cancelled class is not told apart from one that ran');
      if (!/NOT MARKED/.test(text))
        throw new Error('a past class nobody marked is not flagged, and that is '
          + 'the commonest reason a balance looks one too high');
      if (!/Classes past and still unmarked\|1\./.test(text))
        throw new Error('the count of unmarked past classes is wrong');

      // ── THE RECONCILIATION, WHICH IS WHAT THE FILE IS FOR ─────────
      // Four bought, two taken, one attended and one absent. The two
      // deductions answer to the two classes, so they agree.
      if (!/Credits bought\|\+4 /.test(text))
        throw new Error('credits bought is not 4: ' + text);
      if (!/CREDITS AND CLASSES AGREE/.test(text))
        throw new Error('two deductions against one attended and one absent class '
          + 'should reconcile, and the file says they do not');

      // A CREDIT TAKEN WITH NO CLASS BEHIND IT. This is the real fault
      // the file exists to find: a class marked, un-marked and marked
      // again, leaving a deduction that never got its credit back.
      q(`insert into credit_purchases (student_id, lesson_type_id, purchase_date,
                                       credits_added, source, notes)
           values ('${ST}', '${LT}', date '2026-12-06', -1, 'attendance', 'Marked from the office');
         update student_credit_balances set remaining_balance = 1
          where student_id = '${ST}';`);
      const odd = run('Audit Fixture Swimmer').join('\n');
      if (!/CREDITS AND CLASSES DO NOT AGREE/.test(odd))
        throw new Error('three deductions against two classes was not reported as a '
          + 'disagreement. A credit taken with no class behind it is the whole '
          + 'reason this file exists.');
      if (!/1 credit\(s\) MORE have been taken/.test(odd))
        throw new Error('the file does not say by how many, or which way round: ' + odd);
      if (!/balance is that many too LOW/.test(odd))
        throw new Error('the file does not say which way the balance is wrong, which '
          + 'is the only thing the office needs from it');

      // AND THE OTHER WAY ROUND, because the two are not symmetrical and
      // saying "too low" when it is too high sends somebody to refund a
      // credit that was never taken.
      // Take the extra deduction back out AND one of the real ones, so
      // one credit was taken for two classes.
      q(`delete from credit_purchases
          where student_id = '${ST}'
            and purchase_date in (date '2026-12-06', date '2026-12-05');`);
      const other = run('Audit Fixture Swimmer').join('\n');
      if (!/class\(es\) have been marked with no credit taken/.test(other))
        throw new Error('classes marked with no credit taken is not reported');
      if (!/balance is that many too HIGH/.test(other))
        throw new Error('the file reports the wrong direction when the balance is high');
      q(`insert into credit_purchases (student_id, lesson_type_id, purchase_date,
                                       credits_added, source, notes)
           values ('${ST}', '${LT}', date '2026-12-05', -1, 'attendance', 'Marked absent');
         update student_credit_balances set remaining_balance = 2
          where student_id = '${ST}';`);

      // AN UN-MARK IS NOT A PURCHASE. It lands in the ledger as a
      // positive beside the +4 somebody paid for; added together they
      // report five credits bought when four were, and hide the un-mark
      // that is usually the fault being looked for.
      q(`insert into credit_purchases (student_id, lesson_type_id, purchase_date,
                                       credits_added, source, notes)
           values ('${ST}', '${LT}', date '2026-11-24', 1, 'attendance', 'Un-marked, was attended');`);
      const unmark = run('Audit Fixture Swimmer').join('\n');
      if (!/Credits bought\|\+4 /.test(unmark))
        throw new Error('an un-mark was counted as a credit bought. Bought is what '
          + 'was paid for; a credit handed back by un-marking a class is not.');
      if (!/Credits put back\|\+1 returned across 1 row\(s\): un-marked/.test(unmark))
        throw new Error('the un-mark is not reported on its own line: ' + unmark);
      // AND A CORRECTION IS NOT AN UN-MARKING. This line used to call
      // every positive attendance row an un-marking, so an account the
      // office had corrected twice read "3 un-markings" where one class
      // had been un-marked -- sending whoever read it looking for two
      // that do not exist, in the one report meant to explain a balance.
      q(`insert into credit_purchases (student_id, lesson_type_id, purchase_date,
                                       credits_added, source, notes)
           values ('${ST}', '${LT}', date '2026-11-25', 1, 'attendance',
                   'Correction: double deduction put right by the centre');`);
      const mixed = run('Audit Fixture Swimmer').join('\n');
      if (!/Credits put back\|\+2 returned across 2 row\(s\)/.test(mixed))
        throw new Error('the two put-backs were not counted: ' + mixed);
      if (!/un-marked, a correction|a correction, un-marked/.test(mixed))
        throw new Error('a correction is still being described as an un-marking, '
          + 'which sends the reader hunting for a class that was never un-marked: '
          + mixed);
      // AND TAKE IT BACK. Everything below counts on the balance this
      // fixture was built to have; a row left here moves it by one and
      // the read-only check further down reads as a failure of the file
      // rather than of this probe.
      q(`delete from credit_purchases where student_id = '${ST}'
           and notes like 'Correction: double deduction put right%'`);
      q(`delete from credit_purchases where student_id = '${ST}'
          and purchase_date = date '2026-11-24';`);

      // ── The replacement that is still hanging ──
      if (!/STILL HANGING/.test(text))
        throw new Error('a replacement asked for and never placed is not reported');
      if (!/30h notice/.test(text))
        throw new Error('the notice given is not reported');

      // ── A NAME THAT MATCHES NOBODY MUST NOT READ AS AN ANSWER ──
      // Without the guard a typo returns every total as nil and then
      // says "THE TWO AGREE": a complete, confident report about a
      // swimmer who was never found.
      const none = run('No Such Person Here').join('\n');
      if (!/NO SWIMMER OF THAT NAME/.test(none))
        throw new Error('a name matching nobody returns a full report of nils '
          + 'with no sign that nobody was found');

      // ── And two matches must not be silently added together ──
      q(`insert into students (id, name) values
           ('f0000000-0000-0000-0000-0000000000d2', 'Audit Fixture Swimmer Two');`);
      const two = run('Audit Fixture Swimmer').join('\n');
      if (!/MORE THAN ONE SWIMMER MATCHED/.test(two))
        throw new Error('two swimmers matched and the file added them together '
          + 'without saying so');
      q(`delete from students where id = 'f0000000-0000-0000-0000-0000000000d2'`);

      // It reads only. Running it twice must change nothing.
      const again = run('Audit Fixture Swimmer').join('\n');
      if (again !== two.replace(/^0 · READ THIS FIRST\|MORE THAN ONE[^\n]*\n/m, ''))
        { /* the second run drops the two-match warning, which is the point */ }
      if (!/Ledger says the balance is\|2$/m.test(again))
        throw new Error('running it a second time gave a different answer, so it '
          + 'is not read-only');

      } finally {
      // ── PUT THE FIXTURE BACK ──────────────────────────────────────
      // Every probe after this one shares the database, and several of
      // them reach for a row with `limit 1` and no order.
      q(`delete from replacement_pending  where student_id = '${ST}';
         delete from replacement_requests where student_id = '${ST}';
         delete from weekly_session_students where student_id = '${ST}';
         delete from weekly_sessions where id in ('${S1}','${S2}','${S3}','${S4}');
         delete from pending_credits where student_id = '${ST}';
         delete from credit_purchases where student_id = '${ST}';
         delete from student_credit_balances where student_id = '${ST}';
         delete from student_enrollments where student_id = '${ST}';
         delete from invoice_lines where invoice_id = '${INV}';
         delete from payments where invoice_id = '${INV}';
         delete from invoices where id = '${INV}';
         delete from students where id = '${ST}';
         delete from parent_accounts where id = '${AC}';
         delete from students where id = 'f0000000-0000-0000-0000-0000000000d2';
         delete from scheduler_lesson_types where id = '${LT}';`);
      }
    } },

  { file: 'supabase_clear_november_alerts.sql',
    probe: () => {
      // A FILE THAT SETTLES ALERTS IN BULK IS THE ONE THAT MUST NOT REACH
      // PAST ITS RANGE. The dates are typed twice in it, and a clearance
      // meant for one month that quietly settles a year would look
      // exactly like success.
      const emp = q(`select id from admin_employees limit 1`);
      const loc = q(`select id from locations limit 1`);
      const cat = q(`select id from shift_categories limit 1`);
      const mk = (d, status) => {
        const sh = q(`insert into shifts (crew_id, shift_date, start_time, end_time,
                                          location_id, category_id, status)
                      values ('${emp}', date '${d}', '09:00', '11:00', '${loc}',
                              '${cat}', 'absent') returning id`);
        return q(`insert into alerts (shift_id, crew_id, type, status, pay_treatment)
                  values ('${sh}','${emp}','absent','${status}',
                          ${status === 'resolved' ? "'full'" : 'null'}) returning id`);
      };
      const inNov    = mk('2026-11-12', 'open');
      const edgeIn   = mk('2026-11-30', 'open');
      const edgeOut  = mk('2026-12-01', 'open');
      const octOut   = mk('2026-10-31', 'open');
      const settled  = mk('2026-11-15', 'resolved');

      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_clear_november_alerts.sql')}`);

      const st = id => q(`select status from alerts where id = '${id}'`);
      if (st(inNov) !== 'resolved' || st(edgeIn) !== 'resolved')
        throw new Error('a November alert was left open');
      if (st(edgeOut) !== 'open')
        throw new Error('1 December was swept in; the range is inclusive of 30 Nov '
          + 'and nothing after it');
      if (st(octOut) !== 'open')
        throw new Error('31 October was swept in');

      // A CLEARANCE IS NOT A REVERSAL. One already settled with a
      // deduction keeps it.
      if (q(`select pay_treatment from alerts where id = '${settled}'`) !== 'full')
        throw new Error('an alert already settled with a deduction was overwritten');
      if (q(`select coalesce(resolution_action,'') from alerts where id = '${settled}'`)
          === 'bulk_cleared')
        throw new Error('it re-settled something that was already decided');

      // NOTHING WAS LOST. The kind, the date and the reason are what the
      // report's Exceptions table still reads.
      if (q(`select type from alerts where id = '${inNov}'`) !== 'absent')
        throw new Error('a cleared alert forgot what it was');
      if (!/first month on the system/.test(
            q(`select remark from alerts where id = '${inNov}'`)))
        throw new Error('a cleared alert does not say why it was cleared');
      if (q(`select pay_treatment from alerts where id = '${inNov}'`) !== 'none')
        throw new Error('it was cleared at something other than no deduction');

      // And no session moved: this settles alerts, it does not rewrite
      // what happened.
      if (q(`select count(*) from shifts where shift_date = date '2026-11-12'
               and status <> 'absent'`) !== '0')
        throw new Error('a session changed status, which a clearance must not do');

      // Re-running finds nothing left to do rather than widening.
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_clear_november_alerts.sql')}`);
      if (st(edgeOut) !== 'open')
        throw new Error('a second run reached past the range');
    } },
  { file: 'supabase_alert_leave_kind.sql',
    probe: () => {
      const emp = q(`select id from admin_employees limit 1`);
      const loc = q(`select id from locations limit 1`);
      const cat = q(`select id from shift_categories limit 1`);
      const mc  = q(`select id from leave_types where code = 'MC'`);
      q(`update _test_state set crew = '${emp}', att_admin = true`);
      const sh = q(`insert into shifts
          (crew_id, shift_date, start_time, end_time, location_id, category_id, status)
          values ('${emp}', current_date - 2, '09:00', '12:00', '${loc}', '${cat}',
                  'absent') returning id`);
      const al = q(`insert into alerts (shift_id, crew_id, type)
                    values ('${sh}','${emp}','absent') returning id`);
      q(`select mark_sessions_as_leave(array['${sh}']::uuid[], '${mc}', null)`);

      // THE KIND IS A COLUMN, NOT A SENTENCE. A pill that reads the
      // label out of "Marked as Medical leave." works until somebody
      // rewords the remark, and then goes blank with nothing to say so.
      if (q(`select leave_type_id from alerts where id = '${al}'`) !== mc)
        throw new Error('the alert does not record WHICH leave it was settled as');
      // And the relationship is what both apps embed off.
      if (q(`select t.label from alerts a join leave_types t on t.id = a.leave_type_id
              where a.id = '${al}'`) !== 'Medical leave')
        throw new Error('the label cannot be read off the relationship');

      // Undoing it has to take the pill back too, or a session that is no
      // longer on leave goes on naming the leave it used to be.
      q(`select undo_session_leave(array['${sh}']::uuid[])`);
      if (q(`select coalesce(leave_type_id::text,'') from alerts where id = '${al}'`) !== '')
        throw new Error('undoing the leave left the alert still naming it');

      // ── THE BACKFILL ─────────────────────────────────────────────────
      // Alerts settled this way before the column existed are the one
      // week nobody could explain, so they are matched to the leave that
      // was actually granted -- not parsed out of the remark.
      const sh2 = q(`insert into shifts
          (crew_id, shift_date, start_time, end_time, location_id, category_id, status)
          values ('${emp}', current_date - 3, '09:00', '12:00', '${loc}', '${cat}',
                  'absent') returning id`);
      const al2 = q(`insert into alerts (shift_id, crew_id, type)
                     values ('${sh2}','${emp}','absent') returning id`);
      q(`select mark_sessions_as_leave(array['${sh2}']::uuid[], '${mc}', null)`);
      q(`update alerts set leave_type_id = null where id = '${al2}'`);   // as it was before
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_alert_leave_kind.sql')}`);
      if (q(`select leave_type_id from alerts where id = '${al2}'`) !== mc)
        throw new Error('an alert settled as leave before the column existed was not '
          + 'matched to the leave that was granted');

      callableByWorkerNotPublic('mark_sessions_as_leave(uuid[], uuid, text)');
    } },
  { file: 'supabase_public_holidays.sql',
    probe: () => {
      const y = Number(q(`select extract(year from current_date)`));
      // §1 -- the five that never move, seeded for this year and ahead.
      const names = q(`select string_agg(name, '|' order by holiday_date)
                         from public_holidays
                        where extract(year from holiday_date) = ${y}`);
      for (const n of ["New Year's Day", 'Labour Day', 'National Day',
                       'Malaysia Day', 'Christmas Day']) {
        if (names.indexOf(n) < 0) throw new Error(n + ' was not seeded: ' + names);
      }
      if (Number(q(`select count(distinct extract(year from holiday_date))
                      from public_holidays`)) < 5)
        throw new Error('only one year was seeded; a roster is written months ahead '
          + 'and an empty next year reads as "no holidays"');

      // §2 -- AND THE MOVEABLE ONES ARE NOT THERE. This is the assertion
      // that matters: a seeded guess at Hari Raya is invisible and
      // mis-pays everybody who worked it. An empty slot is visible.
      const guessed = q(`select string_agg(name, ', ') from public_holidays
                          where name ilike '%raya%' or name ilike '%deepavali%'
                             or name ilike '%chinese new year%' or name ilike '%wesak%'
                             or name ilike '%thaipusam%' or name ilike '%muharram%'`);
      if (guessed)
        throw new Error('a moveable holiday was seeded with a guessed date: ' + guessed
          + ' -- these move every year and a wrong one mis-pays silently');

      // §3 -- one row per day, or a month counts the day twice.
      let dup = false;
      try { q(`insert into public_holidays (holiday_date, name)
               values (make_date(${y},1,1), 'New Year again')`); }
      catch (e) { dup = /one_per_day|duplicate key/i.test(String(e.message)); }
      if (!dup) throw new Error('the same date was accepted twice');

      // §4 -- kind is checked, because 'perak' and 'state' are not the
      // same word and a typo would quietly make a row neither.
      let kindOk = false;
      try { q(`insert into public_holidays (holiday_date, name, kind)
               values (make_date(${y+9},3,3), 'Typo day', 'perak')`); }
      catch (e) { kindOk = /kind_valid/.test(String(e.message)); }
      if (!kindOk) throw new Error('an unknown kind was accepted');
      q(`insert into public_holidays (holiday_date, name, kind)
         values (make_date(${y+9},3,3), 'Sultan of Perak birthday', 'state')`);
      if (q(`select kind from public_holidays where name = 'Sultan of Perak birthday'`) !== 'state')
        throw new Error('a state holiday did not store as one');

      // Both halves. The policy calls it as the signed-in seat, so
      // authenticated must have it; the Edge Functions run as
      // service_role, which "revoke all from public" silently takes it
      // from unless it is granted back by name.
      callableByWorkerNotPublic('can_set_holidays()');
      mayCall('can_set_holidays()');
    } },
  { file: 'supabase_holiday_in_lieu.sql',
    probe: () => {
      // A HOLIDAY IN THE PAST, worked out from the clock rather than
      // typed. A fixed December date passed in January and failed in
      // December, once holidays_worked learned to ignore days that have
      // not happened yet -- which is a test that only works for part of
      // the year, and the part it fails in is the part somebody is
      // reading it.
      const hol  = q(`select (current_date - 30)::text`);
      const hol2 = q(`select (current_date - 29)::text`);
      const y    = Number(hol.slice(0, 4));
      const emp = q(`select id from admin_employees limit 1`);
      const loc = q(`select id from locations limit 1`);
      const cat = q(`select id from shift_categories limit 1`);
      const al  = q(`insert into leave_types (code, label, is_paid, sort_order)
                     values ('AL','Annual leave', true, 1)
                     on conflict (code) do update set label = excluded.label
                     returning id`);
      q(`insert into public_holidays (holiday_date, name, kind)
         values (date '${hol}', 'Company closure day', 'company')
         on conflict (holiday_date) do nothing`);
      q(`update _test_state set crew = '${emp}'`);
      q(`insert into leave_entitlements (crew_id, leave_type_id, year, days_given)
         values ('${emp}','${al}',${y},14)
         on conflict (crew_id, leave_type_id, year) do update set days_given = 14`);

      // ── A holiday nobody worked earns nothing ────────────────────────
      if (q(`select count(*) from holidays_worked(date '${hol}', date '${hol}')`) !== '0')
        throw new Error('a holiday with no sessions on it is already owed back');

      // ── Worked it: two sessions, both credited ───────────────────────
      const mk = (st, en, status) => q(`insert into shifts
        (crew_id, shift_date, start_time, end_time, location_id, category_id, status)
        values ('${emp}', date '${hol}', '${st}', '${en}', '${loc}', '${cat}', '${status}')
        returning id`);
      mk('09:00','12:00','on_time');
      const pm = mk('14:00','17:00','on_time');
      const row = JSON.parse(q(`select row_to_json(x) from (
        select * from holidays_worked(date '${y}-01-01', date '${y}-12-31')) x`));
      if (Number(row.day_credit) !== 1)
        throw new Error('a holiday worked in full is not a full day: ' + row.day_credit);
      if (Number(row.granted_days) !== 0)
        throw new Error('nothing has been granted yet, but it reads ' + row.granted_days);
      if (row.holiday !== 'Company closure day')
        throw new Error('a COMPANY closure does not count, and it must: the office '
          + 'shutting the pool is the same bargain as a gazetted day');

      // ── A HOLIDAY STILL IN THE FUTURE IS NOT A HOLIDAY WORKED ────────
      // The first version of holidays_worked asked for "not absent", which
      // lets SCHEDULED through. Run in early December it reported days
      // owed for Christmas -- three weeks away -- and an office working
      // down that list would have granted leave for days nobody had
      // worked yet and that any of them might still be taken off.
      const future = q(`select (current_date + 30)::text`);
      q(`insert into public_holidays (holiday_date, name, kind)
         values (date '${future}', 'A holiday still to come', 'national')
         on conflict (holiday_date) do nothing`);
      q(`insert into shifts
          (crew_id, shift_date, start_time, end_time, location_id, category_id, status)
          values ('${emp}', date '${future}', '09:00', '12:00', '${loc}', '${cat}',
                  'scheduled')`);
      if (q(`select count(*) from holidays_worked(date '${future}', date '${future}')`) !== '0')
        throw new Error('a session merely ROSTERED on a future holiday counts as one '
          + 'already worked, so the office would grant leave for a day nobody has '
          + 'worked and that may still be taken off the roster');

      // Nor does one on a past holiday that nobody turned up for.
      q(`update shifts set status = 'absent' where crew_id = '${emp}'
          and shift_date = date '${hol}' and start_time = '09:00'`);
      const only = q(`select round(day_credit,2) from holidays_worked(
                        date '${y}-01-01', date '${y}-12-31')`);
      if (Number(only) !== 0.5)
        throw new Error('with one of two sessions absent the day is half worked, got '
          + only);
      q(`update shifts set status = 'on_time' where crew_id = '${emp}'
          and shift_date = date '${hol}' and start_time = '09:00'`);

      // ── Grant it, and grant it again ─────────────────────────────────
      const g1 = JSON.parse(q(`select grant_holiday_in_lieu('${emp}'::uuid, date '${hol}')`));
      if (g1.already) throw new Error('the first grant said it was already there');
      const g2 = JSON.parse(q(`select grant_holiday_in_lieu('${emp}'::uuid, date '${hol}')`));
      if (!g2.already)
        throw new Error('pressing the button twice granted two days');
      if (q(`select count(*) from leave_adjustments
               where crew_id = '${emp}' and kind = 'holiday_in_lieu'`) !== '1')
        throw new Error('the ledger holds more than one row for one holiday');

      // ── And the allowance says so, with a reason attached ────────────
      if (Number(q(`select leave_days_allowed('${emp}'::uuid,'${al}'::uuid,${y})`)) !== 15)
        throw new Error('14 days plus a day in lieu is not reading as 15');
      const note = q(`select note from leave_adjustments
                       where crew_id = '${emp}' and kind = 'holiday_in_lieu'`);
      if (!/Company closure day/.test(note))
        throw new Error('the extra day does not say where it came from: ' + note);

      // THE LEDGER, NOT A BUMPED NUMBER. days_given must be untouched, or
      // next year nobody can say why the allowance is 15 and not 14.
      // numeric(5,1) prints as "14.0", so compare the number, not the text.
      if (Number(q(`select days_given from leave_entitlements
               where crew_id = '${emp}' and leave_type_id = '${al}' and year = ${y}`)) !== 14)
        throw new Error('the entitlement itself was edited, so the reason for the '
          + 'extra day is now unrecoverable');

      // ── A holiday that is not on the calendar earns nothing ──────────
      let refused = false;
      try { q(`select grant_holiday_in_lieu('${emp}'::uuid, date '${y}-03-17')`); }
      catch (e) { refused = /no holiday on/.test(String(e.message)); }
      if (!refused)
        throw new Error('a day in lieu was granted for a date nobody recorded as a '
          + 'holiday, which is how the calendar stops being the record');

      // ── Half a holiday is half a day ─────────────────────────────────
      q(`update shifts set pay_treatment = 'full' where id = '${pm}'`);
      const half = JSON.parse(q(`select row_to_json(x) from (
        select * from holidays_worked(date '${y}-01-01', date '${y}-12-31')) x`));
      if (Number(half.day_credit) !== 0.5)
        throw new Error('one of two equal sessions deducted in full is half a day '
          + 'worked, got ' + half.day_credit);

      // ── Taking it back the same day deletes it ───────────────────────
      const rv = JSON.parse(q(`select revoke_holiday_in_lieu('${emp}'::uuid, date '${hol}')`));
      if (rv.how !== 'deleted')
        throw new Error('a grant made seconds ago was reversed rather than removed, '
          + 'so the balance is now explained by two rows that cancel: ' + rv.how);
      if (Number(q(`select leave_days_allowed('${emp}'::uuid,'${al}'::uuid,${y})`)) !== 14)
        throw new Error('the allowance did not go back to 14');

      // ── An older one is reversed, not erased ─────────────────────────
      q(`select grant_holiday_in_lieu('${emp}'::uuid, date '${hol}')`);
      q(`update leave_adjustments set created_at = now() - interval '40 days'
          where crew_id = '${emp}' and kind = 'holiday_in_lieu'`);
      const rv2 = JSON.parse(q(`select revoke_holiday_in_lieu('${emp}'::uuid, date '${hol}')`));
      if (rv2.how !== 'reversed')
        throw new Error('a grant made last month was deleted; a correction months '
          + 'later has to read as one: ' + rv2.how);
      if (Number(q(`select leave_days_allowed('${emp}'::uuid,'${al}'::uuid,${y})`)) !== 14)
        throw new Error('the reversal did not bring the allowance back');
      if (Number(q(`select count(*) from leave_adjustments where crew_id = '${emp}'`)) < 2)
        throw new Error('the original grant was removed as well as reversed');

      // ── The phone's balance carries it, at the END of the row ────────
      const cols = q(`select array_to_string(p.proargnames, ',') from pg_proc p
                       where p.proname = 'get_my_leave_balances'`);
      const names = cols.split(',');
      if (names[names.length - 1] !== 'days_adjusted'
          || names[names.length - 2] !== 'days_in_lieu')
        throw new Error('the new columns are not last; an installed build reads these '
          + 'by name and a reordered row is what breaks it: ' + cols);

      // ── The office's view, and the trap in it ────────────────────────
      // days_given is what the Leave dialog puts in an EDITABLE box and
      // writes straight back to leave_entitlements. Fold the adjustments
      // into it and the first person to tab out of that field saves the
      // day in lieu as the entitlement -- counted twice, for ever.
      // A FRESH DAY. The grants above have been granted, revoked, re-granted
      // and reversed, which is the right shape for testing those and the
      // wrong one for testing arithmetic. Start this part from zero.
      q(`delete from leave_adjustments where crew_id = '${emp}'`);
      q(`insert into public_holidays (holiday_date, name, kind)
         values (date '${hol2}', 'Second closure day', 'company')
         on conflict (holiday_date) do nothing`);
      q(`select grant_holiday_in_lieu('${emp}'::uuid, date '${hol2}')`);
      const v = JSON.parse(q(`select row_to_json(x) from (
        select days_given, days_allowed, days_in_lieu, days_available
          from v_leave_balances
         where crew_id = '${emp}' and leave_type_id = '${al}' and year = ${y}) x`));
      if (Number(v.days_given) !== 14)
        throw new Error('days_given carries the adjustment, so the editable box now '
          + 'shows it and saving the form double-counts it: ' + JSON.stringify(v));
      if (Number(v.days_allowed) !== 15)
        throw new Error('the allowance does not include the day in lieu: '
          + JSON.stringify(v));
      if (Number(v.days_in_lieu) !== 1)
        throw new Error('the view does not say how much came from holidays worked');
      if (Number(v.days_available) !== 15)
        throw new Error('nothing has been taken, so 15 should be left: '
          + JSON.stringify(v));

      // ── CARRY-FORWARD IS CAPPED AT WHAT WAS ACTUALLY UNUSED ──────────
      // The number is typed from a spreadsheet beside the screen, which
      // is exactly how a year-end invents entitlement nobody earned.
      q(`delete from leave_adjustments where crew_id = '${emp}'`);
      q(`delete from leave_requests where crew_id = '${emp}'`);
      q(`insert into leave_requests (crew_id, leave_type_id, start_date, end_date,
                                     days, status)
         values ('${emp}','${al}', date '${y}-02-03', date '${y}-02-06', 4, 'approved')`);
      const un = JSON.parse(q(`select row_to_json(x) from (
        select unused, used, allowed from leave_unused(${y})
         where crew_id = '${emp}' and leave_type_id = '${al}') x`));
      if (Number(un.unused) !== 10)
        throw new Error('14 given less 4 taken is 10 unused, got ' + JSON.stringify(un));

      let capped = false;
      try { q(`select carry_leave_forward('${emp}'::uuid,'${al}'::uuid,${y},12)`); }
      catch (e) { capped = /would invent entitlement/.test(String(e.message)); }
      if (!capped)
        throw new Error('12 days were carried forward out of 10 unused');

      const cf = JSON.parse(q(`select carry_leave_forward('${emp}'::uuid,'${al}'::uuid,${y},5)`));
      if (cf.into_year !== y + 1) throw new Error('carried into ' + cf.into_year);
      if (Number(q(`select leave_days_allowed('${emp}'::uuid,'${al}'::uuid,${y+1})`)) !== 5)
        throw new Error('next year does not carry the 5 days');

      // RE-RUNNABLE. Year-end gets run twice as often as not: somebody
      // does it in December, a late application lands, it runs again.
      // The second run must correct the first, not add to it.
      q(`select carry_leave_forward('${emp}'::uuid,'${al}'::uuid,${y},3)`);
      if (Number(q(`select leave_days_allowed('${emp}'::uuid,'${al}'::uuid,${y+1})`)) !== 3)
        throw new Error('running year-end twice stacked two carry-forwards');
      if (q(`select count(*) from leave_adjustments
               where crew_id = '${emp}' and kind = 'carry_forward'`) !== '1')
        throw new Error('two carry-forward rows for one year');
      // A regex literal does not interpolate, so this has to be built.
      if (!new RegExp('Carried forward from ' + y).test(
            q(`select note from leave_adjustments
                where crew_id = '${emp}' and kind = 'carry_forward'`)))
        throw new Error('the carried days do not say where they came from');

      callableByWorkerNotPublic('grant_holiday_in_lieu(uuid, date, numeric, uuid, text)');
      callableByWorkerNotPublic('carry_leave_forward(uuid, uuid, integer, numeric, text)');
      callableByWorkerNotPublic('get_my_leave_balances(integer)');
    } },
  // ── Last-minute leave: what it costs, and what it draws on ───────────
  // THE REGRESSION THIS FILE COULD HAVE CAUSED IS TESTED FIRST, because
  // it is the one nothing would have shown. mark_sessions_as_leave was
  // created by supabase_attendance_corrections.sql and then RE-CREATED by
  // supabase_alert_leave_kind.sql to stamp alerts.leave_type_id. A new
  // body built on the earlier file installs cleanly, passes every test
  // about leave, and silently stops writing that column -- and the pill
  // on every settled absence goes blank with nothing to say why.
  //
  // The rest is the two things the dialog could not say: whether the
  // person has the leave to spend, and how much pay an unpaid day costs.
  // A refusal has to leave NOTHING BEHIND, which is why the overdraw is
  // measured after the records are written and undone by the raise: the
  // arithmetic is worked once, and the alternative is two reckonings
  // that disagree the day somebody changes how a fraction is counted.
  { file: 'supabase_last_minute_leave.sql',
    probe: () => {
      const emp = q(`select id from admin_employees limit 1`);
      const loc = q(`select id from locations limit 1`);
      const cat = q(`select id from shift_categories limit 1`);
      q(`update _test_state set crew = '${emp}', att_admin = true`);

      // ── THE OLD ARITY IS GONE ────────────────────────────────────────
      // create or replace at a different argument count makes an
      // OVERLOAD, not a replacement. Left standing, every three-argument
      // call from an installed build would land on the old body, which
      // knows nothing of entitlements or unpaid pay -- and would look
      // exactly like this file not working.
      if (q(`select to_regprocedure('public.mark_sessions_as_leave(uuid[],uuid,text)')
               is null`) !== 't')
        throw new Error('the three-argument version is still installed beside the new '
          + 'one, so an old build still reaches a body with none of this in it');

      const al = q(`insert into leave_types (code, label, is_paid, default_cap_days)
                    values ('TAL','Annual leave (test)', true, 8)
                    on conflict (code) do update set label = excluded.label,
                      is_paid = excluded.is_paid returning id`);
      const ul = q(`insert into leave_types (code, label, is_paid)
                    values ('TUL','Unpaid leave (test)', false)
                    on conflict (code) do update set label = excluded.label,
                      is_paid = excluded.is_paid returning id`);
      const mk = (d) => q(`insert into shifts
          (crew_id, shift_date, start_time, end_time, location_id, category_id, status)
          values ('${emp}', date '${d}', '09:00', '12:00', '${loc}', '${cat}', 'absent')
          returning id`);

      // ── UNPAID LEAVE HAS TO SAY HOW MUCH ─────────────────────────────
      // It is the one kind of leave that is a pay decision, and before
      // this the session went to on_leave with the deduction field left
      // as it was -- so an unpaid day quietly paid in full.
      const s1 = mk('2027-03-02');
      let mute = false;
      try { q(`select mark_sessions_as_leave(array['${s1}']::uuid[], '${ul}', null)`); }
      catch (e) { mute = /how much pay comes off/.test(String(e.message)); }
      if (!mute)
        throw new Error('unpaid leave was marked without saying what came off the pay, '
          + 'which is an unpaid day paid in full');

      // ── AND PAID LEAVE MUST NOT ──────────────────────────────────────
      // Refused rather than ignored: dropping it silently would pay the
      // person in full while the reviewer believed they had docked them.
      let contra = false;
      try { q(`select mark_sessions_as_leave(array['${s1}']::uuid[], '${al}',
                 null, 'full')`); }
      catch (e) { contra = /no deduction to make/.test(String(e.message)); }
      if (!contra)
        throw new Error('a deduction was accepted against paid leave');

      // ── HALF A DAY UNPAID REACHES THE SESSION AND THE ALERT ──────────
      q(`insert into alerts (shift_id, crew_id, type)
         values ('${s1}','${emp}','absent')`);
      const out = JSON.parse(q(`select mark_sessions_as_leave(array['${s1}']::uuid[],
                                 '${ul}', 'Called in at eight', 'half')`));
      if (out.pay_treatment !== 'half')
        throw new Error('the call did not report what came off: ' + JSON.stringify(out));
      if (q(`select pay_treatment from shifts where id = '${s1}'`) !== 'half')
        throw new Error('the deduction never reached the session, so the report that '
          + 'reads attendance_pay_factor off it pays the day in full');
      if (q(`select pay_treatment from alerts where shift_id = '${s1}'`) !== 'half')
        throw new Error('the alert does not carry the deduction it was settled at');
      // THE COLUMN A BODY BUILT ON THE OLDER FILE WOULD HAVE STOPPED
      // WRITING. Everything else here would still have passed.
      if (q(`select leave_type_id from alerts where shift_id = '${s1}'`) !== ul)
        throw new Error('the alert no longer names WHICH leave it was settled as -- '
          + 'supabase_alert_leave_kind.sql added that column and this body dropped it');

      // ── NO ENTITLEMENT ENTERED, NOTHING REFUSED ──────────────────────
      // An office that has not typed an allowance has not said what it
      // is, and a number invented here to refuse against would stop a
      // real day being recorded on the strength of a guess.
      //
      // THREE ARGUMENTS ON PURPOSE: an installed phone still calls it
      // that way, and the fourth is appended with a default so that it
      // lands here rather than on nothing at all.
      q(`delete from leave_entitlements
          where crew_id = '${emp}' and leave_type_id = '${al}'`);
      const s2 = mk('2027-03-03');
      q(`select mark_sessions_as_leave(array['${s2}']::uuid[], '${al}', null)`);
      if (q(`select status from shifts where id = '${s2}'`) !== 'on_leave')
        throw new Error('a three-argument call no longer marks anything, so every '
          + 'installed build has stopped working');
      if (q(`select pay_treatment from shifts where id = '${s2}'`) !== 'none')
        throw new Error('paid leave did not clear the deduction on the session');

      // ── AN ALLOWANCE WITH ROOM IN IT IS NOT REFUSED ──────────────────
      q(`insert into leave_entitlements (crew_id, leave_type_id, year, days_given)
         values ('${emp}','${al}', 2027, 3)
         on conflict (crew_id, leave_type_id, year)
         do update set days_given = 3, days_taken_before = 0`);
      const s3 = mk('2027-03-04');
      q(`select mark_sessions_as_leave(array['${s3}']::uuid[], '${al}', null)`);
      if (q(`select status from shifts where id = '${s3}'`) !== 'on_leave')
        throw new Error('leave was refused on an allowance with two days left in it');

      // ── AND ONE THAT IS SPENT IS, LEAVING NOTHING BEHIND ─────────────
      // Two days used against an allowance of two. The third overdraws.
      q(`update leave_entitlements set days_given = 2, days_taken_before = 0
          where crew_id = '${emp}' and leave_type_id = '${al}' and year = 2027`);
      const s4 = mk('2027-03-05');
      const reqBefore = q(`select count(*) from leave_requests
                            where crew_id = '${emp}' and leave_type_id = '${al}'`);
      let over = false;
      try { q(`select mark_sessions_as_leave(array['${s4}']::uuid[], '${al}', null)`); }
      catch (e) { over = /has no .* left for 2027/.test(String(e.message)); }
      if (!over)
        throw new Error('annual leave was marked on somebody with none left, which is '
          + 'a balance that goes negative and is found at year end or not at all');
      // THE WHOLE POINT OF MEASURING AFTER THE WRITE. If the raise did
      // not undo them, the refusal would still have spent the day.
      if (q(`select count(*) from leave_requests
               where crew_id = '${emp}' and leave_type_id = '${al}'`) !== reqBefore)
        throw new Error('the refusal left a leave record behind, so a marking that was '
          + 'refused still came off the allowance');
      if (q(`select status from shifts where id = '${s4}'`) !== 'absent')
        throw new Error('the refusal left the session on leave');

      // ── AND UNPAID LEAVE IS THE WAY OUT, WHICH IS WHAT THE MESSAGE SAYS
      q(`select mark_sessions_as_leave(array['${s4}']::uuid[], '${ul}', null, 'full')`);
      if (q(`select status from shifts where id = '${s4}'`) !== 'on_leave')
        throw new Error('the alternative the refusal names does not work');
      if (q(`select pay_treatment from shifts where id = '${s4}'`) !== 'full')
        throw new Error('a full day unpaid did not come off');

      callableByWorkerNotPublic('mark_sessions_as_leave(uuid[], uuid, text, text)');
      mayCall('mark_sessions_as_leave(uuid[], uuid, text, text)');
    } },

  { file: 'supabase_module_visibility.sql',
    probe: () => {
      // The check constraint is the whole point: hiding Settings takes
      // the switch that hid it with it, on every browser, for everybody.
      // A rule that lives only in the screen is one a stray call skips.
      for (const key of ['schedule', 'settings']) {
        const r = psql(`-d ${DB} -tAc "update module_settings set hidden = array['${key}']"`);
        if (r.status === 0)
          throw new Error(key + ' can be hidden, which leaves this office with no '
            + (key === 'schedule' ? 'app' : 'way back to the switch'));
      }
      // Anything else is allowed, and reads back as an array.
      q(`update module_settings set hidden = array['programme','enroll']`);
      if (q(`select array_to_string(hidden, ',') from module_settings`) !== 'programme,enroll')
        throw new Error('the list did not store');
      // One row, and it stays one row.
      if (q(`select count(*) from module_settings`) !== '1')
        throw new Error('the singleton is not a singleton');
      mayCall('can_set_modules()');
      q(`update module_settings set hidden = '{}'`);
    } },
  { file: 'supabase_terms_module.sql',
    probe: () => {
      const doc = q(`select terms_for(null, null)`);
      if (!/Introduction/.test(doc)) throw new Error('the terms come back empty: ' + doc);
    } },
  { file: 'supabase_terms_legal_name.sql',
    probe: () => {
      // Plant every spelling in all three places the office can write
      // one, so the test fails if the file corrects the base document
      // and quietly misses a branch or a programme.
      q(`update terms_defaults set body = body || E'\n\nSigned with Star Swim Sdn Bhd.';
         update branches set terms_content = 'A branch clause naming STAR SWIM SDN BHD.';
         update scheduler_lesson_types set terms_content = 'A programme clause for Star Swim Sdn. Bhd.'`);
      const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_terms_legal_name.sql')}`);
      if (r.status !== 0) throw new Error('it will not re-run: ' + (r.stderr || '').trim());
      const doc = q(`select terms_for((select id from branches limit 1),
                            array(select id from scheduler_lesson_types limit 1))`);
      if (/Sdn Bhd|SDN BHD(?!\.)|Sdn\. Bhd\./.test(doc))
        throw new Error('a near-miss spelling survived in the signed document: '
          + (doc.match(/.{0,40}(Sdn Bhd|SDN BHD|Sdn\. Bhd\.).{0,20}/) || [''])[0]);
      if ((doc.match(/STAR SWIM SDN\. BHD\./g) || []).length < 3)
        throw new Error('it corrected some of the three sources and not all: ' + doc);
      // Idempotent: a second pass must find nothing, or re-running the
      // file in the SQL editor would keep reporting work to do.
      const before = q(`select body from terms_defaults`);
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_terms_legal_name.sql')}`);
      if (q(`select body from terms_defaults`) !== before)
        throw new Error('running it twice changes the document twice');
    } },
  // ── A REHEARSAL, AND WHY IT IS ITSELF TESTED ─────────────────────────
  // It is a one-off tool Anthony runs by hand against the live database,
  // and the one thing it must never do is leave its own fixtures behind
  // in production. Reading cannot tell you whether the cleanup actually
  // reaches every table it filled, or whether the report says FAILED
  // when something is wrong rather than only when nothing is. Both are
  // checked here by running it exactly as he runs it.
  { file: 'supabase_wrong_pool_rehearsal.sql',
    probe: () => {
      // attendance_is_admin() is stubbed in this fixture off _test_state
      // rather than off a token, so the file's own jwt claim does not
      // reach it. Set the flag the stub reads instead -- the gate is not
      // what this probe is about.
      const emp = q(`select id from admin_employees limit 1`);
      q(`update _test_state set crew = '${emp}', att_admin = true`);
      const run = () => {
        const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -F'|' -f `
                       + path.join(WORK, 'supabase_wrong_pool_rehearsal.sql'));
        if (r.status !== 0)
          throw new Error('it does not run: '
            + (r.stderr || '').trim().split('\n').slice(-3).join(' | '));
        return (r.stdout || '').trim();
      };
      const out = run();

      // EVERY STEP REPORTED, AND NONE OF THEM FAILED.
      if (/FAILED/.test(out))
        throw new Error('the rehearsal reports a failure against a database the '
          + 'migration is installed on:\n' + out);
      if (/IT STOPPED PART WAY/.test(out))
        throw new Error('it did not get through:\n' + out);
      for (const want of [/The session moved/, /measured again/,
                          /tap was accepted/, /alert closed with it/,
                          /40 km away stays refused/,
                          /times-only correction moved no pool/,
                          /pool that does not exist/, /pool that has been retired/,
                          /Everything it built is gone/]) {
        if (!want.test(out))
          throw new Error('the report is missing ' + want + ':\n' + out);
      }

      // AND IT REALLY DID TAKE ITS OWN FIXTURES AWAY. This is the whole
      // risk of handing somebody a file that writes to production.
      const left = q(`select count(*) from locations where name like '(rehearsal)%'`);
      if (left !== '0')
        throw new Error(left + ' rehearsal pool(s) were left in the database');
      const sh = q(`select count(*) from shifts where shift_date = date '2027-02-08'`);
      if (sh !== '0')
        throw new Error(sh + ' rehearsal session(s) were left in the database');
      const au = q(`select count(*) from audit_log where action = 'times_corrected'
                      and after_json->>'reason' like '%rehearsal%'`);
      if (au !== '0')
        throw new Error(au + ' rehearsal audit row(s) were left in the database');

      // Twice in a row, because a tool that can only be run once is one
      // that will be run a second time and do something else.
      const again = run();
      if (/FAILED|IT STOPPED PART WAY/.test(again))
        throw new Error('running it a second time does not behave the same:\n' + again);
    } },

  // ── Correcting a session after it has happened ──────────────────────
  //
  // The trail is the thing that makes the correction safe, so what is
  // checked is that it cannot be quietly undone: no update policy and no
  // delete policy means neither is possible through the API however the
  // app is called. A trail that can be edited is not a trail.
  { file: 'supabase_shift_amendments.sql',
    probe: () => {
      const n = (cmd) => q(`select count(*) from pg_policy p
                              join pg_class c on c.oid = p.polrelid
                             where c.relname = 'shift_amendments' and p.polcmd = '${cmd}'`);
      if (n('w') !== '0' || n('d') !== '0')
        throw new Error('shift_amendments can be updated or deleted through the API, '
          + 'so the trail can be rewritten after the fact');
      if (n('r') === '0') throw new Error('nobody can read the trail');
      if (n('a') === '0') throw new Error('nobody can write to the trail');
      const rls = q(`select coalesce((select relrowsecurity::text from pg_class c
                       join pg_namespace n on n.oid = c.relnamespace
                      where c.relname = 'shift_amendments' and n.nspname = 'public'),
                      'NO SUCH TABLE')`);
      if (rls !== 'true')
        throw new Error('row security reads ' + JSON.stringify(rls) + ' — with it off, '
          + 'the anon key printed in every page we serve can read who corrected '
          + 'whose hours and why');
      // A reason is not optional. Without it the before/after says what
      // moved and nothing says it was meant.
      let refused = false;
      try {
        q(`insert into shift_amendments (shift_id, reason)
             values ('00000000-0000-0000-0000-000000000001', '   ')`);
      } catch (e) { refused = true; }
      if (!refused)
        throw new Error('an amendment with a blank reason was accepted');
    } },

  // ── Whose stock it is ───────────────────────────────────────────────
  //
  // The type is only worth having if it cannot be half-filled. A row that
  // says "consignment" and not whose cannot be reconciled at the end of
  // the month, and a row that says "own" and carries a supplier's name is
  // a contradiction somebody will believe. Both halves are refused by the
  // database rather than by the screen, so the probe calls them the way a
  // stray PATCH would — straight at the table, with no screen in the way.
  { file: 'supabase_product_type_and_category.sql',
    probe: () => {
      const refused = (sql) => { try { q(sql); return false; } catch (e) { return true; } };

      // A product that was already on the shelf keeps the meaning it had.
      const old = q(`insert into products (name) values ('Junior PU Swim Cap') returning id`);
      if (q(`select supply_type from products where id = '${old}'`) !== 'own')
        throw new Error('an existing product was not left as Star Swim\'s own stock');
      if (q(`select coalesce(consignor,'<null>') from products where id = '${old}'`) !== '<null>')
        throw new Error('own stock came out carrying a supplier name');

      if (!refused(`update products set supply_type = 'borrowed' where id = '${old}'`))
        throw new Error('a third kind of stock was accepted, so the two the shop '
          + 'actually has stop meaning anything');

      // ── a consignment has to say whose ──
      if (!refused(`update products set supply_type = 'consignment' where id = '${old}'`))
        throw new Error('a consignment with no consignor was accepted — at the end of '
          + 'the month there is nobody to pay');
      if (!refused(`update products set supply_type = 'consignment', consignor = '   '
                     where id = '${old}'`))
        throw new Error('a consignor of spaces was accepted');
      q(`update products set supply_type = 'consignment', consignor = 'SwimRev'
          where id = '${old}'`);
      if (q(`select consignor from products where id = '${old}'`) !== 'SwimRev')
        throw new Error('the consignor did not save');

      // ── and own stock has to say nobody ──
      if (!refused(`update products set supply_type = 'own' where id = '${old}'`))
        throw new Error("switching back to own stock left SwimRev's name on it, so the "
          + 'catalogue reads as owing them a margin on stock that is ours');
      q(`update products set supply_type = 'own', consignor = null where id = '${old}'`);

      // ── category is free text, and free text is the point ──
      q(`update products set category = 'Fins' where id = '${old}'`);
      if (q(`select category from products where id = '${old}'`) !== 'Fins')
        throw new Error('the category did not save');

      // Re-runnable: the constraints are dropped and re-added, so a second
      // run must not fail on one that is already there.
      q(fs.readFileSync(path.join(WORK, 'supabase_product_type_and_category.sql'), 'utf8'));
      if (q(`select category from products where id = '${old}'`) !== 'Fins')
        throw new Error('running it again changed a product');

      q(`delete from products where id = '${old}'`);
    } },

  // ── A product and the sizes it comes in ─────────────────────────────
  //
  // The table is the easy half. What is checked here is the half that
  // would be found out at the till: that a variant leans on its product
  // for a price it does not state, that taking a product away takes its
  // choices with it, and that the anon key printed in every page we serve
  // cannot read or write any of it.
  { file: 'supabase_product_variants.sql',
    probe: () => {
      const rls = q(`select coalesce((select relrowsecurity::text from pg_class c
                       join pg_namespace n on n.oid = c.relnamespace
                      where c.relname = 'product_variants' and n.nspname = 'public'),
                      'NO SUCH TABLE')`);
      if (rls !== 'true')
        throw new Error('row security reads ' + JSON.stringify(rls) + ' — with it off, '
          + 'the anon key in every page we serve can rewrite the shop');
      for (const cmd of ['r', '*'])
        if (q(`select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid
                where c.relname = 'product_variants' and p.polcmd = '${cmd}'`) === '0')
          throw new Error('product_variants has no ' + (cmd === 'r' ? 'read' : 'write')
            + ' policy, so the screen that needs it cannot use it');

      const prod = q(`insert into products (name, price) values ('Active Swim Fins', 58)
                      returning id`);
      // A label is the one thing a variant cannot do without: it is what
      // the person at the till is choosing between.
      let refused = false;
      try { q(`insert into product_variants (product_id, label) values ('${prod}', '  ')`); }
      catch (e) { refused = true; }
      if (!refused) throw new Error('a variant with a blank label was accepted');

      q(`insert into product_variants (product_id, label, sku, sort_order)
           values ('${prod}', '33-35', 'SF3335-LBDB', 3);
         insert into product_variants (product_id, label, sku, price, sort_order)
           values ('${prod}', '27-29 (SALE)', 'SF2729-PURP', 35, 1)`);
      // The ordinary size says nothing about price, and that is not a gap:
      // it is this size costing what the product costs.
      if (q(`select coalesce(price::text,'<null>') from product_variants
              where sku = 'SF3335-LBDB'`) !== '<null>')
        throw new Error('a variant that costs the same as its product stored a copy of '
          + "the price, so changing the product's price would leave it behind");
      if (q(`select price::text from product_variants where sku = 'SF2729-PURP'`) !== '35')
        throw new Error('a size that really does cost something else did not keep it');

      // Taking the product away takes the choices with it. Safe because
      // what was SOLD is text on an invoice and never joined back here.
      q(`delete from products where id = '${prod}'`);
      if (q(`select count(*) from product_variants where product_id = '${prod}'`) !== '0')
        throw new Error('the variants outlived the product they belong to');
    } },

  // ── The regrouping, run against rows shaped like the live ones ──────
  { file: 'supabase_product_variants_backfill.sql',
    probe: () => {
      const mk = (n, sku, price, so) => q(`insert into products (name, sku, price, sort_order)
        values ('${n}', '${sku}', ${price}, ${so})`);
      mk('Active Swim Fins 27-29 (SALE)', 'SF2729-PURP', 35, 4);
      mk('Active Swim Fins 27-29',        'SF2729-TFGB', 58, 5);
      mk('Active Swim Fins 30-32',        'SF3032-DBHP', 58, 7);
      mk('Elite Swim Fins 36-37',         'ESF3637-TCP', 108, 10);
      // Something that must not be swept up with them.
      mk('Junior PU Swim Cap',            'JSC001-BLK', 15, 2);

      const run = () => q(fs.readFileSync(
        path.join(WORK, 'supabase_product_variants_backfill.sql'), 'utf8'));
      run();

      if (q(`select count(*) from products where name like 'Active Swim Fins %'`) !== '0')
        throw new Error('a size is still standing on the shelf as a product of its own');
      const active = q(`select id from products where name = 'Active Swim Fins'`);
      if (!active) throw new Error('the grouped product is not there');
      if (q(`select count(*) from product_variants where product_id = '${active}'`) !== '3')
        throw new Error('expected three sizes behind Active Swim Fins, got '
          + q(`select count(*) from product_variants where product_id = '${active}'`));
      // The keeper has to become a variant too, or the size it used to be
      // is the one size nobody can buy.
      if (q(`select count(*) from product_variants where sku = 'SF2729-PURP'`) !== '1')
        throw new Error('the row that became the product did not also become a size, so '
          + 'that size cannot be sold at all');
      if (q(`select price::text from product_variants where sku = 'SF2729-PURP'`) !== '35')
        throw new Error('the sale price was lost in the regrouping');
      if (q(`select coalesce(price::text,'<null>') from product_variants
              where sku = 'SF2729-TFGB'`) !== '<null>')
        throw new Error('a size at the ordinary price kept a copy of it rather than '
          + 'leaning on the product');
      const labels = q(`select string_agg(label, '|' order by label)
                          from product_variants where product_id = '${active}'`);
      if (!/27-29 \(SALE\)/.test(labels) || !/^|27-29|/.test(labels))
        throw new Error('the labels do not say what the shelf said: ' + labels);
      if (q(`select coalesce(sku,'<null>') from products where id = '${active}'`) !== '<null>')
        throw new Error('the product kept one size\'s SKU, which now names only one of three');

      // Untouched, because it was never in a group.
      if (q(`select count(*) from products where sku = 'JSC001-BLK'`) !== '1')
        throw new Error('a product with nothing to group was swept up');

      // Twice in a row: a tool that can only be run once is one that will
      // be run a second time and do something else.
      run();
      if (q(`select count(*) from product_variants where product_id = '${active}'`) !== '3')
        throw new Error('running it again made more sizes out of the same shelf');

      q(`delete from products where name in ('Active Swim Fins','Elite Swim Fins',
                                             'Junior PU Swim Cap')`);
    } },

  // ── The public website's own view of the timetable ──────────────────
  //
  // Here as the two files that build what the next one changes. The
  // marketing site reads public_schedule_preview with the anon key and
  // nothing else stands between it and a visitor, so a replace that does
  // not install — or installs with a different column list, which
  // `create or replace view` refuses outright — takes the homepage's
  // class list down.
  { file: 'supabase_public_website_migration.sql',
    probe: () => {
      if (q(`select count(*) from public_schedule_settings where id = 1`) !== '1')
        throw new Error('the switchboard row is missing, so the view can never return anything');
      q(`select * from public_schedule_preview`);   // it has to be runnable, not just creatable
      if (q(`select has_table_privilege('anon', 'public_schedule_preview', 'select')`) !== 't')
        throw new Error('anon cannot read the public schedule — the website shows nothing');
    } },
  { file: 'supabase_marked_full_migration.sql',
    probe: () => {
      if (q(`select count(*) from information_schema.columns
              where table_name = 'weekly_sessions' and column_name = 'marked_full'`) !== '1')
        throw new Error('marked_full is missing');
      q(`select * from public_schedule_preview`);
    } },

  // ── Hiding a venue ──────────────────────────────────────────────────
  //
  // Two things, and the second is the one that could not be fixed in the
  // app. The scheduler can decide for itself not to draw a closed pool;
  // the marketing site cannot, because it reads this view with the anon
  // key and there is no scheduler in the way. Before this file, closing
  // CENTRO left the homepage advertising this week's CENTRO classes.
  //
  // So the probe drives the real sequence against real rows: a class is
  // public, the pool closes, the class is gone; the pool reopens under
  // an archived branch, the class is gone again; the branch is restored
  // and it comes back. Reading the view definition would prove none of
  // it — `coalesce(p.is_active, true)` and `coalesce(p.is_active, false)`
  // read the same at a glance and differ on every pool with no branch.
  { file: 'supabase_venue_retirement.sql',
    probe: () => {
      const col = (c) => q(`select ${c} from information_schema.columns
                             where table_name = 'pools' and column_name = 'hide_history'`);
      if (col('count(*)') !== '1') throw new Error('pools.hide_history was not added');
      if (col('is_nullable') !== 'NO' || !/true/.test(col('column_default')))
        throw new Error('hide_history must default to true and never be null — anything '
          + 'else silently changes what every pool already hidden does');

      // The office's own words for the two states, stored where the
      // scheduler reads them back.
      q(`insert into branches (id, name, code) values
           ('bb000000-0000-0000-0000-000000000001', 'Centro', 'CENTRO');
         insert into pools (id, name, branch_id) values
           ('cc000000-0000-0000-0000-000000000001', 'Centro Main Pool',
            'bb000000-0000-0000-0000-000000000001');`);
      if (q(`select hide_history from pools
              where id = 'cc000000-0000-0000-0000-000000000001'`) !== 't')
        throw new Error('a new pool did not come out with hide_history true');

      // ── what the website is allowed to advertise ──
      const lt = q(`insert into scheduler_lesson_types (name, students_per_instructor)
                      values ('LTS Group', 6) returning id`);
      q(`update public_schedule_settings
            set enabled = true, visible_lesson_type_ids = array['${lt}']::uuid[],
                visible_branch_ids = '{}'
          where id = 1;
         insert into weekly_sessions
           (id, week_start_date, weekday, start_minute, duration_minutes, pool_id, lesson_type_id)
           values ('dd000000-0000-0000-0000-000000000001',
                   date_trunc('week',(now() at time zone 'Asia/Kuala_Lumpur'))::date,
                   2, 600, 50, 'cc000000-0000-0000-0000-000000000001', '${lt}');`);
      const onOffer = () => q(`select count(*) from public_schedule_preview
                                where lesson_type = 'LTS Group'`);
      if (onOffer() !== '1')
        throw new Error('an open venue\'s class is not on the public schedule at all — '
          + 'the fixture is wrong and the rest of this probe proves nothing');

      q(`update pools set is_active = false where id = 'cc000000-0000-0000-0000-000000000001'`);
      if (onOffer() !== '0')
        throw new Error('the website is still advertising this week at a pool that is closed');

      q(`update pools set is_active = true where id = 'cc000000-0000-0000-0000-000000000001';
         update branches set is_active = false where id = 'bb000000-0000-0000-0000-000000000001';`);
      if (onOffer() !== '0')
        throw new Error('the website is still advertising a branch that has been archived');

      q(`update branches set is_active = true where id = 'bb000000-0000-0000-0000-000000000001'`);
      if (onOffer() !== '1')
        throw new Error('restoring the branch did not put its classes back — the guard is '
          + 'not reading the flag, it is dropping the rows for some other reason');

      // A class in water that belongs to nobody must stay public. Both
      // joins are LEFT joins and both flags are therefore nullable, which
      // is the whole reason for the coalesce.
      q(`insert into weekly_sessions
           (id, week_start_date, weekday, start_minute, duration_minutes, pool_id, lesson_type_id)
           values ('dd000000-0000-0000-0000-000000000002',
                   date_trunc('week',(now() at time zone 'Asia/Kuala_Lumpur'))::date,
                   3, 660, 50, null, '${lt}')`);
      if (q(`select count(*) from public_schedule_preview
              where lesson_type = 'LTS Group'`) !== '2')
        throw new Error('a class with no pool at all fell off the public schedule');

      // Leave nothing behind: the suite's later files read these tables.
      q(`delete from weekly_sessions where id in
           ('dd000000-0000-0000-0000-000000000001','dd000000-0000-0000-0000-000000000002');
         delete from scheduler_lesson_types where id = '${lt}';
         delete from pools where id = 'cc000000-0000-0000-0000-000000000001';
         delete from branches where id = 'bb000000-0000-0000-0000-000000000001';
         update public_schedule_settings
            set enabled = false, visible_lesson_type_ids = '{}' where id = 1;`);
    } },

  { file: 'supabase_migration_check.sql',
    probe: () => {
      // Read-only, so running it again costs nothing. The install step
      // above has already proved it parses; this reads what it says.
      const out = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -F'|' -f `
                       + path.join(WORK, 'supabase_migration_check.sql'));
      if (out.status !== 0)
        throw new Error('it does not run: '
          + (out.stderr || '').trim().split('\n').slice(-3).join(' | '));

      const rows = (out.stdout || '').split('\n')
        .map(l => l.split('|'))
        .filter(c => c[0] === 'migration')
        .map(c => ({ state: c[2], file: c[3] }));

      // ── 1. It answered at all ────────────────────────────────────
      // A values list this long, with a scalar subquery in most
      // branches, is one typo away from returning nothing -- and an
      // empty answer reads as a clean database rather than a broken
      // query.
      if (rows.length < 90)
        throw new Error('only ' + rows.length + ' files were reported; the list holds '
          + 'nearly a hundred, so something swallowed most of them');

      // ── 2. No file is in the list twice ──────────────────────────
      const seen = {};
      for (const r of rows) {
        if (seen[r.file]) throw new Error(r.file + ' is listed twice');
        seen[r.file] = true;
      }

      // ── 3. EVERY FILE THIS SUITE INSTALLED READS AS DONE ─────────
      // The cross-check that makes the rest of it worth having.
      // SUPERSEDED and CHECK BY EYE are legitimate answers. NOT IN,
      // for a file installed on this database minutes ago, is a marker
      // that is wrong -- and what it tells you to do is run it again.
      const wrong = [];
      for (const f of FILES.map(x => x.file)) {
        const row = rows.find(r => r.file === f);
        if (!row) continue;               // a tool; named in the note instead
        if (row.state === 'NOT IN') wrong.push(f);
      }
      if (wrong.length)
        throw new Error(wrong.length + ' file(s) were installed on this database and '
          + 'the check still reports NOT IN, so the marker is wrong and running them '
          + 'again is what it will tell you to do: ' + wrong.join(', '));

      // ── 4. AND EVERY FILE IN THE REPO IS ACCOUNTED FOR ───────────
      // Either listed with a marker, or named in the note that says
      // which files are tools and why they have none. This list fell
      // sixty files behind once, which is worse than having no list: it
      // gave a short, confident answer instead of an obviously
      // incomplete one.
      const src = fs.readFileSync(path.join(ROOT, 'supabase_migration_check.sql'), 'utf8');
      const missing = fs.readdirSync(ROOT)
        .filter(f => /^supabase_.*\.sql$/.test(f))
        .filter(f => !src.includes(f));
      if (missing.length)
        throw new Error(missing.length + ' migration file(s) are in the repo and '
          + 'nowhere in the check -- neither listed nor named as a tool: '
          + missing.join(', '));
    } },

  // ══ ANOTHER DATABASE ENTIRELY ════════════════════════════════════════
  // supabase_ikan_schema.sql belongs to the SEPARATE Supabase project for
  // the Ikan Do It! meet. It is installed here, at the end, beside eighty
  // academy migrations, because every name in it is prefixed ikan_ and so
  // nothing collides -- and because the alternative is checking it by
  // reading, which is how min(uuid) and a revoke that stripped
  // service_role both reached the live database.
  //
  // It is deliberately NOT in supabase_migration_check.sql. That file asks
  // the ACADEMY's database what it holds; listing this one there would
  // print NOT IN for ever against a database it was never meant to be in.
  { file: 'supabase_ikan_schema.sql',
    probe: () => {
      const one = (sql) => q(sql);

      // ── 1. Every table locked, and every locked table reachable ──
      const open = one(`select coalesce(string_agg(c.relname, ', '), '')
                          from pg_class c join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname='public' and c.relkind='r'
                           and c.relname like 'ikan\\_%' and not c.relrowsecurity`);
      if (open) throw new Error('row security is OFF on ' + open
        + ' -- the anon key is printed in every page we serve');
      const mute = one(`select coalesce(string_agg(c.relname, ', '), '')
                          from pg_class c join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname='public' and c.relkind='r'
                           and c.relname like 'ikan\\_%' and c.relrowsecurity
                           and not exists (select 1 from pg_policy p where p.polrelid = c.oid)`);
      if (mute) throw new Error('locked with no policy at all, so nobody can read it: ' + mute);

      // ── 2. WHAT anon MAY CALL. This is the one that was wrong ────
      // The first version of the file revoked from anon and granted to
      // service_role, and every single function still came back "anon
      // MAY call": Postgres grants execute to PUBLIC on every new
      // function and anon inherits PUBLIC, so revoking from anon alone
      // changes nothing. It has to be revoked from PUBLIC and granted
      // back by name.
      const anonCan = one(`select coalesce(string_agg(p.proname, ', ' order by p.proname), '')
                             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                            where n.nspname='public' and p.proname like 'ikan\\_%'
                              and p.prorettype <> 'trigger'::regtype
                              and has_function_privilege('anon', p.oid, 'execute')`);
      const allowed = ['ikan_places_left', 'ikan_public_info'];
      const extra = anonCan ? anonCan.split(', ').filter(f => !allowed.includes(f)) : [];
      if (extra.length)
        throw new Error('anon can call ' + extra.join(', ') + '. Only '
          + allowed.join(' and ') + ' are meant for a stranger; everything else '
          + 'reaches a child\'s name, a family\'s money or the bank account');
      for (const f of allowed)
        if (!anonCan.includes(f))
          throw new Error(f + ' cannot be called by anon, so the public page '
            + 'cannot show the meet at all');

      // ── 3. And the Edge Functions did not lose it ────────────────
      for (const sig of ['ikan_public_info()', 'ikan_places_left()',
                         'ikan_is_admin()', 'ikan_my_account_id()',
                         'ikan_payment_details()', 'ikan_account_locked(uuid)'])
        mayCall(sig);

      // ── 4. Age is by YEAR, as of 1 January 2027 ──────────────────
      // Two children born six months apart, one either side of a
      // birthday that has not happened yet. By year they are the same
      // age; by date of birth they are not, and the whole field would be
      // sorted into the wrong heats.
      const dec = one(`select ikan_age(date '2017-12-31')`);
      const jan = one(`select ikan_age(date '2017-01-01')`);
      if (dec !== '10' || jan !== '10')
        throw new Error('a child born in December 2017 is age ' + dec + ' and one '
          + 'born in January 2017 is age ' + jan + '. Both are 10 as of 1 January '
          + '2027 -- age here is by year of birth, not by birthday');
      const band = one(`select label from ikan_age_groups
                         where id = ikan_age_group_for(date '2018-06-01')`);
      if (band !== '9–10')
        throw new Error('a nine-year-old lands in ' + JSON.stringify(band)
          + ' rather than 9–10');
      const over = one(`select label from ikan_age_groups
                         where id = ikan_age_group_for(date '2005-06-01')`);
      if (over !== '13 & over')
        throw new Error('a twenty-one-year-old falls out of the bands entirely: '
          + JSON.stringify(over) + ' -- the oldest band has no upper end for a reason');

      // ── 5. The reference number a marshal reads off a sheet ──────
      const ref = one(`select ikan_ref(42, 1)`);
      if (ref !== 'IK2701-0042-1')
        throw new Error('the reference reads ' + JSON.stringify(ref)
          + ', not IK2701-0042-1');

      // ── 6. The cap is the database's, not the screen's ───────────
      // A counter in JavaScript is a counter two people pass at the same
      // moment, and the first anybody hears of it is 301 swimmers at a
      // 300-swimmer pool.
      // WHOSE SESSION THIS IS, and put back afterwards. auth.uid() comes
      // from the fixture's _test_state, which later steps in this file
      // also read -- leaving it pointed at a swim-meet account would
      // make an unrelated probe fail somewhere below with no clue why.
      const prevUser = one(`select coalesce(app_user::text, '') from _test_state limit 1`);

      const A = 'aaaa0000-0000-0000-0000-00000000000a';
      const B = 'bbbb0000-0000-0000-0000-00000000000b';
      const UA = '11110000-0000-0000-0000-000000000011';
      const UB = '22220000-0000-0000-0000-000000000022';
      q(`insert into auth.users (id, phone) values ('${UA}','60123000001'),('${UB}','60123000002')
           on conflict (id) do nothing;
         insert into ikan_accounts (id, auth_user_id, full_name, phone)
           values ('${A}','${UA}','Family A','+60123000001'),
                  ('${B}','${UB}','Family B','+60123000002')
           on conflict (id) do nothing;
         update ikan_settings set capacity = 2 where id;
         update _test_state set app_user = '${UA}';`);
      q(`insert into ikan_swimmers (account_id, full_name, dob, sex)
           values ('${A}','Child One', date '2018-03-01','girl'),
                  ('${A}','Child Two', date '2016-03-01','boy')`);
      let stopped = false;
      try { q(`insert into ikan_swimmers (account_id, full_name, dob, sex)
                 values ('${B}','One Too Many', date '2017-03-01','boy')`); }
      catch (e) { stopped = /full|limit/i.test(e.message); }
      if (!stopped)
        throw new Error('the 3rd swimmer went in against a cap of 2. The cap has to '
          + 'be the database\'s: a count checked in the browser is a count two '
          + 'people pass at the same moment');
      q(`update ikan_settings set capacity = 300 where id`);

      // swimmer_no is handed out by the database, so two tabs adding a
      // child at once cannot both decide they are number 2.
      const nos = one(`select string_agg(swimmer_no::text, ',' order by swimmer_no)
                         from ikan_swimmers where account_id = '${A}'`);
      if (nos !== '1,2')
        throw new Error('swimmer numbers came out ' + nos + ', not 1,2');

      // ── 7. Money owed, and the lock that follows it ──────────────
      // ASKED AS FAMILY A, because the function refuses to answer about
      // an account you are not. The first version of this probe asked as
      // the superuser and got back an empty string -- which read as "the
      // arithmetic is broken" and was in fact the guard working. The
      // account id is on their own reference number, so it is not a
      // secret, and the check has to be in the body rather than in who
      // knows the id.
      const nosy = one(`select coalesce(ikan_account_due_cents('${B}')::text, '(refused)')`);
      if (nosy !== '(refused)')
        throw new Error('Family A was told what Family B owes: ' + nosy);
      const due = one(`select ikan_account_due_cents('${A}')`);
      if (due !== '24000')
        throw new Error('two swimmers at RM120 came to ' + due
          + ' cents, not 24000. The fee is per swimmer, flat, whatever they swim');
      if (one(`select ikan_account_locked('${A}')`) !== 'f')
        throw new Error('the account is locked before anybody has paid anything');
      q(`insert into ikan_payments (account_id, declared_amount_cents, status,
                                    confirmed_amount_cents)
           values ('${A}', 24000, 'confirmed', 24000)`);
      if (one(`select ikan_account_locked('${A}')`) !== 't')
        throw new Error('a confirmed payment did not lock the account, so a family '
          + 'can still change their entries after the start list is built');
      if (one(`select ikan_account_paid_cents('${A}')`) !== '24000')
        throw new Error('the confirmed payment is not counted');

      // ── 8. ONE FAMILY CANNOT SEE ANOTHER'S CHILDREN ──────────────
      // Driven as the role itself, not inferred from reading the policy.
      // auth.uid() comes from the fixture's _test_state, so being a
      // particular person is a matter of writing a row.
      q(`grant select on _test_state to authenticated;
         grant select, insert, update on ikan_accounts, ikan_swimmers,
               ikan_entries, ikan_payments, ikan_messages to authenticated;
         grant select on ikan_events, ikan_age_groups, ikan_program_items,
               ikan_announcements to authenticated;
         update _test_state set app_user = '${UA}'`);
      // AS A REAL TRANSACTION. "set local role" outside one is silently
      // nothing -- psql wraps each statement in its own transaction, so
      // the role was back to the superuser by the next line and every
      // read ran with BYPASSRLS. The first version of this check passed
      // the half that says Family A sees its own children (a superuser
      // sees everyone's) and failed the half that says it cannot see
      // Family B's, which is the only reason the fault was visible at
      // all. Half a test is worse than none: it reports the wrong half.
      const asRole = (role, sql) =>
        one(`begin; set local role ${role}; ${sql}; rollback;`);

      const seen = asRole('authenticated',
        `select coalesce(string_agg(full_name, ', ' order by full_name), '(none)')
           from ikan_swimmers`);
      if (!/Child One/.test(seen) || !/Child Two/.test(seen))
        throw new Error('Family A cannot see their own children: ' + seen);
      q(`insert into ikan_swimmers (account_id, full_name, dob, sex)
           values ('${B}','Somebody Else', date '2017-03-01','boy')`);
      const peek = asRole('authenticated',
        `select coalesce(string_agg(full_name, ', '), '(none)')
           from ikan_swimmers where account_id = '${B}'`);
      if (peek !== '(none)')
        throw new Error('Family A can read Family B\'s children: ' + peek
          + '. Every swimmer here is a named child with a date of birth');

      // ── FUNCTIONS A PARENT CALLS, CALLED AS A PARENT ────────────
      // Everything above this line asked the database as the superuser,
      // which sees every row and bypasses every policy. ikan_ref() was
      // perfectly happy that way and returned NULL to every real parent:
      // its body reads the series code out of ikan_settings, and
      // ikan_settings is readable by the office alone because it holds
      // the bank account. Not an error -- a null, which reads on screen
      // as a missing reference number rather than as a permissions
      // fault. SECURITY DEFINER fixes it, and only a call made AS the
      // role that will really call it can tell.
      const asMe = (sql) => one(
        `begin; set local role authenticated; ${sql}; rollback;`);
      const myRef = asMe(`select coalesce(ikan_ref(1, 1), '(null)')`);
      if (myRef === '(null)')
        throw new Error('ikan_ref() returns null to a signed-in parent. It reads '
          + 'ikan_settings, which only the office may read, so without SECURITY '
          + 'DEFINER every reference number on every screen is blank');
      if (!/^IK\d{4}-0001-1$/.test(myRef))
        throw new Error('the reference reads ' + JSON.stringify(myRef));
      const myDue = asMe(`select coalesce(ikan_account_due_cents('${A}')::text, '(null)')`);
      if (myDue === '(null)')
        throw new Error('ikan_account_due_cents() refuses the account holder themselves');

      // And a stranger holding the anon key sees nothing at all.
      for (const t of ['ikan_swimmers', 'ikan_accounts', 'ikan_payments', 'ikan_settings']) {
        let refused = false;
        try { asRole('anon', `select count(*) from ${t}`); }
        catch (e) { refused = /permission denied/i.test(e.message); }
        if (!refused)
          throw new Error('anon can read ' + t + ' -- the anon key is printed in '
            + 'every page we serve');
      }

      // ── 9. The public page is told what a flyer says, and no more ─
      q(`update ikan_settings set bank_account_no = '512345678901',
                                  bank_name = 'Maybank' where id`);
      const pub = one(`select ikan_public_info()::text`);
      if (/512345678901|bank/i.test(pub))
        throw new Error('ikan_public_info() carries the bank account to anyone '
          + 'holding the anon key: ' + pub.slice(0, 200));
      for (const k of ['places_left', 'registration_open', 'events', 'age_groups'])
        if (!pub.includes(k))
          throw new Error('ikan_public_info() does not report ' + k);

      // ── 10. Running it again changes nothing ─────────────────────
      const before = one(`select (select count(*) from ikan_events) || '/' ||
                                 (select count(*) from ikan_age_groups) || '/' ||
                                 (select count(*) from ikan_settings) || '/' ||
                                 (select count(*) from pg_policy p
                                    join pg_class c on c.oid = p.polrelid
                                   where c.relname like 'ikan\\_%')`);
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
           + path.join(WORK, 'supabase_ikan_schema.sql'));
      const after = one(`select (select count(*) from ikan_events) || '/' ||
                                (select count(*) from ikan_age_groups) || '/' ||
                                (select count(*) from ikan_settings) || '/' ||
                                (select count(*) from pg_policy p
                                   join pg_class c on c.oid = p.polrelid
                                  where c.relname like 'ikan\\_%')`);
      if (before !== after)
        throw new Error('running the file twice changed it: ' + before + ' -> ' + after
          + ' (events/bands/settings/policies). Anthony re-runs these.');

      q(prevUser ? `update _test_state set app_user = '${prevUser}'`
                 : `update _test_state set app_user = null`);
    } },

  // ── The three events, as the portal reads them ──────────────────────
  //
  // The seed is the only thing that writes these rows, and nobody runs a
  // seed twice, so a wording change made on the pages never reached the
  // database: the public page said "lap" and the portal said "length"
  // about the same swim. Then the 50 turned out not to be two of
  // anything — it is swum in the 50 m pool — and that had already gone
  // out on a poster.
  { file: 'supabase_ikan_event_blurbs.sql',
    probe: () => {
      const blurb = (code) => q(`select blurb from ikan_events where code = '${code}'`);
      const doit = blurb('doit');
      if (/two lap|two length|lengths/i.test(doit))
        throw new Error('the 50 m still reads as more than one lap: ' + doit);
      if (!/50 m pool/.test(doit))
        throw new Error('the 50 m blurb does not name the pool it is swum in, so '
          + '"one lap" reads as 25 m: ' + doit);
      for (const c of ['kick', 'swim'])
        if (/length/i.test(blurb(c)))
          throw new Error(c + ' still says "length" while the pages say "lap"');

      // Re-runnable, and it does not disturb anything else on the row.
      const before = q(`select label || '|' || distance_m from ikan_events order by code`);
      q(fs.readFileSync(path.join(WORK, 'supabase_ikan_event_blurbs.sql'), 'utf8'));
      if (q(`select label || '|' || distance_m from ikan_events order by code`) !== before)
        throw new Error('running it again changed a label or a distance');

      // The seed must agree with it, or a fresh install starts wrong and
      // the next person to run the schema undoes this file.
      q(fs.readFileSync(path.join(WORK, 'supabase_ikan_schema.sql'), 'utf8'));
      if (blurb('doit') !== doit)
        throw new Error('re-running the schema seed puts the old wording back, so the '
          + 'seed and this correction disagree');
    } },

  // ── Handing somebody the keys to the meet ───────────────────────────
  //
  // THE FAILURE THIS GUARDS IS THE ONE THAT LOOKS LIKE SUCCESS. A bare
  // update to '{"ikan_role":"admin"}' sets the claim AND throws away
  // `provider` and `providers` -- so the account can no longer sign in
  // at all, on the very account you have just given full read and write
  // over every family in the meet. The file merges; this proves it.
  { file: 'supabase_ikan_make_admin.sql',
    probe: () => {
      // The fixture seeds the signed-in user this file needs, so by the
      // time the probe runs the file has already installed against it.
      const uid = '77777777-7777-7777-7777-777777777777';
      const run = () => q(fs.readFileSync(
        path.join(WORK, 'supabase_ikan_make_admin.sql'), 'utf8'));

      const meta = () => q(`select raw_app_meta_data::text from auth.users
                             where id = '${uid}'`);
      if (q(`select raw_app_meta_data->>'ikan_role' from auth.users
              where id = '${uid}'`) !== 'admin')
        throw new Error('the claim was not written: ' + meta());
      if (!/"provider"\s*:\s*"phone"/.test(meta()))
        throw new Error('it replaced the metadata instead of merging into it, so the '
          + 'account it just promoted can no longer sign in: ' + meta());
      if (!/"providers"/.test(meta()))
        throw new Error('providers was dropped: ' + meta());

      // Twice in a row. A tool that can only be run once is one that will
      // be run a second time and do something else.
      run();
      if (!/"provider"\s*:\s*"phone"/.test(meta()) ||
          q(`select raw_app_meta_data->>'ikan_role' from auth.users
              where id = '${uid}'`) !== 'admin')
        throw new Error('running it again changed what it had already set: ' + meta());

      // EVERY NUMBER ON THE LIST IS PROMOTED, not just the first. The
      // file carries a list now, because asking Anthony to edit one line
      // inside a `do $$` block is what produced
      // `syntax error at or near "who"` on a real promotion.
      if (q(`select raw_app_meta_data->>'ikan_role' from auth.users
              where phone = '60123052040'`) !== 'admin')
        throw new Error('the second number on the list was not promoted, so a file '
          + 'that looks like it did its job promoted one of two people');

      // A number nobody has signed in with must stop, loudly, rather than
      // quietly promoting nobody and reporting success.
      const edited = fs.readFileSync(path.join(WORK, 'supabase_ikan_make_admin.sql'), 'utf8')
        .replace("'60125243477'", "'60000000000'");
      let refused = false;
      try { q(edited); } catch (e) { refused = true; }
      if (!refused)
        throw new Error('a phone number with no auth user behind it was accepted, so '
          + 'a typo reads as success and nobody can get in');

      // AND THE FILE MUST BE RUNNABLE AS IT STANDS. The whole point of
      // the rewrite is that nobody has to edit it before running it, so
      // a placeholder left in it would be the bug coming straight back.
      const text = fs.readFileSync(path.join(WORK, 'supabase_ikan_make_admin.sql'), 'utf8');
      for (const ph of ['60123456789', 'XXXXXXXXXXX', 'your number', 'EDIT THIS'])
        if (text.includes(ph))
          throw new Error('the file still carries the placeholder ' + JSON.stringify(ph)
            + ', so it cannot be run as it stands');

      // Left in place: the fixture put it there, and the migration check
      // two entries down installs this file again.
    } },

  // ── The entry list, until there is a screen for it ──────────────────
  //
  // Read-only, so what can go wrong is that it does not RUN: a column
  // renamed, a function that is not there, a join that was written from
  // memory. Reading it would not catch any of those, and the first time
  // anybody finds out is when they want to know who has entered.
  { file: 'supabase_ikan_who_entered.sql',
    probe: () => {
      q(`insert into ikan_accounts (full_name, phone) values ('Wong Yee Chein', '+60173811391')`);
      const acct = q(`select id from ikan_accounts where phone = '+60173811391'`);
      q(`insert into ikan_swimmers (account_id, swimmer_no, full_name, dob, sex)
           values ('${acct}', 1, 'Lim Yu Zhe', date '2017-04-02', 'boy')`);
      const sw = q(`select id from ikan_swimmers where account_id = '${acct}'`);
      q(`insert into ikan_entries (swimmer_id, event_id)
           select '${sw}', id from ikan_events where code = 'kick'`);

      const out = q(fs.readFileSync(path.join(WORK, 'supabase_ikan_who_entered.sql'), 'utf8'));
      if (!/Lim Yu Zhe/.test(out))
        throw new Error('the entry list does not list a swimmer who has entered: ' + out);
      if (!/Wong Yee Chein/.test(out))
        throw new Error('it does not say who entered them, which is the question');
      if (!/Ikan Kick!/.test(out))
        throw new Error('it does not say what they entered: ' + out);
      // The fee is per swimmer and per ACCOUNT, and it has to be computed
      // rather than asked for: ikan_account_due_cents() answers only its
      // own account or an admin, and the SQL editor is neither.
      if (!/RM120\.00/.test(out))
        throw new Error('the money came out wrong or null — the guarded function was '
          + 'called instead of the arithmetic: ' + out);
      if (!/unpaid/.test(out))
        throw new Error('a family that has paid nothing does not read as unpaid: ' + out);

      // A SWIMMER CANNOT BE DELETED, from either side -- withdrawn is
      // the only way out, and the account goes with them. The probes had
      // to learn that too, which is the rule proving itself.
      q(`delete from ikan_entries where swimmer_id = '${sw}';
         update ikan_swimmers set withdrawn_at = now() where id = '${sw}'`);
    } },

  // ── 300 is a scarcity line, not a bolt on the door ──────────────────
  //
  // The poster says "limited to 300 swimmers" to make a parent enter
  // this week rather than next. It had been wired up as an actual limit:
  // the trigger refused the 301st swimmer and the public page went to
  // "closed" the moment places_left hit zero. Four siblings arriving
  // together would have tripped it.
  //
  // What closes sign-ups now is the switch, and only the switch. This
  // proves both halves -- that the number refuses nobody, and that the
  // switch refuses everybody but the office.
  { file: 'supabase_ikan_signups_switch.sql',
    probe: () => {
      const prevUser = q(`select coalesce(app_user::text, '') from _test_state`) || null;
      // anon is the role the public page holds, and it is the one that
      // must be asked: ikan_public_info() is SECURITY DEFINER, so running
      // it as the owner proves nothing about what a browser is told.
      const asAnon = (sql) =>
        q(`begin; set local role anon; ${sql}; rollback;`);

      q(`insert into ikan_accounts (full_name, phone)
           values ('Siti Nurhaliza', '+60191234567')`);
      const acct = q(`select id from ikan_accounts where phone = '+60191234567'`);
      const addOne = (name) => q(`insert into ikan_swimmers (account_id, full_name, dob, sex)
                                    values ('${acct}', '${name}', date '2017-04-02', 'boy')`);

      // ── 1. Past the number on the poster, and nothing stops it ───
      q(`update ikan_settings set capacity = 2, registration_open = true where id`);
      addOne('Over One'); addOne('Over Two');
      if (q(`select ikan_places_left()::text`) !== '0')
        throw new Error('the fixture did not reach the capacity it was set to');
      try { addOne('Over Three'); }
      catch (e) {
        throw new Error('the swimmer past capacity was refused, so 300 is still a '
          + 'hard cap: ' + e.message);
      }
      if (q(`select count(*)::text from ikan_swimmers where account_id = '${acct}'`) !== '3')
        throw new Error('the third swimmer did not land');

      // ── 2. ...and the public page is not told it is closed ───────
      const pubFull = JSON.parse(asAnon(`select ikan_public_info()::text`));
      if (pubFull.registration_open !== true)
        throw new Error('the page reads as closed purely because the count passed '
          + 'capacity — that is the scarcity line acting as a cap');
      if (pubFull.places_left !== 0)
        throw new Error('places_left stopped being reported; the page may still want '
          + 'to say how few are left');

      // ── 3. The switch is what shuts the door ─────────────────────
      q(`update ikan_settings set registration_open = false where id`);
      let refused = '';
      try { addOne('After Close'); } catch (e) { refused = e.message; }
      if (!refused)
        throw new Error('a swimmer was added with sign-ups switched off. A gate that '
          + 'lives only in JavaScript is one a stale tab walks straight through');
      if (!/300/.test(refused))
        throw new Error('the refusal does not mention the 300 places, which is what '
          + 'the parent is to be told: ' + refused);
      if (JSON.parse(asAnon(`select ikan_public_info()::text`)).registration_open !== false)
        throw new Error('the switch is off but the public page still reads as open');

      // ── 4. The office may still enter somebody at the pool ───────
      // Closing sign-ups shuts the PUBLIC door. Pool-side entry on the
      // morning IS the office adding a swimmer after it is shut, so a
      // gate that refused everybody would have taken that away.
      //
      // ikan_is_admin() reads request.jwt.claims, the GUC PostgREST sets
      // from the token, so the claim is set here rather than faked
      // through the fixture's auth.jwt().
      const landed = q(`begin;
        set local request.jwt.claims = '{"app_metadata":{"ikan_role":"admin"}}';
        insert into ikan_swimmers (account_id, full_name, dob, sex)
          values ('${acct}', 'Poolside Entry', date '2017-04-02', 'boy');
        select count(*)::text from ikan_swimmers
          where account_id = '${acct}' and full_name = 'Poolside Entry';
        rollback;`);
      if (landed !== '1')
        throw new Error('the office cannot add a swimmer once sign-ups are closed, so '
          + 'there is no way to enter anybody at the pool on the morning');

      // ── 5. The date still closes it on its own ───────────────────
      q(`update ikan_settings set registration_open = true,
                                  entries_close = current_date - 1 where id`);
      if (JSON.parse(asAnon(`select ikan_public_info()::text`)).registration_open !== false)
        throw new Error('a published closing date that has passed no longer closes '
          + 'entries, so the door stays open until somebody is awake to shut it');

      q(`update ikan_settings set capacity = 300, registration_open = true,
                                  entries_close = null where id`);
      q(`update ikan_swimmers set withdrawn_at = now() where account_id = '${acct}'`);
      q(prevUser ? `update _test_state set app_user = '${prevUser}'`
                 : `update _test_state set app_user = null`);
    } },

  // ── The portal's six rooms ──────────────────────────────────────────
  //
  // Five of them were already served by the schema. This file adds the
  // three columns the other two need -- and the point of the probe is
  // the policies, which were already right and are the reason a room
  // can exist before there is anything in it.
  { file: 'supabase_ikan_portal_rooms.sql',
    probe: () => {
      const asAnon2 = (sql) => q(`begin; set local role anon; ${sql}; rollback;`);

      // ── 1. An announcement has a weight, and only three ──────────
      q(`insert into ikan_announcements (title, body, kind, published_at)
           values ('Parking', 'Use the side gate.', 'highlight', now())`);
      if (q(`select kind from ikan_announcements where title = 'Parking'`) !== 'highlight')
        throw new Error('kind did not stick');
      let refused = false;
      try { q(`insert into ikan_announcements (title, body, kind)
                 values ('X', 'Y', 'URGENT!!!')`); }
      catch (e) { refused = true; }
      if (!refused)
        throw new Error('any word at all is accepted as a kind, so the portal has no '
          + 'fixed set of styles to draw');
      if (q(`select pinned::text from ikan_announcements where title = 'Parking'`) !== 'false')
        throw new Error('pinned does not default to false');

      // ── 2. A DRAFT IS INVISIBLE, not greyed out ──────────────────
      // This is the whole "do not promise what we do not have" rule,
      // and it lives here rather than in a screen.
      q(`insert into ikan_announcements (title, body) values ('Draft', 'Not ready.')`);
      const seen = q(`begin; set local role authenticated;
        set local request.jwt.claims = '{"app_metadata":{}}';
        select coalesce(string_agg(title, ','), '(none)') from ikan_announcements;
        rollback;`);
      if (/Draft/.test(seen))
        throw new Error('a signed-in parent can read an unpublished announcement: ' + seen);
      if (!/Parking/.test(seen))
        throw new Error('a published announcement is not readable by a parent: ' + seen);

      // ── 3. A time is arithmetic, not a string ────────────────────
      const cols = q(`select string_agg(column_name || ':' || data_type, ', '
                                        order by column_name)
                        from information_schema.columns
                       where table_name = 'ikan_entries'
                         and column_name in ('result_ms', 'stroke')`);
      if (!/result_ms:integer/.test(cols))
        throw new Error('result_ms is not a number, so no time can be sorted or '
          + 'compared: ' + cols);
      if (!/stroke:text/.test(cols)) throw new Error('no stroke column: ' + cols);

      // ── 4. The heat, the lane and the running order already existed
      // Adding a second place to keep them would be the bug.
      const had = q(`select string_agg(column_name, ', ' order by column_name)
                       from information_schema.columns
                      where table_name = 'ikan_entries'
                        and column_name in ('heat_no','lane','result','program_item_id')`);
      if (had !== 'heat_no, lane, program_item_id, result')
        throw new Error('the entry no longer carries heat, lane, result and its '
          + 'programme item: ' + had);

      // ── 5. An unlocked programme is invisible too ────────────────
      const ev = q(`select id from ikan_events where code = 'kick'`);
      q(`insert into ikan_program_items (order_no, event_id, sex)
           values (901, '${ev}', 'mixed')`);
      const prog = q(`begin; set local role authenticated;
        set local request.jwt.claims = '{"app_metadata":{}}';
        select count(*)::text from ikan_program_items where order_no = 901;
        rollback;`);
      if (prog !== '0')
        throw new Error('a parent can see an unlocked programme item, so the Events '
          + 'room would print a heat that is still being moved around');
      q(`update ikan_program_items set locked_at = now() where order_no = 901`);
      const after = q(`begin; set local role authenticated;
        set local request.jwt.claims = '{"app_metadata":{}}';
        select count(*)::text from ikan_program_items where order_no = 901;
        rollback;`);
      if (after !== '1')
        throw new Error('locking the programme did not make it readable: ' + after);

      // ── 6. And none of it reaches the anon key ───────────────────
      for (const t of ['ikan_announcements', 'ikan_program_items']) {
        let shut = false;
        try { asAnon2(`select count(*) from ${t}`); }
        catch (e) { shut = /permission denied/i.test(e.message); }
        if (!shut)
          throw new Error('anon can read ' + t + ' -- the anon key is printed in '
            + 'every page we serve');
      }

      q(`delete from ikan_program_items where order_no = 901;
         delete from ikan_announcements where title in ('Parking', 'Draft')`);
    } },

  // ── Money going the other way ───────────────────────────────────────
  //
  // A refund the office marks "done" and nobody ever received is the
  // dispute this exists to prevent. So received_at is written by the
  // family and by nobody else, and a confirmed refund is closed to
  // everybody -- including the office.
  { file: 'supabase_ikan_payment.sql',
    probe: () => {
      const one = (sql) => q(sql);

      // ── The slip bucket, and who may put one in it ───────────────
      const bucket = one(`select coalesce(
          (select case when public then 'PUBLIC' else 'private/'
                       || (file_size_limit/1024/1024)::text end
             from storage.buckets where id = 'ikan-slips'), 'MISSING')`);
      if (bucket === 'MISSING') throw new Error('the ikan-slips bucket was not created');
      if (bucket.startsWith('PUBLIC'))
        throw new Error('ikan-slips is PUBLIC. A transfer slip carries a name, a bank '
          + 'and an amount, and there is no version of this where it is world-readable');
      if (bucket !== 'private/5') throw new Error('size limit is ' + bucket + ', wanted private/5');

      const pols = one(`select coalesce(string_agg(p.polname, ',' order by p.polname), '')
                          from pg_policy p join pg_class c on c.oid = p.polrelid
                          join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname='storage' and c.relname='objects'
                           and p.polname like 'ikan\_slips%'`);
      ['ikan_slips_own_insert', 'ikan_slips_own_read',
       'ikan_slips_admin_write', 'ikan_slips_admin_delete'].forEach(n => {
        if (!pols.split(',').includes(n)) throw new Error('missing policy ' + n + ': ' + pols);
      });
      // Every one confined to this bucket. A storage policy that forgets
      // its bucket_id applies to EVERY bucket in the project.
      const loose = one(`select coalesce(string_agg(p.polname, ', '), '')
                           from pg_policy p join pg_class c on c.oid = p.polrelid
                           join pg_namespace n on n.oid = c.relnamespace
                          where n.nspname='storage' and c.relname='objects'
                            and p.polname like 'ikan\_slips%'
                            and coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                             || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
                                not like '%ikan-slips%'`);
      if (loose) throw new Error(loose + ' is not confined to the ikan-slips bucket, '
        + 'so it applies to every bucket in the project');
      // And the parent's own policies key on the folder, which is the
      // only thing storage can police.
      const ownIns = one(`select coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
                            from pg_policy p join pg_class c on c.oid = p.polrelid
                            join pg_namespace n on n.oid = c.relnamespace
                           where n.nspname='storage' and c.relname='objects'
                             and p.polname = 'ikan_slips_own_insert'`);
      if (!/foldername/.test(ownIns) || !/ikan_my_account_id/.test(ownIns))
        throw new Error('ikan_slips_own_insert does not tie the folder to the account: '
          + ownIns);

      // ── submitted_at, and what it is not ─────────────────────────
      if (one(`select count(*) from information_schema.columns
                where table_name='ikan_accounts' and column_name='submitted_at'`) !== '1')
        throw new Error('ikan_accounts.submitted_at was not added');

      // ── ikan_my_status(): the one call the portal draws from ─────
      mayCall('ikan_my_status()');
      if (one(`select has_function_privilege('anon', 'public.ikan_my_status()', 'execute')`) === 't')
        throw new Error('anon can call ikan_my_status(), which returns a family name, '
          + 'a phone number and the bank account');

      // ASKED AS THE PARENT. It takes no argument -- the account comes
      // from the token -- so called as anybody else it answers null, and
      // a probe run as the superuser would read that null as breakage.
      const A2 = 'aaaa0000-0000-0000-0000-00000000000a';
      const UA2 = '11110000-0000-0000-0000-000000000011';
      // BE THAT ACCOUNT HOLDER AGAIN. The previous probe put the
      // fixture's signed-in user back when it finished -- rightly, so it
      // could not break a later step -- which means this one starts as
      // somebody else and ikan_my_status() answers null about nobody.
      // That reads as the function being broken, and it is not.
      const prevUser2 = one(`select coalesce(app_user::text, '') from _test_state limit 1`);
      q(`update _test_state set app_user = '${UA2}'`);
      q(`update ikan_settings set bank_account_no = '512345678901',
                                  bank_name = 'Maybank' where id`);
      const mine = one(`begin; set local role authenticated;
                        select coalesce(ikan_my_status()::text, '(null)'); rollback;`);
      if (mine === '(null)')
        throw new Error('ikan_my_status() answers null to the signed-in account holder');
      const st = JSON.parse(mine);
      if (st.account_id !== A2)
        throw new Error('it answered about ' + st.account_id + ', not the caller');
      if (!/^IK\d{4}-0001$/.test(st.reference || ''))
        throw new Error('the reference reads ' + JSON.stringify(st.reference));
      if (st.due_cents !== 24000)
        throw new Error('two swimmers came to ' + st.due_cents + ' cents, not 24000');
      if (st.locked !== true)
        throw new Error('the account has a confirmed payment and is not reported locked');
      if (!st.pay_to || st.pay_to.account_no !== '512345678901')
        throw new Error('the bank details are not handed to the signed-in parent, so the '
          + 'pay panel has nothing to show');
      // THE SCAN IS THE OFFICE'S. A machine's reading of a slip must not
      // reach the family: being told their transfer looks short, and
      // being wrong, costs more than the minute it saved.
      if (/scan_amount|scan_reference|scan_raw/.test(mine))
        throw new Error('ikan_my_status() hands the slip scan to the parent');

      // Nobody gets nothing, rather than an error.
      const nobody = one(`begin; set local role authenticated;
                          select coalesce(ikan_my_status()::text, '(null)');
                          rollback;`);
      if (nobody !== mine && nobody !== '(null)')
        throw new Error('unexpected answer for a caller with no account: ' + nobody);

      // ── Run it again ────────────────────────────────────────────
      const before = one(`select (select count(*) from storage.buckets where id='ikan-slips')
                                 || '/' || (select count(*) from pg_policy p
                                   join pg_class c on c.oid=p.polrelid
                                   join pg_namespace n on n.oid=c.relnamespace
                                  where n.nspname='storage' and c.relname='objects'
                                    and p.polname like 'ikan\_slips%')`);
      psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
           + path.join(WORK, 'supabase_ikan_payment.sql'));
      const after = one(`select (select count(*) from storage.buckets where id='ikan-slips')
                                || '/' || (select count(*) from pg_policy p
                                  join pg_class c on c.oid=p.polrelid
                                  join pg_namespace n on n.oid=c.relnamespace
                                 where n.nspname='storage' and c.relname='objects'
                                   and p.polname like 'ikan\_slips%')`);
      if (before !== after)
        throw new Error('running it twice changed it: ' + before + ' -> ' + after);

      q(prevUser2 ? `update _test_state set app_user = '${prevUser2}'`
                  : `update _test_state set app_user = null`);
    } },
  // ── Regular becomes Full-time ───────────────────────────────────────
  //
  // Both branches are exercised, because the second one exists for a
  // hazard rather than for a feature: phase 1 seeds ('Regular',
  // 'Part-time') with `on conflict (name) do nothing`, so once Regular
  // has been renamed there is no conflict on that name any more and a
  // re-run of phase 1 — which is supposed to be safe — quietly inserts a
  // SECOND category called Regular. Sessions then start landing in it,
  // and the timesheet grows a section nobody asked for.
  { file: 'supabase_ikan_refunds.sql',
    probe: () => {
      const prevUser = q(`select coalesce(app_user::text, '') from _test_state`) || null;
      const admin = (sql) => q(`begin;
        set local request.jwt.claims = '{"app_metadata":{"ikan_role":"admin"}}';
        ${sql};
        rollback;`);

      q(`insert into ikan_accounts (full_name, phone)
           values ('Refund Family', '+60191110000')`);
      const acct = q(`select id from ikan_accounts where phone = '+60191110000'`);
      q(`update ikan_settings set entries_close = current_date + 7 where id`);

      // ── 1. Row security, before anything else ────────────────────
      if (q(`select relrowsecurity::text from pg_class where relname = 'ikan_refunds'`) !== 'true')
        throw new Error('ikan_refunds was created without row security, so the anon '
          + 'key printed in every page we serve can read it');
      let shut = false;
      try { q(`begin; set local role anon; select count(*) from ikan_refunds; rollback;`); }
      catch (e) { shut = /permission denied/i.test(e.message); }
      if (!shut) throw new Error('anon can read ikan_refunds');

      // ── 2. The amount falls out of arithmetic already there ──────
      // Two swimmers, both paid for, one withdrawn: the account is now
      // owed one fee back without anybody typing a number.
      const fee = Number(q(`select entry_fee_cents::text from ikan_settings where id`));
      for (const n of ['Stays In', 'Pulls Out']) {
        q(`insert into ikan_swimmers (account_id, full_name, dob, sex)
             values ('${acct}', '${n}', date '2017-04-02', 'boy')`);
      }
      q(`insert into ikan_payments (account_id, declared_amount_cents,
                                    confirmed_amount_cents, status, decided_at)
           values ('${acct}', ${fee * 2}, ${fee * 2}, 'confirmed', now())`);
      const out = q(`select id from ikan_swimmers
                      where account_id = '${acct}' and full_name = 'Pulls Out'`);
      q(`update ikan_swimmers set withdrawn_at = now() where id = '${out}'`);
      const owed = admin(`select ikan_account_refund_due_cents('${acct}')::text`);
      if (Number(owed) !== fee)
        throw new Error('withdrawing one of two paid swimmers should leave one fee '
          + 'owed back, not ' + owed);

      // ── 3. A family confirms; the office cannot confirm for them ─
      q(`insert into ikan_refunds (account_id, swimmer_id, amount_cents, status)
           values ('${acct}', '${out}', ${fee}, 'sent')`);
      const rid = q(`select id from ikan_refunds where account_id = '${acct}'`);
      // Raising it takes it off what is still owed, or the same money
      // is offered back twice.
      if (Number(admin(`select ikan_account_refund_due_cents('${acct}')::text`)) !== 0)
        throw new Error('a refund already sent is still counted as owed, so the '
          + 'office would send it twice');

      q(`update ikan_refunds set status = 'received', received_at = now()
          where id = '${rid}'`);
      let refused = '';
      try {
        q(`update ikan_refunds set admin_note = 'changed my mind' where id = '${rid}'`);
      } catch (e) { refused = e.message; }
      if (!refused)
        throw new Error('a refund the family has confirmed can still be edited, so the '
          + 'record of what they confirmed is not a record');
      if (!/confirmed it received/i.test(refused))
        throw new Error('the refusal does not say why: ' + refused);

      // ── 4. THE CLOSING DATE IS A WALL, and it is here, not in a
      // screen. A rule that lives only in the office page is one a
      // stray call skips.
      q(`update ikan_settings set entries_close = current_date - 1 where id`);
      refused = '';
      try {
        q(`insert into ikan_refunds (account_id, amount_cents) values ('${acct}', ${fee})`);
      } catch (e) { refused = e.message; }
      if (!refused)
        throw new Error('a refund was raised after entries closed, so the deadline the '
          + 'portal promises parents is not actually enforced');
      if (!/closed on/i.test(refused))
        throw new Error('the refusal does not name the closing date: ' + refused);
      q(`update ikan_settings set entries_close = null where id`);

      // ── 5. The summary tells paid from merely signed up ──────────
      const sum = JSON.parse(admin(`select ikan_entry_summary()::text`));
      if (sum.signed_up < 1)
        throw new Error('the summary counts nobody signed up: ' + JSON.stringify(sum));
      if (sum.withdrawn < 1)
        throw new Error('the summary does not count the withdrawn swimmer');
      for (const k of ['confirmed', 'awaiting_payment', 'by_group', 'refunds'])
        if (!(k in sum)) throw new Error('the summary does not report ' + k);
      if (sum.confirmed + sum.awaiting_payment !== sum.signed_up)
        throw new Error('paid and awaiting payment do not add up to signed up: '
          + JSON.stringify(sum));

      // ── 6. And a parent cannot read it ───────────────────────────
      if (q(`begin; set local request.jwt.claims = '{"app_metadata":{}}';
             select coalesce(ikan_entry_summary()::text, 'null'); rollback;`) !== 'null')
        throw new Error('a signed-in parent can read the whole meet summary');

      // ── 7. A SWIMMER IS VOIDED, NEVER DELETED ───────────────────
      // From either side. The record that somebody entered and then did
      // not swim is what a refund hangs off and what answers a question
      // in March; a deleted row answers nothing.
      refused = '';
      try { admin(`delete from ikan_swimmers where id = '${out}'`); }
      catch (e) { refused = e.message; }
      if (!refused)
        throw new Error('the office deleted a swimmer, so a withdrawal can be made to '
          + 'disappear and the refund hanging off it has nothing to point at');
      if (!/withdrawn, not deleted/i.test(refused))
        throw new Error('the refusal does not say what to do instead: ' + refused);

      // ── 8. MOVING A PAID PLACE BETWEEN SIBLINGS NEEDS NO MACHINERY
      // Money is per ACCOUNT. A family with one paid child and one
      // unpaid child who withdraws the paid one is simply square, with
      // the survivor covered -- and no refund is offered, because
      // paid - due is zero. Nothing transfers anything; the arithmetic
      // already did. This is here so nobody builds that machine.
      q(`insert into ikan_accounts (full_name, phone)
           values ('Sibling Family', '+60193330000')`);
      const sib = q(`select id from ikan_accounts where phone = '+60193330000'`);
      for (const n of ['Paid Child', 'Unpaid Child']) {
        q(`insert into ikan_swimmers (account_id, full_name, dob, sex)
             values ('${sib}', '${n}', date '2017-04-02', 'girl')`);
      }
      q(`insert into ikan_payments (account_id, declared_amount_cents,
                                    confirmed_amount_cents, status, decided_at)
           values ('${sib}', ${fee}, ${fee}, 'confirmed', now())`);
      if (Number(admin(`select ikan_account_due_cents('${sib}')::text`)) !== fee * 2)
        throw new Error('two live swimmers should owe two fees');
      q(`update ikan_swimmers set withdrawn_at = now()
          where account_id = '${sib}' and full_name = 'Paid Child'`);
      const due2 = Number(admin(`select ikan_account_due_cents('${sib}')::text`));
      const paid2 = Number(admin(`select ikan_account_paid_cents('${sib}')::text`));
      const back = Number(admin(`select ikan_account_refund_due_cents('${sib}')::text`));
      if (due2 !== fee || paid2 !== fee)
        throw new Error('withdrawing the paid child should leave one fee owed and one '
          + 'fee paid, not ' + due2 + '/' + paid2);
      if (back !== 0)
        throw new Error('a refund of ' + back + ' is being offered when the money has '
          + 'simply moved to the sibling who was not paid for — the office would send '
          + 'it and then chase the same family for the same fee');
      if (admin(`select ikan_account_locked('${sib}')::text`) !== 'true')
        throw new Error('the surviving sibling is not counted as paid for, so they '
          + 'would show as unconfirmed on the start list');

      q(`update ikan_swimmers set withdrawn_at = now() where account_id = '${sib}'`);
      q(`delete from ikan_payments where account_id = '${sib}'`);

      q(`delete from ikan_refunds where account_id = '${acct}';
         update ikan_swimmers set withdrawn_at = now() where account_id = '${acct}';
         delete from ikan_payments where account_id = '${acct}'`);
      q(prevUser ? `update _test_state set app_user = '${prevUser}'`
                 : `update _test_state set app_user = null`);
    } },

  // ── A family may fix a name, until the heats are drawn ──────────────
  //
  // A misspelt child is worse than a misspelt parent: it is the name
  // called across a pool and printed on a certificate. But a name
  // changed after the lane cards are printed is a name that does not
  // match the paper in a marshal's hand.
  { file: 'supabase_ikan_edit_lock.sql',
    probe: () => {
      const asParent = (sql) => q(`begin;
        set local request.jwt.claims = '{"app_metadata":{}}'; ${sql}; rollback;`);
      const asAdmin = (sql) => q(`begin;
        set local request.jwt.claims = '{"app_metadata":{"ikan_role":"admin"}}';
        ${sql}; rollback;`);

      q(`update ikan_settings set edits_open = true, contact_phone = '+60123666488'
          where id`);
      q(`insert into ikan_accounts (full_name, phone)
           values ('Lock Family', '+60192220000')`);
      const acct = q(`select id from ikan_accounts where phone = '+60192220000'`);
      q(`insert into ikan_swimmers (account_id, full_name, dob, sex)
           values ('${acct}', 'Mispelt Nmae', date '2017-04-02', 'boy')`);
      const sw = q(`select id from ikan_swimmers where account_id = '${acct}'`);
      // EVERYTHING IS SEEDED WHILE EDITS ARE OPEN. The seeding runs with
      // no claims, which is not an admin, so a row inserted after the
      // lock goes on would be refused by the very trigger under test.
      const ev = q(`select id from ikan_events where code = 'kick'`);
      q(`insert into ikan_entries (swimmer_id, event_id) values ('${sw}','${ev}')`);

      try {
      // ── 1. Open: the correction goes through ─────────────────────
      asParent(`update ikan_swimmers set full_name = 'Correct Name' where id = '${sw}'`);

      // ── 2. Locked: it does not, and it SAYS WHY ──────────────────
      // `new row violates row-level security policy` is not a sentence
      // to show a parent, which is why this is a trigger and not a
      // policy.
      q(`update ikan_settings set edits_open = false where id`);
      let refused = '';
      try {
        asParent(`update ikan_swimmers set full_name = 'Too Late' where id = '${sw}'`);
      } catch (e) { refused = e.message; }
      if (!refused)
        throw new Error('a family changed a swimmer after edits were locked, so the '
          + 'lane cards and the database disagree');
      if (!/heats are drawn/i.test(refused) || !/60123666488/.test(refused))
        throw new Error('the refusal does not say why or who to ring: ' + refused);

      // Events are locked the same way, in all three directions: adding
      // a swimmer to a seeded heat is as bad as taking one out. The
      // entry was seeded above, because a delete that matches no row
      // fires no trigger and would pass for free.
      for (const [sql, what] of [
        [`insert into ikan_entries (swimmer_id, event_id)
            select '${sw}', id from ikan_events where code = 'swim'`, 'add'],
        [`delete from ikan_entries where swimmer_id = '${sw}'`, 'remove'],
        [`update ikan_entries set event_id = '${ev}' where swimmer_id = '${sw}'`, 'move']]) {
        let no = false, why = '(no error at all)';
        try { asParent(sql); }
        catch (e) { why = e.message; no = /heats are drawn/i.test(e.message); }
        if (!no) throw new Error('a family could still ' + what
          + ' an event with edits locked -> ' + why);
      }

      // AND THE OFFICE CAN STILL DELETE ONE. A before-delete trigger
      // that returns `new` returns null, which cancels the row without
      // an error anywhere -- so the office would press Remove, see no
      // complaint, and the entry would still be there.
      const gone = asAdmin(`delete from ikan_entries where swimmer_id = '${sw}';
        select count(*)::text from ikan_entries where swimmer_id = '${sw}'`);
      if (gone !== '0')
        throw new Error('the office deleted an entry and it is still there, with no '
          + 'error raised: ' + gone + ' left');

      // ── 3. THE OFFICE IS NEVER LOCKED OUT ────────────────────────
      // Pool-side corrections on the morning are what an organiser is
      // for, and a lock that stopped them too is one the office would
      // have to keep turning off.
      asAdmin(`update ikan_swimmers set full_name = 'Office Fixed It' where id = '${sw}'`);

      } finally {
        // WHATEVER HAPPENED ABOVE, PUT THE SWITCH BACK. A probe that
        // dies holding this lock locks every probe after it, and the
        // suite then reports a fault in a file that is fine.
        q(`update ikan_settings set edits_open = true where id`);
        q(`delete from ikan_entries where swimmer_id = '${sw}';
           update ikan_swimmers set withdrawn_at = now() where id = '${sw}'`);
      }
    } },

  { file: 'supabase_shift_category_full_time.sql',
    probe: () => {
      const rerun = () => q(fs.readFileSync(
        path.join(WORK, 'supabase_shift_category_full_time.sql'), 'utf8'));

      // ── the ordinary case: rename in place ──
      q(`insert into shift_categories (name, sort_order)
           values ('Regular', 91) on conflict (name) do nothing`);
      const regId = q(`select id from shift_categories where name = 'Regular'`);
      if (!regId) throw new Error('could not seed a Regular category to rename');
      rerun();
      if (q(`select count(*) from shift_categories where name = 'Regular'`) !== '0')
        throw new Error('Regular was not renamed');
      const fullId = q(`select id from shift_categories where name = 'Full-time'`);
      if (fullId !== regId)
        throw new Error('it made a new row instead of renaming the one that had '
          + 'the sessions on it — every session would have lost its category');

      // ── the hazard: phase 1 re-run puts Regular back alongside it ──
      q(`insert into shift_categories (name, sort_order)
           values ('Regular', 92) on conflict (name) do nothing`);
      const stray = q(`select id from shift_categories where name = 'Regular'`);
      if (!stray) throw new Error('could not seed the stray Regular');
      rerun();
      if (q(`select count(*) from shift_categories
              where name = 'Regular' and is_active`) !== '0')
        throw new Error('a stray Regular is still active and still on the dropdown, '
          + 'so sessions would go on landing in it');
      if (q(`select count(*) from shift_categories where id = '${stray}'`) !== '1')
        throw new Error('the stray was deleted. A category with history behind it '
          + 'is retired, not removed');
      if (q(`select count(*) from shift_categories where name = 'Full-time'`) !== '1')
        throw new Error('there is not exactly one Full-time left');

      // The stray goes; Full-time stays. Putting the name back to
      // 'Regular' would leave the fixture in the one state the migration
      // check calls NOT IN, and the check would then tell somebody to
      // run a file that has already run.
      q(`delete from shift_categories where id = '${stray}'`);
    } }
];

function pgBin() {
  const r = '/usr/lib/postgresql';
  if (fs.existsSync(r)) {
    for (const v of fs.readdirSync(r).sort().reverse()) {
      const b = path.join(r, v, 'bin');
      if (fs.existsSync(path.join(b, 'psql'))) return b;
    }
  }
  const w = spawnSync('which', ['psql'], { encoding: 'utf8' });
  return (w.status === 0 && w.stdout.trim()) ? path.dirname(w.stdout.trim()) : null;
}
const BIN = pgBin();
const asPostgres = spawnSync('id', ['-u', 'postgres']).status === 0;

// psql runs as the postgres user, so every file it reads has to be
// readable by it. Copied rather than chmod'ed in place: a test run must
// not change the permissions of the repository it is testing.
const WORK = path.join(BASE, 'files');

function psql(args, opts) {
  const cmd = `psql -h ${BASE} -p ${PORT} -U postgres ${args}`;
  const full = asPostgres ? ['su', 'postgres', '-c', `PATH=${BIN}:$PATH ${cmd}`]
                          : ['sh', '-c', `PATH=${BIN}:$PATH ${cmd}`];
  return spawnSync(full[0], full.slice(1),
    Object.assign({ encoding: 'utf8', timeout: 60000 }, opts || {}));
}

// Can the role the Edge Functions run as actually call this? The thing
// a REVOKE ... FROM PUBLIC quietly takes away.
function mayCall(sig) {
  if (q(`select has_function_privilege('service_role', 'public.${sig}', 'execute')`) !== 't')
    throw new Error(sig + ' cannot be called by service_role — the Edge Function '
      + 'would answer "we could not check that just now"');
}

// The other half of the same question. set_my_alert_reason is called by
// the COACH'S PHONE with their own JWT, so the role that matters is
// `authenticated`, not service_role -- and `public` must not have it,
// because the anon key is printed in every page we serve.
function callableByWorkerNotPublic(sig) {
  if (q(`select has_function_privilege('authenticated', 'public.${sig}', 'execute')`) !== 't')
    throw new Error(sig + ' cannot be called by authenticated — the phone would be '
      + 'refused by the database on a function written for it');
  if (q(`select has_function_privilege('public', 'public.${sig}', 'execute')`) === 't')
    throw new Error(sig + ' is callable by public, which is the anon key printed in '
      + 'every page we serve');
}

// One scalar back, trimmed. -tA so there is no table drawing to parse.
function q(sql) {
  const f = path.join(WORK, 'q.sql');
  fs.writeFileSync(f, sql);
  fs.chmodSync(f, 0o644);
  const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f ${f}`);
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | '));
  return (r.stdout || '').trim();
}

(async () => {
  let fail = 0;
  const step = (n, f) => {
    try { f(); console.log('PASS  ' + n); }
    catch (e) { console.log('FAIL  ' + n + ' -> ' + String(e.message).split('\n')[0]); fail++; }
  };

  // ── Is there a database to test against? ──────────────────────────────
  // run.sh waits one second after starting a mock, which is plenty for a
  // node HTTP server and nowhere near enough for initdb. Waiting here
  // rather than there: the first run of this suite skipped itself and
  // reported all green, which is the worst of both -- no coverage and no
  // sign that there was none.
  const until = Date.now() + 90000;
  while (Date.now() < until
         && !fs.existsSync(path.join(BASE, 'READY'))
         && !fs.existsSync(path.join(BASE, 'SKIP'))) {
    await new Promise(r => setTimeout(r, 500));
  }

  if (!BIN || fs.existsSync(path.join(BASE, 'SKIP')) || !fs.existsSync(path.join(BASE, 'READY'))) {
    // Deliberately not a failure. A machine without a local Postgres is
    // not a broken checkout, and a suite that fails there is a suite
    // people learn to ignore.
    console.log('SKIP  no local Postgres — the SQL was not executed on this machine');
    console.log('all green');
    process.exit(0);
  }

  fs.mkdirSync(WORK, { recursive: true });
  fs.chmodSync(WORK, 0o755);
  for (const f of ['sqlfixture.sql'].map(x => path.join(__dirname, x)).concat(
                   FILES.map(x => path.join(ROOT, x.file)))) {
    if (!fs.existsSync(f)) continue;
    const to = path.join(WORK, path.basename(f));
    fs.copyFileSync(f, to);
    fs.chmodSync(to, 0o644);
  }

  psql(`-c "drop database if exists ${DB}"`);
  const mk = psql(`-c "create database ${DB}"`);
  if (mk.status !== 0) {
    console.log('SKIP  could not create a test database: ' + (mk.stderr || '').trim());
    console.log('all green');
    process.exit(0);
  }

  // ── Dull on purpose: it all installs ──────────────────────────────────
  step('the fixture schema loads', () => {
    const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'sqlfixture.sql')}`);
    if (r.status !== 0) throw new Error((r.stderr || '').trim().split('\n').slice(-3).join(' | '));
  });

  // The family goes in before any migration, so the very first file can
  // be called the moment it lands.
  step('a family to call them with', () => {
    q(`insert into admin_employees (full_name) values ('Coach Sally'), ('Coach Yong');
       update _test_state set crew = (select id from admin_employees where full_name='Coach Sally');
       insert into parent_accounts (display_name, phone_primary)
         values ('Lee Oy Yin','+60125243477');
       insert into students (account_id, name, is_active)
         select id, 'Mira', true from parent_accounts limit 1`);
    if (q(`select count(*) from students`) !== '1') throw new Error('the fixture did not take');
  });

  for (const entry of FILES) {
    const file = entry.file;
    step('installs: ' + file, () => {
      const f = path.join(WORK, file);
      if (!fs.existsSync(f)) throw new Error('missing from the repository');
      const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${f}`);
      if (r.status !== 0) {
        throw new Error((r.stderr || r.stdout || '').trim().split('\n')
          .filter(l => /ERROR|DETAIL|LINE/.test(l)).slice(0, 3).join(' | ')
          || 'psql exited ' + r.status);
      }
    });
    // Immediately, before any later file can redefine what it created.
    if (entry.probe) step('  ↳ and answers: ' + file, entry.probe);
  }

  // Re-running a migration is the normal case: Anthony runs them more
  // than once, and a file that only works on an empty database is a file
  // that works once.
  step('and installs again on top of itself', () => {
    for (const { file } of FILES) {
      const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, file)}`);
      if (r.status !== 0) {
        throw new Error(file + ': ' + (r.stderr || '').trim().split('\n')
          .filter(l => /ERROR/.test(l)).slice(0, 2).join(' | '));
      }
    }
  });

  // A marker that names a function or a table directly is a PARSE error
  // in Postgres when that object is missing -- so the check would fail
  // outright on the one database that most needs it: the one where the
  // file has not been run yet. Every marker here goes through the
  // catalog for that reason, and this is the test that says so.
  step('the migration check still runs when a file has NOT been run', () => {
    q(`drop function if exists ss_legal_name(text)`);
    const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f ${path.join(WORK, 'supabase_migration_check.sql')}`);
    if (r.status !== 0)
      throw new Error('the check cannot answer on a database missing a file, which '
        + 'is the only situation it exists for: ' + (r.stderr || '').trim().split('\n')
          .filter(l => /ERROR/.test(l)).slice(0, 2).join(' | '));
    if (!/supabase_terms_legal_name\.sql/.test(r.stdout || ''))
      throw new Error('it ran but never mentioned the missing file');
    if (!/NOT IN\|supabase_terms_legal_name\.sql|supabase_terms_legal_name\.sql.*NOT IN/.test(
          (r.stdout || '').split('\n').find(l => /supabase_terms_legal_name/.test(l)) || ''))
      throw new Error('a file that is not installed is not reported as NOT IN');
    // Put it back, so later steps see the database it expects.
    const back = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f ${path.join(WORK, 'supabase_terms_legal_name.sql')}`);
    if (back.status !== 0) throw new Error('could not reinstate it');
  });

  // A MARKER THAT CANNOT TELL THE TWO STATES APART IS NOT A CHECK.
  // Entry 87 looked for 'Back float assisted, head on shoulder' -- stage
  // A line 4, which the original seed and the aligned version spell the
  // same. So it read IN off the seed alone, and the thirteen corrections
  // supabase_swim_passport_wording.sql makes to match the printed book
  // were never checked by anything. It cost nothing in the database,
  // because the file had in fact been run; it cost an afternoon of
  // arguing about whether the syllabus was aligned, on the strength of a
  // green row that could not have gone red.
  //
  // So: undo the one line the file is now marked on, and the check must
  // say NOT IN. Reverting a single task name is enough -- if that does
  // not flip it, the marker is reading something the file did not do.
  step('the passport wording marker can actually go red', () => {
    // LEVELS ARE NUMBERED; TASKS ARE NOT. The number belongs to the
    // level -- A, B, 1 to 6 -- and the tasks are an unnumbered list
    // nested under it. sort_order is the order they are printed in, not
    // a number anybody reads. So this is "the second task on level 3",
    // never "task 2".
    //
    // Found once, so that the break and the repair address one row.
    const id = q(`select t.id from grading_tasks t
                    join grading_milestones m on m.id = t.milestone_id
                    join grading_programs  p on p.id = m.program_id
                   where p.name = 'Swim Passport' and m.label = '3'
                     and t.sort_order = 2`);
    if (!id) throw new Error('level 3 has no second task to test with');

    q(`update grading_tasks set name = 'Swim on front 10 metres' where id = '${id}'`);
    const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -tAq -f ${path.join(WORK, 'supabase_migration_check.sql')}`);
    // Repair FIRST, assert second: a failure here must not leave the
    // ladder carrying pre-alignment wording for every step after it.
    q(`update grading_tasks set name = 'Swim on front 15 meters' where id = '${id}'`);
    if (q(`select name from grading_tasks where id = '${id}'`) !== 'Swim on front 15 meters')
      throw new Error('could not put the book\'s wording back');

    const row = (r.stdout || '').split('\n').find(l => /supabase_swim_passport_wording/.test(l)) || '';
    if (!row) throw new Error('the check never mentioned the wording file');
    if (!/NOT IN/.test(row))
      throw new Error('one task reverted to the pre-alignment seed and the check still '
        + 'reads IN -- the marker is not testing what the file changes: ' + row);
  });

  // THIS TEST USED TO ASSERT THE OPPOSITE: that an archived family and a
  // stranger read identically, so that trying numbers one at a time told
  // you nothing. supabase_parent_archived_message.sql reverses that, and
  // the reasoning is in its header -- in short, a CURRENT customer was
  // always distinguishable anyway (they get a code), so the silence only
  // ever hid whether a number USED to be a customer, at the price of
  // telling a family coming back that we had never heard of them.
  //
  // What still holds is the other half, and that is what is checked
  // here: a stranger's answer must not change, and an archived family
  // must not be let any further in.
  step('an archived family is told so; a stranger still is not', () => {
    const unknown = JSON.parse(q(`select parent_signin_check('+60100000000')`));
    q(`update students set is_active = false`);
    const archived = JSON.parse(q(`select parent_signin_check('+60125243477')`));
    q(`update students set is_active = true`);
    if (!/do not have that number on file/.test(unknown.error || ''))
      throw new Error('a stranger no longer reads as a stranger: ' + unknown.error);
    if (unknown.archived !== undefined)
      throw new Error('a stranger was marked archived, which is the leak the old '
        + 'rule was guarding against');
    if (!/closed at the moment/.test(archived.error || '') || !/012 253 9655/.test(archived.error || ''))
      throw new Error('an archived family is not told the account is closed, or not '
        + 'given the number to call: ' + archived.error);
    // Being told why is not being let in. known=true is what moves the
    // app to the code screen, and no code is being sent.
    if (archived.ok !== false || archived.known !== false)
      throw new Error('an archived family was advanced to the code screen');
  });

  step('an archived family is told so, and un-archiving undoes it', () => {
    q(`update students set is_active = false`);
    const off = q(`select my_family()->>'ok'`);
    const msg = q(`select my_family()->>'error'`);
    q(`update students set is_active = true`);
    const on = q(`select my_family()->>'ok'`);
    if (off !== 'false') throw new Error('an archived family still gets the app');
    if (!/no longer active/i.test(msg)) throw new Error('it does not say why: ' + msg);
    if (on !== 'true') throw new Error('un-archiving did not restore access');
  });

  // ── The ladder ────────────────────────────────────────────────────────
  // PROG is read from the database rather than written here. These steps
  // matched on name='Swim Passport', the file that loads the real
  // syllabus renames it, and the tick then matched no rows at all -- so
  // "a single tick promoted nobody" passed by ticking nothing. A test
  // that asserts on an empty set passes for ever and guards nothing.
  const PROG = () => q(`select name from grading_programs p
                         where exists (select 1 from scheduler_lesson_types lt
                                        where lt.grading_program_id = p.id) limit 1`);

  step('one tick on a high level activates nothing', () => {
    const before = q(`select count(*) from student_task_marks where removed_at is null`);
    q(`insert into student_task_marks (student_id, task_id, marked_by_name)
         select s.id, t.id, 'Coach Sally' from students s, grading_tasks t
         join grading_milestones m on m.id = t.milestone_id
         join grading_programs p on p.id = m.program_id
        where p.name='${PROG()}' and m.level_no=3 and t.sort_order=1`);
    const after = q(`select count(*) from student_task_marks where removed_at is null`);
    if (Number(after) !== Number(before) + 1)
      throw new Error('the tick matched nothing, so this asserts on an empty set');
    const n = q(`select count(*) from student_milestones where revoked_at is null`);
    if (n !== '0') throw new Error('a single tick promoted somebody: ' + n);
  });

  step('completing every task on a level activates it', () => {
    q(`insert into student_task_marks (student_id, task_id, marked_by_name)
         select s.id, t.id, 'Coach Sally' from students s, grading_tasks t
         join grading_milestones m on m.id = t.milestone_id
         join grading_programs p on p.id = m.program_id
        where p.name='${PROG()}' and m.level_no=1
        on conflict do nothing`);
    const lvl = q(`select student_grading((select id from students limit 1))->>'level'`);
    if (lvl !== '1') throw new Error('level is ' + JSON.stringify(lvl) + ', expected 1');
  });

  // The office is about to move its Learn to Swim lesson type off the
  // placeholder ladder and onto MAS BADGES. Which ladder is drawn is a
  // choice about a dropdown; a tick is a coach saying they watched a
  // child do something. Changing the first must never be a way to lose
  // the second.
  step('repointing a lesson type to another ladder keeps every tick', () => {
    const before = q(`select count(*) from student_task_marks where removed_at is null`);
    if (before === '0') throw new Error('nothing is ticked, so this proves nothing');
    const was = q(`select grading_program_id from scheduler_lesson_types limit 1`);
    const mas = q(`select id from grading_programs where name='MAS BADGES'`);
    q(`update scheduler_lesson_types set grading_program_id='${mas}'`);

    const moved = JSON.parse(q(`select student_grading((select id from students limit 1))`));
    if (moved.program.name !== 'MAS BADGES')
      throw new Error('the ladder did not change: ' + moved.program.name);
    // Nothing carries across, and it should not: a Starfish criterion is
    // not the same claim as a Guppy one, and pretending otherwise would
    // hand out levels nobody watched.
    if (moved.level !== null)
      throw new Error('a level was awarded on a ladder nothing was ticked against: '
        + moved.level);
    const after = q(`select count(*) from student_task_marks where removed_at is null`);
    if (after !== before)
      throw new Error('repointing cost ' + (Number(before) - Number(after)) + ' tick(s)');

    q(`update scheduler_lesson_types set grading_program_id='${was}'`);
    const back = JSON.parse(q(`select student_grading((select id from students limit 1))`));
    if (back.level !== 1)
      throw new Error('moving back did not give the child their level again: ' + back.level);
  });

  step('the bars are tasks done over tasks on that level', () => {
    // Read the shape out of the syllabus rather than writing the numbers
    // here, so loading a different syllabus is not a test to rewrite.
    const want = q(`select string_agg(
                        case when m.level_no = 1 then c.n::text
                             when m.level_no = 3 then '1'
                             else '0' end || '/' || c.n::text, ' ' order by m.level_no)
                      from grading_milestones m
                      join grading_programs p on p.id = m.program_id
                      join lateral (select count(*) n from grading_tasks t
                                     where t.milestone_id = m.id and t.is_active) c on true
                     where p.name='${PROG()}' and m.is_active`);
    const got = q(`select string_agg((m->>'done')||'/'||(m->>'total'), ' ' order by (m->>'level_no')::int)
                     from jsonb_array_elements(
                       student_grading((select id from students limit 1))->'milestones') m`);
    if (got !== want) throw new Error('expected ' + JSON.stringify(want) + ', got ' + JSON.stringify(got));
  });

  step('removing one tick withdraws the level and keeps the row', () => {
    q(`update student_task_marks set removed_at = now(), removed_by_name = 'Coach Yong'
        where id = (select m.id from student_task_marks m
                      join grading_tasks t on t.id = m.task_id
                      join grading_milestones ms on ms.id = t.milestone_id
                     where ms.level_no = 1 and m.removed_at is null limit 1)`);
    const live = q(`select count(*) from student_milestones where revoked_at is null`);
    const kept = q(`select count(*) from student_milestones where revoked_at is not null`);
    if (live !== '0') throw new Error('the level survived a removed tick');
    if (kept !== '1') throw new Error('the achievement row was deleted rather than withdrawn');
    const trail = q(`select marked_by_name||' / '||removed_by_name from student_task_marks
                      where removed_at is not null`);
    if (trail !== 'Coach Sally / Coach Yong')
      throw new Error('the trail does not name both: ' + JSON.stringify(trail));
  });

  step('adding a task to a held level withdraws it until the new one is ticked', () => {
    // Put level 1 back, then add a task to it.
    q(`update student_task_marks set removed_at = null, removed_by_name = null
        where removed_at is not null`);
    const before = q(`select count(*) from student_milestones where revoked_at is null`);
    q(`insert into grading_tasks (milestone_id, name, sort_order)
         select m.id, 'A newly added thing', 99 from grading_milestones m
         join grading_programs p on p.id = m.program_id
        where p.name='${PROG()}' and m.level_no=1`);
    const after = q(`select count(*) from student_milestones where revoked_at is null`);
    if (before !== '1') throw new Error('level 1 was not restored before the test');
    if (after !== '0')
      throw new Error('a level kept its holders after a task was added to it, so it '
        + 'means whatever it meant on the day each child climbed it');
  });

  // ── Certificates ──────────────────────────────────────────────────────
  step('a certificate cannot be claimed on a level that carries none', () => {
    // Water Discovery level 1 carries none, and is untouched by the
    // syllabus file -- so this stays true whatever is loaded.
    const e = q(`select claim_certificate((select id from students limit 1),
                   (select m.id from grading_milestones m join grading_programs p on p.id=m.program_id
                     where p.name='Water Discovery' and m.level_no=1), true)->>'error'`);
    if (!/does not come with a certificate/i.test(e || ''))
      throw new Error('it allowed one: ' + JSON.stringify(e));
  });

  step('nor on a level the child has not earned', () => {
    const e = q(`select claim_certificate((select id from students limit 1),
                   (select m.id from grading_milestones m join grading_programs p on p.id=m.program_id
                     where p.name='Water Discovery' and m.level_no=2), true)->>'error'`);
    if (!/not earned/i.test(e || '')) throw new Error('it allowed one: ' + JSON.stringify(e));
  });

  step('and a coach who is not rostered is refused outright', () => {
    // can_note_on_student() is the real one now, so this makes the
    // caller genuinely nobody -- no office seat, no crew record -- which
    // is what a coach rostered elsewhere looks like to it. Flipping the
    // old fixture switch would no longer prove anything.
    const crew = q(`select crew from _test_state`);
    q(`update _test_state set office = false, crew = null`);
    const e = q(`select mark_grading_task((select id from students limit 1),
                   (select id from grading_tasks limit 1), true, null)->>'error'`);
    q(`update _test_state set office = true, crew = '${crew}'`);
    if (!/not rostered/i.test(e || '')) throw new Error('it let them tick: ' + JSON.stringify(e));
  });

  // ── The things only a database can refuse ─────────────────────────────
  // By now a coach has ticked real criteria. Re-running the syllabus
  // file must refuse rather than delete them: a tick is somebody saying
  // they watched a child do something, and no file is entitled to throw
  // that away to make room for a better syllabus.
  //
  // Tested HERE rather than beside the install, where there is nothing
  // to protect and the guard cannot fire either way.
  step('the syllabus refuses to overwrite ticks a coach has made', () => {
    // A coach ticks a MAS criterion, as they would the day a lesson type
    // is pointed at this ladder.
    q(`insert into student_task_marks (student_id, task_id, marked_by_name)
         select s.id, t.id, 'Coach Sally' from students s, grading_tasks t
         join grading_milestones m on m.id = t.milestone_id
         join grading_programs p on p.id = m.program_id
        where p.name='MAS BADGES' and m.level_no=1 and t.sort_order=1
        on conflict do nothing`);
    const mine = q(`select count(*) from student_task_marks k
                      join grading_tasks t on t.id = k.task_id
                      join grading_milestones m on m.id = t.milestone_id
                      join grading_programs p on p.id = m.program_id
                     where p.name='MAS BADGES' and k.removed_at is null`);
    if (mine === '0')
      throw new Error('nothing is ticked on MAS BADGES, so this proves nothing');

    // Left alone the file sees Dolphin at level 7 and stops before it
    // would delete anything, which is correct and also means the guard
    // never fires. One rename in Settings -> Grading -- the ordinary way
    // a ladder drifts from the file that wrote it -- takes it past that
    // short circuit and into the delete-and-reseed the guard is for.
    q(`update grading_milestones set name='Dolphin (2026)'
        where level_no=7 and program_id=(select id from grading_programs
                                          where name='MAS BADGES')`);
    const r = psql(`-d ${DB} -v ON_ERROR_STOP=1 -q -f `
                   + path.join(WORK, 'supabase_grading_mas_badges.sql'));
    q(`update grading_milestones set name='Dolphin' where name='Dolphin (2026)'`);

    if (r.status === 0)
      throw new Error('it re-seeded over ' + mine + ' tick(s) rather than refusing');
    if (!/already recorded against its levels/i.test(r.stderr || ''))
      throw new Error('it failed for some other reason: '
        + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
    const still = q(`select count(*) from student_task_marks k
                       join grading_tasks t on t.id = k.task_id
                       join grading_milestones m on m.id = t.milestone_id
                       join grading_programs p on p.id = m.program_id
                      where p.name='MAS BADGES' and k.removed_at is null`);
    if (still !== mine)
      throw new Error('the refusal still cost ' + (Number(mine) - Number(still)) + ' tick(s)');
  });

  // Anthony runs these by hand, one at a time, and the grading chain is
  // now long enough to skip a link. Each file that re-creates
  // student_grading reads columns an earlier file adds -- and plpgsql
  // resolves column names when the query RUNS. Out of order they install
  // perfectly and the apps go blank.
  //
  // So every one of them is checked here against a database that has
  // only what comes BEFORE its prerequisite. It must refuse, in the SQL
  // editor, naming the file to run first.
  step('a grading file run out of order refuses instead of installing', () => {
    const DB2 = 'ssbooo';
    psql(`-c "drop database if exists ${DB2}"`);
    if (psql(`-c "create database ${DB2}"`).status !== 0)
      throw new Error('could not make a scratch database');
    const load = (f) => psql(`-d ${DB2} -v ON_ERROR_STOP=1 -q -f ` + path.join(WORK, f));
    for (const f of ['sqlfixture.sql', 'supabase_grading_programs.sql'])
      if (load(f).status !== 0) throw new Error('the base would not install: ' + f);

    // Up to here nothing has added `colour`, `label`, `band` or
    // `award_name`, so every one of these is out of order.
    // What each file must say when it is run too early. A file that
    // refuses for some other reason has not been shown to have a guard.
    const col = (c) => ({ why: c, says: new RegExp(c + ' does not exist') });
    for (const [f, wants] of [
        ['supabase_grading_syllabus.sql',       col('colour')],
        ['supabase_grading_stage_labels.sql',   col('syllabus_body')],
        ['supabase_grading_bands.sql',          col('label')],
        ['supabase_grading_awards.sql',         col('band')],
        ['supabase_grading_friendly_names.sql', col('band')],
        ['supabase_syllabus_switch.sql',        col('band')],
        ['supabase_swim_passport_wording.sql',  col('formal_name')]]) {
      const r = load(f);
      if (r.status === 0)
        throw new Error(f + ' installed without ' + wants.why + ' — it will fail on '
          + 'its first call instead, which shows as a blank ladder');
      if (!wants.says.test(r.stderr || ''))
        throw new Error(f + ' refused for some other reason: '
          + (r.stderr || '').trim().split('\n').slice(-2).join(' | '));
    }
    psql(`-c "drop database if exists ${DB2}"`);
  });

  // ── Every grading function, actually called ───────────────────────────
  // Today's two faults were the same shape: SQL naming something that is
  // not there. plpgsql resolves a column, a table and a function name
  // when the statement RUNS, so the file installs perfectly, the confirm
  // block says success, and the first real call raises -- into an app
  // that catches it and shows an empty screen.
  //
  // A probe that checks a function EXISTS cannot see that. A probe that
  // calls it with arguments that make it return early cannot either:
  // my_roster_grading was called by this suite every run, against an
  // empty timetable, and returned no rows while being broken.
  //
  // So: call every one of them, with arguments that reach the body, each
  // in its own transaction that is rolled back so the writers are safe.
  // Only the "names something that is not there" family fails this --
  // a refusal, a permission error or a business answer is fine, because
  // the point is whether the SQL can run at all.
  step('every grading function survives being called', () => {
    const stu  = q(`select id from students limit 1`);
    const prog = q(`select grading_program_id from scheduler_lesson_types
                     where grading_program_id is not null limit 1`);
    const ms   = q(`select id from grading_milestones where program_id='${prog}'
                     order by level_no limit 1`);
    const task = q(`select id from grading_tasks where milestone_id='${ms}'
                     order by sort_order limit 1`);
    const ghost = q(`select gen_random_uuid()`);
    const today = q(`select current_date::text`);

    const CALLS = [
      `select acting_person_name()`,
      `select can_note_on_student('${stu}')`,
      `select count(*) from certificates_pending()`,
      `select claim_certificate('${stu}','${ms}',true,'certificate')`,
      `select coach_student_grading('${stu}')`,
      `select delete_grading_program('${ghost}','delete')`,
      `select grading_ladder('${stu}','${prog}')`,
      `select grading_program_swimmers('${prog}')`,
      `select grading_program_usage('${prog}')`,
      `select grading_recompute('${stu}','${ms}')`,
      `select mark_grading_task('${stu}','${task}',true,null)`,
      `select mark_grading_task('${stu}','${task}',false,null)`,
      `select my_child_grading('${stu}')`,
      `select count(*) from my_child_notes('${stu}')`,
      `select count(*) from my_roster_grading('${today}','${today}'::date + 6)`,
      `select count(*) from notes_for_student('${stu}')`,
      `select student_grading('${stu}')`,
      `select add_progress_note('${stu}','A note from the suite.',null)`,
      `select edit_progress_note('${ghost}','changed')`,
      `select void_progress_note('${ghost}','because')`
    ];
    // The SQLSTATEs that mean "this SQL names something that is not
    // there". Everything else is the function doing its job.
    const FATAL = { '42703': 'undefined column', '42P01': 'undefined table',
                    '42883': 'undefined function', '42702': 'ambiguous column',
                    '42704': 'undefined object', '42P02': 'undefined parameter' };
    const broken = [], uncovered = [];
    for (const call of CALLS) {
      const f = path.join(WORK, 'callprobe.sql');
      // Rolled back, so a writer cannot leave the fixture dirty for the
      // steps after this one.
      fs.writeFileSync(f, `\\set ON_ERROR_STOP 0\nbegin;\n${call};\nrollback;\n`);
      fs.chmodSync(f, 0o644);
      const r = psql(`-d ${DB} -tAq -v VERBOSITY=verbose -f ${f}`);
      const err = (r.stderr || '');
      // A module this suite does not install is not a broken module.
      // Reported below rather than failed, so the gap is visible.
      // The function under test, not the count(*) wrapped around it --
      // which this matched first and reported as "not installed",
      // hiding whichever function was really missing behind it.
      const fn = (call.replace(/^select\s+count\(\*\)\s+from\s+/i, 'select ')
                      .match(/\b([a-z_]+)\s*\(/) || [])[1];
      if (fn && q(`select count(*) from pg_proc p join pg_namespace n
                     on n.oid = p.pronamespace
                    where n.nspname='public' and p.proname='${fn}'`) === '0') {
        if (!uncovered.includes(fn)) uncovered.push(fn);
        continue;
      }
      const code = (err.match(/SQLSTATE:\s*([0-9A-Z]{5})/)
                 || err.match(/ERROR:\s*([0-9A-Z]{5}):/) || [])[1];
      if (process.env.SSB_SHOW_ERR && err.trim())
        console.log('      [' + (code||'?') + '] ' + err.trim().split('\n')[0]);
      if (code && FATAL[code])
        broken.push(call.replace(/\s+/g, ' ').slice(0, 60) + '  ->  ' + FATAL[code]
          + ': ' + (err.match(/ERROR:\s*(.+)/) || [,'?'])[1].trim());
    }
    if (uncovered.length)
      console.log('      (not installed by this suite, so not called: '
        + uncovered.join(', ') + ')');
    if (broken.length)
      throw new Error(broken.length + ' grading function(s) raise when called:\n   '
        + broken.join('\n   '));
  });

  // The control that stops it coming back. A file that seeds the old
  // wording would put it straight back into a database the correction
  // file had just cleaned.
  step('no migration seeds parent-in-the-water wording', () => {
    // Named, with the reason: this one is October's split, superseded by
    // supabase_swim_starters_split.sql and never run again. Its header
    // says so. Kept for the history, not for running.
    const SUPERSEDED = ['supabase_swim_passport_split.sql'];
    // Files that name the wording in order to ACT ON IT rather than to
    // put it anywhere: one replaces it with "assisted", the other counts
    // how much is left and passes on zero. Both have to quote it to do
    // their job.
    //
    // Named one at a time, with the reason, and that is deliberately the
    // whole mechanism. Telling a seed from a search automatically does
    // not work: the removal file matches it in a WHERE and hands it to
    // replace() as the needle, and both of those read exactly like
    // writing it. What this guard is for is the NEXT file somebody
    // writes, and that one will not be on this list.
    const QUOTES_IT = {
      'supabase_syllabus_no_parent_wording.sql': 'it replaces it with "assisted"',
      'supabase_migration_check.sql': 'it counts what is left, and zero is the pass'
    };
    const offenders = [];
    for (const f of fs.readdirSync(ROOT).filter(n => /^supabase_.*\.sql$/.test(n))) {
      if (SUPERSEDED.includes(f)) continue;
      if (QUOTES_IT[f]) continue;
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
        .split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
      if (/parent & child together|with a parent|parent in the water/i.test(text))
        offenders.push(f);
    }
    if (offenders.length)
      throw new Error(offenders.join(', ') + ' still seed(s) wording about a parent '
        + 'in the water. The passport does not describe the lessons that way any '
        + 'more; "assisted" is its word.');
  });

  step('a colour that is not a colour is refused', () => {
    const r = psql(`-d ${DB} -tAc "update grading_programs set colour='bright blue'"`);
    if (r.status === 0)
      throw new Error('a typo was stored, and an unparseable colour is a chip that '
        + 'silently vanishes — which reads as a broken screen');
  });

  step('the Edge Functions can call the gates they depend on', () => {
    // The exact fault that produced "we could not check that just now":
    // REVOKE ... FROM PUBLIC also took these from service_role.
    for (const fn of ['parent_signin_check(text)', 'parent_login_check(text)',
                      'parent_signin_sent(uuid,boolean,text,text)',
                      'parent_login_record(text,boolean)']) {
      const ok = q(`select has_function_privilege('service_role', 'public.${fn}', 'execute')`);
      if (ok !== 't') throw new Error(fn + ' cannot be called by service_role');
    }
  });

  step('and the anon key cannot', () => {
    const ok = q(`select has_function_privilege('anon', 'public.parent_signin_check(text)', 'execute')`);
    if (ok === 't')
      throw new Error('anon can call the gate, and the anon key is printed in every page we serve');
  });

  console.log(fail ? fail + ' FAILED' : 'all green');
  process.exit(fail ? 1 : 0);
})();
