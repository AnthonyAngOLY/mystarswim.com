// ─────────────────────────────────────────────────────────────────────────
// A stand-in Supabase for the admin bundle.
//
//   node tests/adminmock.js          then open http://127.0.0.1:8904/app.html
//
// It serves the repo's own files unmodified, points config.js here, and
// answers the one table the Terms screen reads. It is not a Supabase; it
// is enough of one to let a browser load app.compiled.js and drive a
// screen out of it.
//
// WHY THE ADMIN BUNDLE NEEDS ONE AT ALL
// app.compiled.js is 1.3MB of committed build output. Nothing checked
// that it still worked beyond "Babel parsed it" — and Babel parses a file
// that calls a function somebody deleted perfectly happily. That is not a
// hypothetical: tidying a dead screen out of this file took three live
// things with it, and the build reported success.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8904);

// What terms_defaults holds. Deliberately not the bundled wording, so a
// test can tell which of the two a screen is showing.
const DB_TERMS = [
  'STAR SWIM SDN. BHD.',
  '1. Introduction',
  'This copy lives in the database and is the one parents sign.',
  '7. Fees & Payment',
  '7.1 Fees are due as set out in your enrolment confirmation.'
].join('\n\n');

// Flipped by /__fail to make the terms_defaults read break, which is the
// only way to see the fallback banner.
const STATE = { failTerms: false };

// Which scheduler modules are switched off. Empty is the shipped state.
const MODULES = { hidden: [] };

// Leave, OFF by default. The roster, the attendance report and the
// alerts screen all read these same rows, and the suite walks every one
// of those screens with a real signed-in app -- so leaving them switched
// on would change what six unrelated screens draw. /__leave?on=1 turns
// them on for the one test that needs a chaseable leave to exist.
const LEAVE = {
  on: false,
  types: [
    { id: 't-med', code: 'medical', label: 'Medical leave', is_paid: true,
      requires_document: true, sort_order: 2, is_active: true },
    { id: 't-ann', code: 'annual', label: 'Annual leave', is_paid: true,
      requires_document: false, sort_order: 1, is_active: true }
  ],
  rows: []
};
const LEAVE_ROWS = () => ([
  // Approved medical leave with nothing filed: the office was handed the
  // certificate on paper and it has to get in somehow.
  { id: 'lr1', crew_id: 'crew-ein', leave_type_id: 't-med',
    start_date: '2026-12-22', end_date: '2026-12-23', days: 2.0,
    status: 'approved', reason: 'MC', document_path: null,
    applied_at: '2026-12-21T02:00:00Z', decision_note: null },
  // Needs no document. Must never grow an Attach button.
  { id: 'lr2', crew_id: 'crew-ein', leave_type_id: 't-ann',
    start_date: '2026-11-02', end_date: '2026-11-02', days: 1.0,
    status: 'approved', reason: 'Holiday', document_path: null,
    applied_at: '2026-10-30T02:00:00Z', decision_note: null }
]);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.json': 'application/json'
};

function send(res, code, body, type) {
  res.writeHead(code, {
    'Content-Type': type || 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, JSON.stringify(obj));

// table path -> the last PATCH body seen for it.
const PATCHES = {};
// What was sent to a storage bucket. The path matters as much as the
// bytes: a leave document filed anywhere but under the crew member's
// own id is invisible to the one person entitled to read it, because
// leave_docs_own_read keys on the first folder of the name.
const UPLOADS = [];
// and the last POST. A list the office manages is only managed if the
// row actually reaches the table; a dialog that closes cleanly looks
// identical whether it wrote the right columns, the wrong ones, or none.
const INSERTS = {};

// Every delete_grading_program call, in order, with what was sent. The
// point of a two-stage delete is the word, and the only way to know the
// screen passed the word somebody typed -- rather than supplying it
// itself on the way out -- is to look at what came over the wire.
const DELETES = [];
// Every claim_certificate call, so a test can check WHICH piece of paper
// was marked. The two outstanding rows share a milestone id and differ
// only in p_kind -- echoing success without recording the kind would let
// a panel pass while marking the wrong certificate.
const CLAIMS = [];
const DRAFTS = [];
const ISSUES = [];
const EDITS = [];
const VOIDS = [];
const REGISTER_Q = [];

// Which task ids are ticked, and every mark_grading_task call made.
// Seeded with one tick on stage B, NOT on the first task of stage A --
// the test that proves a tick reaches the server clicks that one and
// asserts it starts clear, so a fixture that pre-ticked it would make
// that test pass by doing nothing.
const TICKS = new Set(['t3']);
const MARKED_AT = { t1: '2026-10-02T02:00:00Z', t2: '2026-10-09T02:00:00Z',
                    t3: '2026-10-16T02:00:00Z' };
const MARKS = [];

// Who is using each syllabus, as grading_program_usage() answers it.
// pr1 has been taught; pr2 has not. The mock refuses exactly what the
// real function refuses and no more: a mock that lets a delete through
// where the database would not cannot catch the screen getting it
// wrong.
const USAGE = {
  pr1: { ok: true, program: { id: 'pr1', name: 'Swim Passport', is_active: true },
         lesson_types: [{ id: 'lt1', name: 'Learn to Swim' }],
         stages: 2, tasks: 2, swimmers: 3, awards: 1, deletable: false,
         reason: '3 swimmer(s) have progress recorded on this syllabus. '
               + 'Turn it off instead -- their records stay readable.' },
  pr2: { ok: true, program: { id: 'pr2', name: 'Water Discovery', is_active: true },
         lesson_types: [], stages: 1, tasks: 1, swimmers: 0, awards: 0,
         deletable: true, reason: null }
};

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;

  if (req.method === 'OPTIONS') return send(res, 204, '');

  if (p === '/__fail') { STATE.failTerms = url.searchParams.get('on') === '1'; return json(res, 200, STATE); }
  if (p === '/__terms') return json(res, 200, { body: DB_TERMS });

  // The last PATCH sent to each table, readable over HTTP. Without it a
  // save can only be checked by what the screen does afterwards, and a
  // screen that closes its panel looks identical whether it sent the
  // right columns, the wrong ones, or none.
  // Wipe every recorder. The suite now walks the whole nav with a real
  // signed-in app, which legitimately writes -- and those writes landed
  // in these same arrays, so six later steps that count calls saw the
  // walk's traffic and read it as the screen under test calling twice.
  // A test that fails because an EARLIER test used the app is worse than
  // no test: it sends you looking at innocent code.
  if (p === '/__reset') {
    for (const k of Object.keys(PATCHES)) delete PATCHES[k];
    UPLOADS.length = 0;
    for (const k of Object.keys(INSERTS)) delete INSERTS[k];
    DELETES.length = CLAIMS.length = MARKS.length = 0;
    DRAFTS.length = ISSUES.length = EDITS.length = VOIDS.length = REGISTER_Q.length = 0;
    return json(res, 200, { reset: true });
  }
  // Switch the leave rows on for a test. ?on=1 ; ?on=0 clears them again.
  if (p === '/__leave') {
    LEAVE.on = url.searchParams.get('on') === '1';
    LEAVE.rows = LEAVE.on ? LEAVE_ROWS() : [];
    return json(res, 200, { on: LEAVE.on, rows: LEAVE.rows });
  }
  if (p === '/rest/v1/leave_types' && LEAVE.on) return json(res, 200, LEAVE.types);
  if (p === '/rest/v1/leave_requests' && LEAVE.on && req.method === 'GET')
    return json(res, 200, LEAVE.rows);

  // Switch modules off for a test. ?hidden=programme,enroll ; ?hidden= clears.
  if (p === '/__modules') {
    const h = url.searchParams.get('hidden');
    if (h !== null) MODULES.hidden = h ? h.split(',').filter(Boolean) : [];
    return json(res, 200, MODULES);
  }
  if (p === '/rest/v1/module_settings') {
    if (req.method === 'PATCH') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      return req.on('end', () => {
        let b = null; try { b = JSON.parse(raw || '{}'); } catch (_e) { b = {}; }
        // The database refuses these two with a check constraint, so the
        // mock refuses them the same way. Otherwise a test could prove
        // the screen hides Settings while the real thing rejects the
        // write -- green here, locked out there.
        const bad = (b.hidden || []).filter(k => k === 'schedule' || k === 'settings');
        if (bad.length) return json(res, 400, { code: '23514',
          message: 'new row for relation "module_settings" violates check constraint '
                 + '"module_settings_keeps_the_way_back"' });
        MODULES.hidden = b.hidden || [];
        return json(res, 200, [{ id: true, hidden: MODULES.hidden }]);
      });
    }
    return json(res, 200, [{ id: true, hidden: MODULES.hidden }]);
  }
  if (p === '/__patches') return json(res, 200, PATCHES);
  if (p === '/__uploads') return json(res, 200, UPLOADS);
  if (p === '/__inserts') return json(res, 200, INSERTS);
  if (p === '/__usedreset') return json(res, 200, {});
  if (p === '/__deletes') return json(res, 200, DELETES);
  if (p === '/__marks') return json(res, 200, MARKS);
  if (p === '/__claims/reset') { CLAIMS.length = 0; return json(res, 200, []); }
  if (p === '/__claims') return json(res, 200, CLAIMS);
  if (p === '/__certs/reset') { DRAFTS.length = ISSUES.length = EDITS.length = VOIDS.length = REGISTER_Q.length = 0; return json(res, 200, []); }
  if (p === '/__certs') return json(res, 200, { drafts: DRAFTS, issues: ISSUES, edits: EDITS, voids: VOIDS, queries: REGISTER_Q });
  // A category that is in use. Two rows back from shifts, so the
  // manage dialog's "would lose their meaning" count is a real number
  // from a real query rather than something the screen assumed.
  if (p === '/rest/v1/shifts' && url.searchParams.get('category_id')) {
    return json(res, 200, [{ id: 'sh1' }, { id: 'sh2' }]);
  }
  // Only the two tables the manage dialog writes to. A catch-all on
  // every POST under /rest/v1/ was tried and it swallowed six other
  // handlers further down, which failed as six unrelated features
  // rather than as one over-wide route.
  if (req.method === 'POST'
      && ['/rest/v1/shift_categories', '/rest/v1/locations'].includes(p)) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let b = null; try { b = JSON.parse(raw || '{}'); } catch (_e) { b = raw; }
      // insertRows sends an ARRAY even for one row.
      INSERTS[p] = { query: url.search, body: Array.isArray(b) ? b[0] : b };
      return json(res, 200, [{ id: 'new1' }]);
    });
  }
  // Storage. Takes the bytes and remembers where they were put.
  if (req.method === 'POST' && p.startsWith('/storage/v1/object/')) {
    let n = 0;
    req.on('data', (c) => { n += c.length; });
    return req.on('end', () => {
      const rest = p.replace('/storage/v1/object/', '');
      const slash = rest.indexOf('/');
      const raw = rest.slice(slash + 1);
      // Both spellings. The name is URL-encoded on the way up and stored
      // decoded on the leave row, so a test comparing the two needs the
      // decoded form -- and keeping the raw one beside it is what would
      // show a name encoded twice.
      let name = raw; try { name = decodeURIComponent(raw); } catch (_e) { name = raw; }
      UPLOADS.push({ bucket: rest.slice(0, slash), path: name, raw,
                     bytes: n, type: req.headers['content-type'] || '' });
      return json(res, 200, { Id: 'up1', Key: rest });
    });
  }

  if (req.method === 'PATCH') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let body = raw;
      try { body = JSON.parse(raw || '{}'); } catch (_e) { body = raw; }
      PATCHES[p] = { query: url.search, body };
      // A write to the leave rows actually lands, so the screen that
      // reloads straight afterwards sees what it wrote. Without this the
      // chase list is still full after a successful filing, and a test
      // cannot tell a working upload from one that uploaded and then
      // recorded nothing.
      if (LEAVE.on && p === '/rest/v1/leave_requests' && body && typeof body === 'object') {
        const want = String(url.searchParams.get('id') || '').replace(/^eq\./, '');
        LEAVE.rows = LEAVE.rows.map(r => r.id === want ? { ...r, ...body } : r);
      }
      return json(res, 200, []);
    });
  }

  // ── Signing in for real ────────────────────────────────────────────
  // Until this existed, every test in admin.test.js stopped at the
  // sign-in screen or mounted one view on its own, so App's own render
  // path was never executed once. A useMemo placed above the const it
  // depends on took the entire Scheduler down on load -- "Cannot access
  // 'parentGroups' before initialization" -- and 150 steps passed on
  // that bundle, because not one of them ever got past this form.
  //
  // LoginView posts here and falls back to reading app_users only when
  // the call does not come back ok, so answering it is the whole job.
  // The shape is the live function's: { user, token, supabase }.
  if (p === '/functions/v1/login') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch (_e) { b = {}; }
      // TWO credentials, because App lands on a different side depending
      // on the role: 'admin' opens Directory, everything else opens the
      // Scheduler. The Scheduler side is where parentGroups and the
      // Accounts screen live -- so testing only one of them would have
      // left the half that crashed untested all over again.
      const WHO = {
        suite:     { id: 'u-suite', username: 'suite',
                     displayName: 'Suite Admin', role: 'admin' },
        // 'scheduler', NOT 'center_owner'. defaultSideFor() puts
        // center_owner and administrator on the System side, so that
        // role signed in and landed back in Directory -- the same shell
        // the admin credential already covers, leaving the Scheduler
        // untested while appearing to test it.
        scheduler: { id: 'u-sched', username: 'scheduler',
                     displayName: 'Suite Scheduler', role: 'scheduler' },
        // A third seat, because the first two cannot reach Settings:
        // canUseSettings() is sysadmin and centre owner only, and
        // defaultSideFor() keeps sysadmin on the schedule side -- which
        // is the one combination that can open Settings > Modules.
        owner:     { id: 'u-owner', username: 'owner',
                     displayName: 'Suite Owner', role: 'sysadmin' },
        // A seat that may use the scheduler but may NOT issue a
        // certificate. canIssueCertificates() allows sysadmin, centre
        // owner, administrator and scheduler -- customer_service is the
        // one left out, and without it the privilege gate on the
        // Certificates module could be deleted with every test green.
        counter:   { id: 'u-counter', username: 'counter',
                     displayName: 'Suite Counter', role: 'customer_service' }
      };
      const who = WHO[b.username];
      if (!who || b.password !== 'suite-password')
        return json(res, 401, { error: 'Invalid username or password.' });
      return json(res, 200, {
        user: who,
        token: 'suite-token',
        // No supabase session: setSbSession(null) leaves the bundle on the
        // anon key, which is what every other route in this mock expects.
        supabase: null
      });
    });
  }

  if (p === '/config.js') {
    return send(res, 200,
      `window.APP_CONFIG = { supabaseUrl: "http://127.0.0.1:${PORT}", supabaseAnonKey: "test-anon-key" };`,
      TYPES['.js']);
  }

  if (p === '/rest/v1/terms_defaults') {
    if (STATE.failTerms) return json(res, 500, { message: 'terms_defaults does not exist' });
    return json(res, 200, [{ body: DB_TERMS }]);
  }

  // Two days of sign-in spend, so the arithmetic on that screen has
  // something to be wrong about. 12 sent and 1 failed is 13 chargeable
  // at the rate the screen is set to; the refusals cost nothing and must
  // not be counted.
  // The syllabus, three levels deep, so the grading screen has a ladder
  // to draw. Swim Passport level 2 deliberately has no tasks: a level
  // that awards itself to everyone is the fault worth seeing on screen.
  if (p === '/rest/v1/grading_programs') {
    return json(res, 200, [
      { id: 'pr1', name: 'Swim Passport', subtitle: 'Learn to Swim', sort_order: 1,
        is_active: true, syllabus_body: 'Malaysia Aquatics',
        syllabus_name: 'BADGES \u2014 Swimming Proficiency Test',
        syllabus_version: '1.0' },
      { id: 'pr2', name: 'Water Discovery', subtitle: 'Toddlers', sort_order: 2, is_active: true }
    ]);
  }
  if (p === '/rest/v1/grading_milestones') {
    return json(res, 200, [
      { id: 'ms1', program_id: 'pr1', level_no: 1, name: 'Guppy', certificate: false, is_active: true },
      { id: 'ms2', program_id: 'pr1', level_no: 2, name: 'Tortoise', certificate: true, is_active: true },
      { id: 'ms3', program_id: 'pr2', level_no: 1, name: 'Droplet', certificate: false, is_active: true }
    ]);
  }
  // Stages swimmers hold. The Swimmers table reads these in bulk rather
  // than asking per row, so they come from a table and not an RPC.
  if (p === '/rest/v1/student_milestones') {
    return json(res, 200, [
      { student_id: 's1', milestone_id: 'ms1', achieved_at: '2026-03-04T02:00:00Z',
        revoked_at: null },
      { student_id: 's1', milestone_id: 'ms2', achieved_at: '2026-05-01T02:00:00Z',
        revoked_at: '2026-05-02T02:00:00Z' }
    ]);
  }
  if (p === '/rest/v1/rpc/notes_for_student') {
    return json(res, 200, [
      { id: 'n1', body: 'Kobe held a float-and-glide for a full width today.',
        author: 'Coach Sally', created_at: '2026-11-04T02:00:00Z', voided_at: null }
    ]);
  }
  if (p === '/rest/v1/grading_tasks') {
    return json(res, 200, [
      { id: 't1', milestone_id: 'ms1', name: 'Submerges whole head', sort_order: 1, is_active: true,
        video_url: 'https://videos.example.org/submerge' },
      { id: 't2', milestone_id: 'ms1', name: 'Blows bubbles', sort_order: 2, is_active: true },
      { id: 't3', milestone_id: 'ms3', name: 'Enters without distress', sort_order: 1, is_active: true }
    ]);
  }

  // Three rows on two swimmers: a stage certificate waiting since March,
  // the same stage's NAMED award waiting beside it -- the case the old
  // certificates_pending() could not return at all -- and one already
  // issued. The two waiting rows share a milestone_id and differ only in
  // `kind`, which is what the panel has to key and mark on.
  if (p === '/rest/v1/rpc/certificates_to_issue') {
    return json(res, 200, [
      { student_id: 's1', student_name: 'Mira Kwan', account_name: 'Kwan Suk Lee',
        program_name: 'Swim Passport', milestone_id: 'ms2', level_no: 2, milestone: 'Tortoise',
        achieved_at: '2026-03-04T02:00:00Z', claimed_at: null, claimed_by: null,
        kind: 'certificate', title: 'Tortoise', icon_path: null },
      { student_id: 's1', student_name: 'Mira Kwan', account_name: 'Kwan Suk Lee',
        program_name: 'Swim Passport', milestone_id: 'ms2', level_no: 2, milestone: 'Tortoise',
        achieved_at: '2026-03-04T02:00:00Z', claimed_at: null, claimed_by: null,
        kind: 'award', title: 'Self Rescue', icon_path: null },
      { student_id: 's2', student_name: 'Kobe Kwan', account_name: 'Kwan Suk Lee',
        program_name: 'Swim Passport', milestone_id: 'ms2', level_no: 2, milestone: 'Tortoise',
        achieved_at: '2026-10-01T02:00:00Z', claimed_at: '2026-10-02T02:00:00Z',
        claimed_by: 'Coach Sally', kind: 'certificate', title: 'Tortoise', icon_path: null }
    ]);
  }
  // The old name, still answering, still only the stage certificates. A
  // browser tab left open since yesterday calls this one.
  if (p === '/rest/v1/rpc/certificates_pending') {
    return json(res, 200, [
      { student_id: 's1', student_name: 'Mira Kwan', account_name: 'Kwan Suk Lee',
        program_name: 'Swim Passport', milestone_id: 'ms2', level_no: 2, milestone: 'Tortoise',
        achieved_at: '2026-03-04T02:00:00Z', claimed_at: null, claimed_by: null },
      { student_id: 's2', student_name: 'Kobe Kwan', account_name: 'Kwan Suk Lee',
        program_name: 'Swim Passport', milestone_id: 'ms2', level_no: 2, milestone: 'Tortoise',
        achieved_at: '2026-10-01T02:00:00Z', claimed_at: '2026-10-02T02:00:00Z',
        claimed_by: 'Coach Sally' }
    ]);
  }
  // The printer's three calls. The layout is the real shape the
  // migration seeds, measured off the artwork: `y` is the ruled line and
  // `cx` is where the text is centred on it.
  const CERT_LAYOUT = {
    img: '/certs/lts-1-starfish.png',
    name:     { cx: 0.5006, y: 0.5222 },
    examiner: { cx: 0.4242, y: 0.6728 },
    date:     { cx: 0.6155, y: 0.6728 },
    serial:   { cx: 0.6155, y: 0.6728 }
  };
  if (p === '/rest/v1/rpc/certificate_draft') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch (_e) { b = {}; }
      DRAFTS.push(b);
      return json(res, 200, {
        ok: true, student_id: b.p_student, milestone_id: b.p_milestone,
        kind: b.p_kind || 'certificate',
        printed_name: 'Mira Kwan', account_no: 'KWA-3182',
        title: b.p_kind === 'award' ? 'Self Rescue' : 'Tortoise',
        program_name: 'Swim Passport', program_code: 'SSP', level_label: '2',
        layout: CERT_LAYOUT,
        issued_on: '2026-03-04', examiner_name: 'Coach Sally',
        earned: true, issued: null });
    });
  }
  if (p === '/rest/v1/rpc/issue_certificate') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch (_e) { b = {}; }
      ISSUES.push(b);
      return json(res, 200, { ok: true, certificate: {
        id: 'ci1', serial: '2603-SSP0001',
        student_id: b.p_student, milestone_id: b.p_milestone,
        kind: b.p_kind || 'certificate',
        printed_name: b.p_printed_name, examiner_name: b.p_examiner,
        issued_on: b.p_issued_on || '2026-03-04',
        title: 'Tortoise', program_name: 'Swim Passport' } });
    });
  }
  if (p === '/rest/v1/rpc/certificate_printed') return json(res, 200, { ok: true, reprints: 1 });
  if (p === '/rest/v1/rpc/certificate_for_print') {
    return json(res, 200, { ok: true, student_name: 'Mira Kwan', account_no: 'KWA-3182',
      layout: CERT_LAYOUT,
      certificate: { id: 'ci1', serial: '2603-SSP0001', kind: 'certificate',
        printed_name: 'Mira K', examiner_name: 'Coach Yong', issued_on: '2026-03-04',
        title: 'Tortoise', program_name: 'Swim Passport', level_label: '2' } });
  }
  if (p === '/rest/v1/rpc/certificates_register') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch (_e) { b = {}; }
      REGISTER_Q.push(b);
      const all = [
        { id: 'ci1', serial: '2603-SSP0001', student_id: 's1',
          student_name: 'Mira Kwan', printed_name: 'Mira K',
          account_name: 'Kwan Suk Lee', account_no: 'KWA-3182',
          title: 'Tortoise', kind: 'certificate', program_name: 'Swim Passport',
          level_label: '2', examiner_name: 'Coach Yong', issued_on: '2026-03-04',
          issued_at: '2026-03-05T02:00:00Z', issued_by: 'Lee Mei Ling',
          edited_at: '2026-03-06T02:00:00Z', edited_by: 'Lee Mei Ling',
          reprints: 2, last_printed_at: null, void_at: null },
        { id: 'ci2', serial: '2603-SSP0002', student_id: 's2',
          student_name: 'Kobe Kwan', printed_name: 'Kobe Kwan',
          account_name: 'Kwan Suk Lee', account_no: 'KWA-3182',
          title: 'Self Rescue', kind: 'award', program_name: 'Swim Passport',
          level_label: '3', examiner_name: 'Coach Sally', issued_on: '2026-02-01',
          issued_at: '2026-02-02T02:00:00Z', issued_by: 'Lee Mei Ling',
          reprints: 0, void_at: '2026-04-01T02:00:00Z', void_by: 'Lee Mei Ling',
          void_reason: 'printed in error' }
      ];
      const live = all.filter(r => b.p_include_void || !r.void_at);
      const q = (b.p_q || '').toLowerCase();
      return json(res, 200, !q ? live : live.filter(r =>
        JSON.stringify(r).toLowerCase().includes(q)
        || r.serial.replace(/-/g, '').toLowerCase().includes(q.replace(/[^a-z0-9]/g, ''))));
    });
  }
  if (p === '/rest/v1/rpc/void_certificate') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch (_e) { b = {}; }
      VOIDS.push(b);
      return json(res, 200, { ok: true, certificate: { id: b.p_id } });
    });
  }
  if (p === '/rest/v1/rpc/edit_certificate') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch (_e) { b = {}; }
      EDITS.push(b);
      return json(res, 200, { ok: true, certificate: {
        id: b.p_id, serial: '2603-SSP0001', kind: 'certificate',
        printed_name: b.p_printed_name, examiner_name: b.p_examiner,
        issued_on: b.p_issued_on || '2026-03-04', title: 'Tortoise' } });
    });
  }
  if (p === '/rest/v1/rpc/claim_certificate') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      try { CLAIMS.push(JSON.parse(raw || '{}')); } catch (_e) { CLAIMS.push({ raw: raw }); }
      return json(res, 200, { ok: true, claimed: true });
    });
  }

  // One swimmer's ladder, and the ticks the office makes on it. The mock
  // keeps the state so a tick has to actually reach the server to show
  // up -- a mock that echoed success without recording would let a panel
  // pass while saving nothing, which is the bug this is here to catch.
  if (p === '/rest/v1/rpc/coach_student_grading' || p === '/rest/v1/rpc/mark_grading_task') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch (_e) { b = {}; }
      if (b.p_student === 'ungraded') return json(res, 200, { ok: true, graded: false });
      if (p.endsWith('mark_grading_task')) {
        if (b.p_on) TICKS.add(b.p_task); else TICKS.delete(b.p_task);
        MARKS.push(b);
        return json(res, 200, { ok: true, task_id: b.p_task });
      }
      // `video` is the key grading_ladder() adds at the END of a task,
      // and it is null on a task with no clip rather than absent: a
      // client that tested for the key would otherwise decide the whole
      // feature was missing.
      const VIDEOS = { t1: 'https://videos.example.org/submerge' };
      const task = (id, name) => ({ id, name, done: TICKS.has(id),
                                    marked_at: TICKS.has(id) ? MARKED_AT[id] || null : null,
                                    marked_by: TICKS.has(id) ? 'the office' : null,
                                    video: VIDEOS[id] || null });
      const ms = (id, label, name, formal, colour, tasks) => {
        const ts = tasks.map(([i, n]) => task(i, n));
        const done = ts.filter(t => t.done).length;
        const on = done === ts.length;
        return { id, label, level_no: label === 'A' ? 1 : 2, name, formal_name: formal,
                 colour, band: 'Swim Starters', certificate: true,
                 activated: on, achieved_at: on ? '2026-10-16T02:00:00Z' : null,
                 certificate_claimed_at: null,
                 total: ts.length, done, tasks: ts };
      };
      const mss = [
        ms('m1', 'A', 'Water Discovery', null, '#2CBDBE',
           [['t1', 'Blow bubbles on surface, assisted'],
            ['t2', 'Front tow chin in water, assisted']]),
        ms('m2', 'B', 'Water Explorer', null, '#2CACE2',
           [['t3', 'Wall grab, unassisted']])
      ];
      return json(res, 200, {
        ok: true, graded: true,
        program: { id: 'pr1', name: 'Star Swim Passport', colour: '#0A435E' },
        level: null, levels_total: 2,
        band: { name: 'Swim Starters', done: mss.filter(m => m.activated).length, total: 2 },
        previous: [], also_earned: [], milestones: mss });
    });
  }

  if (p === '/rest/v1/rpc/grading_program_usage' || p === '/rest/v1/rpc/delete_grading_program') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    return req.on('end', () => {
      let b = {};
      try { b = JSON.parse(raw || '{}'); } catch (_e) { b = {}; }
      if (p.endsWith('grading_program_usage')) {
        return json(res, 200, USAGE[b.p_program] || { ok: false, error: 'No such syllabus.' });
      }
      DELETES.push(b);
      if (String(b.p_confirm || '').trim().toLowerCase() !== 'delete')
        return json(res, 200, { ok: false, error: 'Type the word delete to confirm.' });
      const u = USAGE[b.p_program];
      if (!u) return json(res, 200, { ok: false, error: 'No such syllabus.' });
      if (!u.deletable) return json(res, 200, { ok: false, error: u.reason });
      return json(res, 200, { ok: true, name: u.program.name, stages: u.stages,
                              tasks: u.tasks, lesson_types_cleared: 0 });
    });
  }

  if (p === '/rest/v1/rpc/parent_otp_spend') {
    return json(res, 200, [
      { day: '2026-11-24', sent: 9, failed: 1, cooldown: 4, capped: 2,
        unknown: 31, archived: 1, numbers: 7 },
      { day: '2026-11-23', sent: 3, failed: 0, cooldown: 0, capped: 0,
        unknown: 0, archived: 0, numbers: 3 }
    ]);
  }
  if (p === '/rest/v1/rpc/parent_password_uptake') {
    return json(res, 200, { ok: true, accounts_live: 269, signed_in_ever: 40,
      passwords_set: 30, codes_30d: 12, passwords_30d: 36 });
  }

  // Anything else the bundle asks for is an empty table rather than a 404,
  // so a stray read does not look like the failure under test.
  if (p.startsWith('/rest/v1/')) return json(res, 200, []);

  const rel = p === '/' ? '/app.html' : p;
  const file = path.join(ROOT, rel.replace(/^\/+/, ''));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return send(res, 404, 'not found', 'text/plain');
  }
  return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'text/plain');
}).listen(PORT, '127.0.0.1', () => {
  console.log('admin mock on ' + PORT);
});
