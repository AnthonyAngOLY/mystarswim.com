// ─────────────────────────────────────────────────────────────────────────
// A stand-in Supabase for the attendance PWA.
//
//   node tests/attendancemock.js    then open http://127.0.0.1:8907/attendance/
//
// Serves the repo's own attendance/ unmodified, points config.js here, and
// answers the reads the app makes. A fixed session is planted so it opens
// signed in.
//
// The fixture is built relative to the real date, in Kuala Lumpur, because
// the screen under test is about "tomorrow and after" and a frozen date
// would stop being tomorrow the next morning.
//
// It honours p_from / p_to on get_my_roster_buddies and p_week_start on
// roster_week_state, and records the arguments it was called with. A mock
// that ignores an argument cannot catch the app sending the wrong one —
// asking for the whole week instead of tomorrow onward would look
// identical here otherwise, which is the exact fault this suite exists
// for.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8907);
const TZ = 'Asia/Kuala_Lumpur';

const todayKL = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const addDays = (iso, n) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const mondayOf = (iso) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

const TODAY     = todayKL();
const THIS_MON  = mondayOf(TODAY);
const NEXT_MON  = addDays(THIS_MON, 7);
const AFTER_MON = addDays(THIS_MON, 14);

const ME = 'crew-me';

// Two pools on the same next-Monday, deliberately: the people at one are
// not the people at the other, and a buddy list keyed by date rather than
// by shift would spill one into the other.
const MAIN = { name: 'Main Pool' };
const KIDS = { name: 'Kids Pool' };

// A wall-clock time in the pool's timezone, offset by some minutes from
// now, as 'HH:MM:SS'. Clamped inside the day so that a run just after
// midnight cannot hand back a time on yesterday.
function hhmmssKL(offsetMin) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const get = (t) => Number(parts.filter(x => x.type === t)[0].value);
  let mins = get('hour') * 60 + get('minute') + offsetMin;
  mins = Math.max(1, Math.min(24 * 60 - 2, mins));
  return String(Math.floor(mins / 60)).padStart(2, '0') + ':'
       + String(mins % 60).padStart(2, '0') + ':00';
}

const SHIFTS = [
  { id: 'sh-yest', shift_date: addDays(TODAY, -1), start_time: '09:00:00', end_time: '11:00:00',
    status: 'attended', is_void: false, locations: MAIN, shift_categories: { name: 'Group' } },
  // TODAY'S SESSION IS IN THE WATER RIGHT NOW, whatever time the suite is
  // run at. It used to sit at 09:00-11:00, which meant the check-in button
  // existed before eleven and not after -- a test written against it would
  // pass all morning and fail at lunch. That shape of failure has already
  // cost an afternoon in this repo, so the hour is computed, not typed.
  { id: 'sh-today', shift_date: TODAY, start_time: hhmmssKL(-60), end_time: hhmmssKL(+60),
    status: 'scheduled', is_void: false, locations: MAIN, shift_categories: { name: 'Group' } },
  { id: 'sh-mon-am', shift_date: NEXT_MON, start_time: '09:00:00', end_time: '11:00:00',
    status: 'scheduled', is_void: false, locations: MAIN, shift_categories: { name: 'Group' } },
  { id: 'sh-mon-pm', shift_date: NEXT_MON, start_time: '14:00:00', end_time: '16:00:00',
    status: 'scheduled', is_void: false, locations: KIDS, shift_categories: { name: 'Private' } },
  { id: 'sh-wed', shift_date: addDays(NEXT_MON, 2), start_time: '07:00:00', end_time: '09:00:00',
    status: 'scheduled', is_void: false, locations: MAIN, shift_categories: { name: 'Squad' } },
  // Two sessions in the past whose alerts have already been settled, one
  // each way. Both land in History, which is where a coach looks back.
  { id: 'sh-acc', shift_date: addDays(TODAY, -2), start_time: '09:00:00', end_time: '11:00:00',
    status: 'incomplete', is_void: false, locations: MAIN, shift_categories: { name: 'Group' } },
  { id: 'sh-ded', shift_date: addDays(TODAY, -3), start_time: '09:00:00', end_time: '11:00:00',
    status: 'absent', is_void: false, locations: MAIN, shift_categories: { name: 'Group' } },
  // al-2's session. It had no row here at all, so the alert existed with
  // nothing to draw it against -- fine while the only question was how many
  // alerts there were, useless now that an unsettled session has to appear
  // as a card on Today.
  { id: 'sh-2', shift_date: addDays(TODAY, -4), start_time: '14:00:00', end_time: '16:00:00',
    status: 'absent', is_void: false, locations: MAIN, shift_categories: { name: 'Private' } },
  // An absence the office turned into medical leave after the fact. It
  // settles with NO DEDUCTION, which is why the coach used to be told
  // "Reviewed - no deduction" and nothing about what happened to the day.
  { id: 'sh-mc', shift_date: addDays(TODAY, -6), start_time: '09:00:00', end_time: '11:00:00',
    status: 'on_leave', is_void: false, locations: MAIN, shift_categories: { name: 'Group' } }
];

// Who is on with me, as the database would answer: one row per
// (my shift, other person). sh-mon-pm is deliberately absent — that is the
// session where the worker is on their own, and the screen has to say so
// rather than printing nothing.
const BUDDIES = [
  { shift_id: 'sh-mon-am', shift_date: NEXT_MON, buddy_name: 'Siti Rahman',
    buddy_start: '09:00:00', buddy_end: '11:00:00' },
  { shift_id: 'sh-mon-am', shift_date: NEXT_MON, buddy_name: 'Ahmad Faiz',
    buddy_start: '10:00:00', buddy_end: '13:00:00' },
  { shift_id: 'sh-wed', shift_date: addDays(NEXT_MON, 2), buddy_name: 'Coach Yong',
    buddy_start: '07:00:00', buddy_end: '09:00:00' },
  // Today and yesterday have company too. Nothing should draw it: today's
  // belongs on the Today screen, and yesterday's is a day already worked.
  { shift_id: 'sh-today', shift_date: TODAY, buddy_name: 'Should Not Appear',
    buddy_start: '09:00:00', buddy_end: '11:00:00' },
  { shift_id: 'sh-yest', shift_date: addDays(TODAY, -1), buddy_name: 'Also Not This One',
    buddy_start: '09:00:00', buddy_end: '11:00:00' }
];

// The last arguments each RPC was called with, readable over HTTP so the
// test can assert on the request rather than only on what was drawn.
// One child's ladder, mutated by ticks so the pad re-reads real changes.
let SERIAL_N = 0;
const LADDER = {
  ok: true, graded: true,
  // With the syllabus it follows and its artwork, as
  // supabase_grading_syllabus.sql and the MAS file put them there.
  program: { id: 'pr1', name: 'Swim Passport', subtitle: 'Learn to Swim',
             colour: '#0A435E',
             syllabus: { body: 'Malaysia Aquatics',
                         name: 'BADGES \u2014 Swimming Proficiency Test',
                         version: '1.0',
                         note: 'A level lights up here when a coach has ticked every '
                             + 'criterion. A MAS award is a separate assessment.',
                         url: 'https://example.org/badges' } },
  level: null, levels_total: 3,
  band: { name: 'Swim Starters', done: 0, total: 2 },
  milestones: [
    // Labelled A, B, 1 -- the Swim Passport shape, where the sticker on
    // the child's passport and the rung number deliberately disagree.
    { id: 'ms1', level_no: 1, label: 'A', band: 'Swim Starters', name: 'Guppy', icon: '/badges/mas-1-starfish.png',
      colour: '#F0713C', certificate: false, activated: false,
      total: 2, done: 0, tasks: [
        // One with a clip and one without, so a test can prove both the
        // pointer and its absence. The bad one is deliberate: an address
        // with no scheme must be dropped, not turned into a link into
        // this app.
        { id: 't1', name: 'Submerges whole head', done: false,
          video: 'https://videos.example.org/submerge' },
        // No scheme. Linked as-is this becomes a page inside the app
        // and whoever taps it lands on a 404 -- a broken reference
        // that looks like a working one.
        { id: 't2', name: 'Blows bubbles', done: false,
          video: 'videos.example.org/bubbles' } ] },
    { id: 'ms2', level_no: 2, label: 'B', band: 'Swim Starters', name: 'Tortoise', colour: '#159C8B',
      certificate: true, activated: false,
      certificate_claimed_at: null, certificate_claimed_by: null,
      // This stage carries a second, named certificate as well.
      award: 'Self Rescue', award_icon: '/badges/ms-self-rescue.png',
      award_claimed_at: null, award_claimed_by: null,
      total: 1, done: 0, tasks: [
        { id: 't3', name: 'Glides from the wall', done: false } ] },
    { id: 'ms3', level_no: 3, label: '1', band: 'Swim Basics', name: 'Crab', formal_name: 'Water Stamina', certificate: false, activated: false,
      total: 0, done: 0, tasks: [] }
  ]
};

const CALLS = {};
// RPCs withdrawn for the length of a test, via /__drop.
const DROPPED = {};
// RPCs that EXIST and raise, via /__break. A different thing from
// dropped, and the app has to tell them apart: a database without the
// grading module should look untouched, while a function that is
// installed and broken has to say so. Swallowing both alike is how
// my_roster_grading asked for a column that does not exist and the only
// symptom was a class list with no badges on it.
const BROKEN = {};

// Who get_my_profile reports, and what attendance_is_admin() answers.
const WHOAMI = { is_admin: false, is_hr: false, db_admin: false };

// Two open alerts: one missing a check-out (needs a time entered) and one
// absence (needs a pay decision). Between them they cover both branches of
// the review -- the one that writes a punch and the one that does not.
const ALERTS = [
  { id: 'al-1', shift_id: 'sh-yest', crew_id: ME, type: 'no_checkout', status: 'open',
    raised_at: TODAY + 'T12:40:00Z', worker_reason: null, worker_reason_code: null,
    resolution_action: null, pay_treatment: null, remark: null, resolved_at: null,
    shift_snapshot: { shift_date: TODAY, start_time: '09:00:00', end_time: '12:30:00',
                      location_name: 'Main Pool', category_name: 'Teaching' } },
  // OPEN, ANSWERED, AND THE DAY TO CHANGE IT HAS RUN OUT. The one state
  // where the app must name which of the two locks it is: nobody has
  // reviewed this, so "with your admin now" would be a lie, and it is the
  // clock that shut it. Kept on al-2 rather than added as a third alert --
  // the admin list asserts how many are open, and a fixture that grows a
  // row to prove a point breaks the test next door.
  { id: 'al-2', shift_id: 'sh-2', crew_id: ME, type: 'absent', status: 'open',
    raised_at: addDays(TODAY, -4) + 'T06:10:00Z', worker_reason: 'Car would not start.',
    worker_reason_code: 'transport',
    worker_reason_at: addDays(TODAY, -3) + 'T06:20:00Z',
    resolution_action: null, pay_treatment: null, remark: null, resolved_at: null,
    shift_snapshot: { shift_date: addDays(TODAY, -4), start_time: '14:00:00',
                      end_time: '16:00:00',
                      location_name: 'Main Pool', category_name: 'Teaching' } },
  // Already settled, one each way, so the coach side has both colours to
  // draw without the test having to drive the admin flow first.
  { id: 'al-3', shift_id: 'sh-acc', crew_id: ME, type: 'no_checkout', status: 'resolved',
    raised_at: TODAY + 'T02:00:00Z', worker_reason: 'Class ran over.',
    worker_reason_code: 'other', resolution_action: 'time_entered',
    pay_treatment: 'none', remark: 'Accepted.', resolved_at: TODAY + 'T03:00:00Z',
    shift_snapshot: { shift_date: addDays(TODAY, -2), start_time: '09:00:00',
                      end_time: '11:00:00', location_name: 'Main Pool',
                      category_name: 'Teaching' } },
  { id: 'al-4', shift_id: 'sh-ded', crew_id: ME, type: 'absent', status: 'resolved',
    raised_at: TODAY + 'T02:00:00Z', worker_reason: null, worker_reason_code: null,
    resolution_action: 'reviewed', pay_treatment: 'full',
    remark: 'No word until the next day.', resolved_at: TODAY + 'T03:00:00Z',
    shift_snapshot: { shift_date: addDays(TODAY, -3), start_time: '09:00:00',
                      end_time: '11:00:00', location_name: 'Main Pool',
                      category_name: 'Teaching' } },
  { id: 'al-6', shift_id: 'sh-mc', crew_id: ME, type: 'absent', status: 'resolved',
    raised_at: addDays(TODAY, -6) + 'T02:00:00Z',
    worker_reason: null, worker_reason_code: null,
    resolution_action: 'marked_as_leave', pay_treatment: 'none',
    leave_type_id: 'lt-mc', leave_types: { label: 'Medical leave' },
    remark: 'Marked as Medical leave.', resolved_at: addDays(TODAY, -6) + 'T08:00:00Z',
    resolved_by_name: 'Sally Lim Sze Nee',
    shift_snapshot: { shift_date: addDays(TODAY, -6), start_time: '09:00:00',
                      end_time: '11:00:00', location_name: 'Main Pool',
                      category_name: 'Teaching' } }
];
// Every write the review makes, so a test can hold it to WHAT reached the
// database rather than to the sheet closing tidily. A sheet that closes
// looks identical whether it sent the right columns, the wrong ones, or
// none at all.
const WROTE = { alerts: [], punches: [], shifts: [] };
// What each alert looked like before any test touched it. ?clear=1 used
// to put EVERY alert back to open, which quietly reopened the two the
// fixture ships already settled -- so the coach-side colours had nothing
// settled to draw, and the admin list counted four open where it ships
// two. Restoring to the original is what "reset" has to mean.
const ALERTS_AT_REST = JSON.parse(JSON.stringify(ALERTS));

// What the two new routes sent, so a test can hold the sheet to the call
// it made rather than to the sheet closing tidily.
const RPC_SENT = { mark_sessions_as_leave: null, correct_shift_times: null };
const url_noembed = (u) => u.searchParams.get('on') === '1';

const RPC = {
  client_gate:     () => ({ ok: true, known: true, min_build: 1 }),
  mark_sessions_as_leave: (a) => { RPC_SENT.mark_sessions_as_leave = a;
    return { ok: true, sessions: (a.p_shift_ids || []).length, days: 0.5 }; },
  correct_shift_times: (a) => { RPC_SENT.correct_shift_times = a;
    return { ok: true, status: 'on_time', late_min: 0, early_min: 0 }; },
  // WHO IS SIGNED IN is switchable, because the Alerts screen behaves
  // differently for three people: a coach (no HR side at all), an HR user
  // who may look but whom the database will refuse, and an admin who may
  // settle. Testing only the last of those is how a Review button that
  // 403s reaches somebody's phone.
  get_my_profile:  () => ([{ crew_id: ME, full_name: 'Lee Mei Ling', staff_id: 'SS021',
                             is_admin: WHOAMI.is_admin, is_hr: WHOAMI.is_hr,
                             must_change_password: false,
                             consented_at: '2026-01-05T02:00:00Z' }]),
  // The function alerts_admin_all is written in terms of. The app asks it
  // rather than inferring from the flags above, so the mock answers it
  // independently -- and a test can make them disagree, which is the real
  // case: is_hr without is_admin.
  attendance_is_admin: () => WHOAMI.db_admin,
  get_my_shift_buddies: () => ([]),

  // The class list, with one swimmer who is graded.
  get_my_session_roster: () => ([
    { session_id: 'sess-1', session_date: TODAY, start_time: '09:00:00', end_time: '10:00:00',
      pool_name: 'Main Pool', lesson_type: 'Learn to Swim', coach_names: 'Lee Mei Ling',
      is_mine: true, is_cancelled: false, is_training: false,
      row_id: 'r1', student_id: 'stu-1', student_name: 'Mira Kwan',
      attendance_status: 'pending', credits_left: 4 },
    { session_id: 'sess-1', session_date: TODAY, start_time: '09:00:00', end_time: '10:00:00',
      pool_name: 'Main Pool', lesson_type: 'Learn to Swim', coach_names: 'Lee Mei Ling',
      is_mine: true, is_cancelled: false, is_training: false,
      row_id: 'r2', student_id: 'stu-2', student_name: 'Ungraded Child',
      attendance_status: 'pending', credits_left: 2 }
  ]),
  // Only stu-1 is on a graded lesson type. stu-2 must show no badge at
  // all rather than "Level 0", which would read as a child who has done
  // nothing instead of a lesson type nobody has set a programme on.
  my_roster_grading: () => ([
    // `label` LAST, as the function returns it: a phone reads these by
    // key, which only holds while nothing before it moves.
    { student_id: 'stu-1', program_name: 'Swim Passport', level_no: 1,
      levels_total: 3, label: 'A' }
  ]),

  coach_student_grading: (a) => {
    if (!a || a.p_student !== 'stu-1') return { ok: false, error: 'You are not rostered to this swimmer.' };
    return LADDER;
  },

  // Ticks into LADDER so the pad redraws from changed data, as it does
  // against the real thing. A mock that forgets cannot tell a screen
  // that re-reads from one that re-renders what it already had.
  // The pad issues through issue_certificate now, not claim_certificate:
  // one path, one record. The mock allocates a serial and LOCKS the
  // level, because the lock is the half of the feature the pad has to
  // live with and a mock that skips it lets the pad pass while a coach
  // can still un-tick behind a certificate.
  issue_certificate: (a) => {
    const ms = LADDER.milestones.find(m => m.id === a.p_milestone);
    if (!ms) return { ok: false, error: 'no such level' };
    const kind = a.p_kind || 'certificate';
    if (kind === 'certificate' && !ms.certificate)
      return { ok: false, error: 'That level does not come with a certificate.' };
    if (kind === 'award' && !ms.award)
      return { ok: false, error: 'That level does not come with an award.' };
    if (!ms.activated) return { ok: false, error: 'This swimmer has not finished that level yet.' };
    SERIAL_N += 1;
    const serial = '2603-SSP' + String(SERIAL_N).padStart(4, '0');
    const stamp = new Date().toISOString();
    if (kind === 'certificate') {
      ms.certificate_claimed_at = stamp; ms.certificate_claimed_by = 'Lee Mei Ling';
    } else {
      ms.award_claimed_at = stamp; ms.award_claimed_by = 'Lee Mei Ling';
    }
    // One serial per PIECE OF PAPER. The stage certificate and the named
    // award on the same level are two sheets with two numbers.
    ms.locked = true;
    if (kind === 'certificate') ms.serial = serial; else ms.award_serial = serial;
    return { ok: true, certificate: { id: 'ci' + SERIAL_N, serial: serial,
      kind: kind, printed_name: a.p_printed_name || 'Mira Kwan',
      examiner_name: a.p_examiner || 'Coach Sally',
      issued_on: a.p_issued_on || '2026-03-04' } };
  },

  claim_certificate: (a) => {
    const ms = LADDER.milestones.find(m => m.id === a.p_milestone);
    if (!ms) return { ok: false, error: 'no such level' };
    const kind = a.p_kind || 'certificate';
    if (kind === 'certificate' && !ms.certificate)
      return { ok: false, error: 'That level does not come with a certificate.' };
    if (kind === 'award' && !ms.award)
      return { ok: false, error: 'That level does not come with an award.' };
    if (!ms.activated) return { ok: false, error: 'This swimmer has not earned that level yet.' };
    const stamp = a.p_claimed ? new Date().toISOString() : null;
    if (kind === 'certificate') {
      ms.certificate_claimed_at = stamp; ms.certificate_claimed_by = 'Lee Mei Ling';
    } else {
      ms.award_claimed_at = stamp; ms.award_claimed_by = 'Lee Mei Ling';
    }
    return { ok: true, claimed: !!a.p_claimed, kind: kind, by: 'Lee Mei Ling' };
  },

  mark_grading_task: (a) => {
    const ms = LADDER.milestones.find(m => m.tasks.some(t => t.id === a.p_task));
    if (!ms) return { ok: false, error: 'no such task' };
    // THE LOCK, modelled here because the pad has to show the refusal.
    // A mock that always says yes lets the pad pass while a coach takes
    // a tick back off a level a family holds the certificate for.
    if (!a.p_on && ms.locked) {
      return { ok: false, locked: true, serial: ms.serial,
        error: 'This level is signed off — certificate ' + ms.serial + ' was issued. '
             + 'A tick cannot be taken back while the family is holding the certificate.' };
    }
    const t = ms.tasks.find(x => x.id === a.p_task);
    t.done = !!a.p_on;
    t.marked_by = a.p_on ? 'Lee Mei Ling' : null;
    ms.done = ms.tasks.filter(x => x.done).length;
    ms.activated = ms.done === ms.total;
    LADDER.level = Math.max(0, ...LADDER.milestones.filter(m => m.activated).map(m => m.level_no)) || null;
    // The band moves with it, as student_grading() recomputes it.
    LADDER.band.done = LADDER.milestones
      .filter(m => m.activated && m.band === LADDER.band.name).length;
    return { ok: true, task_id: a.p_task, milestone_id: ms.id, activated: ms.activated,
             milestone: ms.name, level_no: ms.level_no, certificate: !!ms.certificate };
  },

  get_my_roster_buddies: (a) => {
    CALLS.get_my_roster_buddies = a;
    if (!a || !a.p_from || !a.p_to) return [];
    return BUDDIES.filter(b => b.shift_date >= a.p_from && b.shift_date <= a.p_to);
  },

  // This week and next are published. The one after is not — which is the
  // difference between "you are off" and "it is not written yet".
  roster_week_state: (a) => {
    CALLS.roster_week_state = a;
    const wk = (a && a.p_week_start) || THIS_MON;
    const live = wk === THIS_MON || wk === NEXT_MON;
    return { week_start: wk, live: live,
             published_at: live ? '2026-11-20T02:00:00Z' : null,
             published_by: live ? 'the office' : null,
             shifts: 0, past_shifts: 0 };
  }
};

const TYPES = { '.html':'text/html; charset=utf-8', '.js':'application/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.png':'image/png', '.json':'application/json',
  '.jpg':'image/jpeg', '.webp':'image/webp', '.svg':'image/svg+xml' };

function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json',
    'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS', 'Cache-Control': 'no-store' });
  res.end(body);
}

// The handful of PostgREST filters this app actually sends. Anything
// unrecognised is ignored rather than guessed at.
function filterShifts(params) {
  let rows = SHIFTS.slice();
  const crew = params.get('crew_id');
  if (crew && crew.startsWith('eq.') && crew.slice(3) !== ME) return [];
  // id=in.(a,b,c) -- how the app asks for a named handful of sessions.
  // Ignoring it meant "Still open" was handed EVERY session in the fixture
  // and looked right for the wrong reason: a test asserting that something
  // is pinned there cannot tell a correct filter from no filter at all.
  const id = params.get('id');
  if (id && id.startsWith('in.(')) {
    const want = id.slice(4, -1).split(',').map(x => x.replace(/^"|"$/g, ''));
    rows = rows.filter(r => want.indexOf(r.id) >= 0);
  } else if (id && id.startsWith('eq.')) {
    rows = rows.filter(r => r.id === id.slice(3));
  }
  for (const [k, v] of params) {
    if (k !== 'shift_date') continue;
    if (v.startsWith('gte.')) rows = rows.filter(s => s.shift_date >= v.slice(4));
    else if (v.startsWith('lte.')) rows = rows.filter(s => s.shift_date <= v.slice(4));
    else if (v.startsWith('lt.'))  rows = rows.filter(s => s.shift_date <  v.slice(3));
    else if (v.startsWith('eq.'))  rows = rows.filter(s => s.shift_date === v.slice(3));
  }
  return rows;
}

// Every body the app posted to staff-reset, and a way to make the next
// call of one action refuse. Module-level so a test can set it up,
// drive the screen and then read back what was actually sent.
// A DATABASE THAT HAS NOT RUN THE MIGRATION YET. PostgREST rejects a
// request whose select names a relationship it cannot resolve, and the
// bundle reaches a phone before anybody runs the SQL -- so the apps have
// to ask again without the embed rather than answer an empty list.
let NO_EMBED = false;

const RESET = [];
const RESET_REFUSE = {};
let RESET_COOLDOWN = 2;

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  if (req.method === 'OPTIONS') return send(res, 204, '');

  // What the app asked for, so a test can assert on the request itself.
  if (p === '/__calls') return send(res, 200, JSON.stringify(CALLS));
  // Withdraw an RPC, so a test can drive the app against a database that
  // has not had the migration run yet. That window is real: the site
  // deploys from main the moment the merge lands, and the SQL is run by
  // hand afterwards.
  if (p === '/__drop') {
    const fn = u.searchParams.get('fn');
    if (fn) DROPPED[fn] = true;
    if (u.searchParams.get('reset')) for (const k of Object.keys(DROPPED)) delete DROPPED[k];
    return send(res, 200, JSON.stringify(DROPPED));
  }
  // What the review sheet's two new routes sent.
  if (p === '/__rpcsent') {
    if (u.searchParams.get('clear')) {
      RPC_SENT.mark_sessions_as_leave = null; RPC_SENT.correct_shift_times = null;
    }
    return send(res, 200, JSON.stringify(RPC_SENT));
  }
  if (p === '/__break') {
    const fn = u.searchParams.get('fn');
    if (fn) BROKEN[fn] = u.searchParams.get('msg')
      || 'column ws.session_date does not exist';
    if (u.searchParams.get('reset')) for (const k of Object.keys(BROKEN)) delete BROKEN[k];
    return send(res, 200, JSON.stringify(BROKEN));
  }
  // Who the app is signed in as, and -- separately -- what the database
  // would say. They are separate on purpose: is_hr without is_admin is a
  // real combination, and it is the one where a Review button that the
  // policy refuses would have shipped.
  if (p === '/__whoami') {
    for (const k of ['is_admin', 'is_hr', 'db_admin']) {
      const v = u.searchParams.get(k);
      if (v !== null) WHOAMI[k] = v === '1' || v === 'true';
    }
    return send(res, 200, JSON.stringify(WHOAMI));
  }
  // What the review actually wrote, and a way to put it back.
  if (p === '/__wrote') {
    if (u.searchParams.get('clear')) {
      WROTE.alerts.length = WROTE.punches.length = WROTE.shifts.length = 0;
      ALERTS.forEach((a, i) => {
        Object.keys(a).forEach(k => { delete a[k]; });
        Object.assign(a, JSON.parse(JSON.stringify(ALERTS_AT_REST[i])));
      });
    }
    return send(res, 200, JSON.stringify(WROTE));
  }

  if (p === '/__dates') return send(res, 200, JSON.stringify(
    { today: TODAY, thisMon: THIS_MON, nextMon: NEXT_MON, afterMon: AFTER_MON }));

  // ── The staff-reset Edge Function ──────────────────────────────────────
  // Stands in for the whole chain: the gate in the database, Supabase's
  // own code, and Twilio. The one thing a test can usefully hold it to is
  // that the app sends the right request and does the right thing with
  // each answer -- including the refusals, which are the half somebody
  // locked out actually meets.
  if (p === '/functions/v1/staff-reset') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      let d = {};
      try { d = JSON.parse(body || '{}'); } catch (_e) { d = {}; }
      RESET.push(d);
      const refusal = RESET_REFUSE[d.action];
      if (refusal) {
        RESET_REFUSE[d.action] = null;
        return send(res, refusal.status || 400, JSON.stringify({ error: refusal.error }));
      }
      if (d.action === 'request')
        return send(res, 200, JSON.stringify(
          { ok: true, masked: '•••• 477', cooldown_sec: RESET_COOLDOWN }));
      if (d.action === 'confirm') {
        if (String(d.code) !== '123456')
          return send(res, 401, JSON.stringify(
            { error: 'That code is not right, or it has expired. Ask for a new one.' }));
        return send(res, 200, JSON.stringify({ ok: true }));
      }
      return send(res, 400, JSON.stringify({ error: 'Unknown action.' }));
    });
  }
  if (p === '/__reset') {
    if (u.searchParams.get('clear')) RESET.length = 0;
    const refuse = u.searchParams.get('refuse');
    if (refuse) RESET_REFUSE[refuse] = {
      status: Number(u.searchParams.get('status') || 400),
      error: u.searchParams.get('error') || 'No.' };
    if (u.searchParams.get('cooldown')) RESET_COOLDOWN = Number(u.searchParams.get('cooldown'));
    return send(res, 200, JSON.stringify(RESET));
  }

  if (p === '/attendance/config.js' || p === '/config.js') {
    return send(res, 200,
      `window.APP_CONFIG = { supabaseUrl: "http://127.0.0.1:${PORT}", supabaseAnonKey: "test-anon-key" };\n`
      + `try{ localStorage.setItem('ssb.attendance.session', JSON.stringify(`
      + `{access_token:'demo',refresh_token:'demo',persistent:true,saved_at:Date.now()})); }catch(e){}\n`,
      TYPES['.js']);
  }

  if (p.startsWith('/rest/v1/rpc/')) {
    const name = p.slice('/rest/v1/rpc/'.length);
    const fn = DROPPED[name] ? null : RPC[name];
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      let args = null;
      try { args = body ? JSON.parse(body) : null; } catch (_e) { args = null; }
      // An RPC this mock does not know answers 404, as a database without
      // the function would. The app must survive that.
      if (!fn) return send(res, 404, JSON.stringify({ message: 'function does not exist' }));
      // As PostgREST answers a function whose body raises: 400, with the
      // database's own words.
      if (BROKEN[name]) return send(res, 400, JSON.stringify({
        code: '42703', message: BROKEN[name] }));
      send(res, 200, JSON.stringify(fn(args)));
    });
  }

  if (p === '/rest/v1/shifts' && req.method === 'PATCH') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      let d = {}; try { d = JSON.parse(body || '{}'); } catch (_e) { d = {}; }
      WROTE.shifts.push({ query: u.search, body: d });
      return send(res, 200, '[]');
    });
  }
  if (p === '/rest/v1/leave_types') return send(res, 200, JSON.stringify([
    { id: 'lt-al', code: 'AL', label: 'Annual leave',  is_active: true },
    { id: 'lt-mc', code: 'MC', label: 'Medical leave', is_active: true }
  ]));
  if (p === '/rest/v1/shifts')              return send(res, 200, JSON.stringify(filterShifts(u.searchParams)));
  // The live values after supabase_attendance_windows.sql: ten minutes of
  // grace, a day to explain, and a tap window that is NOT the same number
  // as the alert threshold -- which is the thing the split exists for, so
  // a mock that made them equal could not catch the phone reading the
  // wrong one.
  if (p === '/rest/v1/attendance_settings') return send(res, 200, JSON.stringify(
    [{ grace_min: 10, reason_edit_window_min: 1440, no_checkout_alert_min: 30,
       checkout_window_min: 60, timezone: TZ }]));
  if (p === '/__noembed') {
    NO_EMBED = url_noembed(u);
    return send(res, 200, JSON.stringify({ no_embed: NO_EMBED }));
  }
  if (p === '/rest/v1/alerts'
      && NO_EMBED && /leave_types\(/.test(u.searchParams.get('select') || '')) {
    return send(res, 400, JSON.stringify({
      code: 'PGRST200',
      message: "Could not find a relationship between 'alerts' and 'leave_types'" }));
  }
  if (p === '/rest/v1/alerts') {
    if (req.method === 'PATCH') {
      let body = '';
      req.on('data', c => { body += c; });
      return req.on('end', () => {
        let d = {}; try { d = JSON.parse(body || '{}'); } catch (_e) { d = {}; }
        // RLS, in the one way that matters here: alerts_admin_all is the
        // only policy that permits an update, so a login the database does
        // not call an admin gets nothing back -- which is what PostgREST
        // does when no row is visible to write.
        if (!WHOAMI.db_admin) return send(res, 403, JSON.stringify(
          { code: '42501', message: 'new row violates row-level security policy for table "alerts"' }));
        WROTE.alerts.push({ query: u.search, body: d });
        const id = (u.searchParams.get('id') || '').replace(/^eq\./, '');
        const row = ALERTS.filter(a => a.id === id)[0];
        if (row) Object.keys(d).forEach(k => { row[k] = d[k]; });
        return send(res, 200, '[]');
      });
    }
    const want = (u.searchParams.get('status') || '').replace(/^eq\./, '');
    const who  = (u.searchParams.get('crew_id') || '').replace(/^eq\./, '');
    return send(res, 200, JSON.stringify(ALERTS
      .filter(a => !want || a.status === want)
      .filter(a => !who  || a.crew_id === who)));
  }
  // ── The punch Edge Function ────────────────────────────────────────────
  // Enough of it to drive the refusal and the way past it, and no more.
  // The function's own behaviour is covered by edgefn.test.js against the
  // real file; what this serves is the SHAPE the phone has to read -- a
  // 403 naming the reasons, and a 200 when one comes back.
  //
  // The reason labels here are deliberately NOT the ones in index.ts. If
  // the app ever renders a reason from a list of its own rather than from
  // the response, these labels will not appear on screen and the test
  // says so.
  if (p === '/functions/v1/punch') {
    let body = '';
    req.on('data', c => { body += c; });
    return req.on('end', () => {
      let d = {}; try { d = JSON.parse(body || '{}'); } catch (_e) { d = {}; }
      WROTE.punches.push(d);
      if (!d.override_reason) {
        return send(res, 403, JSON.stringify({
          ok: false,
          reason: 'outside_geofence',
          error: 'You are 420 m from Mock Pool. Move closer and try again.',
          distance_m: 420, radius_m: 150, location_name: 'Mock Pool',
          can_override: [
            { reason: 'wrong_location',  label: 'MOCKLABEL the pool is wrong' },
            { reason: 'cannot_check_in', label: 'MOCKLABEL the tap will not go through' }
          ]
        }));
      }
      return send(res, 200, JSON.stringify({
        ok: true, punch_id: 'p-1', punched_at: new Date().toISOString(),
        type: d.type, distance_m: 420, inside_fence: false,
        location_name: 'Mock Pool', status: 'scheduled', late_min: 0, early_min: 0
      }));
    });
  }
  if (p === '/rest/v1/punches') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; });
      return req.on('end', () => {
        let d = {}; try { d = JSON.parse(body || '{}'); } catch (_e) { d = {}; }
        WROTE.punches.push(d);
        return send(res, 200, '[]');
      });
    }
    return send(res, 200, '[]');
  }
  if (p.startsWith('/rest/v1/')) return send(res, 200, '[]');
  if (p.startsWith('/auth/'))    return send(res, 200, JSON.stringify({ access_token: 'demo' }));

  const rel = p === '/' ? '/attendance/index.html' : p;
  const file = path.join(ROOT, rel.replace(/^\/+/, ''));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    const idx = path.join(file, 'index.html');
    if (fs.existsSync(idx)) return send(res, 200, fs.readFileSync(idx), TYPES['.html']);
    return send(res, 404, 'not found', 'text/plain');
  }
  return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'text/plain');
}).listen(PORT, '127.0.0.1', () => console.log('attendance mock on ' + PORT));
