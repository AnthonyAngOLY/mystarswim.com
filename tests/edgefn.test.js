// ─────────────────────────────────────────────────────────────────────────
// public-intake: the lookup route, run rather than read.
//
//   node tests/edgefn.test.js        (no mock server; it needs none)
//
// The first assertion is the one that matters. It does not check a
// message or a shape; it checks that a lookup answers at all. That is
// what was broken in a function that had been deployed.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const { load, post, stubClient } = require('./edgefn');

const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-role' };

const FOUND = {
  ok: true, account_id: 'acct-1', account_no: 'LEE-2394',
  display_name: 'Lee Oy Yin', children: ['Aaryan', 'Mira']
};

(async () => {
  let fail = 0;
  const step = async (n, f) => {
    try { await f(); console.log('PASS  ' + n); }
    catch (e) { console.log('FAIL  ' + n + ' -> ' + String(e.message).split('\n')[0]); fail++; }
  };

  const withFind = (answer) => stubClient({ rpc: { find_account: async () => answer } });

  await step('a lookup answers instead of throwing', async () => {
    const h = load(withFind({ data: FOUND, error: null }), ENV);
    const r = await post(h, { action: 'lookup', accountNo: 'LEE-2394', accountPhone: '0123456001' });
    if (r.status !== 200) throw new Error('status ' + r.status + ': ' + JSON.stringify(r.body));
    if (!r.body || r.body.ok !== true) throw new Error('not ok: ' + JSON.stringify(r.body));
  });

  await step('it names the family and their children', async () => {
    const h = load(withFind({ data: FOUND, error: null }), ENV);
    const r = await post(h, { action: 'lookup', accountNo: 'LEE-2394', accountPhone: '0123456001' });
    if (r.body.displayName !== 'Lee Oy Yin') throw new Error('no name: ' + JSON.stringify(r.body));
    if (!Array.isArray(r.body.children) || r.body.children.length !== 2)
      throw new Error('no children: ' + JSON.stringify(r.body));
  });

  await step('it never hands back the account id', async () => {
    const h = load(withFind({ data: FOUND, error: null }), ENV);
    const r = await post(h, { action: 'lookup', accountNo: 'LEE-2394', accountPhone: '0123456001' });
    const s = JSON.stringify(r.body);
    if (/acct-1/.test(s) || /account_?[Ii]d/.test(s))
      throw new Error('the account id escaped: ' + s);
  });

  await step('the account number is upper-cased before it is looked up', async () => {
    const client = withFind({ data: FOUND, error: null });
    const h = load(client, ENV);
    await post(h, { action: 'lookup', accountNo: '  lee-2394  ', accountPhone: '0123456001' });
    const args = client.calls.rpc.find(c => c[0] === 'find_account')[1];
    if (args.p_account_no !== 'LEE-2394') throw new Error('sent ' + JSON.stringify(args.p_account_no));
  });

  await step('a refusal comes back as the database worded it, in one sentence', async () => {
    const h = load(withFind({ data: { ok: false, error: 'That account number and phone number do not go together.' }, error: null }), ENV);
    const r = await post(h, { action: 'lookup', accountNo: 'ZZZZ-0000', accountPhone: '0100000000' });
    if (r.body.ok !== false) throw new Error('a wrong pair was accepted');
    if (!/do not go together/.test(r.body.error)) throw new Error('reworded: ' + r.body.error);
  });

  // A lookup must not be answerable with either half alone, and the two
  // failures must read the same. Enforced in the database; asserted here
  // because this function is what the open internet reaches.
  await step('the database decides, and this function does not second-guess it', async () => {
    const h = load(withFind({ data: { ok: false, error: 'Enter the account number and a phone number on the account.' }, error: null }), ENV);
    const r = await post(h, { action: 'lookup', accountNo: 'LEE-2394', accountPhone: '' });
    if (r.body.ok !== false) throw new Error('a half-pair was accepted');
  });

  await step('a lookup that errors says so without blaming the parent', async () => {
    const h = load(withFind({ data: null, error: { message: 'permission denied for function find_account' } }), ENV);
    const r = await post(h, { action: 'lookup', accountNo: 'LEE-2394', accountPhone: '0123456001' });
    if (r.body.ok !== false) throw new Error('an error read as a match');
    if (/permission denied/.test(r.body.error)) throw new Error('the database error reached the parent: ' + r.body.error);
  });

  // The lookup is asked before the parent has typed anything else, so it
  // must come before every required-field check. It sat below the
  // guardian-name one once, and answered "enter the parent's full name".
  await step('a lookup is answered before any field is demanded', async () => {
    const h = load(withFind({ data: FOUND, error: null }), ENV);
    const r = await post(h, { action: 'lookup', accountNo: 'LEE-2394', accountPhone: '0123456001' });
    if (r.body.ok !== true) throw new Error('refused: ' + JSON.stringify(r.body));
    if (r.body.error) throw new Error('asked for something else: ' + r.body.error);
  });

  // ── declare: the catch-up health declaration ──────────────────────
  // Every family who joined before the intake form asked the six
  // questions has nothing on file, while the terms they signed declare
  // on their behalf that there is nothing to tell. This is how they
  // discharge that without enrolling anybody again.
  const MINE = [{ id: 'stu-1', name: 'Aaryan' }, { id: 'stu-2', name: 'Mira' }];
  const NO_TO_ALL = { supervision: false, chestPain: false, boneJoint: false,
                      medication: false, learning: false, other: false };

  const declareClient = (opts) => stubClient(Object.assign({
    rpc: { find_account: async () => ({ data: FOUND, error: null }) },
    rows: { students: { data: MINE, error: null } }
  }, opts || {}));

  const declare = (client, body) => post(load(client, ENV), Object.assign({
    action: 'declare', accountNo: 'LEE-2394', accountPhone: '0123456001',
    signatureName: 'Lee Oy Yin'
  }, body));

  await step('a declaration is recorded against the children on the account', async () => {
    const c = declareClient();
    const r = await declare(c, { children: [{ id: 'stu-1', health: NO_TO_ALL }] });
    if (r.body.ok !== true) throw new Error('refused: ' + JSON.stringify(r.body));
    const w = c.calls.insert.filter(x => x[0] === 'student_health_declarations');
    if (w.length !== 1) throw new Error('wrote ' + w.length + ' declarations');
    if (w[0][1].student_id !== 'stu-1') throw new Error('filed against ' + w[0][1].student_id);
    if (w[0][1].q_chest_pain !== false) throw new Error('the answers did not travel');
  });

  // The one that matters. A browser can send any id it likes; the only
  // thing standing between that and a health record on another family's
  // child is this intersection.
  await step("a child who is not on the account is never written", async () => {
    const c = declareClient();
    const r = await declare(c, { children: [
      { id: 'stu-1', health: NO_TO_ALL },
      { id: 'someone-elses-child', health: NO_TO_ALL }
    ] });
    if (r.body.ok !== true) throw new Error('refused: ' + JSON.stringify(r.body));
    const w = c.calls.insert.filter(x => x[0] === 'student_health_declarations');
    if (w.length !== 1) throw new Error('wrote ' + w.length + ', should have dropped the stranger');
    if (w.some(x => x[1].student_id === 'someone-elses-child'))
      throw new Error('a declaration was filed against another family');
  });

  await step('the account number and phone are proved again on this call', async () => {
    const c = stubClient({
      rpc: { find_account: async () => ({ data: { ok: false, error: 'That account number and phone number do not go together.' }, error: null }) },
      rows: { students: { data: MINE, error: null } }
    });
    const r = await declare(c, { children: [{ id: 'stu-1', health: NO_TO_ALL }] });
    if (r.status !== 403) throw new Error('status ' + r.status);
    if (c.calls.insert.length) throw new Error('it wrote anyway');
  });

  // Unanswered is not no. A declaration stored with nulls reads as asked
  // and answered, which is worse than no declaration at all.
  await step('an unanswered question is refused, not stored as no', async () => {
    const c = declareClient();
    const half = Object.assign({}, NO_TO_ALL); delete half.learning;
    const r = await declare(c, { children: [{ id: 'stu-1', health: half }] });
    if (r.body.ok === true) throw new Error('a half-answered declaration was accepted');
    if (c.calls.insert.length) throw new Error('it wrote a partial declaration');
  });

  await step('a yes with nothing written is refused', async () => {
    const c = declareClient();
    const r = await declare(c, { children: [{ id: 'stu-1',
      health: Object.assign({}, NO_TO_ALL, { learning: true }) }] });
    if (r.body.ok === true) throw new Error('a bare yes was accepted');
    if (c.calls.insert.length) throw new Error('it wrote a yes with no detail');
  });

  await step('a yes with a detail is recorded', async () => {
    const c = declareClient();
    const r = await declare(c, { children: [{ id: 'stu-1',
      health: Object.assign({}, NO_TO_ALL, { learning: true, details: 'Mild ADHD; needs instructions one at a time.' }) }] });
    if (r.body.ok !== true) throw new Error('refused: ' + JSON.stringify(r.body));
    const w = c.calls.insert.filter(x => x[0] === 'student_health_declarations')[0][1];
    if (w.q_learning !== true) throw new Error('the yes did not travel');
    if (!/one at a time/.test(w.details || '')) throw new Error('the detail did not travel');
  });

  await step('one signing covers the children in it, under one reference', async () => {
    const c = declareClient();
    const r = await declare(c, { children: [
      { id: 'stu-1', health: NO_TO_ALL }, { id: 'stu-2', health: NO_TO_ALL }] });
    if (!/^HD-/.test(r.body.reference || '')) throw new Error('no reference: ' + JSON.stringify(r.body));
    const w = c.calls.insert.filter(x => x[0] === 'student_health_declarations');
    if (w.length !== 2) throw new Error('wrote ' + w.length);
    if (w[0][1].acceptance_id !== w[1][1].acceptance_id)
      throw new Error('two children in one signing got two references');
    if (w[0][1].declared_by !== 'Lee Oy Yin') throw new Error('the signature was not recorded');
  });

  await step('a declaration will not be signed without a name', async () => {
    const c = declareClient();
    const r = await declare(c, { signatureName: '', children: [{ id: 'stu-1', health: NO_TO_ALL }] });
    if (r.status !== 400) throw new Error('status ' + r.status);
    if (c.calls.insert.length) throw new Error('it wrote an unsigned declaration');
  });

  await step('the lookup hands back the children with their ids', async () => {
    const c = declareClient();
    const r = await post(load(c, ENV), { action: 'lookup', accountNo: 'LEE-2394', accountPhone: '0123456001' });
    if (!Array.isArray(r.body.childList)) throw new Error('no childList: ' + JSON.stringify(r.body));
    if (r.body.childList.length !== 2) throw new Error('got ' + r.body.childList.length);
    if (r.body.childList[0].id !== 'stu-1') throw new Error('no id on the child');
    // The old key has to survive unchanged: the intake form deployed
    // right now reads it as an array of names.
    if (!Array.isArray(r.body.children) || typeof r.body.children[0] !== 'string')
      throw new Error('the children key changed shape and would break the intake form');
  });

  await step('a registration with no swimmers is still refused', async () => {
    const h = load(stubClient({}), ENV);
    const r = await post(h, { guardianName: 'Lee Oy Yin', guardianPhone: '0123456001', children: [] });
    if (r.status !== 400) throw new Error('status ' + r.status);
    if (!/at least one swimmer/i.test(r.body.error || '')) throw new Error(r.body.error);
  });

  // ───────────────────────────────────────────────────────────────────────
  // punch: the windows a tap is accepted in.
  //
  // These are the thresholds supabase_attendance_windows.sql moved, and
  // every one of them is a comparison against a clock in a file nobody can
  // run by eye. The case that matters most is the last: a session the scan
  // has already written off as absent must refuse a check-in, because
  // accepting one flipped the session to "late" while the absence alert
  // stayed open against it.
  // ───────────────────────────────────────────────────────────────────────
  const PUNCH = { fn: 'punch' };
  const USER  = { id: 'auth-1' };
  // A session that ran 10:00-11:00 today, at a pool the caller is standing in.
  // THE DATE IN IPOH, not in UTC. The times below are Ipoh times, and
  // this was the UTC date -- which is a different day for the eight hours
  // between 16:00 and midnight UTC. The two only agreed for two thirds of
  // the day, and nothing said which third was being tested.
  // ONE SOURCE OF NOW. The date and the times below came from two
  // separate reads of the clock, which is how they drifted onto
  // different days in the first place.
  //
  // THERE IS NO WAY TO REHEARSE ANOTHER HOUR HERE, and a knob that
  // pretends otherwise was removed rather than left to mislead: the
  // function under test reads the real clock itself, so moving the
  // fixture only moves it away from the code it is testing. These steps
  // run when the hour is right and say so when it is not.
  const nowMs = () => Date.now();
  const ipohNow = () => new Date(nowMs() + 8 * 3600000);
  const today = ipohNow().toISOString().slice(0, 10);

  // ── A SESSION CANNOT CROSS MIDNIGHT, so near midnight there is none ──
  // Every shift here is placed relative to now, which is right: it stops
  // the suite passing in the morning and failing after lunch. What it did
  // not allow for is the end of the day. At 23:25 in Ipoh a session that
  // starts five minutes ago and ends in fifty-five runs 23:20 to 00:20,
  // and this system takes a session to live inside one day -- so the
  // function reads it as having ended twenty-three hours ago and refuses
  // every tap with "check-in closed".
  //
  // That is not a fault in the function and not a flake. It is an hour of
  // the day in which the scenario cannot be built. The widest span used
  // below reaches 135 minutes back and 55 forward, so the tests need the
  // Ipoh clock between 03:00 and 23:00. Outside that they SAY they were
  // not run, rather than failing and teaching everyone to ignore them.
  const ipohMinutes = (() => { const t = ipohNow(); return t.getUTCHours() * 60 + t.getUTCMinutes(); })();
  const clockOk = ipohMinutes >= 180 && ipohMinutes <= 23 * 60;
  const clockWhy = 'the Ipoh clock is '
    + String(Math.floor(ipohMinutes / 60)).padStart(2, '0') + ':'
    + String(ipohMinutes % 60).padStart(2, '0')
    + ', and a session placed around now would cross midnight';
  // Used in place of step() for anything that needs an open session.
  let skipped = 0;
  const stepClock = async (n, f) => {
    if (!clockOk) { skipped++; console.log('SKIP  ' + n + ' \u2014 ' + clockWhy); return; }
    return step(n, f);
  };
  const POOL  = { id: 'loc-1', name: 'Main Pool', lat: 4.6, lng: 101.1, radius_m: 300 };

  // Minutes from now, as a time-of-day string in the +08:00 zone the
  // function is configured for. The shift is placed RELATIVE TO NOW so the
  // suite does not pass in the morning and fail after lunch.
  const hhmm = (offsetMin) => {
    const t = new Date(nowMs() + offsetMin * 60000 + 8 * 3600000);
    return t.toISOString().slice(11, 19);
  };

  const punchClient = (shift, punches, settings) => stubClient({
    user: USER,
    missing: ['crew'],
    rpc: { roster_week_is_live: async () => ({ data: true, error: null }) },
    rows: {
      admin_employees: { data: { id: 'crew-1' }, error: null },
      shifts: { data: Object.assign({
        id: 'sh-1', crew_id: 'crew-1', shift_date: today,
        location_id: 'loc-1', status: 'scheduled',
        late_min: 0, early_min: 0, is_void: false
      }, shift), error: null },
      attendance_settings: { data: Object.assign({
        grace_min: 10, checkin_window_min: 30,
        no_checkin_alert_min: 15, no_checkout_alert_min: 30,
        checkout_window_min: 60, default_radius_m: 300,
        timezone: 'Asia/Kuala_Lumpur'
      }, settings || {}), error: null },
      locations: { data: POOL, error: null },
      punches: { data: punches || [], error: null }
    },
    insert: { punches: { data: { id: 'p-new', punched_at: new Date().toISOString() }, error: null } }
  });

  const tap = (shift, punches, type, settings) =>
    post(load(punchClient(shift, punches, settings), ENV, PUNCH),
         { shift_id: 'sh-1', type, lat: POOL.lat, lng: POOL.lng, accuracy_m: 8 }, 'jwt');

  // The same tap, made from somewhere else. 4.70/101.20 is roughly 15 km
  // from the pool, so nothing about the radius is being shaved.
  const tapFar = (shift, punches, type, override) =>
    post(load(punchClient(shift, punches, null), ENV, PUNCH),
         Object.assign({ shift_id: 'sh-1', type, lat: 4.70, lng: 101.20, accuracy_m: 8 },
                       override ? { override_reason: override } : {}), 'jwt');

  // ── Tapping through a fence, with a reason ───────────────────────────
  // An out-of-radius tap used to be refused and that was the end of it.
  // A coach standing at the right pool on a session rostered to the wrong
  // one had no way to record that they were there, and nobody was asked
  // to explain anything, because nothing had been raised.
  //
  // What makes saying why safe is that it COSTS A REVIEW. The tap is
  // accepted and an alert is raised, so somebody has to come and settle
  // it. Without that alert this would be a way past the fence rather than
  // a way of putting the question to the office.
  await stepClock('a tap from far away is still refused when no reason is given', async () => {
    const r = await tapFar({ start_time: hhmm(-5), end_time: hhmm(55) }, [], 'in');
    if (r.status !== 403)
      throw new Error('status ' + r.status + ': ' + JSON.stringify(r.body));
    if (r.body.reason !== 'outside_geofence')
      throw new Error('refused for something else: ' + JSON.stringify(r.body));
    // And it tells the phone what it may offer, so the two cannot
    // disagree about which reasons exist.
    const offered = (r.body.can_override || []).map((o) => o.reason).sort().join(',');
    if (offered !== 'cannot_check_in,wrong_location')
      throw new Error('the refusal does not name the ways through: ' + offered);
  });

  await stepClock('a made-up reason is not a reason', async () => {
    const r = await tapFar({ start_time: hhmm(-5), end_time: hhmm(55) }, [], 'in', 'because');
    if (r.status !== 400)
      throw new Error('free text was accepted as a reason: ' + r.status
        + ' ' + JSON.stringify(r.body));
  });

  await stepClock('with a reason it goes through, and raises an alert to settle', async () => {
    const client = punchClient({ start_time: hhmm(-5), end_time: hhmm(55) }, [], null);
    const r = await post(load(client, ENV, PUNCH),
      { shift_id: 'sh-1', type: 'in', lat: 4.70, lng: 101.20, accuracy_m: 8,
        override_reason: 'wrong_location' }, 'jwt');
    if (r.status !== 200)
      throw new Error('status ' + r.status + ': ' + JSON.stringify(r.body));
    const wrote = client.calls.insert.filter((x) => x[0] === 'punches');
    const row = (wrote[0] || [])[1] || {};
    if (row.accepted !== true)
      throw new Error('the tap was not accepted though a reason was given: '
        + JSON.stringify(row));
    // WHERE THEY WERE DOES NOT CHANGE BECAUSE THEY EXPLAINED IT.
    if (row.inside_fence !== false)
      throw new Error('saying why rewrote the record of where they stood: '
        + JSON.stringify(row));
    if (!/outside the fence/.test(String(row.remark || '')))
      throw new Error('the reason is not on the punch: ' + JSON.stringify(row));
    const alerts = client.calls.insert
      .filter((x) => x[0] === 'alerts').map((x) => x[1] || {});
    if (!alerts.some((a) => a.type === 'geofence'))
      throw new Error('nobody was asked to settle an accepted tap from outside the '
        + 'fence, which makes it a way past the fence rather than a way to the '
        + 'office: ' + JSON.stringify(alerts));
  });

  await stepClock('a check-out 45 minutes after the end is accepted on a 60-minute window', async () => {
    const r = await tap({ start_time: hhmm(-105), end_time: hhmm(-45) },
                        [{ id: 'p1', type: 'in' }], 'out');
    if (r.status !== 200) throw new Error('status ' + r.status + ': ' + JSON.stringify(r.body));
  });

  await stepClock('and refused once the window has passed', async () => {
    const r = await tap({ start_time: hhmm(-135), end_time: hhmm(-75) },
                        [{ id: 'p1', type: 'in' }], 'out');
    if (r.status !== 409) throw new Error('status ' + r.status + ': ' + JSON.stringify(r.body));
    if (!/ask your admin/i.test(r.body.error || '')) throw new Error(r.body.error);
    // A REFUSAL THAT DOES NOT SAY HOW LONG THEY HAD IS A REFUSAL THEY WILL
    // ARGUE WITH. "Check-in opens 30 minutes before the session starts"
    // already names its own parameter a few lines up in the same file;
    // these two said "too long" and left the coach to guess.
    if (!/\b60 minutes\b/.test(r.body.error || ''))
      throw new Error('the refusal does not say what the window was: ' + r.body.error);
    if (r.body.window_min !== 60)
      throw new Error('and does not hand the number back for the phone to use: '
        + JSON.stringify(r.body));
  });

  await stepClock('a check-in after the window names it too', async () => {
    const r = await tap({ start_time: hhmm(-135), end_time: hhmm(-75) }, [], 'in');
    if (r.status !== 409) throw new Error('status ' + r.status + ': ' + JSON.stringify(r.body));
    if (!/\b60 minutes\b/.test(r.body.error || ''))
      throw new Error('a refused check-in does not say what the window was: '
        + r.body.error);
  });

  // The split is the point: before it, one setting did both, so an hour on
  // the tap window was an hour on the alert as well.
  await stepClock('the tap window is read, not the alert threshold', async () => {
    const r = await tap({ start_time: hhmm(-105), end_time: hhmm(-45) },
                        [{ id: 'p1', type: 'in' }], 'out',
                        { no_checkout_alert_min: 30, checkout_window_min: 60 });
    if (r.status !== 200)
      throw new Error('a 45-minute-late tap was judged against the 30-minute alert '
        + 'threshold instead of the 60-minute tap window: ' + JSON.stringify(r.body));
  });

  await stepClock('a database without the new column still works, on the old number', async () => {
    const r = await tap({ start_time: hhmm(-105), end_time: hhmm(-45) },
                        [{ id: 'p1', type: 'in' }], 'out',
                        { checkout_window_min: null });
    if (r.status !== 409)
      throw new Error('with no checkout_window_min the function must fall back to '
        + 'no_checkout_alert_min (30), which a 45-minute-late tap is past: '
        + JSON.stringify(r.body));
  });

  await stepClock('a session already recorded absent refuses a check-in', async () => {
    const r = await tap({ start_time: hhmm(-70), end_time: hhmm(-10), status: 'absent' },
                        [], 'in');
    if (r.status !== 409)
      throw new Error('a check-in landed on an absent session; it would read "late" '
        + 'while the absence alert stayed open: ' + JSON.stringify(r.body));
    if (!/already recorded as missed/i.test(r.body.error || '')) throw new Error(r.body.error);
  });

  await stepClock('a scheduled session in the same minute still accepts one', async () => {
    const r = await tap({ start_time: hhmm(-70), end_time: hhmm(-10), status: 'scheduled' },
                        [], 'in');
    if (r.status !== 200)
      throw new Error('the absent guard caught a session that is not absent: '
        + JSON.stringify(r.body));
  });

  await stepClock('10 minutes of grace: a tap at 9 past is on time, 12 past is late', async () => {
    const ok = await tap({ start_time: hhmm(-9), end_time: hhmm(51) }, [], 'in');
    if (ok.body.late_min !== 0)
      throw new Error('9 minutes in was called late by ' + ok.body.late_min);
    const late = await tap({ start_time: hhmm(-12), end_time: hhmm(48) }, [], 'in');
    if (!(late.body.late_min > 0))
      throw new Error('12 minutes in was not late, so grace is not 10: '
        + JSON.stringify(late.body));
  });

  // A GREEN LINE MUST NOT HIDE A THIRD OF THE FILE. Eleven of these
  // steps cannot run near midnight, and "all green" over the top of that
  // reads as a full pass.
  console.log(fail ? fail + ' FAILED'
    : 'all green' + (skipped ? ' \u2014 but ' + skipped + ' step(s) SKIPPED: ' + clockWhy : ''));
  process.exit(fail ? 1 : 0);
})();
