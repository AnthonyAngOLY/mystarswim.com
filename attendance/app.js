// ─────────────────────────────────────────────────────────────────────────
// Star Swim Attendance — worker app
//
// Deliberately dependency-free: no React, no Supabase client, no CDN. This
// app is used pool-side on mobile data, and every byte it cannot fetch is a
// worker who cannot punch. Plain fetch against PostgREST and the Edge
// Function is enough for three screens, and it keeps the PWA installable
// and usable with a cold cache.
//
// Workers log in with a staff ID. Supabase Auth needs an email, so each
// staff ID maps to a hidden internal address — workers never see or type it.
// ─────────────────────────────────────────────────────────────────────────
(function () {
  'use strict';

  // ── Which build this is ────────────────────────────────────────────────
  // Must match BUILD in sw.js, which names the cache. A test asserts it,
  // because two numbers that have to agree and are typed in two files
  // will not agree for long.
  //
  // This is the number the database checks. An installed PWA can run a
  // build from three weeks ago for as long as nobody refreshes it, and
  // nothing makes it refresh — so when a function it calls changes shape,
  // the database has to be able to say so.
  var BUILD = 41;

  var cfg = window.APP_CONFIG || {};
  var TZ = 'Asia/Kuala_Lumpur';
  var EMAIL_DOMAIN = 'staff.mystarswim.internal';
  var STORE_KEY = 'ssb.attendance.session';
  // Kept apart from the session: the staff ID outlives a sign-out, the
  // tokens must not.
  var ID_KEY    = 'ssb.attendance.staff_id';
  var KEEP_KEY  = 'ssb.attendance.keep';
  var KEEP_DAYS = 90;

  // ── Session storage ────────────────────────────────────────────────────
  // "Keep me logged in" decides persistent vs session storage. Both are read
  // on boot so a worker who ticked the box stays in across app restarts.
  var store = null; // the storage the current session lives in

  function saveSession(s, persistent) {
    store = persistent ? window.localStorage : window.sessionStorage;
    try { store.setItem(STORE_KEY, JSON.stringify(s)); } catch (e) { /* private mode */ }
  }
  function loadSession() {
    var raw = null;
    try { raw = window.localStorage.getItem(STORE_KEY); } catch (e) {}
    if (raw) { store = window.localStorage; }
    if (!raw) {
      try { raw = window.sessionStorage.getItem(STORE_KEY); } catch (e) {}
      if (raw) { store = window.sessionStorage; }
    }
    if (!raw) return null;
    var s;
    try { s = JSON.parse(raw); } catch (e) { return null; }
    // The checkbox promises 90 days. localStorage would otherwise keep it for
    // ever, so the promise is kept here rather than left to the browser.
    if (s && s.persistent && s.saved_at &&
        Date.now() - s.saved_at > KEEP_DAYS * 86400000) {
      clearSession();
      return null;
    }
    return s;
  }
  function clearSession() {
    try { window.localStorage.removeItem(STORE_KEY); } catch (e) {}
    try { window.sessionStorage.removeItem(STORE_KEY); } catch (e) {}
    store = null;
  }

  // The staff ID is not a secret, and typing it on a wet poolside phone is the
  // slowest part of signing in. It survives sign-out; the password never
  // touches our storage and is left to the browser's own manager.
  function rememberStaffId(id, keep) {
    try {
      window.localStorage.setItem(ID_KEY, id);
      window.localStorage.setItem(KEEP_KEY, keep ? '1' : '0');
    } catch (e) { /* private mode */ }
  }

  function prefillLogin() {
    var id = null, keep = null;
    try {
      id = window.localStorage.getItem(ID_KEY);
      keep = window.localStorage.getItem(KEEP_KEY);
    } catch (e) {}
    if (keep !== null) $('keepMe').checked = keep === '1';
    // Only into an empty field. The browser may have autofilled an ID and a
    // password as a matched pair, and replacing half of it breaks the other.
    if (id && !$('staffId').value) {
      $('staffId').value = id;
      try { $('password').focus(); } catch (e) {}
    }
  }

  // Chrome and Safari will usually notice a submitted login form on their own.
  // This says it outright where the API exists, so the offer to save does not
  // rest on a heuristic. Everywhere else it is a no-op.
  function offerCredentialSave(id, password) {
    try {
      if (!navigator.credentials || !window.PasswordCredential) return;
      var c = new window.PasswordCredential({ id: id, password: password, name: id });
      navigator.credentials.store(c).catch(function () {});
    } catch (e) { /* unsupported, or blocked by policy */ }
  }

  var session = null;   // { access_token, refresh_token, persistent, saved_at }
  var profile = null;   // { crew_id, full_name, staff_id, consented_at }

  // ── Helpers ────────────────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }
  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Today's date as the database sees it: a KL calendar date, not the device's.
  function todayKL() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  }
  function prettyDate(iso) {
    var d = new Date(iso + 'T00:00:00+08:00');
    return new Intl.DateTimeFormat('en-GB',
      { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  }
  // '09:00:00' -> '9:00 AM'
  function prettyTime(t) {
    var p = String(t).split(':');
    var h = parseInt(p[0], 10), m = p[1] || '00';
    var ap = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + m + ' ' + ap;
  }
  function staffIdToEmail(id) {
    return String(id).trim().toLowerCase().replace(/\s+/g, '') + '@' + EMAIL_DOMAIN;
  }

  // ── API ────────────────────────────────────────────────────────────────
  // What the server sends back is not written for a worker. PostgREST wraps a
  // raise from a function as {code, details, hint, message}, and printing the
  // lot put a line of JSON on a poolside phone. Only the message is meant for
  // a person; anything else gets a sentence instead.
  function readableError(text, fallback) {
    var d = null;
    try { d = JSON.parse(text); } catch (e) {}
    var m = d && (d.message || d.error_description || d.error || d.msg || d.detail);
    if (typeof m === 'string' && m.trim()) return m.trim();
    if (typeof text === 'string' && text.trim() && text.indexOf('{') !== 0) return text.trim();
    return fallback || 'Something went wrong. Please try again.';
  }

  // fetch only rejects when the request never got a reply at all: no signal in
  // a pool car park, flight mode, a Wi-Fi that has quietly dropped. That is
  // not the worker's fault and must not read like a wrong password.
  var OFFLINE = 'Cannot reach Star Swim. Check your connection and try again.';
  function asOffline() { throw new Error(OFFLINE); }

  function authHeaders() {
    return {
      'apikey': cfg.supabaseAnonKey,
      'Authorization': 'Bearer ' + (session && session.access_token),
      'Content-Type': 'application/json'
    };
  }

  // Exchange the refresh token for a new access token. Returns true on success.
  //
  // Shared, because several requests discover an aged-out token at the same
  // moment: opening the app fires the roster, the buddies and the alerts
  // together. Supabase SPENDS a refresh token when it is used, so a second
  // caller presenting the same one is refused — and the app read that refusal
  // as "signed out" and sent the worker back to the password screen, in the
  // middle of checking in. One refresh, everyone waits on it.
  var refreshInFlight = null;
  function refreshSession() {
    if (!session || !session.refresh_token) return Promise.resolve(false);
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = fetch(cfg.supabaseUrl + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { 'apikey': cfg.supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    }).then(function (r) {
      if (!r.ok) return false;
      return r.json().then(function (d) {
        session.access_token = d.access_token;
        session.refresh_token = d.refresh_token || session.refresh_token;
        saveSession(session, session.persistent);
        return true;
      });
    }).catch(function () { return false; })
      .then(function (ok) { refreshInFlight = null; return ok; });
    return refreshInFlight;
  }

  // fetch + one transparent retry after a token refresh. An expired token is
  // the normal case for a worker who opens the app days later.
  function api(path, opts, isRetry) {
    opts = opts || {};
    opts.headers = authHeaders();
    return fetch(cfg.supabaseUrl + path, opts).catch(asOffline).then(function (r) {
      if (r.status === 401 && !isRetry) {
        return refreshSession().then(function (ok) {
          if (!ok) { signOut(); throw new Error('Your session expired. Please sign in again.'); }
          return api(path, opts, true);
        });
      }
      return r;
    });
  }

  // AN EMBED A DATABASE CANNOT RESOLVE MUST NOT EMPTY A LIST.
  // alerts.leave_type_id arrives with supabase_alert_leave_kind.sql, and
  // a phone picks up a new build before anybody has run it -- that window
  // is real and it is ours to survive. PostgREST rejects the whole
  // request when it cannot resolve leave_types(label), and both reads
  // here answer a failed request with an empty array: a coach would see
  // no alerts and an admin would see "nothing needs attention" with
  // fifty-five of them open. Silent, and the worst shape a failure can
  // take on this screen.
  //
  // So: ask with the label, and ask again without it if the database has
  // not got it yet. The pill falls back to the alert type, which is what
  // it said last week.
  function getAlerts(withEmbed, withoutEmbed) {
    return api(withEmbed).then(function (r) {
      if (r.ok) return r.json();
      return api(withoutEmbed).then(function (r2) { return r2.ok ? r2.json() : []; });
    }).catch(function () {
      return api(withoutEmbed)
        .then(function (r2) { return r2.ok ? r2.json() : []; })
        .catch(function () { return []; });
    });
  }

  function rpc(name, args) {
    return api('/rest/v1/rpc/' + name, {
      method: 'POST', body: JSON.stringify(args || {})
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(readableError(t)); });
      return r.json();
    });
  }

  // ── Login ──────────────────────────────────────────────────────────────
  function doLogin(staffId, password, persistent) {
    return fetch(cfg.supabaseUrl + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { 'apikey': cfg.supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: staffIdToEmail(staffId), password: password })
    }).catch(asOffline).then(function (r) {
      if (!r.ok) throw new Error('Incorrect staff ID or password.');
      return r.json();
    }).then(function (d) {
      session = {
        access_token: d.access_token,
        refresh_token: d.refresh_token,
        persistent: !!persistent,
        // Set once, at sign-in. Refreshing the token does not restart the 90
        // days, or a worker who opens the app daily would never sign in again.
        saved_at: Date.now()
      };
      saveSession(session, persistent);
    });
  }

  function signOut() {
    closeMenu();
    clearSession();
    session = null; profile = null;
    hide($('appScreen')); hide($('consentScreen')); hide($('passwordScreen'));
    hide($('resetScreen'));
    show($('loginScreen'));
    $('password').value = '';
    prefillLogin();
  }

  // ── Boot ───────────────────────────────────────────────────────────────
  function boot() {
    // Before the session is even looked at. Signing in is itself a call
    // against the deployed database, so a build too old to be trusted
    // with marking is too old to be trusted with logging in — and a
    // coach who gets through the login screen and then hits the gate has
    // been let further in than they should have been.
    checkBuild();
    session = loadSession();
    if (!session || !session.access_token) { show($('loginScreen')); prefillLogin(); return; }
    loadProfile().catch(function () { signOut(); });
  }

  // Asks the database whether this build still works against what is
  // deployed. Fails open, deliberately and in every direction: no signal
  // at the pool is the normal case, and a coach locked out of attendance
  // by a check that could not run would be worse than the fault it
  // guards against. It blocks only on a clear, successful refusal.
  function checkBuild() {
    rpc('client_gate', { p_app: 'attendance', p_build: BUILD })
      .then(function (r) {
        if (r && r.ok === false) blockForUpdate(r);
      })
      .catch(function () { /* offline, or the gate is not installed yet */ });
  }

  // A stale service worker will serve the stale bundle however many times
  // the page is reloaded, so updating means tearing the cache down first.
  function blockForUpdate(r) {
    if ($('buildGate')) return;
    var d = document.createElement('div');
    d.id = 'buildGate';
    d.setAttribute('style',
      'position:fixed;inset:0;z-index:99999;background:#0B2B45;color:#fff;'
      + 'display:flex;flex-direction:column;align-items:center;justify-content:center;'
      + 'gap:16px;padding:28px;text-align:center;font-size:16px;line-height:1.6');
    d.innerHTML =
      '<div style="font-size:40px">\u21bb</div>'
      + '<div style="font-size:19px;font-weight:700">' + esc(r.message || 'This app has been updated.') + '</div>'
      + '<div style="opacity:.75;max-width:30em">This phone is running an older version '
      + 'that no longer matches the office system. Updating takes a few seconds and '
      + 'nothing you have marked is lost.</div>'
      + '<button id="buildGateBtn" style="margin-top:6px;padding:14px 26px;font-size:17px;'
      + 'font-weight:700;border:0;border-radius:12px;background:#38BDF8;color:#06293F">'
      + 'Update now</button>'
      + '<div style="opacity:.5;font-size:12px">this build ' + BUILD
      + ' \u00b7 needs ' + esc(String(r.min_build || '')) + '</div>';
    document.body.appendChild(d);
    $('buildGateBtn').addEventListener('click', function () {
      var btn = $('buildGateBtn');
      btn.disabled = true; btn.textContent = 'Updating\u2026';
      updateNow();
    });
  }

  function updateNow() {
    var done = function () { location.reload(true); };
    var jobs = [];
    try {
      if (window.caches && caches.keys) {
        jobs.push(caches.keys().then(function (ks) {
          return Promise.all(ks.map(function (k) { return caches.delete(k); }));
        }));
      }
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) {
          return Promise.all(rs.map(function (reg) { return reg.unregister(); }));
        }));
      }
    } catch (e) { /* nothing here is worth failing the reload for */ }
    // Reload regardless, and do not wait forever for a cache API that is
    // misbehaving: a reload with a torn-down worker is the point.
    Promise.race([Promise.all(jobs), new Promise(function (r) { setTimeout(r, 2500); })])
      .then(done, done);
  }

  // Nothing back from get_my_profile means two quite different people: a
  // website login that was never meant to open this app, and a crew member
  // whose attendance login has been taken off their record. One sentence
  // for both told neither of them what to do next.
  function explainEmptyProfile() {
    var fallback = 'This login does not open the attendance app. Sign in with your '
                 + 'staff ID — it starts with ss.';
    return rpc('my_login_kind').then(function (kind) {
      if (kind === 'website') {
        throw new Error('That password is right, but this login is for the website. '
          + 'The attendance app needs your own staff ID — it starts with ss — and '
          + 'the password that came with it. Ask the office if you have not been '
          + 'given one yet.');
      }
      if (kind === 'crew') {
        throw new Error('Your crew record is there, but the app could not read it. '
          + 'Tell the office — this one is not your doing.');
      }
      throw new Error('This login is not linked to a crew record. Ask the office to '
        + 'set up your attendance login.');
    }, function () {
      // Older database, or the function is not reachable. Say the useful
      // half rather than nothing.
      throw new Error(fallback);
    });
  }

  function loadProfile() {
    return rpc('get_my_profile').then(function (rows) {
      if (!rows || !rows.length) {
        return explainEmptyProfile();
      }
      profile = rows[0];
      hide($('loginScreen'));
      // The location notice is about being geolocated at a session. Someone
      // with no sessions is never asked for their location, so putting it to
      // them would be theatre.
      if (!isOffice() && !profile.consented_at) { show($('consentScreen')); return; }
      enterApp();
    });
  }

  // How long a worker has to correct a reason, set by the admin.
  var reasonWindowMin = 1440;
  // How long after a session ends the phone still accepts a tap. Its own
  // setting since supabase_attendance_windows.sql, because the office hears
  // about a missing check-out sooner than the coach stops being able to fix
  // it themselves. A database without the column falls back to the alert
  // threshold, which is what this number used to be.
  var checkoutWindowMin = 60;
  // What the server counts as finishing early. Taken from the same setting it
  // uses, so the warning and the record can never disagree. The 10 here is
  // only what is shown before that fetch lands -- but it should be the
  // number that is actually live, or the first paint tells a different
  // story from the second.
  var graceMin = 10;
  function loadSettings() {
    return api('/rest/v1/attendance_settings?select=grace_min,reason_edit_window_min,no_checkout_alert_min,checkout_window_min,timezone')
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        if (rows && rows[0]) {
          if (rows[0].grace_min != null) graceMin = rows[0].grace_min;
          if (rows[0].reason_edit_window_min != null) reasonWindowMin = rows[0].reason_edit_window_min;
          var w = rows[0].checkout_window_min;
          if (w == null) w = rows[0].no_checkout_alert_min;
          if (w != null) checkoutWindowMin = w;
        }
      }).catch(function () {});
  }

  // Offered once per admin-issued password, straight after sign-in, because
  // that is the moment they still have the slip of paper in front of them.
  var pwOffered = false;
  function maybeOfferPasswordChange() {
    if (!profile || !profile.must_change_password || pwOffered) return false;
    pwOffered = true;
    hide($('loginScreen')); hide($('consentScreen')); hide($('appScreen'));
    $('pwUser').value = profile.staff_id || '';
    show($('passwordScreen'));
    return true;
  }

  function enterApp() {
    if (maybeOfferPasswordChange()) return;
    hide($('loginScreen')); hide($('consentScreen')); hide($('passwordScreen'));
    show($('appScreen'));
    $('whoName').textContent = profile.full_name || '';
    $('whoId').textContent = profile.staff_id || (isOffice() ? 'Office' : '');
    $('menuPassword').classList.toggle('hidden', !profile.must_change_password);
    // The tab goes, not just its contents: a button that refuses to open is
    // worse than one that was never there.
    $('apprTab').classList.toggle('hidden', !canApprove());
    // One Classes tab, on whichever side the person actually lives. A crew
    // coach with HR rights would otherwise find the same screen twice.
    $('clsTab').classList.toggle('hidden', isOffice());
    $('clsTabHr').classList.toggle('hidden', !isOffice());

    if (isOffice()) {
      // One side only, so a switch between sides would switch to nothing.
      // Both it and the way back are taken away rather than left to confuse.
      $('hrToggle').classList.add('hidden');
      $('meTab').classList.add('hidden');
      refreshBadges();
      setMode(true);
      return;
    }

    $('hrToggle').classList.toggle('hidden', !canRoster());
    $('hrToggle').textContent = canApprove() ? 'HR' : 'Roster';
    $('meTab').classList.remove('hidden');
    if (canRoster()) refreshBadges();
    loadSettings().then(loadToday);
  }

  // ── Today ──────────────────────────────────────────────────────────────
  var todayShifts = [];

  function loadToday() {
    var date = todayKL();
    $('todayDate').textContent = prettyDate(date);
    $('todayList').innerHTML = '<p class="empty">Loading…</p>';

    var scope = mine();
    if (!scope) { $('todayList').innerHTML = '<p class="empty">No sessions scheduled today.</p>'; return; }
    var q = '/rest/v1/shifts?select=id,shift_date,start_time,end_time,status,late_min,early_min,'
          + 'locations(name),shift_categories(name)'
          + '&shift_date=eq.' + date + scope + '&order=start_time.asc';

    Promise.all([
      api(q).then(function (r) { return r.ok ? r.json() : []; }),
      rpc('get_my_shift_buddies', { p_date: date }).catch(function () { return []; }),
      loadMyAlerts()
    ]).then(function (res) {
      todayShifts = res[0] || [];
      var buddies = res[1] || [];
      myAlerts = res[2] || [];
      // Anything still OPEN that is not on today's list. Not just the ones
      // waiting on a reason: an alert nobody has settled is unfinished
      // whichever side it is waiting on, and a coach should be able to see
      // that their absence last Tuesday is still hanging rather than
      // discover it in a pay run.
      var todayIds = todayShifts.map(function (x) { return x.id; });
      var earlierIds = [];
      myAlerts.forEach(function (a) {
        if (a.status !== 'open' || !ALERT_ASK[a.type]) return;
        if (todayIds.indexOf(a.shift_id) >= 0) return;
        if (earlierIds.indexOf(a.shift_id) < 0) earlierIds.push(a.shift_id);
      });
      // punch() writes its green confirmation here and then calls this, so
      // rebuilding the box blindly wiped it within the second: the worker
      // taps, sees the line flash, and taps again to be sure it took. Carry
      // it over, above whatever else needs saying.
      var confirmed = $('punchMsg').querySelector('.note.ok');
      $('punchMsg').innerHTML = '';
      if (confirmed) $('punchMsg').insertBefore(confirmed, $('punchMsg').firstChild);

      renderOpenEarlier(earlierIds);

      if (!todayShifts.length) {
        $('todayList').innerHTML = '<p class="empty">No sessions scheduled today.</p>';
        return;
      }
      return loadPunches(todayShifts.map(function (s) { return s.id; }))
        .then(function (punches) { renderToday(todayShifts, punches, buddies); });
    }).catch(function (e) {
      $('todayList').innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
    });
  }

  // THE PILL IS THE WHOLE POINT OF PINNING THEM. A card that merely
  // reappears is a card somebody scrolls past; one that says which side it
  // is waiting on is a card they either act on or stop worrying about.
  function attentionPill(shiftId) {
    if (!openAlerts(shiftId)) return '';
    return needsAction(shiftId)
      ? '<span class="pill p-needs">Needs a reason</span>'
      : '<span class="pill p-withadmin">With your admin</span>';
  }

  // Earlier sessions carrying an open alert, drawn under today's list.
  // Deliberately NOT the Today card: the punch buttons on that card are
  // dead for a session whose window shut hours ago, and a dead button is
  // worse than no button.
  function renderOpenEarlier(ids) {
    var wrap = $('openEarlier'), box = $('openEarlierList');
    if (!wrap || !box) return;
    if (!ids.length) { wrap.classList.add('hidden'); box.innerHTML = ''; return; }
    wrap.classList.remove('hidden');
    box.innerHTML = '<p class="empty">Loading…</p>';
    api('/rest/v1/shifts?select=id,shift_date,start_time,end_time,status,late_min,'
        + 'early_min,remark,locations(name)&id=in.(' + ids.join(',') + ')'
        + '&order=shift_date.desc,start_time.desc')
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        if (!rows.length) { wrap.classList.add('hidden'); box.innerHTML = ''; return; }
        box.innerHTML = rows.map(openEarlierCard).join('');
        wireExplain(box);
        startCountdowns();
      })
      .catch(function (e) {
        box.innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
      });
  }
  function openEarlierCard(s) {
    var bits = [];
    if (s.late_min)  bits.push('Late ' + s.late_min + ' min');
    if (s.early_min) bits.push('Left early ' + s.early_min + ' min');
    if (s.remark)    bits.push('Admin note: ' + s.remark);
    return ''
      + '<div class="card s-' + esc(s.status) + outcomeCls(s.id) + '">'
      +   '<div class="time">' + esc(prettyDate(s.shift_date)) + '</div>'
      +   '<div class="loc">' + esc(prettyTime(s.start_time)) + ' \u2013 '
      +     esc(prettyTime(s.end_time)) + ' \u00b7 '
      +     esc((s.locations && s.locations.name) || '') + '</div>'
      +   (bits.length ? '<div class="meta">' + esc(bits.join(' \u00b7 ')) + '</div>' : '')
      +   '<div style="margin-top:8px"><span class="pill p-' + esc(s.status) + '">'
      +     esc(statusLabel(s.status)) + '</span> ' + attentionPill(s.id) + '</div>'
      +   explainBox(s)
      + '</div>';
  }

  // Anything of theirs still awaiting a decision. RLS already limits this to
  // the signed-in worker's own rows.
  var myAlerts = [];
  // Every worker-side read is narrowed to the signed-in crew member by
  // hand. RLS is a floor, not a view: shifts carries both a worker policy
  // and an admin-reads-everything policy, and policies are OR'd — so the
  // moment the person holding the phone is also an administrator, "give me
  // today's shifts" means everybody's. That is how a manager opened Today
  // and found another instructor's sessions on it.
  function mine() {
    return profile && profile.crew_id
      ? '&crew_id=eq.' + encodeURIComponent(profile.crew_id)
      : null;
  }

  // THE SETTLED ONES TOO, not just the open ones. A coach who explained
  // something and had it accepted saw nothing change: the card kept the
  // amber it was raised with, so "with your admin now" was the last thing
  // they ever heard about it. alerts_worker_read already lets them read
  // their own rows, settled included, so this needs no SQL.
  function loadMyAlerts() {
    var scope = mine();
    if (!scope) return Promise.resolve([]);
    var base = '/rest/v1/alerts?select=id,shift_id,type,status,worker_reason,'
      + 'worker_reason_code,worker_reason_at,pay_treatment,resolution_action,'
      + 'resolved_at,remark,resolved_by_name';
    var tail = scope + '&order=raised_at.desc&limit=200';
    return getAlerts(base + ',leave_type_id,leave_types(label)' + tail, base + tail);
  }

  function loadPunches(ids) {
    if (!ids.length) return Promise.resolve([]);
    var scope = mine();
    if (!scope) return Promise.resolve([]);
    var q = '/rest/v1/punches?select=shift_id,type,punched_at,accepted,distance_m,inside_fence,lat,lng'
          + '&accepted=is.true' + scope + '&shift_id=in.(' + ids.join(',') + ')';
    return api(q).then(function (r) { return r.ok ? r.json() : []; });
  }

  function renderToday(shifts, punches, buddies) {
    var byShift = {};
    punches.forEach(function (p) {
      byShift[p.shift_id] = byShift[p.shift_id] || {};
      byShift[p.shift_id][p.type] = p;
    });
    var buddyBy = {};
    buddies.forEach(function (b) {
      (buddyBy[b.shift_id] = buddyBy[b.shift_id] || []).push(b.buddy_name);
    });

    $('todayList').innerHTML = shifts.map(function (s) {
      var p = byShift[s.id] || {};
      var stage = buttonStage(s, p);
      var loc = (s.locations && s.locations.name) || 'Location';
      var cat = (s.shift_categories && s.shift_categories.name) || '';
      var mates = buddyBy[s.id] || [];

      var meta = [];
      if (p['in'])  meta.push('Checked in ' + fmtClock(p['in'].punched_at));
      if (p['out']) meta.push('Checked out ' + fmtClock(p['out'].punched_at));
      if (s.late_min)  meta.push('Late ' + s.late_min + ' min');
      if (s.early_min) meta.push('Left early ' + s.early_min + ' min');
      if (mates.length) meta.push('Also scheduled here: ' + mates.join(', '));

      // Blue to start, green once they are in and the only thing left is to
      // check out, grey when the session is done. The colour alone tells a
      // worker where they are in the session from across the pool deck.
      var btn = stage === 'done'      ? '<button class="btn done" disabled>Done</button>'
              : CLOSED_NOTE[stage]  ? '<div class="closed-note">' + esc(CLOSED_NOTE[stage]) + '</div>'
              : '<button class="btn' + (stage === 'out' ? ' go' : '') + '"'
                + ' data-punch="' + s.id + '" data-type="' + stage + '">'
                + (stage === 'in' ? 'Check in' : 'Check out') + '</button>';

      return ''
        + '<div class="card s-' + esc(s.status) + outcomeCls(s.id) + '" id="card-' + esc(s.id) + '">'
        +   '<div class="time">' + esc(prettyTime(s.start_time)) + ' – ' + esc(prettyTime(s.end_time))
        +     (cat ? '<span class="tag">' + esc(cat) + '</span>' : '') + '</div>'
        +   '<div class="loc">' + esc(loc) + '</div>'
        +   '<div class="meta">' + esc(meta.join(' · ')) + '</div>'
        +   (p['in'] ? proofLine(p['in'], loc) : '')
        +   '<div style="margin-top:8px"><span class="pill p-' + esc(s.status) + '">'
        +     esc(statusLabel(s.status)) + '</span></div>'
        +   outcomeLine(s.id)
        +   explainBox(s)
        +   btn
        + '</div>';
    }).join('');

    Array.prototype.forEach.call($('todayList').querySelectorAll('[data-punch]'), function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-punch'), type = b.getAttribute('data-type');
        var sh = shiftById(id);
        var left = sh ? Math.round(-minutesPastEnd(sh)) : 0;
        // A session that is still running should not end on one tap. Checking
        // out on time goes straight through — the friction belongs only where
        // the mistake costs something.
        if (type === 'out' && left > graceMin) { confirmEarlyOut(b, id, left); return; }
        punch(id, type, b);
      });
    });

    wireExplain($('todayList'));
    startCountdowns();
  }

  // Shows the worker the same evidence the admin sees: where the check-in was
  // taken and whether it fell inside the pool's area. Green means it counted.
  function proofLine(punch, locName) {
    if (punch.lat == null || punch.lng == null) return '';
    var ok = punch.inside_fence !== false;
    var dist = punch.distance_m == null ? ''
      : (punch.distance_m >= 1000 ? (punch.distance_m / 1000).toFixed(1) + ' km'
                                  : Math.round(punch.distance_m) + ' m');
    return '<div class="proof ' + (ok ? 'ok' : 'bad') + '">'
      + '<span class="tick">' + (ok ? '✓' : '✗') + '</span> '
      + esc(dist ? dist + ' from ' + locName : locName)
      + '<span class="ll">' + esc(Number(punch.lat).toFixed(6) + ', ' + Number(punch.lng).toFixed(6)) + '</span>'
      + '</div>';
  }

  // Being late is something only the person who was late can explain. Rather
  // than an admin chasing them for it, they write it here and the admin only
  // decides whether it stands.
  // A short, neutral list. A long menu of excuses invites picking the softest
  // one; the pay decision stays with the admin either way. "Forgot to tap" is
  // offered only where a punch was genuinely missed, never for an absence.
  var REASONS = {
    sick:      'Unwell',
    family:    'Family emergency',
    transport: 'Transport or traffic',
    venue:     'Pool or venue problem',
    forgot:    'Forgot to tap',
    other:     'Something else'
  };
  // No geofence entry: a check-in from the wrong place is refused outright,
  // and the worker is told so at the moment they tap. Asking them afterwards
  // to explain a thing that never happened invites an excuse for an event
  // with no record — the refusal itself is the record, and it is the admin's
  // to look at.
  var REASON_SETS = {
    late:        ['transport','family','sick','venue','other'],
    early_leave: ['sick','family','venue','other'],
    absent:      ['sick','family','transport','other'],
    no_checkin:  ['forgot','transport','sick','family','other'],
    no_checkout: ['forgot','venue','other']
  };

  var ALERT_ASK = {
    late:        'You were marked late.',
    early_leave: 'You left before the session ended.',
    absent:      'You were marked absent.',
    no_checkin:  'No check-in was recorded.',
    no_checkout: 'No check-out was recorded.'
  };
  // The one place that decides whether a session is still waiting on the
  // worker. The banner and the box used to answer this separately and
  // disagreed. Answering with a single tap sets worker_reason_code and
  // leaves worker_reason null, so History showed the box answered and
  // locked while the banner went on asking for a reason that could no
  // longer be given. A kind of alert the worker is never shown — a
  // refused check-in — counted towards it too, and nothing in the app
  // could ever clear it.
  function needsReason(a) {
    return !!ALERT_ASK[a.type] && !a.worker_reason && !a.worker_reason_code;
  }
  // OPEN ONLY. myAlerts now carries settled rows as well, and a reason box
  // on a settled alert is a box whose Send button the server refuses with
  // "your admin has already reviewed this" -- an offer that cannot work.
  function alertsFor(shiftId) {
    return myAlerts.filter(function (a) {
      return a.shift_id === shiftId && a.status === 'open' && ALERT_ASK[a.type];
    });
  }
  // Still waiting on THEM, as opposed to waiting on the office. Drives the
  // pill on the card and whether an earlier session is pinned to Today.
  function needsAction(shiftId) {
    return alertsFor(shiftId).some(needsReason);
  }
  function openAlerts(shiftId) {
    return alertsFor(shiftId).length;
  }

  // WHY A BOX IS SHUT, IN THE PARAMETER THAT SHUT IT.
  //
  // There are exactly two ways to lose the right to write a reason, and a
  // coach standing at a poolside is owed the real one. "Locked in. With
  // your admin now." was true of both and explained neither -- somebody
  // who had been reviewed in ten minutes read it as the clock running
  // out, and somebody whose day had passed read it as the office having
  // decided, which nobody had.
  //
  // The database raises these as its own two refusals, in the same order:
  // status <> 'open', then the window. This says the same thing before
  // they tap rather than after.
  function lockedBecause(a) {
    if (a.status !== 'open')
      return 'Your admin has reviewed this. It is closed.';
    return 'The ' + windowText() + ' to change your reason has passed. '
         + 'What you wrote stands, and it is with your admin.';
  }

  // ── What the admin decided, in the colour of the card ──────────────────
  // Anthony's rule, and it is about a coach being able to stop wondering:
  //
  //   something still open          amber   -- nobody has looked yet
  //   settled, no deduction         green   -- accepted, nothing lost
  //   settled with a deduction      red     -- this one cost you
  //
  // An open alert outranks a settled one on the same session: if two things
  // went wrong and only one has been dealt with, the session is still
  // waiting. And a deduction outranks an acceptance, for the same reason --
  // the worse news is the one that must not be hidden by the better.
  function alertOutcome(shiftId) {
    var list = myAlerts.filter(function (a) { return a.shift_id === shiftId; });
    if (!list.length) return null;
    if (list.some(function (a) { return a.status === 'open'; }))
      return { state: 'waiting', cls: 'o-waiting', label: 'With your admin' };

    // NEITHER OF THESE IS A PAY DECISION, and reading them as one is
    // worse than saying nothing. An absence turned into medical leave
    // settles with no deduction, so it used to come back to the coach as
    // "Reviewed - no deduction" -- which is true, and tells them nothing
    // about the thing that actually happened to their day. The same for
    // a roster corrected after they could not tap out.
    var leave = list.filter(function (a) {
      return a.resolution_action === 'marked_as_leave'; })[0];
    if (leave) return { state: 'leave', cls: 'o-leave',
      label: 'Recorded as '
        + ((leave.leave_types && leave.leave_types.label) || 'leave').toLowerCase()
          .replace(/^./, function (c) { return c.toUpperCase(); }),
      note: leave.remark || '', by: leave.resolved_by_name || '' };
    var fixed = list.filter(function (a) {
      return a.resolution_action === 'roster_corrected'; })[0];
    if (fixed) return { state: 'fixed', cls: 'o-fixed',
      label: 'Roster corrected', note: fixed.remark || '',
      by: fixed.resolved_by_name || '' };
    var docked = list.filter(function (a) {
      return a.pay_treatment === 'full' || a.pay_treatment === 'half';
    })[0];
    if (docked) return { state: 'docked', cls: 'o-docked',
      label: docked.pay_treatment === 'full' ? 'Reviewed — full deduction'
                                             : 'Reviewed — half deduction',
      note: docked.remark || '', by: docked.resolved_by_name || '' };
    var ok = list[0];
    return { state: 'accepted', cls: 'o-accepted', label: 'Reviewed — no deduction',
             note: ok.remark || '', by: ok.resolved_by_name || '' };
  }

  // The line under the card that says it, so the colour is never the only
  // carrier. Somebody colour-blind, or looking at a phone in sunlight at a
  // poolside, gets the same answer.
  function outcomeLine(shiftId) {
    var o = alertOutcome(shiftId);
    if (!o || o.state === 'waiting') return '';
    return '<div class="outcome ' + o.cls + '">' + esc(o.label)
      + (o.by ? ' · by ' + esc(o.by) : '')
      + (o.note ? ' · <i>' + esc(o.note) + '</i>' : '') + '</div>';
  }
  // The class the card carries. Null leaves the session's own status to
  // decide, which is right where no alert was ever raised.
  function outcomeCls(shiftId) {
    var o = alertOutcome(shiftId);
    return o ? ' ' + o.cls : '';
  }
  // Seconds left to correct a reason, from the moment it was first saved.
  function secondsLeft(a) {
    if (!a.worker_reason_at) return reasonWindowMin * 60;
    var gone = (Date.now() - new Date(a.worker_reason_at).getTime()) / 1000;
    return Math.max(0, Math.round(reasonWindowMin * 60 - gone));
  }
  function mmss(sec) {
    var m = Math.floor(sec / 60), r = sec % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  // mm:ss was right at two minutes and is nonsense at twenty-four hours --
  // "1439:58" is not a thing anybody reads as a day. Coarse units until the
  // last hour, then the seconds matter again.
  function leftText(sec) {
    if (sec >= 7200) {
      var h = Math.round(sec / 3600);
      return h >= 24 && h % 24 === 0 ? (h / 24) + (h === 24 ? ' day' : ' days')
                                     : h + ' hours';
    }
    if (sec >= 3600) {
      var hh = Math.floor(sec / 3600), mm = Math.round((sec % 3600) / 60);
      return hh + 'h ' + mm + 'm';
    }
    return mmss(sec);
  }
  // The same span said as a length of time rather than a countdown.
  function windowText() {
    var m = reasonWindowMin;
    if (m % 1440 === 0 && m >= 1440) { var d = m / 1440; return d + (d === 1 ? ' day' : ' days'); }
    if (m % 60 === 0 && m >= 60) { var h = m / 60; return h + (h === 1 ? ' hour' : ' hours'); }
    return m + ' minutes';
  }

  function explainBox(s) {
    var list = alertsFor(s.id);
    if (!list.length) return '';
    return list.map(function (a) {
      var ask = esc(ALERT_ASK[a.type] || 'Needs an explanation.');

      if (needsReason(a)) {
        // URGED, not merely offered. Nothing here is refused yet -- a first
        // reason can be given at any time while the alert is open, however
        // old it is -- so the only honest pressure is what it costs to say
        // nothing, which is that the office decides without them.
        return '<div class="explain needed" data-alert="' + esc(a.id) + '">'
          + '<div class="ask">' + ask + '</div>'
          + '<div class="urge">Tell us what happened. Until you do, your admin '
          + 'reviews this without your side of it.</div>'
          + reasonChips(a)
          + '<textarea class="reason" rows="2" placeholder="Anything to add? (optional)"></textarea>'
          + '<button class="btn small-btn" data-send="' + esc(a.id) + '">Send reason</button>'
          + '<div class="hint">You can change it for ' + windowText()
          + ' after sending \u2014 or until your admin reviews it, whichever comes '
          + 'first.</div>'
          + '</div>';
      }

      var left = secondsLeft(a);
      var said = [REASONS[a.worker_reason_code], a.worker_reason].filter(Boolean).join(' — ');
      // Green while it can still be changed, grey once it cannot. An expired
      // box used to keep the colour of something still in play, which read as
      // "we are waiting on you" when nothing more was possible.
      return '<div class="explain ' + (left > 0 ? 'done' : 'locked') + '" data-alert="' + esc(a.id) + '">'
        + '<div class="ask">' + ask + '</div>'
        + '<div class="said">You said: <i>' + esc(said) + '</i></div>'
        + (left > 0
            ? '<button class="btn small-btn edit" data-edit="' + esc(a.id) + '">Change</button>'
              + '<div class="hint">Locked in <b data-countdown="' + esc(a.id) + '">'
              + leftText(left) + '</b></div>'
            : '<div class="hint">🔒 ' + esc(lockedBecause(a)) + '</div>')
        + '</div>';
    }).join('');
  }

  // One tap is the whole interaction for most people; the text box is there
  // for when it is not.
  function reasonChips(a, selected) {
    var codes = REASON_SETS[a.type] || ['other'];
    return '<div class="chips">' + codes.map(function (c) {
      return '<button type="button" class="chip' + (c === selected ? ' on' : '') + '"'
        + ' data-code="' + c + '">' + esc(REASONS[c]) + '</button>';
    }).join('') + '</div>';
  }

  // Swap the box back to an editable field, keeping what they wrote.
  function startEdit(id) {
    var a = myAlerts.filter(function (x) { return x.id === id; })[0];
    if (!a) return;
    var box = document.querySelector('.explain[data-alert="' + id + '"]');
    if (!box) return;
    box.classList.remove('done');
    box.innerHTML = '<div class="ask">' + esc(ALERT_ASK[a.type] || 'Needs an explanation.') + '</div>'
      + reasonChips(a, a.worker_reason_code)
      + '<textarea class="reason" rows="2"></textarea>'
      + '<button class="btn small-btn" data-send="' + esc(id) + '">Save change</button>'
      + '<div class="hint">Locked in <b data-countdown="' + esc(id) + '">'
      + leftText(secondsLeft(a)) + '</b></div>';
    var ta = box.querySelector('textarea');
    ta.value = a.worker_reason || '';
    ta.focus();
    wireExplain(box);
    // Without this the countdown in a reopened box stood still and the Save
    // button stayed live past the window — the server refused it, which is
    // the right answer given far too late.
    startCountdowns();
  }

  // One ticker for the whole screen: updates every countdown and, at zero,
  // reloads so the box settles into its locked state.
  var countdownTimer = null;
  function startCountdowns() {
    if (countdownTimer) clearInterval(countdownTimer);
    if (!document.querySelector('[data-countdown]')) return;
    // Every second only matters near the end of the window. At twenty-four
    // hours the text does not change for a minute at a time, and a phone in
    // somebody's pocket should not be repainting it sixty times a minute.
    var soonest = Infinity;
    Array.prototype.forEach.call(document.querySelectorAll('[data-countdown]'), function (el) {
      var a0 = myAlerts.filter(function (x) { return x.id === el.getAttribute('data-countdown'); })[0];
      if (a0) soonest = Math.min(soonest, secondsLeft(a0));
    });
    countdownTimer = setInterval(function () {
      var any = false;
      Array.prototype.forEach.call(document.querySelectorAll('[data-countdown]'), function (el) {
        var a = myAlerts.filter(function (x) { return x.id === el.getAttribute('data-countdown'); })[0];
        if (!a) return;
        var left = secondsLeft(a);
        el.textContent = leftText(left);
        if (left > 0) any = true;
      });
      if (!any) { clearInterval(countdownTimer); countdownTimer = null; loadToday(); }
    }, soonest > 3600 ? 30000 : 1000);
  }

  // ── Leave ──────────────────────────────────────────────────────────────
  var leaveBalances = [], leaveRequests = [], leaveFormOpen = false;

  var LV_STATUS = { pending:'Pending', approved:'Approved',
                    rejected:'Not approved', cancelled:'Withdrawn' };

  function fmtLeaveDate(d) {
    if (!d) return '';
    try {
      return new Intl.DateTimeFormat('en-GB',
        { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' })
        .format(new Date(d + 'T00:00:00+08:00'));
    } catch (e) { return d; }
  }
  function leaveRange(r) {
    return r.start_date === r.end_date
      ? fmtLeaveDate(r.start_date)
      : fmtLeaveDate(r.start_date) + ' – ' + fmtLeaveDate(r.end_date);
  }
  function daysBetween(a, b) {
    if (!a || !b) return 0;
    var d1 = new Date(a + 'T00:00:00+08:00'), d2 = new Date(b + 'T00:00:00+08:00');
    return Math.round((d2 - d1) / 86400000) + 1;
  }
  function todayISO() { return todayKL(); }

  function loadLeave() {
    $('leaveBalances').innerHTML = '<p class="empty">Loading…</p>';
    return Promise.all([
      rpc('get_my_leave_balances').catch(function () { return []; }),
      api('/rest/v1/leave_requests?select=id,leave_type_id,start_date,end_date,days,reason,'
        + 'status,document_path,applied_at,decision_note' + (mine() || '&id=is.null')
        + '&order=applied_at.desc')
        .then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; })
    ]).then(function (res) {
      leaveBalances = res[0] || [];
      leaveRequests = res[1] || [];
      renderLeave();
    });
  }

  function renderLeave() {
    var box = $('leaveBalances');
    if (!leaveBalances.length) {
      box.innerHTML = '<div class="note info">Your leave allowance has not been set up yet. '
        + 'Your admin enters it, and it will appear here.</div>';
    } else {
      box.innerHTML = leaveBalances.map(function (b) {
        var left = Number(b.days_available);
        // Unpaid leave has no ceiling, so "0 left" would read as "you may not
        // apply" — the opposite of the truth.
        var uncapped = b.cap_days == null && Number(b.days_given) === 0;
        var cls = uncapped ? ' free' : left < 0 ? ' over' : left === 0 ? ' none' : '';
        var bits = uncapped
          ? [Number(b.days_used).toFixed(0) + ' taken', 'no limit']
          : [Number(b.days_given).toFixed(0) + ' given',
             Number(b.days_used).toFixed(0) + ' taken'];
        if (b.is_paid === false && !uncapped) bits.push('unpaid');
        // Days carried in when they were ported across. Without this a
        // worker sees days taken with no applications behind them and has
        // no way to tell whether it is right.
        var before = Number(b.days_before || 0);
        if (before > 0) bits.push(before.toFixed(0) + ' before this app');
        return '<div class="lv-bal">'
          + '<div class="name">' + esc(b.label) + '</div>'
          + '<div class="left' + cls + '">'
          +   (uncapped ? 'No limit' : left.toFixed(left % 1 ? 1 : 0) + '<small>left</small>')
          + '</div>'
          + '<p class="sub">' + esc(bits.join(' · ')) + '</p>'
          + '</div>';
      }).join('');
    }

    var list = $('leaveList');
    if (!leaveRequests.length) {
      list.innerHTML = '<p class="empty">You have not applied for any leave.</p>';
      return;
    }
    var typeLabel = {};
    leaveBalances.forEach(function (b) { typeLabel[b.leave_type_id] = b.label; });
    list.innerHTML = leaveRequests.map(function (r) {
      // Theirs to withdraw while it is still ahead of them.
      var canCancel = (r.status === 'pending')
        || (r.status === 'approved' && r.start_date > todayISO());
      return '<div class="lv-req st-' + esc(r.status) + '">'
        + '<div class="top"><div class="kind">' + esc(typeLabel[r.leave_type_id] || 'Leave') + '</div>'
        +   '<span class="lv-pill">' + esc(LV_STATUS[r.status] || r.status) + '</span></div>'
        + '<div class="when">' + esc(leaveRange(r)) + ' · '
        +   esc(Number(r.days).toFixed(Number(r.days) % 1 ? 1 : 0))
        +   ' day' + (Number(r.days) === 1 ? '' : 's') + '</div>'
        + (r.reason ? '<div class="why">' + esc(r.reason) + '</div>' : '')
        + (r.document_path ? '<div class="why">📎 Document attached</div>' : '')
        + (r.decision_note ? '<div class="note info">Your admin said: ' + esc(r.decision_note) + '</div>' : '')
        + (canCancel
            ? '<button class="btn small-btn" data-cancel="' + esc(r.id) + '"'
              + ' style="background:var(--slate-tx)">Withdraw</button>'
            : '')
        + '</div>';
    }).join('');

    Array.prototype.forEach.call(list.querySelectorAll('[data-cancel]'), function (b) {
      b.addEventListener('click', function () {
        b.disabled = true; b.textContent = 'Withdrawing…';
        rpc('cancel_my_leave', { p_request_id: b.getAttribute('data-cancel') })
          .then(loadLeave)
          .catch(function (e) {
            b.disabled = false; b.textContent = 'Withdraw';
            leaveNote(e.message, true);
          });
      });
    });
  }

  function leaveNote(msg, bad) {
    $('leaveMsg').innerHTML = msg
      ? '<div class="note ' + (bad ? 'err' : 'ok') + '">' + esc(msg) + '</div>' : '';
  }

  // A photo of an MC off a phone is several megabytes of detail nobody needs.
  // Long edge 1600px and JPEG quality 0.82 keeps a certificate readable at a
  // fraction of the size — which matters on a pool deck with one bar of signal.
  function shrinkImage(file) {
    return new Promise(function (resolve, reject) {
      if (!/^image\//.test(file.type)) return resolve(file);   // a PDF goes as-is
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        URL.revokeObjectURL(url);
        var max = 1600, w = img.width, h = img.height;
        if (w > max || h > max) {
          if (w >= h) { h = Math.round(h * max / w); w = max; }
          else        { w = Math.round(w * max / h); h = max; }
        }
        var c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        c.toBlob(function (blob) {
          resolve(blob ? new File([blob], 'doc.jpg', { type: 'image/jpeg' }) : file);
        }, 'image/jpeg', 0.82);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That image could not be read.')); };
      img.src = url;
    });
  }

  // Into the worker's own folder. The bucket is private and the policy keys on
  // the folder name, so a path outside their own crew id is refused server-side.
  function uploadLeaveDoc(file) {
    return shrinkImage(file).then(function (small) {
      var ext = small.type === 'application/pdf' ? 'pdf' : 'jpg';
      var path = profile.crew_id + '/' + Date.now() + '.' + ext;
      return fetch(cfg.supabaseUrl + '/storage/v1/object/leave-docs/' + path, {
        method: 'POST',
        headers: {
          'apikey': cfg.supabaseAnonKey,
          'Authorization': 'Bearer ' + (session && session.access_token),
          'Content-Type': small.type || 'image/jpeg'
        },
        body: small
      }).catch(asOffline).then(function (r) {
        if (!r.ok) return r.text().then(function (t) { throw new Error(readableError(t, 'Could not upload that.')); });
        return path;
      });
    });
  }

  function openLeaveForm() {
    if (leaveFormOpen) return;
    leaveFormOpen = true;
    leaveNote('');
    $('leaveApplyBtn').classList.add('hidden');

    var opts = leaveBalances.map(function (b) {
      var free = b.cap_days == null && Number(b.days_given) === 0;
      return '<option value="' + esc(b.code) + '" data-doc="' + (b.requires_document ? '1' : '')
        + '" data-free="' + (free ? '1' : '')
        + '" data-left="' + esc(b.days_available) + '">' + esc(b.label) + '</option>';
    }).join('');

    var form = document.createElement('div');
    form.className = 'lv-form';
    form.id = 'leaveForm';
    form.innerHTML =
        '<label for="lvType">Kind of leave</label>'
      + '<select id="lvType">' + opts + '</select>'
      + '<div class="row"><div><label for="lvFrom">First day</label>'
      +   '<input type="date" id="lvFrom" value="' + todayISO() + '" /></div>'
      +   '<div><label for="lvTo">Last day</label>'
      +   '<input type="date" id="lvTo" value="' + todayISO() + '" /></div></div>'
      + '<label for="lvWhy">Reason (optional)</label>'
      + '<textarea id="lvWhy" rows="2" placeholder="Anything your admin should know"></textarea>'
      + '<div id="lvDoc"></div>'
      + '<div id="lvWarn"></div>'
      + '<button class="btn" id="lvSend" style="margin-top:12px">Send application</button>'
      + '<button class="btn ghost" id="lvClose" style="margin-top:8px">Cancel</button>';
    $('leaveApplyBtn').parentNode.insertBefore(form, $('leaveMsg'));

    var docFile = null;
    function refresh() {
      var sel = $('lvType'), opt = sel.options[sel.selectedIndex];
      var needsDoc = opt && opt.getAttribute('data-doc') === '1';
      var left = opt ? Number(opt.getAttribute('data-left')) : 0;
      var days = daysBetween($('lvFrom').value, $('lvTo').value);

      $('lvDoc').innerHTML = needsDoc
        ? '<div class="lv-doc"><b>A photo is required for this.</b> '
          + 'Your MC or the certificate — a clear photo is enough.'
          + '<input type="file" id="lvFile" accept="image/*,application/pdf" capture="environment" />'
          + '<div id="lvThumb"></div></div>'
        : '';
      if (needsDoc) {
        $('lvFile').addEventListener('change', function (e) {
          docFile = e.target.files[0] || null;
          $('lvThumb').innerHTML = docFile && /^image\//.test(docFile.type)
            ? '<img class="thumb" src="' + URL.createObjectURL(docFile) + '" alt="" />' : '';
        });
      } else { docFile = null; }

      // Over the allowance is allowed through — a hospital stay does not stop
      // because the allowance did. It says so rather than refusing.
      var noCeiling = opt && opt.getAttribute('data-free') === '1';
      $('lvWarn').innerHTML = (days > 0 && !noCeiling && left != null && days > left)
        ? '<div class="lv-warn">That is ' + days + ' day' + (days === 1 ? '' : 's')
          + ', and you have ' + left.toFixed(left % 1 ? 1 : 0)
          + ' left. You can still apply — your admin decides.</div>'
        : (days > 0
            ? '<div class="note info" style="margin:10px 0 0">' + days + ' day'
              + (days === 1 ? '' : 's') + '.</div>'
            : '<div class="note err" style="margin:10px 0 0">The last day is before the first.</div>');
    }
    $('lvType').addEventListener('change', refresh);
    $('lvFrom').addEventListener('change', function () {
      if ($('lvTo').value < $('lvFrom').value) $('lvTo').value = $('lvFrom').value;
      refresh();
    });
    $('lvTo').addEventListener('change', refresh);
    refresh();

    $('lvClose').addEventListener('click', closeLeaveForm);
    $('lvSend').addEventListener('click', function () {
      var btn = $('lvSend');
      var sel = $('lvType'), opt = sel.options[sel.selectedIndex];
      var needsDoc = opt && opt.getAttribute('data-doc') === '1';
      var from = $('lvFrom').value, to = $('lvTo').value;
      if (!from || !to || daysBetween(from, to) < 1) { leaveNote('Check the dates.', true); return; }
      if (needsDoc && !docFile) { leaveNote('A photo of your document is needed for this.', true); return; }

      btn.disabled = true; btn.textContent = 'Sending…';
      leaveNote('');
      (needsDoc ? uploadLeaveDoc(docFile) : Promise.resolve(null))
        .then(function (path) {
          return rpc('apply_for_leave', {
            p_type_code: sel.value, p_start: from, p_end: to,
            p_reason: ($('lvWhy').value || '').trim() || null,
            p_document_path: path
          });
        })
        .then(function () {
          closeLeaveForm();
          leaveNote('Sent. Your admin will decide and you will see it here.');
          return loadLeave();
        })
        .catch(function (e) {
          btn.disabled = false; btn.textContent = 'Send application';
          leaveNote(e.message, true);
        });
    });
  }

  function closeLeaveForm() {
    var f = $('leaveForm');
    if (f) f.remove();
    leaveFormOpen = false;
    $('leaveApplyBtn').classList.remove('hidden');
  }

  // ── HR on the phone ────────────────────────────────────────────────────
  // A switch rather than a seventh tab: four things fit a phone's bottom bar
  // legibly, and this app needs four on each side.
  var hrMode = false, hrCrew = [], hrLocations = [], hrCats = [];
  var rsWeekStart = null, rsDay = null, rsShifts = [], rsPunches = [];
  var hrAlerts = [], hrAlertSeg = 'open', apprSeg = 'pending', apprList = [];

  // Calendar arithmetic, not instant arithmetic. The rest of the app is careful
  // to work in the pool's timezone, and getDay()/setDate() quietly use the
  // device's — so a phone set to anything but Malaysia would draw the week
  // from the wrong Monday. Anchoring at noon UTC puts the date far enough from
  // either midnight that no offset can tip it into the day before.
  function mondayOf(iso) {
    var d = new Date(iso + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  function addDaysISO(iso, n) {
    var d = new Date(iso + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function dowShort(iso) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short' })
      .format(new Date(iso + 'T00:00:00+08:00'));
  }
  function dayNum(iso) { return String(Number(iso.slice(8, 10))); }

  // Two separate authorities, deliberately not bundled. A coordinator covering
  // a sick instructor needs the roster and the alerts; they have no business
  // in anybody's medical certificate. is_admin gets the first, is_hr the lot.
  function canRoster() { return !!(profile && (profile.is_hr || profile.is_admin)); }
  function canApprove() { return !!(profile && profile.is_hr); }
  // Somebody from the office: a scheduler account signing in here with the
  // same password they use on the desktop. No crew row, so no sessions of
  // their own — nothing to consent to, nothing to punch, and no "Me" side to
  // switch back to.
  function isOffice() { return !!profile && !profile.crew_id; }

  function setMode(on) {
    hrMode = !!on;
    $('mainNav').classList.toggle('hidden', hrMode);
    $('hrNav').classList.toggle('hidden', !hrMode);
    $('hrToggle').classList.toggle('on', hrMode);
    $('hrToggle').textContent = hrMode ? 'Me' : (canApprove() ? 'HR' : 'Roster');
    showView(hrMode ? 'Roster' : 'Today');
  }

  var ALL_VIEWS = ['Today','Classes','Week','History','Leave','Summary','Roster','Alerts','Approvals'];
  function showView(v) {
    ALL_VIEWS.forEach(function (name) {
      var el = $('view' + name);
      if (el) el.classList.toggle('hidden', name !== v);
    });
    var nav = hrMode ? $('hrNav') : $('mainNav');
    Array.prototype.forEach.call(nav.querySelectorAll('button'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === v);
    });
    if (v === 'Classes')   loadClasses();
    if (v === 'Week')      loadWeek();
    if (v === 'History')   loadHistory();
    if (v === 'Leave')     { closeLeaveForm(); loadLeave(); }
    if (v === 'Summary')   loadSummary();
    if (v === 'Roster')    loadRoster();
    if (v === 'Alerts')    loadHrAlerts();
    if (v === 'Approvals') { if (!canApprove()) { showView('Roster'); return; } loadApprovals(); }
  }

  // Loaded once when HR mode is first opened: the pickers barely change.
  function loadHrRefs() {
    if (hrCrew.length) return Promise.resolve();
    return Promise.all([
      rpc('get_rosterable_crew').catch(function () { return []; }),
      api('/rest/v1/locations?select=id,name,is_active&order=name.asc')
        .then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; }),
      api('/rest/v1/shift_categories?select=id,name,sort_order&order=sort_order.asc')
        .then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; })
    ]).then(function (res) {
      hrCrew = res[0] || [];
      hrLocations = (res[1] || []).filter(function (l) { return l.is_active !== false; });
      hrCats = res[2] || [];
    });
  }

  // ── Classes ────────────────────────────────────────────────────────────
  // Who is in the water, and marking them off. A day strip rather than a
  // second screen: a coach looks ahead a day or two, not at a calendar.
  var clsWeek = null, clsDay = null, clsRows = [], clsBusy = null;

  function loadClasses() {
    if (!clsWeek) { clsWeek = mondayOf(todayKL()); clsDay = todayKL(); }
    if (clsDay < clsWeek || clsDay > addDaysISO(clsWeek, 6)) clsDay = clsWeek;
    $('clsBody').innerHTML = '<p class="empty">Loading…</p>';
    return Promise.all([
      rpc('get_my_session_roster', {
        // The server no longer narrows on this; it is sent because older
        // builds do and the parameter has to stay. Everything in the water
        // they are rostered to comes back.
        p_from: clsWeek, p_to: addDaysISO(clsWeek, 6), p_include_others: true
      }),
      // Beside the roster rather than inside it: get_my_session_roster is
      // a published contract that installed phones call, and adding
      // columns to it means every old build reading a row it does not
      // expect. A database without the grading module answers "function
      // does not exist", which should leave the class list looking
      // exactly as it did.
      //
      // ANYTHING ELSE IS KEPT AND SHOWN. This catch used to swallow
      // every failure alike, and it hid a real one for a day:
      // my_roster_grading asked for a column that does not exist, raised
      // on every call, and the only symptom was a class list with no
      // badges on it. Not installed is a shrug; broken is a sentence on
      // the screen.
      rpc('my_roster_grading', { p_from: clsWeek, p_to: addDaysISO(clsWeek, 6) })
        .catch(function (e) {
          var m = String((e && e.message) || '');
          // "does not exist" alone is not enough, and getting that wrong
          // reproduced the original fault inside the fix: the message
          // that mattered was "column ws.session_date does not exist",
          // which matched and was swallowed as a missing module. Only a
          // missing FUNCTION is the quiet case.
          if (/PGRST202|schema cache|function[^]*does not exist|could not find the function/i.test(m))
            return [];
          return { __err: m || 'The syllabus badges could not be loaded.' };
        })
    ]).then(function (res) {
      clsRows = res[0] || [];
      clsGradeErr = (res[1] && res[1].__err) || '';
      if (clsGradeErr) res[1] = [];
      clsLevels = {};
      (res[1] || []).forEach(function (g) { clsLevels[g.student_id] = g; });
      renderClasses();
    }).catch(function (e) {
      $('clsDays').innerHTML = '';
      $('clsBody').innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
    });
  }

  // student_id -> { program_name, level_no, levels_total }
  var clsLevels = {};
  // Why there are no badges, when the reason is not "nobody is graded".
  var clsGradeErr = '';

  // Rows arrive one per swimmer. The screen is one card per class.
  function clsSessions(day) {
    var out = [], byId = {};
    clsRows.forEach(function (r) {
      if (r.session_date !== day) return;
      var c = byId[r.session_id];
      if (!c) {
        c = byId[r.session_id] = {
          id: r.session_id, date: r.session_date,
          start: r.start_time, end: r.end_time,
          pool: r.pool_name, lesson: r.lesson_type, coaches: r.coach_names,
          mine: !!r.is_mine, off: !!r.is_cancelled,
          training: !!r.is_training, students: []
        };
        out.push(c);
      }
      // A class with nobody in it comes back as one row with null student
      // columns, which is an empty class and not a swimmer.
      if (r.row_id) c.students.push(r);
    });
    return out;
  }

  function creditLine(n) {
    if (n == null) return '';
    n = Number(n);
    if (n < 0)  return Math.abs(n) + (Math.abs(n) === 1 ? ' class owed' : ' classes owed');
    if (n === 0) return 'No credits left';
    return n + (n === 1 ? ' credit left' : ' credits left');
  }

  function renderClasses() {
    var today = todayKL();

    // The strip counts the coach's own classes. Other people's, shown for
    // cover, must not make a quiet day look busy.
    var mineByDay = {};
    clsRows.forEach(function (r) {
      if (!r.is_mine) return;
      (mineByDay[r.session_date] = mineByDay[r.session_date] || {})[r.session_id] = 1;
    });
    var strip = '';
    for (var i = 0; i < 7; i++) {
      var d = addDaysISO(clsWeek, i);
      var n = Object.keys(mineByDay[d] || {}).length;
      strip += '<button data-cday="' + d + '" class="' + (d === clsDay ? 'on' : '')
        + (n ? '' : ' none') + '">' + esc(dowShort(d))
        + '<b>' + esc(dayNum(d)) + '</b>'
        + (n ? '<span class="dot"></span>' : '') + '</button>';
    }
    var endISO = addDaysISO(clsWeek, 6);
    $('clsWkLabel').textContent =
      (clsWeek === mondayOf(today) ? 'This week · ' : '')
      + new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short' })
          .format(new Date(clsWeek + 'T00:00:00+08:00'))
      + ' – ' +
      new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short' })
        .format(new Date(endISO + 'T00:00:00+08:00'));

    $('clsDays').innerHTML = strip;
    Array.prototype.forEach.call($('clsDays').querySelectorAll('[data-cday]'), function (b) {
      b.addEventListener('click', function () {
        clsDay = b.getAttribute('data-cday'); renderClasses();
      });
    });
    var sel = $('clsDays').querySelector('button.on');
    if (sel && sel.scrollIntoView) {
      try { sel.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) {}
    }

    // An empty tab reads as a broken one, so it says why it is empty.
    if (!clsRows.length) {
      // Not a fault, and it should not read as one. A coach can be
      // rostered to a pool with nothing timetabled in it — cover,
      // setting up, a quiet hour — and they still check in and out.
      $('clsBody').innerHTML = '<p class="empty">No classes in your water this week.<br>'
        + 'That is not a problem. You still check in and out as usual — '
        + 'classes appear here when the timetable has some in a pool you '
        + 'are rostered to.</p>';
      return;
    }

    var list = clsSessions(clsDay);
    // By the clock. They are all equally this coach's now, so sorting
    // the timetable's choice to the top would say otherwise — and two
    // classes at three o'clock want to be next to each other.
    list.sort(function (a, b) {
      if (a.start !== b.start) return String(a.start).localeCompare(String(b.start));
      return String(a.pool || '').localeCompare(String(b.pool || ''));
    });

    var html = list.length ? list.map(function (c) { return clsCard(c, today); }).join('')
      : '<p class="empty">Nothing on ' + esc(prettyDate(clsDay)) + '.</p>';

    // Said once, above the list, when the badges failed for a reason
    // that is not "this database has no syllabus module". A class list
    // that is quietly missing something is how a fault lives for a day.
    if (clsGradeErr) {
      html = '<div class="note warn">Syllabus badges are not loading. '
           + 'Attendance below is unaffected.<br><small>' + esc(clsGradeErr)
           + '</small></div>' + html;
    }

    $('clsBody').innerHTML = html;
    wireClsCards(today);
  }

  function clsCard(c, today) {
    // Every class on this screen is one the coach is rostered to at that
    // hour, and the server lets them mark any such class — a squad
    // session may carry three coaches and room for one name. So the only
    // thing that stops marking is the class not having happened.
    var marking = !c.off;
    var closed  = !isOffice() && c.date !== today;

    var head = '<div class="cls-head">'
      + '<div class="cls-what">' + esc(prettyTime(c.start)) + ' – ' + esc(prettyTime(c.end))
      +   '<div class="cls-sub">' + esc(c.lesson) + ' · ' + esc(c.pool)
      // Who the timetable named, always. It is a reference for who was
      // meant to take it, not a statement about who may.
      +     (c.coaches ? '<br>on the timetable: ' + esc(c.coaches) : '') + '</div></div>'
      + (c.off ? '<span class="pill">Did not happen</span>' : '')
      + '</div>';

    var owed = [];
    var body = c.students.length ? c.students.map(function (r) {
      var n = r.credits_left;
      if (marking && n != null && Number(n) <= 0) owed.push(r.student_name);
      var sub = [];
      if (r.is_replacement) {
        sub.push('Replacement' + (r.replacement_from ? ' from ' + r.replacement_from : ''));
      }
      if (n != null) sub.push(creditLine(n));
      // Three coaches marking into one squad session: "already marked"
      // and "already marked by me" are different facts, and only one of
      // them means stop.
      if (r.marked_by && r.attendance_status !== 'pending') sub.push('by ' + r.marked_by);
      var st = r.attendance_status;
      // The badge. A child on a lesson type with no grading programme
      // has none, which is the honest answer rather than "Level 0".
      var g = clsLevels[r.student_id];
      var badge = g
        ? '<button class="lvlbtn" data-grade="' + esc(r.student_id) + '"'
          + ' data-nm="' + esc(r.student_name || '') + '"'
          + ' title="' + esc(g.program_name + ' syllabus — tap to tick a task') + '">'
          + (g.level_no ? esc(stageTag(g.label, g.level_no)) : '—')
          + '<small>/' + esc(String(g.levels_total || '?')) + '</small></button>'
        : '';
      // The whole row opens the syllabus, not only the badge. A coach
      // with a child in front of them taps the name, which is the thing
      // they are looking at; a 40px pill is a small target on a wet
      // phone. Only when there IS a syllabus -- a row that does nothing
      // when tapped is worse than one that never offered.
      return '<div class="stu' + (g ? ' stu-syl' : '') + '"'
        + (g ? ' data-grow="' + esc(r.student_id) + '"'
             + ' data-nm="' + esc(r.student_name || '') + '"' : '') + '>'
        + '<div class="stu-nm">' + esc(r.student_name || '—')
        +   (sub.length ? '<small>' + esc(sub.join(' · ')) + '</small>' : '') + '</div>'
        + badge
        // No "has notes already" badge: that would mean the roster
        // function returning a count, and two files defining it. The
        // history is one tap away inside the pad.
        // Every swimmer on this screen is in water this coach is
        // rostered to, which is exactly what can_note_on_student accepts.
        + (marking
            ? '<button class="notebtn" data-note="' + esc(r.student_id) + '"'
              + ' data-nm="' + esc(r.student_name || '') + '"'
              + ' title="Write a note for the parent">\u270e</button>'
            : '')
        + (marking
            ? '<div class="mk">'
              + '<button data-mk="attended" data-row="' + esc(r.row_id) + '"'
              +   (closed ? ' disabled' : '')
              +   ' class="' + (st === 'attended' ? 'on-here' : '') + '">Here</button>'
              + '<button data-mk="absent" data-row="' + esc(r.row_id) + '"'
              +   (closed ? ' disabled' : '')
              +   ' class="' + (st === 'absent' ? 'on-away' : '') + '">Away</button>'
              + '</div>'
            : (st === 'pending' ? '' : '<span class="tag">' + esc(st) + '</span>'))
        + '</div>';
    }).join('<div class="cls-line"></div>') : '<p class="empty">Nobody in this class.</p>';

    var foot = '';
    // Twenty children is forty taps, and that is not how a register is
    // taken. A school register starts from everybody being here and
    // names the ones who are not. Offered on training programmes only:
    // for a class of four it would be a worse way round.
    var unmarked = c.students.filter(function (r) {
      return (r.attendance_status || 'pending') === 'pending';
    }).length;
    if (marking && !closed && c.training && unmarked > 1) {
      foot += '<div class="cls-foot"><button class="btn" data-allhere="' + esc(c.id) + '"'
        + ' style="width:100%">Mark all ' + unmarked + ' here, then flag who is away</button></div>';
    }
    if (owed.length) {
      foot += '<div class="owed">' + esc(owed.join(', '))
        + (owed.length === 1 ? ' has ' : ' have ')
        + 'no credits left. Mark them as usual — the office will see what is owed.</div>';
    }
    if (marking && closed) {
      foot += '<div class="cls-sub" style="margin-top:8px">'
        + (c.date > today ? 'Marking opens on the day.'
                          : 'That day has closed. Ask the office to change it.') + '</div>';
    }
    // Whoever may mark the swimmers may say the class did not happen —
    // and may say it did after all, which is why this cannot hang off
    // `marking`: that is false once the class is off, and the button to
    // undo would vanish with the thing it undoes.
    if (!closed) {
      foot += '<div class="cls-foot"><button class="linkish" data-off="' + esc(c.id) + '">'
        + (c.off ? 'It did happen after all' : 'This class did not happen') + '</button></div>';
    }


    return '<div class="cls' + (c.mine ? '' : ' notmine') + (c.off ? ' off' : '') + '">'
      + head + '<div class="cls-line"></div>' + body + foot + '</div>';
  }

  // ── Progress notes ───────────────────────────────────────────────────
  // Opened under the swimmer's row rather than in a sheet: the coach is
  // holding a phone at the poolside and wants to see who they are
  // writing about while they write.
  var noteOpenFor = null;

  // ── Ticking off the syllabus ───────────────────────────────────────────
  // Opened from the level badge beside a swimmer's name on the class
  // list, which is where a coach is already looking when they have just
  // watched the child do the thing.
  //
  // Every milestone, not just the next one. Children do not learn in the
  // order a syllabus is written, and a pad that showed only the current
  // level would make a coach who has just seen a level-4 skill either
  // wait or lie.
  var gradeOpenFor = null;
  var gradeSylOpen = false;
  // Which stage inside the pad is unfolded. Eight stages of nine tasks
  // is seventy-two rows, and a pad that opened all of them pushed the
  // rest of the class off the screen. One at a time; null means "the
  // one they are on", worked out when the ladder arrives.
  var gradeOpenLvl = null;

  // ANCHORED TO THE ROW, not to the card. Appended to the card it
  // landed below every name in the class, so a coach tapping the second
  // of five swimmers had to scroll past the other four to find the pad
  // they had just opened, with nothing saying whose it was.
  function openGradePad(studentId, name, anchorRow) {
    var old = $('gradePad');
    if (old) old.remove();
    Array.prototype.forEach.call(document.querySelectorAll('.stu.is-open'),
      function (el) { el.classList.remove('is-open'); });
    if (gradeOpenFor === studentId) { gradeOpenFor = null; return; }
    gradeOpenFor = studentId;
    gradeOpenLvl = null;

    var pad = document.createElement('div');
    pad.className = 'notepad gradepad';
    pad.id = 'gradePad';
    pad.innerHTML = '<div class="cls-sub gradepad-who">'
      + esc(name) + '\u2019s syllabus. Tick what you have seen today.</div>'
      + '<div id="gradeBody"><p class="cls-sub">Loading\u2026</p></div>'
      + '<button class="btn ghost" id="gradeClose" style="margin-top:7px">Close</button>';
    if (anchorRow && anchorRow.parentNode) {
      anchorRow.classList.add('is-open');
      // After the row, so the names below are pushed down and the one
      // being graded stays where the coach's eye already is.
      anchorRow.parentNode.insertBefore(pad, anchorRow.nextSibling);
      // Tap the last name in a class and the pad opens below the fold.
      // Bring the row to the nearest edge of what is on screen rather
      // than leaving the coach to find what they just opened.
      try {
        anchorRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } catch (e) { anchorRow.scrollIntoView(); }
    }

    $('gradeClose').addEventListener('click', function () {
      gradeOpenFor = null;
      if (anchorRow) anchorRow.classList.remove('is-open');
      pad.remove();
    });
    loadGradePad(studentId);
  }

  function loadGradePad(studentId) {
    return rpc('coach_student_grading', { p_student: studentId }).then(function (g) {
      var el = $('gradeBody');
      if (!el) return;
      if (!g || g.ok !== true) {
        el.innerHTML = '<div class="note err">' + esc((g && g.error) || 'Could not read that.') + '</div>';
        return;
      }
      if (g.graded === false) {
        el.innerHTML = '<p class="cls-sub">This swimmer\u2019s lesson type has no '
          + 'syllabus. The office sets that in Settings \u2192 Lesson Types.</p>';
        return;
      }
      // Which stage to unfold first: the lowest one not yet finished,
      // which is where the coach is working. Falling back to the last
      // means a child who has completed the whole ladder opens on the
      // top of it rather than on stage A.
      if (gradeOpenLvl === null) {
        var ms = g.milestones || [], pickLvl = null;
        for (var i = 0; i < ms.length; i++) {
          if ((Number(ms[i].done) || 0) < (Number(ms[i].total) || 0)) { pickLvl = ms[i].level_no; break; }
        }
        if (pickLvl === null && ms.length) pickLvl = ms[ms.length - 1].level_no;
        gradeOpenLvl = pickLvl;
      }
      el.innerHTML = gradePadHtml(g);
      wireGradePad(studentId, g);
    }).catch(function (e) {
      var el = $('gradeBody');
      if (el) el.innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
    });
  }

  // A path beginning with / is served by this site \u2014 the MAS roundels
  // ship with the build. Anything else is a key in the grading-icons
  // bucket, where an icon uploaded in Settings \u2192 Grading goes.
  function iconUrl(p) {
    if (!p) return null;
    if (p.charAt(0) === '/') return p;
    return cfg.supabaseUrl + '/storage/v1/object/public/grading-icons/' + encodeURI(p);
  }
  // Checked where it is written into an attribute, not only where it
  // was stored.
  function hex(c) { return (/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/).test(c || '') ? c : ''; }

  // Black or white, whichever can be read on that colour.
  //
  // A stage colour is chosen to look like the badge a child is given --
  // Starfish is a deep orange, but a syllabus typed in tomorrow may
  // carry a pale yellow, and one hard-coded text colour makes one of
  // the two unreadable. This is the WCAG relative luminance, and 0.179
  // is where the contrast against black overtakes the contrast against
  // white, so the answer is the better of the two by measurement rather
  // than by eye.
  function inkOn(c) {
    var h = hex(c);
    if (!h) return '';
    h = h.slice(1);
    if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1)
                          + h.charAt(2) + h.charAt(2);
    function lin(v) {
      v = parseInt(v, 16) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    var L = 0.2126 * lin(h.slice(0, 2)) + 0.7152 * lin(h.slice(2, 4))
          + 0.0722 * lin(h.slice(4, 6));
    return L > 0.179 ? '#0F172A' : '#FFFFFF';
  }
  function webUrl(u) { return (/^https?:\/\//i).test(u || '') ? u : ''; }

  // What a rung is called. level_no orders the ladder; label is what the
  // child's badge says. On the Swim Passport stage "1" is the third
  // rung, because A and B come first, so printing the ordinal beside a
  // sticker reading "Learn to Swim 1" is a year of questions.
  function stageWord(label, levelNo) {
    if (label) return 'Stage ' + label;
    return levelNo ? 'Level ' + levelNo : '';
  }
  // The short form, for the pill on a class list.
  function stageTag(label, levelNo) {
    return label ? String(label) : 'L' + levelNo;
  }

  function gradePadHtml(g) {
    var out = '<div class="cls-sub" style="margin-bottom:8px"><b>' + esc(g.program.name) + '</b>'
      + ' \u00b7 ' + (g.level
          ? esc(stageWord((g.milestones || []).reduce(function (a, m) {
              return m.level_no === g.level ? m.label : a; }, null), g.level))
          : 'no level yet')
      + ' of ' + esc(String(g.levels_total)) + '</div>';

    // With bands, the band leads and the count is the band's — it is
    // what a coach says to a parent at the rail. The stage stays:
    // replacing it with the band would cost the one fact the pad is
    // open to establish. The programme name goes, because the syllabus
    // line underneath already carries it.
    if (g.band) {
      out = '<div class="cls-sub" style="margin-bottom:8px"><b>' + esc(g.band.name) + '</b>'
        + ' \u00b7 ' + (g.level
            ? esc(stageWord((g.milestones || []).reduce(function (a, m) {
                return m.level_no === g.level ? m.label : a; }, null), g.level))
            : 'no stage yet')
        + ' \u00b7 ' + g.band.done + ' of ' + g.band.total + '</div>';
    }

    var s = g.program.syllabus;
    if (s) {
      var line = [s.body, s.name].filter(Boolean).join(' \u00b7 ');
      if (s.version) line += (line ? ' ' : '') + 'v' + s.version;
      var surl = webUrl(s.url);
      var more = !!(s.note || surl);
      // Marker first: trailing, it orphans onto a second line as soon as
      // the syllabus name is long, which this one is.
      out += '<button type="button" class="gsyl"' + (more ? ' data-syl="1"' : '') + '>'
        + (more ? '<i>' + (gradeSylOpen ? '\u2212' : 'i') + '</i>' : '')
        + esc(line || 'About this syllabus') + '</button>';
      if (more && gradeSylOpen) {
        out += '<div class="gsylnote">' + esc(s.note || '')
          + (surl ? ' <a href="' + esc(surl) + '" target="_blank" rel="noopener">'
                  + 'Read the syllabus</a>' : '')
          + '</div>';
      }
    }

    // ONE STAGE UNFOLDED AT A TIME. The Swim Passport is eight stages of
    // eight to ten tasks; drawn open, the pad was seventy-odd tappable
    // rows and it pushed the rest of the class clean off the screen. A
    // collapsed stage is two lines -- its name and its bar -- which is
    // what a coach reads to decide whether to open it.
    (g.milestones || []).forEach(function (m) {
      var done = Number(m.done) || 0, total = Number(m.total) || 0;
      var pct = total ? Math.round(done * 100 / total) : 0;
      var c = hex(m.colour) || hex(g.program.colour);
      // --ct beside --c: the pill is filled with the stage's colour, so
      // the letter on it has to be chosen from that colour rather than
      // fixed. Both are set on .gms, which is where the bar reads --c
      // from too -- three inline colours drift apart the first time one
      // of them is edited.
      var ink = inkOn(c);
      var open = (m.level_no === gradeOpenLvl);
      out += '<div class="gms' + (m.activated ? ' is-on' : '')
        + (open ? ' is-open' : '') + '"'
        + (c ? ' style="--c:' + c + (ink ? ';--ct:' + ink : '') + '"' : '') + '>'
        // A button, not a div: a coach taps this with a wet thumb, and
        // the keyboard and the screen reader get it for free.
        + '<button type="button" class="gms-head" data-lvl="' + esc(String(m.level_no)) + '"'
        +   ' aria-expanded="' + (open ? 'true' : 'false') + '">'
        +   (m.icon
              ? '<span class="gms-lvl has-img" title="' + esc(stageWord(m.label, m.level_no)) + '">'
                // alt is the stage, and the fallback below swaps the
                // whole span for the text pill if the file will not
                // load. A broken-image glyph reading "Stage" is what a
                // missing icons bucket looked like on the poolside.
                + '<img src="' + esc(iconUrl(m.icon)) + '" alt="'
                + esc(stageTag(m.label, m.level_no)) + '" data-icon="'
                + esc(stageTag(m.label, m.level_no)) + '"></span>'
              : '<span class="gms-lvl">' + esc(stageTag(m.label, m.level_no)) + '</span>')
        +   '<span class="gms-nm">' + esc(m.name)
        +     (m.formal_name ? '<small>' + esc(m.formal_name) + '</small>' : '')
        +   '</span>'
        +   (m.locked
              ? '<span class="gms-lock" title="Certificate ' + esc(m.serial || '')
                + ' is out — ticks on this level cannot be taken back">\ud83d\udd12</span>'
              : (m.certificate ? '<span class="gms-cert" title="A certificate can be claimed">\u2605</span>' : ''))
        +   '<span class="gms-count">' + done + '/' + total + '</span>'
        +   '<span class="gms-chev" aria-hidden="true"></span>'
        + '</button>'
        // The bar is the ratio and nothing else: a level with no tasks
        // reads as an empty bar rather than a full one. It stays visible
        // folded, because it is the whole of what a folded stage says.
        + '<div class="gbar"><i style="width:' + pct + '%"></i></div>'
        + (open
          ? '<div class="gtasks">'
            + (m.tasks || []).map(function (t) {
                // The clip sits OUTSIDE the tick button. Nested inside,
                // a tap near the right-hand edge would open a video when
                // the coach meant to tick, and on a wet phone that is
                // not a rare miss. webUrl() is the same check the
                // syllabus link already uses: anything that is not
                // http(s) is dropped rather than turned into a link
                // into this app.
                var vid = webUrl(t.video);
                return '<div class="gtask-row">'
                  + '<button class="gtask' + (t.done ? ' is-done' : '') + '"'
                  + ' data-task="' + esc(t.id) + '" data-on="' + (t.done ? '1' : '0') + '"'
                  + (t.done && t.marked_by ? ' title="' + esc(t.marked_by) + '"' : '')
                  + '><span class="gtick">' + (t.done ? '\u2713' : '') + '</span>'
                  + '<span>' + esc(t.name) + '</span></button>'
                  + (vid ? '<a class="gvid" href="' + esc(vid) + '" target="_blank"'
                         + ' rel="noopener noreferrer"'
                         + ' title="What this looks like, done properly">\u25b6</a>' : '')
                  + '</div>';
              }).join('')
            + (total === 0 ? '<p class="cls-sub">No tasks on this level yet.</p>' : '')
            + '</div>'
          : '')
        // Handing the certificate over usually happens right here, at the
        // poolside, by whoever is standing in front of the child. A
        // button that only the office had would mean nobody records it.
        + (open && m.certificate && m.activated
            ? '<button class="gcert' + (m.certificate_claimed_at ? ' is-given' : '') + '"'
              + ' data-cert="' + esc(m.id) + '" data-kind="certificate"'
              + ' data-serial="' + esc(m.serial || '') + '"'
              + ' data-given="' + (m.certificate_claimed_at ? '1' : '0') + '">'
              + (m.certificate_claimed_at
                  ? '\u2713 Certificate issued'
                    + (m.serial ? ' \u00b7 ' + esc(m.serial)
                       : (m.certificate_claimed_by ? ' \u00b7 ' + esc(m.certificate_claimed_by) : ''))
                  : '\u2605 Certificate to issue \u2014 tap when handed over')
              + '</button>'
            : '')
        // Three stages carry a second, named certificate — Self Rescue,
        // Novice Swimmer, Competent Swimmer. Two separate buttons,
        // because they are two separate pieces of paper and the office
        // needs to know which of them actually reached the family.
        + (open && m.award && m.activated
            ? '<button class="gcert gaward' + (m.award_claimed_at ? ' is-given' : '') + '"'
              + ' data-cert="' + esc(m.id) + '" data-kind="award"'
              // Its OWN number. Two sheets, two serials, two days.
              + ' data-serial="' + esc(m.award_serial || '') + '"'
              + ' data-given="' + (m.award_claimed_at ? '1' : '0') + '">'
              + (m.award_icon ? '<img src="' + esc(iconUrl(m.award_icon)) + '" alt="">' : '')
              + '<span>' + (m.award_claimed_at
                  ? '\u2713 ' + esc(m.award) + ' issued'
                    + (m.award_serial ? ' \u00b7 ' + esc(m.award_serial)
                       : (m.award_claimed_by ? ' \u00b7 ' + esc(m.award_claimed_by) : ''))
                  : esc(m.award) + ' certificate to issue \u2014 tap when handed over')
              + '</span></button>'
            : '')
        + '</div>';
    });
    return out;
  }

  function wireGradePad(studentId, g) {
    // Unfold one stage, fold whatever was open. The state outlives the
    // redraw after every tick, so a coach ticking four things on stage 2
    // is not thrown back to stage A between taps.
    Array.prototype.forEach.call($('gradeBody').querySelectorAll('[data-lvl]'), function (b) {
      b.addEventListener('click', function () {
        var lvl = Number(b.getAttribute('data-lvl'));
        gradeOpenLvl = (gradeOpenLvl === lvl) ? -1 : lvl;
        $('gradeBody').innerHTML = gradePadHtml(g);
        wireGradePad(studentId, g);
      });
    });

    // A stage roundel that will not load. The bucket may not be there,
    // the key may be wrong, the phone may be offline with that file
    // uncached -- and the browser's answer to all three is a torn-page
    // glyph with the alt text beside it, which on a class list read as
    // the word "Stage" and looked like a bug in the syllabus. Swap it
    // for the text pill the app uses when there is no icon at all.
    Array.prototype.forEach.call($('gradeBody').querySelectorAll('img[data-icon]'), function (im) {
      im.addEventListener('error', function () {
        var span = im.parentNode;
        if (!span) return;
        span.className = 'gms-lvl';
        // The title went with the roundel: on the pill the stage is the
        // text, and a title saying the same thing is read out twice.
        span.removeAttribute('title');
        span.textContent = im.getAttribute('data-icon') || '';
      });
    });

    // The syllabus paragraph, folded away by default. The flag
    // outlives this redraw and the one after every tick, so it does
    // not snap shut under a coach who has just opened it.
    Array.prototype.forEach.call($('gradeBody').querySelectorAll('[data-syl]'), function (b) {
      b.addEventListener('click', function () {
        gradeSylOpen = !gradeSylOpen;
        $('gradeBody').innerHTML = gradePadHtml(g);
        wireGradePad(studentId, g);
      });
    });
    Array.prototype.forEach.call($('gradeBody').querySelectorAll('[data-cert]'), function (b) {
      b.addEventListener('click', function () {
        if (b.disabled) return;
        var given = b.getAttribute('data-given') === '1';
        // TAKING ONE BACK IS NOT A THING THE PAD DOES ANY MORE.
        //
        // It used to flip the same flag back off. Now that a certificate
        // has a serial and a row on the register, un-marking at the
        // poolside would leave a serial spent on a sheet the register
        // still says is out, and the level would stay locked -- two
        // records of one event, disagreeing. Withdrawing is the office's
        // job because it needs a reason written down.
        if (given) {
          alert('Certificate ' + (b.getAttribute('data-serial') || '')
            + ' is on the register.\n\nIf it was recorded by mistake, the office '
            + 'withdraws it — that unlocks the level and keeps a note of why. '
            + 'Nothing here can take it back.');
          return;
        }
        b.disabled = true;
        // issue_certificate, not claim_certificate: one path, one record.
        // It fills in the name and the examiner itself -- the swimmer's
        // name, and whoever ticked the last task on this level -- so a
        // coach standing in front of a child taps once.
        rpc('issue_certificate', {
          p_student: studentId, p_milestone: b.getAttribute('data-cert'),
          p_kind: b.getAttribute('data-kind') || 'certificate',
          p_printed_name: null, p_examiner: null, p_issued_on: null
        }).then(function (res) {
          if (!res || res.ok !== true) throw new Error((res && res.error) || 'Could not save that.');
          var c = res.certificate || {};
          alert('\u2714 Issued \u2014 ' + (c.serial || '')
            + '\n\nThe office can print it from Settings \u2192 Syllabus \u2192 '
            + 'Certificates. This level is now locked: its ticks cannot be taken '
            + 'back while the family is holding the certificate.');
          return loadGradePad(studentId);
        }).catch(function (e) { b.disabled = false; alert(e.message); });
      });
    });

    Array.prototype.forEach.call($('gradeBody').querySelectorAll('[data-task]'), function (b) {
      b.addEventListener('click', function () {
        if (b.disabled) return;
        var want = b.getAttribute('data-on') !== '1';
        b.disabled = true;
        rpc('mark_grading_task', {
          p_student: studentId, p_task: b.getAttribute('data-task'), p_on: want, p_session: null
        }).then(function (res) {
          if (!res || res.ok !== true) throw new Error((res && res.error) || 'Could not save that.');
          // Said out loud, because the whole point of the ladder is the
          // moment a child finishes one and nobody notices otherwise.
          if (want && res.activated) {
            // The ladder already in hand knows what that rung is called.
            var doneMs = (g.milestones || []).filter(function (m) {
              return m.level_no === res.level_no; })[0];
            alert('\u2b50 ' + res.milestone + ' complete \u2014 '
              + stageWord(doneMs && doneMs.label, res.level_no).toLowerCase() + '.'
              + (res.certificate
                  ? '\n\nA certificate is to be issued for this level. It is on the '
                    + 'office list now, and the button under the stage records it the '
                    + 'moment it is handed over.'
                  : ''));
          }
          return loadGradePad(studentId);
        }).then(function () {
          // The badge beside the name moves too, without a full reload.
          return rpc('my_roster_grading', { p_from: clsWeek, p_to: addDaysISO(clsWeek, 6) })
            .then(function (rows) {
              clsLevels = {};
              (rows || []).forEach(function (x) { clsLevels[x.student_id] = x; });
            }).catch(function () {});
        }).catch(function (e) {
          b.disabled = false;
          alert(e.message);
        });
      });
    });
  }

  function openNotePad(studentId, name, anchorCard) {
    var old = $('notePad');
    if (old) old.remove();
    if (noteOpenFor === studentId) { noteOpenFor = null; return; }
    noteOpenFor = studentId;

    var pad = document.createElement('div');
    pad.className = 'notepad';
    pad.id = 'notePad';
    pad.innerHTML = '<div class="cls-sub" style="margin-bottom:6px">'
      + 'A note for ' + esc(name) + '\u2019s parent. They see it straight away, '
      + 'with your name on it.</div>'
      + '<div id="noteHist"><p class="cls-sub">Loading\u2026</p></div>'
      + '<textarea id="noteBody" maxlength="2000" '
      // A placeholder that reads like a finished note is a trap: once the
      // box is cleared it looks like the note is still sitting there
      // unsent. A question cannot be mistaken for an answer.
      +   'placeholder="What would their parent want to know?"></textarea>'
      + '<div id="noteMsg"></div>'
      + '<div style="display:flex;gap:6px;margin-top:7px">'
      + '<button class="btn" id="noteSave" style="flex:1">Send to the parent</button>'
      + '<button class="btn ghost" id="noteClose" style="flex:none;width:92px">Close</button>'
      + '</div>';
    anchorCard.appendChild(pad);
    $('noteBody').focus();

    $('noteClose').addEventListener('click', function () {
      noteOpenFor = null; pad.remove();
    });
    $('noteSave').addEventListener('click', function () {
      var body = String($('noteBody').value || '').trim();
      if (!body) { $('noteMsg').innerHTML = '<div class="note err">Nothing to send yet.</div>'; return; }
      var b = this; b.disabled = true; b.textContent = 'Sending\u2026';
      rpc('add_progress_note', { p_student: studentId, p_body: body })
        .then(function (res) {
          if (!res || res.ok !== true) throw new Error((res && res.error) || 'Could not send that.');
          $('noteBody').value = '';
          $('noteMsg').innerHTML = '<div class="note ok">Sent. The parent can see it now.</div>';
          return loadNoteHistory(studentId);
        })
        .catch(function (e) {
          $('noteMsg').innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
        })
        .then(function () { b.disabled = false; b.textContent = 'Send to the parent'; });
    });

    loadNoteHistory(studentId);
  }

  function loadNoteHistory(studentId) {
    return rpc('notes_for_student', { p_student: studentId }).then(function (rows) {
      var el = $('noteHist');
      if (!el) return;
      rows = rows || [];
      // The history is the point of this panel, not a footnote to the
      // box below it. A coach covering somebody else's class, or taking
      // a swimmer's replacement session, opens this to find out where
      // they got to — and everything here was written by whoever took
      // the class, not only by them.
      el.innerHTML = rows.length ? rows.map(function (n) {
        return '<div class="noteold" data-id="' + esc(n.id) + '">'
          + '<div class="nb">' + esc(n.body) + '</div>'
          + '<div class="by">' + esc(n.author) + ' \u00b7 ' + esc(prettyDate(n.created_at.slice(0, 10)))
          +   (n.edited_at ? ' \u00b7 edited' : '')
          +   (n.mine
                ? ' \u00b7 <button class="linkish" data-edit="' + esc(n.id) + '">edit</button>'
                  + ' \u00b7 <button class="linkish" data-void="' + esc(n.id) + '">withdraw</button>'
                : '')
          + '</div></div>';
      }).join('') : '<p class="cls-sub">Nothing written about them yet.</p>';

      // Editing happens in place, in the card the note is already in.
      // A sheet or a second screen loses the thing being corrected,
      // which on a phone at a poolside is the whole context.
      Array.prototype.forEach.call(el.querySelectorAll('[data-edit]'), function (b) {
        b.addEventListener('click', function () {
          var card = b.closest('.noteold');
          var id = b.getAttribute('data-edit');
          var body = card.querySelector('.nb');
          if (card.querySelector('textarea')) return;
          var was = body.textContent;
          body.innerHTML = '<textarea class="noteedit" maxlength="2000"></textarea>'
            + '<div style="display:flex;gap:6px;margin-top:6px">'
            + '<button class="btn" data-save="' + esc(id) + '" style="flex:1;padding:8px">Save</button>'
            + '<button class="btn ghost" data-cancel="1" style="flex:none;width:80px;padding:8px">Cancel</button>'
            + '</div>';
          var ta = body.querySelector('textarea');
          ta.value = was; ta.focus();
          body.querySelector('[data-cancel]').addEventListener('click', function () {
            loadNoteHistory(studentId);
          });
          body.querySelector('[data-save]').addEventListener('click', function () {
            var v = ta.value.trim();
            if (!v) { alert('A note cannot be emptied. Withdraw it instead.'); return; }
            if (v === was) { loadNoteHistory(studentId); return; }
            rpc('edit_progress_note', { p_id: id, p_body: v })
              .then(function () { return loadNoteHistory(studentId); })
              .catch(function (e) { alert(e.message); });
          });
        });
      });

      Array.prototype.forEach.call(el.querySelectorAll('[data-void]'), function (b) {
        b.addEventListener('click', function () {
          if (!window.confirm('Withdraw this note? The parent will no longer see it. '
                              + 'The record is kept.')) return;
          rpc('void_progress_note', { p_id: b.getAttribute('data-void') })
            .then(function () { return loadNoteHistory(studentId); })
            .catch(function (e) { alert(e.message); });
        });
      });
    }).catch(function (e) {
      var el = $('noteHist');
      if (el) el.innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
    });
  }

  function wireClsCards(today) {
    Array.prototype.forEach.call($('clsBody').querySelectorAll('[data-grade]'), function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        openGradePad(b.getAttribute('data-grade'), b.getAttribute('data-nm'),
          b.closest('.stu'));
      });
    });

    // And the row itself. Here and Away, the note pencil and the badge
    // are all buttons, so anything that came from one of those has
    // already done its own job -- the row only takes what is left,
    // which is the name.
    Array.prototype.forEach.call($('clsBody').querySelectorAll('.stu[data-grow]'), function (row) {
      row.addEventListener('click', function (e) {
        if (e.target.closest('button, a, input, label')) return;
        openGradePad(row.getAttribute('data-grow'), row.getAttribute('data-nm'), row);
      });
    });

    Array.prototype.forEach.call($('clsBody').querySelectorAll('[data-note]'), function (b) {
      b.addEventListener('click', function () {
        openNotePad(b.getAttribute('data-note'), b.getAttribute('data-nm'),
                    b.closest('.cls'));
      });
    });

    Array.prototype.forEach.call($('clsBody').querySelectorAll('[data-mk]'), function (b) {
      b.addEventListener('click', function () {
        var row = b.getAttribute('data-row'), want = b.getAttribute('data-mk');
        var cur = clsRows.filter(function (r) { return r.row_id === row; })[0];
        if (!cur || clsBusy) return;
        // Tapping the state it is already in means undo. That is the whole
        // correction story on the day: tap again, the credit comes back.
        var next = (cur.attendance_status === want) ? 'pending' : want;
        clsBusy = row;
        b.disabled = true;

        function send(confirmed) {
          return rpc('mark_attendance',
            { p_row_id: row, p_state: next, p_confirm: !!confirmed });
        }

        send(false).then(function (res) {
          // A swimmer with nothing left comes back as a question, not a
          // refusal. The coach is the one standing next to them and the
          // only person placed to say "have a word at the desk".
          if (res && res.ok === false && res.needs_confirm) {
            var ask = res.error + '\n\n'
              + (res.allow_negative
                  ? 'Mark them anyway? The office will see the class as owed.'
                  : 'Mark them anyway? The class is recorded as unpaid.');
            if (!window.confirm(ask)) { clsBusy = null; b.disabled = false; return null; }
            return send(true);
          }
          return res;
        }).then(function (res) {
          if (res === null) return;
          clsBusy = null;
          if (!res || res.ok !== true) {
            renderClasses();
            alert((res && res.error) || 'Could not mark that.');
            return;
          }
          clsRows.forEach(function (r) {
            if (r.row_id !== row) return;
            r.attendance_status = res.state;
            // Patched, not refetched: a poolside tap should not cost a
            // round trip for the whole week.
            r.marked_by = res.marked_by || null;
            r.marked_by_me = !!res.marked_by;
            if (res.balance != null) r.credits_left = res.balance;
            else if (res.credit_moved) r.credits_left =
              (r.credits_left == null ? null : Number(r.credits_left) + Number(res.credit_moved));
          });
          renderClasses();
        }).catch(function (e) {
          clsBusy = null; renderClasses(); alert(e.message);
        });
      });
    });

    // Mark everybody still unmarked as here, one after another so the
    // server applies its own rules to each — a training class spends no
    // credit, so none of these can raise the no-credit question, but
    // going through mark_attendance keeps one rule in one place.
    Array.prototype.forEach.call($('clsBody').querySelectorAll('[data-allhere]'), function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-allhere');
        var todo = clsRows.filter(function (r) {
          return r.session_id === id && r.row_id
              && (r.attendance_status || 'pending') === 'pending';
        });
        if (!todo.length) return;
        if (!window.confirm('Mark all ' + todo.length + ' swimmers here?\n\n'
              + 'Then tap Away for anyone who did not turn up.')) return;
        b.disabled = true; b.textContent = 'Marking…';
        var failed = 0;
        todo.reduce(function (chain, r) {
          return chain.then(function () {
            return rpc('mark_attendance', { p_row_id: r.row_id, p_state: 'attended', p_confirm: true })
              .then(function (res) {
                if (res && res.ok === false) { failed++; return; }
                r.attendance_status = 'attended';
                r.marked_by = res.marked_by || null;
                r.marked_by_me = !!res.marked_by;
              })
              .catch(function () { failed++; });
          });
        }, Promise.resolve()).then(function () {
          renderClasses();
          if (failed) alert(failed + ' of ' + todo.length + ' could not be marked. Try those by hand.');
        });
      });
    });

    Array.prototype.forEach.call($('clsBody').querySelectorAll('[data-off]'), function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-off');
        var c = clsSessions(clsDay).filter(function (x) { return x.id === id; })[0];
        if (!c) return;
        var msg = c.off
          ? 'Put this class back? Marking opens again and credits are taken as normal.'
          : 'Say this class did not happen? Nobody is marked, and any credit already '
            + 'taken today is given back.';
        if (!window.confirm(msg)) return;
        b.disabled = true;
        rpc('set_session_cancelled', { p_session_id: id, p_cancelled: !c.off })
          .then(function (res) {
            if (!res || res.ok !== true) { alert((res && res.error) || 'Could not change that.'); }
            return loadClasses();
          })
          .catch(function (e) { alert(e.message); return loadClasses(); });
      });
    });
  }

  // ── Roster ─────────────────────────────────────────────────────────────
  function loadRoster() {
    if (!rsWeekStart) { rsWeekStart = mondayOf(todayKL()); rsDay = todayKL(); }
    if (rsDay < rsWeekStart || rsDay > addDaysISO(rsWeekStart, 6)) rsDay = rsWeekStart;
    $('rosterList').innerHTML = '<p class="empty">Loading…</p>';
    return loadHrRefs().then(function () {
      var from = rsWeekStart, to = addDaysISO(rsWeekStart, 6);
      return api('/rest/v1/shifts?select=id,crew_id,shift_date,start_time,end_time,'
        + 'location_id,category_id,status,is_void'
        + '&is_void=eq.false&shift_date=gte.' + from + '&shift_date=lte.' + to
        + '&order=shift_date.asc,start_time.asc')
        .then(function (r) { return r.ok ? r.json() : []; });
    }).then(function (rows) {
      rsShifts = rows || [];
      renderRoster();
      return loadRosterLive();
    }).catch(function (e) {
      $('rosterList').innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
    });
  }

  // ── Draft or live ────────────────────────────────────────────────────
  // A week is a draft until somebody publishes it: no alerts, invisible
  // to staff, cannot be punched. The bar says which, because the two
  // look identical on this screen otherwise and the difference is
  // whether people are being chased for not turning up.
  function loadRosterLive() {
    return rpc('roster_week_state', { p_week_start: rsWeekStart })
      .then(renderRosterLive)
      .catch(function () { $('rsLive').innerHTML = ''; });
  }

  function liveSentence(when, by) {
    var tail = [];
    if (when) tail.push('published ' + when);
    if (by)   tail.push('by ' + by);
    return 'Staff see this week and can check in'
      + (tail.length ? ' \u00b7 ' + tail.join(' ') : '') + '.';
  }

  function renderRosterLive(st) {
    if (!st) { $('rsLive').innerHTML = ''; return; }
    var live = !!st.live;
    var when = st.published_at
      ? new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short',
          hour: '2-digit', minute: '2-digit' }).format(new Date(st.published_at))
      : '';
    $('rsLive').innerHTML =
      '<div class="livebar ' + (live ? 'live' : 'draft') + '">'
      + '<b>' + (live ? '\u25cf LIVE' : '\u270e DRAFT') + '</b>'
      // Built as a sentence rather than glued from fragments, because
      // the glue left "can check in.." whenever there was no name to
      // add — the sort of thing no test notices and every reader does.
      + '<span>' + esc(live ? liveSentence(when, st.published_by)
                            : 'Nobody sees this week and no absence alerts are raised.')
      + '</span>'
      + '<button id="rsFlip">' + (live ? 'Back to draft' : '\u25cf Go live') + '</button>'
      + '</div>';

    $('rsFlip').addEventListener('click', function () {
      var past = Number(st.past_shifts || 0);
      var msg = live
        ? 'Take this week back to draft?\n\nStaff stop seeing it, no more alerts '
          + 'are raised, and any raised for this week are closed.'
        : 'Publish this week?\n\nStaff will see these ' + (st.shifts || 0)
          + ' session(s) and can check in.'
          + (past ? '\n\n' + past + ' of them are on days already past. Those are '
                    + 'checked at once, and anyone who did not punch is marked absent.' : '');
      if (!window.confirm(msg)) return;
      var b = this; b.disabled = true; b.textContent = 'Working\u2026';
      rpc('set_roster_week', { p_week_start: rsWeekStart, p_live: !live })
        .then(function (res) {
          if (!res || res.ok !== true) throw new Error((res && res.error) || 'Could not change that.');
          return loadRoster();
        })
        .catch(function (e) { rosterNote(e.message, true); b.disabled = false; });
    });
  }

  function renderRoster() {
    var end = addDaysISO(rsWeekStart, 6);
    $('wkLabel').textContent =
      new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short' })
        .format(new Date(rsWeekStart + 'T00:00:00+08:00'))
      + ' – ' +
      new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' })
        .format(new Date(end + 'T00:00:00+08:00'));

    var today = todayKL();
    var byDay = {};
    rsShifts.forEach(function (s) { (byDay[s.shift_date] = byDay[s.shift_date] || []).push(s); });

    var strip = '';
    for (var i = 0; i < 7; i++) {
      var d = addDaysISO(rsWeekStart, i);
      var n = (byDay[d] || []).length;
      strip += '<button class="day-chip' + (d === rsDay ? ' on' : '')
        + (d === today ? ' today' : '') + (d < today ? ' past' : '') + '" data-day="' + d + '">'
        + '<span class="dow">' + esc(dowShort(d)) + '</span>'
        + '<span class="dnum">' + esc(dayNum(d)) + '</span>'
        + '<span class="cnt' + (n ? '' : ' none') + '"></span></button>';
    }
    $('dayStrip').innerHTML = strip;
    Array.prototype.forEach.call($('dayStrip').querySelectorAll('[data-day]'), function (b) {
      b.addEventListener('click', function () { rsDay = b.getAttribute('data-day'); renderRoster(); });
    });
    // Seven chips do not fit a phone's width, so the day being looked at has
    // to be brought to where it can be seen — otherwise today sits half off
    // the right edge, which is exactly where it must not be.
    var sel = $('dayStrip').querySelector('.day-chip.on');
    if (sel && sel.scrollIntoView) {
      try { sel.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) {}
    }

    $('rsDayLabel').textContent = prettyDate(rsDay);

    var crewName = {}; hrCrew.forEach(function (c) { crewName[c.id] = c.full_name; });
    var locName  = {}; hrLocations.forEach(function (l) { locName[l.id] = l.name; });
    var catName  = {}; hrCats.forEach(function (c) { catName[c.id] = c.name; });

    // Sorted here rather than trusted from the query: the order a day reads in
    // is the whole point of the screen.
    var list = (byDay[rsDay] || []).slice().sort(function (a, b) {
      return String(a.start_time).localeCompare(String(b.start_time));
    });
    $('rosterList').innerHTML = list.length
      ? list.map(function (s) {
          return '<div class="rs-card s-' + esc(s.status) + '" data-shift="' + esc(s.id) + '">'
            + '<div class="t1"><span class="time">' + esc(prettyTime(s.start_time))
            +   ' – ' + esc(prettyTime(s.end_time)) + '</span>'
            +   '<span class="pill p-' + esc(s.status) + '">' + esc(statusLabel(s.status)) + '</span></div>'
            + '<div class="who">' + esc(crewName[s.crew_id] || 'Unassigned') + '</div>'
            + '<div class="meta">' + esc(locName[s.location_id] || '—')
            +   (catName[s.category_id] ? ' · ' + esc(catName[s.category_id]) : '') + '</div>'
            + '</div>';
        }).join('')
      : '<p class="empty">Nothing rostered.</p>';

    Array.prototype.forEach.call($('rosterList').querySelectorAll('[data-shift]'), function (c) {
      c.addEventListener('click', function () {
        var sh = rsShifts.filter(function (x) { return x.id === c.getAttribute('data-shift'); })[0];
        if (sh) openShiftSheet(sh);
      });
    });

    // A day already gone takes no new sessions, the same rule the desktop
    // roster follows.
    $('rsAdd').disabled = rsDay < today;
    $('rsAdd').textContent = rsDay < today ? 'That day has passed' : '+ Add session';
    $('rsCopy').disabled = addDaysISO(rsWeekStart, 6) < today;
  }

  function rosterNote(msg, bad) {
    $('rosterMsg').innerHTML = msg
      ? '<div class="note ' + (bad ? 'err' : 'ok') + '">' + esc(msg) + '</div>' : '';
  }

  // ── The sheet ──────────────────────────────────────────────────────────
  function closeSheet() {
    var b = document.querySelector('.sheet-back'), s = document.querySelector('.sheet');
    if (b) b.remove();
    if (s) s.remove();
  }

  function openShiftSheet(shift) {
    closeSheet();
    var isNew = !shift;
    var back = document.createElement('div');
    back.className = 'sheet-back';
    back.addEventListener('click', closeSheet);

    var opt = function (rows, sel, labelKey) {
      return rows.map(function (r) {
        return '<option value="' + esc(r.id) + '"' + (r.id === sel ? ' selected' : '') + '>'
          + esc(r[labelKey]) + '</option>';
      }).join('');
    };

    var sheet = document.createElement('div');
    sheet.className = 'sheet';
    sheet.innerHTML =
        '<div class="grab"></div>'
      + '<h3>' + (isNew ? 'New session' : 'Edit session') + '</h3>'
      + '<p class="sub" style="margin:0">' + esc(prettyDate(isNew ? rsDay : shift.shift_date)) + '</p>'
      + '<label for="shWho">Worker</label>'
      + '<select id="shWho"><option value="">Choose…</option>'
      +   opt(hrCrew, isNew ? '' : shift.crew_id, 'full_name') + '</select>'
      + '<label for="shLoc">Pool</label>'
      + '<select id="shLoc">' + opt(hrLocations, isNew ? (hrLocations[0] || {}).id : shift.location_id, 'name') + '</select>'
      + '<label for="shCat">Category</label>'
      + '<select id="shCat">' + opt(hrCats, isNew ? (hrCats[0] || {}).id : shift.category_id, 'name') + '</select>'
      + '<div class="row"><div><label for="shFrom">Start</label>'
      +   '<input type="time" id="shFrom" value="' + (isNew ? '09:00' : String(shift.start_time).slice(0, 5)) + '" /></div>'
      +   '<div><label for="shTo">End</label>'
      +   '<input type="time" id="shTo" value="' + (isNew ? '11:00' : String(shift.end_time).slice(0, 5)) + '" /></div></div>'
      + (isNew
          ? '<label for="shRepeat">Repeat weekly</label>'
            + '<select id="shRepeat"><option value="1">Just this once</option>'
            + '<option value="2">2 weeks</option><option value="4">4 weeks</option>'
            + '<option value="8">8 weeks</option><option value="12">12 weeks</option></select>'
          : '')
      + '<div id="shErr"></div>'
      + '<button class="btn" id="shSave" style="margin-top:14px">'
      +   (isNew ? 'Add session' : 'Save changes') + '</button>'
      + (isNew ? '' : '<button class="btn ghost" id="shVoid" style="margin-top:8px;color:var(--red-tx)">Remove this session</button>')
      + '<button class="btn ghost" id="shCancel" style="margin-top:8px">Cancel</button>';

    document.body.appendChild(back);
    document.body.appendChild(sheet);

    function err(m) {
      $('shErr').innerHTML = m ? '<div class="note err" style="margin:12px 0 0">' + esc(m) + '</div>' : '';
    }

    $('shCancel').addEventListener('click', closeSheet);
    $('shSave').addEventListener('click', function () {
      var who = $('shWho').value, from = $('shFrom').value, to = $('shTo').value;
      if (!who) { err('Choose who is working.'); return; }
      if (!from || !to || to <= from) { err('The end time must be after the start.'); return; }

      var btn = $('shSave');
      btn.disabled = true; btn.textContent = 'Saving…';
      err('');

      var base = {
        crew_id: who, location_id: $('shLoc').value, category_id: $('shCat').value,
        start_time: from + ':00', end_time: to + ':00'
      };
      var work;
      if (isNew) {
        var weeks = Number(($('shRepeat') || {}).value || 1);
        var rows = [];
        for (var i = 0; i < weeks; i++) {
          rows.push(Object.keys(base).reduce(function (o, k) { o[k] = base[k]; return o; },
            { shift_date: addDaysISO(rsDay, i * 7) }));
        }
        work = api('/rest/v1/shifts', {
          method: 'POST',
          body: JSON.stringify(rows)
        }).then(function (r) {
          if (!r.ok) return r.text().then(function (t) { throw new Error(readableError(t)); });
          return rows.length;
        });
      } else {
        work = api('/rest/v1/shifts?id=eq.' + encodeURIComponent(shift.id), {
          method: 'PATCH',
          body: JSON.stringify(base)
        }).then(function (r) {
          if (!r.ok) return r.text().then(function (t) { throw new Error(readableError(t)); });
          return 0;
        });
      }

      work.then(function (n) {
        closeSheet();
        rosterNote(isNew
          ? (n > 1 ? n + ' sessions added.' : 'Session added.')
          : 'Session updated.');
        return loadRoster();
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = isNew ? 'Add session' : 'Save changes';
        err(e.message);
      });
    });

    if (!isNew) {
      $('shVoid').addEventListener('click', function () {
        var b = $('shVoid');
        if (b.getAttribute('data-sure') !== '1') {
          b.setAttribute('data-sure', '1');
          b.textContent = 'Tap again to remove';
          return;
        }
        b.disabled = true; b.textContent = 'Removing…';
        // Voided, never deleted: the session is evidence of what was planned.
        api('/rest/v1/shifts?id=eq.' + encodeURIComponent(shift.id), {
          method: 'PATCH', body: JSON.stringify({ is_void: true })
        }).then(function (r) {
          if (!r.ok) return r.text().then(function (t) { throw new Error(readableError(t)); });
          closeSheet();
          rosterNote('Session removed.');
          return loadRoster();
        }).catch(function (e) {
          b.disabled = false; b.textContent = 'Remove this session';
          err(e.message);
        });
      });
    }
  }

  function copyLastWeek() {
    var btn = $('rsCopy');
    if (btn.getAttribute('data-sure') !== '1') {
      btn.setAttribute('data-sure', '1');
      btn.textContent = 'Tap again to copy last week';
      return;
    }
    btn.disabled = true; btn.textContent = 'Copying…';
    var prev = addDaysISO(rsWeekStart, -7);
    api('/rest/v1/shifts?select=crew_id,shift_date,start_time,end_time,location_id,category_id'
      + '&is_void=eq.false&shift_date=gte.' + prev + '&shift_date=lte.' + addDaysISO(prev, 6))
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        var today = todayKL();
        // Already-taken slots and days that have gone are skipped rather than
        // refused, so one tap does as much as it legitimately can.
        var taken = {};
        rsShifts.forEach(function (s) {
          taken[s.crew_id + '|' + s.shift_date + '|' + s.start_time] = true;
        });
        var out = rows.map(function (s) {
          return { crew_id: s.crew_id, shift_date: addDaysISO(s.shift_date, 7),
                   start_time: s.start_time, end_time: s.end_time,
                   location_id: s.location_id, category_id: s.category_id };
        }).filter(function (s) {
          return s.shift_date >= today
            && !taken[s.crew_id + '|' + s.shift_date + '|' + s.start_time];
        });
        if (!out.length) { throw new Error('Nothing to copy that is not already here.'); }
        return api('/rest/v1/shifts', { method: 'POST', body: JSON.stringify(out) })
          .then(function (r) {
            if (!r.ok) return r.text().then(function (t) { throw new Error(readableError(t)); });
            return out.length;
          });
      })
      .then(function (n) {
        btn.removeAttribute('data-sure');
        rosterNote(n + ' session' + (n === 1 ? '' : 's') + ' copied from last week.');
        return loadRoster();
      })
      .catch(function (e) {
        btn.removeAttribute('data-sure');
        rosterNote(e.message, true);
      })
      .then(function () { btn.disabled = false; btn.textContent = '⧉ Copy last week'; });
  }

  // ── Alerts ─────────────────────────────────────────────────────────────
  // MAY THIS LOGIN SETTLE AN ALERT? Asked of the database, not worked out
  // from the profile flags. The rows are guarded by alerts_admin_all, whose
  // test is attendance_is_admin() -- a JWT role claim OR an is_admin flag on
  // the worker row. canRoster() here is is_hr OR is_admin, which is a WIDER
  // set: an HR user who is not an admin would have been shown a Review
  // button that the database then refused, which reads as a broken app
  // rather than as a permission. Asking the same function the policy asks
  // cannot drift from it.
  var hrCanSettle = null;   // null = not asked yet
  function loadCanSettle() {
    if (hrCanSettle !== null) return Promise.resolve(hrCanSettle);
    return rpc('attendance_is_admin').then(function (v) {
      hrCanSettle = (v === true || v === 't' || (Array.isArray(v) && v[0] === true));
      return hrCanSettle;
    }).catch(function () {
      // Older database, or the function is not reachable. Offer nothing
      // rather than offer a button that cannot work.
      hrCanSettle = false;
      return false;
    });
  }

  function loadHrAlerts() {
    $('hrAlertList').innerHTML = '<p class="empty">Loading…</p>';
    return Promise.all([loadHrRefs(), loadCanSettle()]).then(function () {
      // shift_snapshot carries the session as it was when the alert was
      // raised, which is everything the review needs -- date and times --
      // without a second read of shifts.
      // Embedded off the foreign key rather than parsed out of the
      // remark: the remark is free text an office can reword, and a pill
      // that depends on the wording of a sentence goes blank the first
      // time somebody rewrites it.
      var head = '/rest/v1/alerts?select=id,shift_id,crew_id,type,status,raised_at,'
        + 'worker_reason,worker_reason_code,resolution_action,shift_snapshot,';
      var rest = 'pay_treatment,remark,resolved_at,resolved_by_name'
        + '&status=eq.' + hrAlertSeg + '&order=raised_at.desc&limit=100';
      return getAlerts(head + 'leave_type_id,leave_types(label),' + rest,
                       head + rest);
    }).then(function (rows) {
      hrAlerts = rows || [];
      renderHrAlerts();
      refreshBadges();
    }).catch(function (e) {
      $('hrAlertList').innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
    });
  }

  var ALERT_NAME = {
    late: 'Late', early_leave: 'Left early', absent: 'Absent',
    no_checkin: 'No check-in', no_checkout: 'No check-out', geofence: 'Wrong place'
  };

  // What the desktop calls a resolution, in words an office reads.
  // The kinds of leave an absence can be turned into. Loaded with the HR
  // screen rather than at sign-in: a coach never needs them.
  var hrLeaveTypes = [];
  function loadLeaveTypes() {
    if (hrLeaveTypes.length) return Promise.resolve(hrLeaveTypes);
    // is_paid, because unpaid leave has to say what comes off the pay and
    // the database refuses it otherwise. Without this column the sheet
    // could not tell which kinds need asking, and the reviewer would meet
    // a refusal with no control on screen to answer it.
    return api('/rest/v1/leave_types?select=id,code,label,is_active,is_paid'
               + '&is_active=eq.true&order=sort_order.asc')
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) { hrLeaveTypes = rows || []; return hrLeaveTypes; })
      .catch(function () { return []; });
  }

  var ACTION_NAME = {
    time_entered: 'Time entered', marked_absent: 'Marked absent',
    session_removed: 'Session removed', superseded_by_absence: 'Became an absence',
    checked_in_late: 'Checked in late', on_approved_leave: 'On approved leave',
    check_in_refused: 'Check-in refused', reviewed: 'Reviewed',
    marked_as_leave: 'Marked as leave', roster_corrected: 'Roster corrected'
  };
  var PAY_NAME = { none: 'No deduction', half: 'Deducted half', full: 'Deducted in full' };

  function renderHrAlerts() {
    var crewName = {}; hrCrew.forEach(function (c) { crewName[c.id] = c.full_name; });
    $('hrAlertList').innerHTML = hrAlerts.length
      ? hrAlerts.map(function (a) {
          var said = [REASONS[a.worker_reason_code], a.worker_reason].filter(Boolean).join(' — ');
          var snap = a.shift_snapshot || {};
          // The session, in the order somebody scans it: when, where,
          // what kind. The category was missing entirely, and it is what
          // tells a Regular session from a Part-time or MSN one -- which
          // is the first thing anybody wants to know before deciding what
          // an absence costs.
          var when = snap.shift_date
            ? prettyDate(snap.shift_date) + ' ' + hhmm(snap.start_time) + '–' + hhmm(snap.end_time)
            : '';
          var whereWhat = [snap.location_name, snap.category_name].filter(Boolean).join(' · ');
          // Tappable only where the database would actually accept the
          // write. Everyone else gets the card exactly as before.
          var canOpen = hrCanSettle && a.status === 'open';
          // WHAT THE SESSION IS NOW, not what first went wrong with it.
          // An absence the office turned into medical leave wore a pill
          // reading "Absent" on every list, with the leave buried in a
          // sentence underneath -- and the pill is the only part of a
          // card anybody reads at a glance.
          var leaveLabel = (a.leave_types && a.leave_types.label) || '';
          var pillText = leaveLabel && a.resolution_action === 'marked_as_leave'
            ? leaveLabel
            : a.resolution_action === 'roster_corrected' ? 'Roster fixed'
            : (ALERT_NAME[a.type] || a.type);
          var pillCls = leaveLabel && a.resolution_action === 'marked_as_leave' ? 'p-leave'
            : a.resolution_action === 'roster_corrected' ? 'p-leave'
            : (a.type === 'late' ? 'late' : 'incomplete');
          return '<div class="al-card s-' + esc(a.type === 'late' ? 'late' : a.type === 'absent' ? 'absent' : 'incomplete') + '"'
            + (canOpen ? ' data-review="' + esc(a.id) + '" role="button" tabindex="0"' : '')
            + '>'
            + '<div class="t1"><span class="who">' + esc(crewName[a.crew_id] || 'Someone') + '</span>'
            +   '<span class="pill p-' + esc(pillCls) + '">'
            +   esc(pillText) + '</span></div>'
            + '<div class="meta">' + (when ? esc(when) : esc(fmtWhen(a.raised_at))) + '</div>'
            + (whereWhat ? '<div class="meta">' + esc(snap.location_name || '')
                + (snap.category_name
                    ? (snap.location_name ? ' · ' : '') + '<i>' + esc(snap.category_name) + '</i>'
                    : '')
                + '</div>' : '')
            + (said ? '<div class="said">“' + esc(said) + '”</div>'
                    : (a.status === 'open' ? '<div class="meta">No reason given yet.</div>' : ''))
            + (a.resolution_action
                ? '<div class="meta">Settled: '
                  + esc(ACTION_NAME[a.resolution_action] || a.resolution_action.replace(/_/g, ' '))
                  + (a.pay_treatment ? ' · ' + esc(PAY_NAME[a.pay_treatment] || a.pay_treatment) : '')
                  // A note is no longer required, so the name is what keeps
                  // a decision attached to a person.
                  + (a.resolved_by_name ? ' · by ' + esc(a.resolved_by_name) : '')
                  + '</div>'
                  + (a.remark ? '<div class="said">“' + esc(a.remark) + '”</div>' : '')
                : '')
            + (canOpen ? '<div class="al-go">Review and settle →</div>' : '')
            + '</div>';
        }).join('')
      : '<p class="empty">' + (hrAlertSeg === 'open' ? 'Nothing open.' : 'Nothing settled yet.') + '</p>';

    Array.prototype.forEach.call($('hrAlertList').querySelectorAll('[data-review]'),
      function (el) {
        var open = function () { openAlertSheet(el.getAttribute('data-review')); };
        el.addEventListener('click', open);
        el.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
        });
      });
  }

  function hhmm(t) { return String(t || '').slice(0, 5); }


  // ── Reviewing an alert, on the phone ───────────────────────────────────
  // The same decision the desktop Alerts screen takes, in a sheet. It was
  // read-only here, which meant the one person most likely to be holding a
  // phone -- somebody at the pool, looking at the person the alert is about
  // -- had to find a laptop to settle it.
  //
  // THE RULES ARE THE DESKTOP'S, DELIBERATELY, AND THEY ARE NOT COSMETIC:
  //
  //   A missed punch needs a time, and a time entered by hand needs a
  //   reason. It is the one place an admin writes attendance history that
  //   nobody tapped, so "why does this punch exist" has to be answerable
  //   from the record.
  //
  //   An absence starts at "deduct full". A rostered session somebody did
  //   not work is a deduction unless they told you and you agreed; letting
  //   it go has to be the deliberate act, not what happens when nobody
  //   touches the dropdown. So choosing "No deduction" on an absence needs
  //   a note too.
  //
  // If these two ever disagree with the desktop, the same alert settles
  // differently depending on which screen somebody happened to open, and
  // the payroll figure stops being a fact.
  var ALERT_LABEL = {
    late: 'Late check-in', early_leave: 'Left early', no_checkin: 'No check-in',
    no_checkout: 'No check-out', absent: 'Absent', geofence: 'Wrong location'
  };
  var NEEDS_TIME = { no_checkin: 'in', no_checkout: 'out' };

  function openAlertSheet(alertId) {
    var a = hrAlerts.filter(function (x) { return x.id === alertId; })[0];
    if (!a) return;
    closeSheet();
    var snap = a.shift_snapshot || {};
    var crewName = {}; hrCrew.forEach(function (c) { crewName[c.id] = c.full_name; });
    var needsKind = NEEDS_TIME[a.type] || '';
    var said = [REASONS[a.worker_reason_code], a.worker_reason].filter(Boolean).join(' — ');

    var back = document.createElement('div');
    back.className = 'sheet-back';
    back.addEventListener('click', closeSheet);

    var sheet = document.createElement('div');
    sheet.className = 'sheet';
    sheet.innerHTML =
        '<div class="grab"></div>'
      + '<h3>Review — ' + esc(ALERT_LABEL[a.type] || a.type) + '</h3>'
      + '<p class="sub" style="margin:0">' + esc(crewName[a.crew_id] || 'Someone')
      +   (snap.shift_date ? ' · ' + esc(prettyDate(snap.shift_date))
            + ' ' + esc(hhmm(snap.start_time)) + '–' + esc(hhmm(snap.end_time)) : '')
      +   (snap.location_name ? ' · ' + esc(snap.location_name) : '')
      +   (snap.category_name ? ' · <i>' + esc(snap.category_name) + '</i>' : '')
      + '</p>'
      // ── TWO OUTCOMES THAT ARE NOT A PAY DECISION ─────────────────
      // A last-minute MC and a session rostered to the wrong end time
      // were both settled here as "no deduction" with a sentence in the
      // note. That pays the person and records nothing: the MC is not on
      // their leave record, and the wrong roster still credits the wrong
      // hours, because hours come from the roster.
      //
      // Offered first, because reaching for pay treatment is what
      // somebody does when neither of these has occurred to them.
      + '<div id="alRoutes" style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0 2px">'
      +   '<button class="btn ghost small-btn" id="alToLeave" style="flex:1 1 auto">'
      +     'This was leave…</button>'
      +   '<button class="btn ghost small-btn" id="alToRoster" style="flex:1 1 auto">'
      +     'Roster was wrong…</button>'
      + '</div>'
      + '<div id="alLeaveWrap" class="hidden">'
      +   '<label for="alLeaveType">Kind of leave</label>'
      +   '<select id="alLeaveType"></select>'
      +   '<p class="sub" id="alLeaveBal" style="margin:6px 0 0"></p>'
      // ── WHICH SESSIONS, AS A LIST WITH TICKS ──────────────────────
      // This was a dropdown of two shapes: just this one, or every
      // session they missed that day. A coach who rings in at noon
      // having taught the morning and being due again at four fits
      // neither -- the first leaves the four o'clock to raise its own
      // alert tonight and be settled tomorrow by somebody with no idea
      // it was the same phone call, and the second has no way to leave
      // the morning alone.
      //
      // THE SAME CONTROL AS THE OFFICE SCREEN, on purpose. Two reviewers
      // with differently shaped choices give differently shaped answers
      // to the same morning.
      +   '<label>Which sessions</label>'
      +   '<div id="alLeaveList" class="pick-list"></div>'
      +   '<p class="sub" id="alLeaveHint" style="margin:6px 0 0"></p>'
      // Shown only for a kind that is unpaid. It is the one sort of
      // leave that is a pay decision, and before this the session went
      // to on_leave with the deduction left as it was -- an unpaid day
      // paid in full.
      +   '<div id="alLeavePayWrap" class="hidden">'
      +     '<label for="alLeavePay">How much pay comes off</label>'
      +     '<select id="alLeavePay">'
      +       '<option value="full">Deduct full day pay</option>'
      +       '<option value="half">Deduct half day pay</option></select>'
      +     '<p class="sub" id="alLeavePayHint" style="margin:6px 0 0"></p>'
      +   '</div>'
      + '</div>'
      + '<div id="alRosterWrap" class="hidden">'
      +   '<label for="alStart">Starts</label>'
      +   '<input type="time" id="alStart" value="'
      +     esc(hhmm(snap.start_time)) + '" />'
      +   '<label for="alEnd">Ends</label>'
      +   '<input type="time" id="alEnd" value="' + esc(hhmm(snap.end_time)) + '" />'
      +   (a.type === 'no_checkout'
          ? '<label for="alOutAt">Check-out time <span class="sub" '
            + 'style="font-weight:400">(optional)</span></label>'
            + '<input type="time" id="alOutAt" />'
            + '<p class="sub" style="margin:6px 0 0">They could not tap out because the '
            + 'window had closed against the wrong end time. Record it here and the '
            + 'session is finished in one go.</p>'
          : '')
      +   '<label for="alWhy">Why</label>'
      +   '<input id="alWhy" placeholder="Rostered to 3pm in error; the class runs to 5pm" />'
      +   '<p class="sub" style="margin:6px 0 0">Kept with the old times. Hours are '
      +     'credited from the roster, so this is what actually pays back time they '
      +     'worked and were not rostered for.</p>'
      + '</div>'
      // ONE ORDER, WHATEVER RAISED THE ALERT, and the same order the
      // portal uses: pay treatment, then anything particular to this
      // kind, then their reason, then yours. Pay treatment leads because
      // it is the only field here that reaches payroll; everything under
      // it exists to explain it.
      + '<div id="alSettleWrap">'
      + '<label for="alPay">Pay treatment</label>'
      + '<select id="alPay">'
      +   '<option value="none">No deduction</option>'
      +   '<option value="half">Deduct half</option>'
      +   '<option value="full">Deduct full</option></select>'
      + '<p class="sub" id="alPayHint" style="margin:6px 0 0"></p>'
      + (needsKind
          ? '<label style="display:flex;align-items:center;gap:9px;margin-top:14px">'
            + '<input type="checkbox" id="alAbsent" style="width:auto;margin:0" />'
            + '<span>They did not work this session — mark absent instead</span></label>'
            + '<div id="alTimeWrap"><label for="alTime">'
            + (needsKind === 'in' ? 'Check-in time' : 'Check-out time') + '</label>'
            + '<input type="time" id="alTime" value="'
            + esc(hhmm(needsKind === 'in' ? snap.start_time : snap.end_time)) + '" />'
            + '<p class="sub" style="margin:6px 0 0">Recorded as entered by you, with no '
            + 'location, and told apart from a real punch.</p></div>'
          : '')
      + (said ? '<label>Their reason</label>'
                + '<div class="note" style="margin:0">' + esc(said) + '</div>' : '')
      + '<label for="alNote">Your note <span class="sub" style="font-weight:400">(optional)</span></label>'
      + '<input id="alNote" placeholder="' + (said ? 'Accepted, or why not' : 'What you found out') + '" />'
      + '<p class="sub" style="margin:6px 0 0">Kept alongside their reason, never replacing it.</p>'
      + '</div>'
      + '<div id="alErr"></div>'
      + '<button class="btn" id="alSave" style="margin-top:14px">Settle this alert</button>'
      + '<button class="btn ghost" id="alCancel" style="margin-top:8px">Cancel</button>';

    document.body.appendChild(back);
    document.body.appendChild(sheet);

    // ONE DEFAULT FOR EVERY KIND: no deduction, on Anthony's
    // instruction, matching the portal. An absence used to open at
    // "deduct full" so that letting one go was a deliberate act. What
    // still carries that weight is the note: an absence settled at "no
    // deduction" cannot be saved without one.
    $('alPay').value = a.pay_treatment || 'none';

    function err(m) {
      $('alErr').innerHTML = m
        ? '<div class="note err" style="margin:12px 0 0">' + esc(m) + '</div>' : '';
    }
    function isAbsence() {
      return a.type === 'absent' || !!($('alAbsent') && $('alAbsent').checked);
    }
    function wantsTime() {
      return !!needsKind && !($('alAbsent') && $('alAbsent').checked);
    }
    function sync() {
      if ($('alTimeWrap')) $('alTimeWrap').classList.toggle('hidden', !wantsTime());
      $('alPayHint').textContent = isAbsence()
        ? 'A session they were rostered for and did not work is a deduction. '
          + 'Choose "No deduction" only if they told you and you agreed — and say so below.'
        : 'Recorded now so the history is complete. Nothing is worked out from it '
          + 'until pay rates are set up.';
    }
    if ($('alAbsent')) $('alAbsent').addEventListener('change', sync);
    $('alPay').addEventListener('change', sync);
    sync();

    // 'settle' | 'leave' | 'roster'. Always opens on settle: the other two
    // are deliberate choices somebody makes, not states a sheet can land in.
    var mode = 'settle';
    // Sessions that day with nothing punched against them. 'incomplete'
    // means they checked in and did not check out, which is a session they
    // were AT -- the database refuses to mark one as leave, so offering it
    // would be an action whose only outcome is an error.
    var dayShifts = [];
    // Every session that day, markable or not: the denominator of the
    // fraction, which the markable ones alone cannot give.
    var dayAll = [];
    function setMode(m) {
      mode = m;
      $('alRoutes').classList.toggle('hidden', m !== 'settle');
      $('alSettleWrap').classList.toggle('hidden', m !== 'settle');
      $('alLeaveWrap').classList.toggle('hidden', m !== 'leave');
      $('alRosterWrap').classList.toggle('hidden', m !== 'roster');
      $('alSave').textContent = m === 'leave'  ? 'Mark as leave'
                              : m === 'roster' ? 'Correct and close'
                              : 'Settle this alert';
      $('alCancel').textContent = m === 'settle' ? 'Cancel' : 'Back';
      err('');
    }
    // Which of that day's sessions are ticked, by id. Opens with this
    // one and everything after it: that is what a call at noon means,
    // and a nine o'clock they also missed is a separate absence with its
    // own explanation, left in the list untouched.
    var leavePick = {};
    function hoursOfShift(x) {
      var a = String(x.start_time || '00:00:00').slice(0, 5).split(':');
      var b = String(x.end_time   || '00:00:00').slice(0, 5).split(':');
      return Math.max(0, ((+b[0] * 60 + +b[1]) - (+a[0] * 60 + +a[1])) / 60);
    }
    function pickedIds() {
      return Object.keys(leavePick).filter(function (k) { return leavePick[k]; });
    }
    function renderLeaveList() {
      var box = $('alLeaveList');
      if (!box) return;
      if (!dayShifts.length) {
        box.innerHTML = '<p class="sub" style="margin:0;padding:8px 10px">'
          + 'Nothing on that day can be marked. A session somebody checked in to '
          + 'is not leave.</p>';
      } else {
        box.innerHTML = dayShifts.map(function (x) {
          var self = x.id === a.shift_id;
          return '<label class="pick-row"><input type="checkbox" data-sid="'
            + esc(x.id) + '"' + (leavePick[x.id] ? ' checked' : '') + ' />'
            + '<b>' + esc(hhmm(x.start_time)) + '\u2013' + esc(hhmm(x.end_time))
            + '</b><span class="sub">' + hoursOfShift(x) + 'h'
            + (self ? ' \u00b7 this alert' : '') + '</span></label>';
        }).join('');
        Array.prototype.forEach.call(box.querySelectorAll('input[data-sid]'),
          function (el) {
            el.addEventListener('change', function () {
              leavePick[el.getAttribute('data-sid')] = el.checked;
              leaveHint();
            });
          });
      }
      leaveHint();
    }
    // THE FRACTION IS OVER EVERY SESSION THAT DAY, punched or not, which
    // is what the database records against the leave. Working it out any
    // other way would put a number on screen the leave record will not
    // carry.
    function leaveHint() {
      var n = pickedIds().length;
      var all = 0, got = 0;
      dayAll.forEach(function (x) { all += hoursOfShift(x); });
      dayShifts.forEach(function (x) {
        if (leavePick[x.id]) got += hoursOfShift(x); });
      var frac = all > 0 ? Math.round((got / all) * 10) / 10 : 0;
      $('alLeaveHint').textContent = n + ' of ' + dayShifts.length + ' ticked'
        + (all > 0 ? ' \u00b7 ' + frac + ' of a day recorded, which is ' + got
                     + 'h of the ' + all + 'h rostered that day' : '');
      var t = currentLeaveType();
      var unpaid = !!t && t.is_paid === false;
      $('alLeavePayWrap').classList.toggle('hidden', !unpaid);
      if (unpaid) {
        $('alLeavePayHint').textContent = $('alLeavePay').value === 'half'
          ? 'Half of the ' + got + 'h ticked comes off.'
          : 'All ' + got + 'h ticked come off.';
      }
      $('alLeaveBal').textContent = unpaid
        ? t.label + ' is unpaid, so this has to say what comes off.'
        : '';
    }
    function currentLeaveType() {
      var id = $('alLeaveType').value;
      return hrLeaveTypes.filter(function (t) { return t.id === id; })[0] || null;
    }
    $('alToLeave').addEventListener('click', function () {
      loadLeaveTypes().then(function (types) {
        var mc = types.filter(function (t) { return /^MC$/i.test(t.code || ''); })[0];
        $('alLeaveType').innerHTML = types.map(function (t) {
          return '<option value="' + esc(t.id) + '">' + esc(t.label)
            + (t.is_paid === false ? ' (unpaid)' : '') + '</option>';
        }).join('');
        if (mc) $('alLeaveType').value = mc.id;
        setMode('leave');
        // That person's whole day. Fetched now rather than held: the HR
        // list carries alerts, not the roster around them.
        //
        // EVERY SESSION, not only the markable ones, because the
        // fraction the database records is over all of them -- a morning
        // they taught is in the denominator, and leaving it out would
        // show the afternoon as a whole day off.
        api('/rest/v1/shifts?select=id,status,is_void,start_time,end_time'
            + '&crew_id=eq.' + encodeURIComponent(a.crew_id)
            + '&shift_date=eq.' + encodeURIComponent(snap.shift_date)
            + '&is_void=eq.false&order=start_time.asc')
          .then(function (r) { return r.ok ? r.json() : []; })
          .then(function (rows) { setDay(rows || []); })
          .catch(function () { setDay([]); });
        setDay([]);
      });
    });
    // The rest of that day, ticked. A call at noon covers the noon
    // session and the four o'clock; it does not explain a nine o'clock
    // they also missed, which stays in the list for the reviewer to tick
    // if it belongs.
    function setDay(rows) {
      dayAll = rows;
      dayShifts = rows.filter(function (x) {
        return ['scheduled', 'absent', 'geofence_flag'].indexOf(x.status) >= 0;
      });
      leavePick = {};
      dayShifts.forEach(function (x) {
        if (String(x.start_time || '') >= String(snap.start_time || ''))
          leavePick[x.id] = true;
      });
      renderLeaveList();
    }
    $('alLeaveType').addEventListener('change', leaveHint);
    $('alLeavePay').addEventListener('change', leaveHint);
    $('alToRoster').addEventListener('click', function () { setMode('roster'); });
    $('alCancel').addEventListener('click', function () {
      if (mode !== 'settle') { setMode('settle'); return; }
      closeSheet();
    });

    $('alSave').addEventListener('click', function () {
      var btn0 = $('alSave');

      // ── This was leave ─────────────────────────────────────────────
      if (mode === 'leave') {
        var ids = pickedIds();
        if (!ids.length) {
          err('Tick at least one session. Nothing is marked otherwise.'); return; }
        // Only an unpaid kind carries a deduction. Sent with a paid one
        // it is refused rather than ignored, so it is not sent at all.
        var lt = currentLeaveType();
        var pay = (lt && lt.is_paid === false) ? $('alLeavePay').value : null;
        btn0.disabled = true; btn0.textContent = 'Marking…'; err('');
        rpc('mark_sessions_as_leave', {
          p_shift_ids: ids, p_leave_type_id: $('alLeaveType').value,
          p_note: ($('alNote').value || '').trim() || null,
          p_pay_treatment: pay
        }).then(function () { closeSheet(); loadHrAlerts(); })
          .catch(function (e) {
            // THE SHEET STAYS OPEN, carrying what the database said. An
            // allowance that is spent comes back with the figures in it
            // and unpaid leave named as the way out, and the reviewer
            // picks again from here with their ticks still set.
            btn0.disabled = false; btn0.textContent = 'Mark as leave';
            err(e.message || 'Could not mark that.');
          });
        return;
      }

      // ── The roster was wrong ───────────────────────────────────────
      if (mode === 'roster') {
        var st = $('alStart').value, en = $('alEnd').value;
        var why = ($('alWhy').value || '').trim();
        var outAt = $('alOutAt') ? ($('alOutAt').value || '') : '';
        if (!st || !en) { err('Both times are needed.'); return; }
        if (en <= st) { err('The session has to end after it starts.'); return; }
        if (!why) { err('Say why the times are being corrected.'); return; }
        btn0.disabled = true; btn0.textContent = 'Correcting…'; err('');
        rpc('correct_shift_times', {
          p_shift_id: a.shift_id, p_start: st, p_end: en, p_reason: why,
          p_in_at: null, p_out_at: outAt || null
        }).then(function () { closeSheet(); loadHrAlerts(); })
          .catch(function (e) {
            btn0.disabled = false; btn0.textContent = 'Correct and close';
            err(e.message || 'Could not correct that.');
          });
        return;
      }

      var note = ($('alNote').value || '').trim();
      var pay = $('alPay').value;
      var time = wantsTime() ? ($('alTime') || {}).value : '';

      // The time is still needed -- without it there is nothing to write.
      // THE NOTE IS NOT, on any kind: somebody trusted enough to settle an
      // alert is trusted enough to settle it without writing a sentence.
      // supabase_attendance_review_accountability.sql drops the database's
      // own version of that gate and records WHO settled it instead.
      if (wantsTime() && !time) { err('Enter the time.'); return; }

      var btn = $('alSave');
      btn.disabled = true; btn.textContent = 'Settling…';
      err('');

      var markAbsent = !!($('alAbsent') && $('alAbsent').checked);
      var step = Promise.resolve();

      if (wantsTime()) {
        // The session's own date plus the typed time, in the centre's
        // timezone. Built from the snapshot, which is the session as it
        // was when the alert was raised.
        step = step.then(function () {
          return api('/rest/v1/punches', {
            method: 'POST',
            body: JSON.stringify({
              shift_id: a.shift_id, crew_id: a.crew_id, type: needsKind,
              punched_at: new Date(snap.shift_date + 'T' + time + ':00+08:00').toISOString(),
              source: 'admin', accepted: true, remark: note
            })
          }).then(function (r) {
            if (!r.ok) return r.text().then(function (t) { throw new Error(readableError(t)); });
          });
        });
      }

      step.then(function () {
        return api('/rest/v1/alerts?id=eq.' + encodeURIComponent(a.id), {
          method: 'PATCH',
          body: JSON.stringify({
            status: 'resolved',
            resolution_action: markAbsent ? 'marked_absent'
                             : wantsTime() ? 'time_entered' : 'reviewed',
            pay_treatment: pay || null,
            remark: note || null,
            resolved_at: new Date().toISOString()
          })
        }).then(function (r) {
          if (!r.ok) return r.text().then(function (t) { throw new Error(readableError(t)); });
        });
      }).then(function () {
        // The session keeps whatever happened. is_unpaid_leave is
        // deliberately NOT set here: it means "this day was approved
        // unpaid leave", which is decided in Leave before the day, not by
        // whoever clears the alert afterwards.
        var patch = {};
        if (markAbsent) patch.status = 'absent';
        if (pay) patch.pay_treatment = pay;
        if (note) patch.remark = note;
        if (!Object.keys(patch).length) return;
        patch.updated_at = new Date().toISOString();
        return api('/rest/v1/shifts?id=eq.' + encodeURIComponent(a.shift_id), {
          method: 'PATCH', body: JSON.stringify(patch)
        }).then(function (r) {
          if (!r.ok) return r.text().then(function (t) { throw new Error(readableError(t)); });
        });
      }).then(function () {
        closeSheet();
        return loadHrAlerts();
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = 'Settle this alert';
        var m = String((e && e.message) || '');
        err(/punches_admin_needs_remark/.test(m)
          ? 'This database still requires a note on a hand-entered time. Type '
            + 'anything in Your note to save it.'
          : (e.message || 'Could not settle that.'));
      });
    });
  }

  function fmtWhen(iso) {
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short',
        day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
        .format(new Date(iso));
    } catch (e) { return iso; }
  }

  // ── Leave approvals ────────────────────────────────────────────────────
  function loadApprovals() {
    $('apprList').innerHTML = '<p class="empty">Loading…</p>';
    return Promise.all([
      loadHrRefs(),
      api('/rest/v1/leave_types?select=id,label,is_paid&order=sort_order.asc')
        .then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; }),
      api('/rest/v1/leave_requests?select=id,crew_id,leave_type_id,start_date,end_date,days,'
        + 'reason,status,document_path,applied_at,decision_note&order=applied_at.desc&limit=100')
        .then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; })
    ]).then(function (res) {
      apprList = { types: res[1] || [], rows: res[2] || [] };
      renderApprovals();
      refreshBadges();
    });
  }

  function renderApprovals() {
    var crewName = {}; hrCrew.forEach(function (c) { crewName[c.id] = c.full_name; });
    var typeLabel = {}; (apprList.types || []).forEach(function (t) { typeLabel[t.id] = t.label; });
    var rows = (apprList.rows || []).filter(function (r) {
      return apprSeg === 'all' || r.status === 'pending';
    });
    $('apprList').innerHTML = rows.length
      ? rows.map(function (r) {
          return '<div class="lv-req st-' + esc(r.status) + '" data-appr="' + esc(r.id) + '">'
            + '<div class="top"><div class="kind">' + esc(crewName[r.crew_id] || 'Someone') + '</div>'
            +   '<span class="lv-pill">' + esc(LV_STATUS[r.status] || r.status) + '</span></div>'
            + '<div class="when">' + esc(typeLabel[r.leave_type_id] || 'Leave') + ' · '
            +   esc(leaveRange(r)) + ' · ' + esc(Number(r.days).toFixed(Number(r.days) % 1 ? 1 : 0))
            +   ' day' + (Number(r.days) === 1 ? '' : 's') + '</div>'
            + (r.reason ? '<div class="why">' + esc(r.reason) + '</div>' : '')
            + (r.document_path ? '<button class="btn small-btn" data-doc="' + esc(r.document_path)
                + '" style="background:var(--slate-tx)">📎 Open document</button>' : '')
            + (r.status === 'pending'
                ? '<div style="display:flex;gap:8px;margin-top:9px">'
                  + '<button class="btn small-btn" data-no="' + esc(r.id) + '"'
                  +   ' style="flex:1;margin-top:0;background:var(--slate-tx)">Reject</button>'
                  + '<button class="btn small-btn" data-yes="' + esc(r.id) + '"'
                  +   ' style="flex:1;margin-top:0;background:var(--green-tx)">Approve</button></div>'
                : (r.decision_note ? '<div class="note info">Note: ' + esc(r.decision_note) + '</div>' : ''))
            + '</div>';
        }).join('')
      : '<p class="empty">' + (apprSeg === 'pending' ? 'Nothing waiting.' : 'No applications yet.') + '</p>';

    function decide(id, status, btn) {
      btn.disabled = true; btn.textContent = '…';
      rpc('decide_leave', { p_request_id: id, p_status: status })
        .then(function () {
          apprNote(status === 'approved' ? 'Approved.' : 'Rejected.');
          return loadApprovals();
        })
        .catch(function (e) {
          btn.disabled = false; btn.textContent = status === 'approved' ? 'Approve' : 'Reject';
          apprNote(e.message, true);
        });
    }
    Array.prototype.forEach.call($('apprList').querySelectorAll('[data-yes]'), function (b) {
      b.addEventListener('click', function () { decide(b.getAttribute('data-yes'), 'approved', b); });
    });
    Array.prototype.forEach.call($('apprList').querySelectorAll('[data-no]'), function (b) {
      b.addEventListener('click', function () { decide(b.getAttribute('data-no'), 'rejected', b); });
    });
    Array.prototype.forEach.call($('apprList').querySelectorAll('[data-doc]'), function (b) {
      b.addEventListener('click', function () { openLeaveDoc(b.getAttribute('data-doc'), b); });
    });
  }

  function apprNote(msg, bad) {
    $('apprMsg').innerHTML = msg
      ? '<div class="note ' + (bad ? 'err' : 'ok') + '">' + esc(msg) + '</div>' : '';
  }

  // A signed link that expires. The bucket is private; these are medical
  // certificates and must not be reachable by guessing a URL.
  function openLeaveDoc(path, btn) {
    var label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Opening…';
    fetch(cfg.supabaseUrl + '/storage/v1/object/sign/leave-docs/' + path, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ expiresIn: 300 })
    }).catch(asOffline).then(function (r) {
      if (!r.ok) throw new Error('Could not open that document.');
      return r.json();
    }).then(function (d) {
      window.open(cfg.supabaseUrl + '/storage/v1' + (d.signedURL || d.signedUrl), '_blank', 'noopener');
    }).catch(function (e) {
      apprNote(e.message, true);
    }).then(function () { btn.disabled = false; btn.textContent = label; });
  }

  // Counts on the HR tabs, so neither has to be opened to find out.
  function refreshBadges() {
    Promise.all([
      api('/rest/v1/alerts?select=id&status=eq.open').then(function (r) { return r.ok ? r.json() : []; }),
      canApprove()
        ? api('/rest/v1/leave_requests?select=id&status=eq.pending')
            .then(function (r) { return r.ok ? r.json() : []; })
        : Promise.resolve([])
    ]).then(function (res) {
      var a = (res[0] || []).length, l = (res[1] || []).length;
      $('alertBadge').textContent = a;
      $('alertBadge').classList.toggle('hidden', !a);
      $('apprBadge').textContent = l;
      $('apprBadge').classList.toggle('hidden', !l || !canApprove());
    }).catch(function () {});
  }

  // Used by Today, History, and a box re-opened for editing.
  function wireExplain(root) {
    Array.prototype.forEach.call(root.querySelectorAll('.chip'), function (c) {
      c.addEventListener('click', function () {
        var box = c.closest('.explain');
        var was = c.classList.contains('on');
        Array.prototype.forEach.call(box.querySelectorAll('.chip'), function (x) {
          x.classList.remove('on');
        });
        if (!was) c.classList.add('on');
        // "Something else" says nothing on its own, so ask for words.
        var ta = box.querySelector('textarea');
        var needsWords = !was && c.getAttribute('data-code') === 'other';
        ta.placeholder = needsWords ? 'What happened?' : 'Anything to add? (optional)';
        if (needsWords) ta.focus();
      });
    });

    Array.prototype.forEach.call(root.querySelectorAll('[data-send]'), function (b) {
      b.addEventListener('click', function () {
        var box = b.closest('.explain'), ta = box.querySelector('textarea');
        var text = (ta.value || '').trim();
        var chip = box.querySelector('.chip.on');
        var code = chip ? chip.getAttribute('data-code') : null;
        var err  = box.querySelector('.hint.err');
        if (err) err.remove();
        if (!code && !text) {
          box.insertAdjacentHTML('beforeend',
            '<div class="hint err">Pick a reason, or type what happened.</div>');
          return;
        }
        if (code === 'other' && !text) { ta.focus(); 
          box.insertAdjacentHTML('beforeend',
            '<div class="hint err">Tell us what happened.</div>');
          return;
        }
        var label = b.textContent;
        b.disabled = true; b.textContent = 'Sending…';
        rpc('set_my_alert_reason', { p_alert_id: b.getAttribute('data-send'),
                                     p_reason: text || null, p_code: code })
          .then(function () { refreshViews(); })
          .catch(function (e) {
            b.disabled = false; b.textContent = label;
            var old = box.querySelector('.hint.err');
            if (old) old.remove();
            box.insertAdjacentHTML('beforeend',
              '<div class="hint err">' + esc(e.message || 'Could not send that.') + '</div>');
          });
      });
    });
    Array.prototype.forEach.call(root.querySelectorAll('[data-edit]'), function (b) {
      b.addEventListener('click', function () { startEdit(b.getAttribute('data-edit')); });
    });
  }
  // Redraw whichever list is on screen.
  function refreshViews() {
    if (!$('viewHistory').classList.contains('hidden')) loadHistory();
    else loadToday();
  }

  function shiftById(id) {
    for (var i = 0; i < todayShifts.length; i++) {
      if (todayShifts[i].id === id) return todayShifts[i];
    }
    return null;
  }

  // Replaces the button in place rather than opening a dialog: a dialog on a
  // phone appears under the thumb that just tapped, which is the one place it
  // must not be.
  function confirmEarlyOut(btn, id, left) {
    var box = document.createElement('div');
    box.className = 'confirm-out';
    box.innerHTML =
        '<div class="confirm-head">' + left + ' minute' + (left === 1 ? '' : 's')
      +   ' still to go</div>'
      + '<div class="confirm-body">Checking out now ends the session early and'
      +   ' tells your admin. Tapped by mistake? Stay checked in.</div>'
      + '<div class="confirm-acts">'
      +   '<button class="btn ghost" data-stay>Stay checked in</button>'
      +   '<button class="btn warn" data-go>Check out anyway</button>'
      + '</div>';
    btn.parentNode.replaceChild(box, btn);

    function restore() {
      if (box.parentNode) box.parentNode.replaceChild(btn, box);
    }
    box.querySelector('[data-stay]').addEventListener('click', restore);
    box.querySelector('[data-go]').addEventListener('click', function () {
      restore();
      punch(id, 'out', btn);
    });
  }

  // What the card should offer. Previously this read the punches alone, so a
  // session already marked absent still showed a live Check in — the worker
  // tapped it and the server refused. A button that cannot work should not be
  // there at all.
  function buttonStage(s, p) {
    var ended = minutesPastEnd(s);
    if (s.status === 'absent') return 'absent';
    if (!p['in'])  return ended > 0 ? 'missed_in' : 'in';
    if (!p['out']) return ended > checkoutWindowMin ? 'missed_out' : 'out';
    return 'done';
  }
  // Say what specifically is closed. "Nothing more to do" reads as a
  // contradiction next to a box still asking for a reason.
  var CLOSED_NOTE = {
    absent:     'Marked absent. Your admin will close this.',
    missed_in:  'Too late to check in. Your admin will record this.',
    missed_out: 'Too late to check out. Your admin will record your time.'
  };
  // Minutes since the session's end, in the pool's timezone.
  function minutesPastEnd(s) {
    var t = String(s.end_time).split(':');
    var end = new Date(s.shift_date + 'T'
      + String(t[0]).padStart(2, '0') + ':' + String(t[1]).padStart(2, '0') + ':00+08:00');
    return (Date.now() - end.getTime()) / 60000;
  }

  function fmtClock(iso) {
    return new Intl.DateTimeFormat('en-GB',
      { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
  }
  function statusLabel(s) {
    return {
      scheduled: 'Scheduled', on_time: 'On time', late: 'Late',
      early_leave: 'Left early', incomplete: 'No check-out',
      absent: 'Absent', geofence_flag: 'Location flagged'
    }[s] || s;
  }

  // ── Punch ──────────────────────────────────────────────────────────────
  function getPosition() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) {
        reject(new Error('This device cannot provide a location.')); return;
      }
      navigator.geolocation.getCurrentPosition(
        function (pos) { resolve(pos.coords); },
        function (err) {
          reject(new Error(
            err.code === 1 ? 'Location permission is off. Turn it on for this app and try again.'
          : err.code === 3 ? 'Could not get a location in time. Move into the open and try again.'
                           : 'Could not get your location. Try again.'));
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    });
  }

  // A COACH STANDING AT THE RIGHT POOLSIDE IS NOT A FRAUD CASE.
  //
  // Two things go wrong often enough to need an answer that is not "try
  // again": the class is rostered at a pool it is not at, and the fix for
  // that is an hour away in the office; and the tap is from the right place
  // but the phone's fix is poor enough that the fence refuses it -- a wet
  // deck, a roof, a handset that reports 300 m of accuracy indoors.
  //
  // Neither is settled by making them stand there tapping. So the refusal
  // offers the two reasons the Edge Function names, and tapping one sends
  // the SAME coordinates again with that reason attached. The punch is
  // accepted, inside_fence still records that they were outside, and an
  // alert goes to the office to be settled -- which is the point: a tap
  // from outside that nobody had to look at would be a fence in name only.
  //
  // THE REASONS COME FROM THE REFUSAL, never from a list in here. The
  // function sends can_override precisely so that the phone and the fence
  // cannot disagree about which reasons exist.
  function punch(shiftId, type, btn, overrideReason) {
    var msg = $('punchMsg');
    msg.innerHTML = '';
    btn.disabled = true;
    btn.textContent = 'Getting your location…';

    var lastFix = 0, lastLng = 0;
    getPosition().then(function (c) {
      lastFix = c.latitude; lastLng = c.longitude;
      btn.textContent = 'Sending…';
      var payload = {
        shift_id: shiftId, type: type,
        lat: c.latitude, lng: c.longitude, accuracy_m: c.accuracy
      };
      if (overrideReason) payload.override_reason = overrideReason;
      return api('/functions/v1/punch', {
        method: 'POST',
        body: JSON.stringify(payload)
      }).then(function (r) {
        return r.json().then(function (d) { return { ok: r.ok, body: d }; });
      });
    }).then(function (res) {
      if (!res.ok) {
        var b = res.body || {};
        // The one refusal with a way forward. Everything else is still
        // just a sentence.
        if (b.reason === 'outside_geofence' && b.can_override && b.can_override.length) {
          offerOverride(shiftId, type, btn, b);
          return;
        }
        throw new Error(b.error ? b.error : 'Could not record that.');
      }
      var d = res.body.distance_m;
      var where = d == null ? '' : ' · ' + (d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m') + ' from the pool';
      msg.innerHTML = '<div class="note ok">'
        + '<b>✓ ' + (type === 'in' ? 'Checked in' : 'Checked out') + ' at '
        + esc(fmtClock(res.body.punched_at)) + '</b>' + esc(where)
        + (res.body.inside_fence === false
            ? '<div class="small">Recorded from outside ' + esc(res.body.location_name || 'the pool')
              + '. Your admin will see this and settle it.</div>' : '')
        + '<div class="ll">' + esc(lastFix.toFixed(6) + ', ' + lastLng.toFixed(6)) + '</div>'
        + '</div>';
      loadToday();
    }).catch(function (e) {
      msg.innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
      btn.disabled = false;
      btn.textContent = type === 'in' ? 'Check in' : 'Check out';
    });
  }

  // The refusal, and under it the two ways past it. The original button is
  // put back as well: moving closer and tapping again is still the right
  // answer when they can, and taking it away would make the override the
  // only road rather than the last one.
  function offerOverride(shiftId, type, btn, body) {
    var msg = $('punchMsg');
    btn.disabled = false;
    btn.textContent = type === 'in' ? 'Check in' : 'Check out';
    msg.innerHTML = '<div class="note err">' + esc(body.error || 'You are too far from the pool.')
      + '<div class="small" style="margin-top:8px">'
      + 'If moving closer will not help, say which of these it is. '
      + 'Your check-in goes through and your admin is asked to settle it.'
      + '</div>'
      + '<div class="ovr">' + body.can_override.map(function (o) {
          return '<button class="btn ghost" data-ovr="' + esc(o.reason) + '">'
               + esc(o.label) + '</button>';
        }).join('') + '</div>'
      + '</div>';
    Array.prototype.forEach.call(msg.querySelectorAll('[data-ovr]'), function (b) {
      b.addEventListener('click', function () {
        // Re-tapped through the ORIGINAL button, so the "Sending…" label
        // and the disabling land where the coach is already looking.
        punch(shiftId, type, btn, b.getAttribute('data-ovr'));
      });
    });
  }

  // ── History ────────────────────────────────────────────────────────────
  // ── My week ────────────────────────────────────────────────────────────
  // The whole week at once, not a day at a time. "When am I working this
  // week" is one question, and answering it should not cost seven taps —
  // which is the difference between this and the HR roster screen, where
  // you are editing one day and want it on its own.
  var wkStart = null;

  function weekLabel(startISO) {
    var endISO = addDaysISO(startISO, 6);
    var fmt = function (iso, opts) {
      return new Intl.DateTimeFormat('en-GB',
        Object.assign({ timeZone: TZ }, opts)).format(new Date(iso + 'T00:00:00+08:00'));
    };
    var sameMonth = startISO.slice(0, 7) === endISO.slice(0, 7);
    return fmt(startISO, { day: 'numeric', month: sameMonth ? undefined : 'short' })
         + ' – ' + fmt(endISO, { day: 'numeric', month: 'short' })
         + (startISO.slice(0, 4) === todayKL().slice(0, 4) ? '' : ' ' + startISO.slice(0, 4));
  }

  // Hours between two 'HH:MM:SS' times. Sessions do not cross midnight here,
  // and a negative span would mean bad data rather than a night shift.
  function spanHours(start, end) {
    var a = String(start).split(':'), b = String(end).split(':');
    var mins = (b[0] * 60 + (+b[1] || 0)) - (a[0] * 60 + (+a[1] || 0));
    return mins > 0 ? mins / 60 : 0;
  }

  function loadWeek() {
    if (!wkStart) wkStart = mondayOf(todayKL());
    var box = $('weekList');
    var scope = mine();
    if (!scope) { box.innerHTML = '<p class="empty">No sessions on your roster.</p>';
                  $('wkmTotal').textContent = ''; return; }
    var from = wkStart, to = addDaysISO(wkStart, 6);
    $('wkmLabel').textContent = weekLabel(wkStart);
    $('wkmToday').classList.toggle('hidden', wkStart === mondayOf(todayKL()));
    box.innerHTML = '<p class="empty">Loading…</p>';
    $('wkmTotal').textContent = '';

    var tomorrow = addDaysISO(todayKL(), 1);
    Promise.all([
      api('/rest/v1/shifts?select=id,shift_date,start_time,end_time,status,is_void,'
        + 'locations(name),shift_categories(name)'
        + '&shift_date=gte.' + from + '&shift_date=lte.' + to + scope
        + '&order=shift_date.asc,start_time.asc')
        .then(function (r) { return r.ok ? r.json() : []; }),
      // Who else is on, for tomorrow onward only. Today's answer is
      // already on the Today screen beside the check-in button, and for a
      // day already gone it tells a worker something they were there for.
      //
      // One call for the whole span rather than one per day: this screen
      // opens on pool-deck wifi. A database without the function yet
      // answers 404, which lands here as an empty list and leaves the
      // week looking exactly as it did before.
      (to < tomorrow ? Promise.resolve([])
        : rpc('get_my_roster_buddies', {
            p_from: from < tomorrow ? tomorrow : from, p_to: to
          }).catch(function () { return []; })),
      // Why the week is empty, when it is. "Nothing rostered" and "not
      // published yet" look identical to the worker and mean opposite
      // things: one is a day off, the other is a roster still being
      // written.
      rpc('roster_week_state', { p_week_start: wkStart }).catch(function () { return null; })
    ]).then(function (res) {
        var rows = (res[0] || []).filter(function (s) { return !s.is_void; });
        var mates = res[1] || [];
        var wkState = res[2] || null;
        var today = todayKL();
        var hours = 0;
        rows.forEach(function (s) { hours += spanHours(s.start_time, s.end_time); });

        $('wkmTotal').textContent = rows.length
          ? rows.length + (rows.length === 1 ? ' session · ' : ' sessions · ')
            + hours.toFixed(hours % 1 ? 1 : 0) + (hours === 1 ? ' hour' : ' hours')
          : (wkState && wkState.live === false
              ? 'This week’s roster is not published yet.'
              : 'Nothing rostered this week.');

        if (!rows.length) {
          box.innerHTML = wkState && wkState.live === false
            ? '<p class="empty">The roster for this week has not been published yet. '
              + 'It appears here once your manager puts it up.</p>'
            : '<p class="empty">No sessions this week. '
              + 'If that looks wrong, speak to your manager.</p>';
          return;
        }

        // Keyed by shift, not by day: two sessions on one day can be at
        // two different pools, and the people at one are not the people
        // at the other.
        var mateBy = {};
        mates.forEach(function (m) {
          (mateBy[m.shift_id] = mateBy[m.shift_id] || []).push(m);
        });

        var byDay = {};
        rows.forEach(function (s) { (byDay[s.shift_date] = byDay[s.shift_date] || []).push(s); });

        var out = '';
        for (var i = 0; i < 7; i++) {
          var iso = addDaysISO(wkStart, i);
          var list = byDay[iso] || [];
          var isToday = iso === today;
          var past = iso < today;
          out += '<div class="wkday' + (isToday ? ' is-today' : '') + (past ? ' is-past' : '') + '">'
               + '<div class="wkday-head">'
               +   '<span class="wkday-name">' + esc(prettyDate(iso).replace(/,.*$/, '')) + '</span>'
               +   (isToday ? '<span class="wkday-tag">Today</span>' : '')
               + '</div>';
          if (!list.length) {
            out += '<div class="wkday-off">Off</div>';
          } else {
            out += list.map(function (s) {
              var place = (s.locations && s.locations.name) || '';
              var cat   = (s.shift_categories && s.shift_categories.name) || '';
              return '<div class="wkrow">'
                   +   '<div class="wkrow-time">' + esc(prettyTime(s.start_time))
                   +     ' – ' + esc(prettyTime(s.end_time)) + '</div>'
                   +   '<div class="wkrow-where">' + esc([place, cat].filter(Boolean).join(' · ')) + '</div>'
                   +   matesLine(iso, today, mateBy[s.id])
                   // Only once a session is over does its outcome mean
                   // anything. A "Scheduled" chip on Thursday's work tells
                   // nobody anything they did not already know.
                   +   (s.status && s.status !== 'scheduled'
                        ? '<span class="pill p-' + esc(s.status) + '">' + esc(statusLabel(s.status)) + '</span>'
                        : '')
                   + '</div>';
            }).join('');
          }
          out += '</div>';
        }
        box.innerHTML = out;
      })
      .catch(function (e) {
        box.innerHTML = '<div class="note err">' + esc(readableError(e.message, OFFLINE)) + '</div>';
      });
  }

  // "Also here" under a session on the week screen.
  //
  // Only tomorrow onward: today's is on the Today screen next to the
  // check-in button, and a past day is a day the worker was at.
  //
  // A future day with nobody else on it says so out loud rather than
  // printing nothing. Nothing is what a missing feature looks like, and
  // the difference matters at 7am: being the only one on deck is the
  // thing worth knowing in advance.
  function matesLine(iso, today, list) {
    if (iso <= today) return '';
    if (!list || !list.length) return '<div class="wkrow-alone">On your own at this session.</div>';
    return '<div class="wkrow-mates">Also here: ' + list.map(function (m) {
      return '<b>' + esc(m.buddy_name || '—') + '</b>'
           + (m.buddy_start && m.buddy_end
              ? ' <span class="mate-when">' + esc(prettyTime(m.buddy_start))
                + '–' + esc(prettyTime(m.buddy_end)) + '</span>'
              : '');
    }).join(' · ') + '</div>';
  }

  function loadHistory() {
    var box = $('historyList');
    box.innerHTML = '<p class="empty">Loading…</p>';
    var from = new Date(Date.now() - 30 * 86400000);
    var fromStr = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(from);
    var scope = mine();
    if (!scope) { box.innerHTML = '<p class="empty">Nothing in the last 30 days.</p>'; return; }
    var q = '/rest/v1/shifts?select=id,shift_date,start_time,end_time,status,late_min,early_min,remark,'
          + 'locations(name)&shift_date=gte.' + fromStr
          + '&shift_date=lt.' + todayKL() + scope + '&order=shift_date.desc,start_time.desc';

    Promise.all([
      api(q).then(function (r) { return r.ok ? r.json() : []; }),
      loadMyAlerts()
    ]).then(function (res) {
      var rows = res[0] || [];
      myAlerts = res[1] || [];
      // HISTORY IS WHAT IS FINISHED. A session with an open alert is not
      // history, it is unfinished business, and it is on Today under
      // "Still open" -- so it is not listed twice. Showing it in both
      // places is how a coach answers the same alert on one screen and
      // then finds it apparently unanswered on the other.
      var pinned = rows.filter(function (s) { return openAlerts(s.id); }).length;
      rows = rows.filter(function (s) { return !openAlerts(s.id); });
      var pinnedNote = pinned
        ? '<div class="note info">' + pinned + ' earlier session'
          + (pinned === 1 ? ' is' : 's are') + ' still open and waiting \u2014 '
          + (pinned === 1 ? 'it is' : 'they are') + ' on <b>Today</b>, under '
          + '\u201cStill open\u201d.</div>'
        : '';
      if (!rows.length) {
        box.innerHTML = pinnedNote
          + '<p class="empty">Nothing settled in the last 30 days.</p>';
        return;
      }
      box.innerHTML = pinnedNote + rows.map(function (s) {
        var bits = [];
        if (s.late_min)  bits.push('Late ' + s.late_min + ' min');
        if (s.early_min) bits.push('Left early ' + s.early_min + ' min');
        if (s.remark)    bits.push('Admin note: ' + s.remark);
        return ''
          + '<div class="card s-' + esc(s.status) + outcomeCls(s.id) + '">'
          +   '<div class="time">' + esc(prettyDate(s.shift_date)) + '</div>'
          +   '<div class="loc">' + esc(prettyTime(s.start_time)) + ' – ' + esc(prettyTime(s.end_time))
          +     ' · ' + esc((s.locations && s.locations.name) || '') + '</div>'
          +   (bits.length ? '<div class="meta">' + esc(bits.join(' · ')) + '</div>' : '')
          +   '<div style="margin-top:8px"><span class="pill p-' + esc(s.status) + '">'
          +     esc(statusLabel(s.status)) + '</span></div>'
          +   outcomeLine(s.id)
          +   explainBox(s)
          + '</div>';
      }).join('');
      wireExplain(box);
      startCountdowns();
    }).catch(function (e) {
      box.innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
    });
  }

  // ── Summary ────────────────────────────────────────────────────────────
  function loadSummary() {
    var box = $('summaryBody');
    box.innerHTML = '<p class="empty">Loading…</p>';
    api('/rest/v1/v_attendance_monthly?select=*&order=period.desc')
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        if (!rows.length) { box.innerHTML = '<p class="empty">No hours recorded yet.</p>'; return; }
        var byPeriod = {};
        rows.forEach(function (r) { (byPeriod[r.period] = byPeriod[r.period] || []).push(r); });
        box.innerHTML = Object.keys(byPeriod).sort().reverse().map(function (p) {
          var label = new Intl.DateTimeFormat('en-GB',
            { timeZone: TZ, month: 'long', year: 'numeric' }).format(new Date(p + 'T00:00:00+08:00'));
          return '<h2>' + esc(label) + '</h2>'
            + '<table><thead><tr><th>Category</th><th class="num">Sessions</th>'
            + '<th class="num">Hours</th><th class="num">Late</th><th class="num">Absent</th></tr></thead><tbody>'
            + byPeriod[p].map(function (r) {
                return '<tr><td>' + esc(r.category_name) + '</td>'
                  + '<td class="num">' + esc(r.sessions) + '</td>'
                  + '<td class="num">' + Number(r.attended_hours || 0).toFixed(1) + '</td>'
                  + '<td class="num">' + esc(r.late_count || 0) + '</td>'
                  + '<td class="num">' + esc(r.absent_count || 0) + '</td></tr>';
              }).join('')
            + '</tbody></table>';
        }).join('');
      }).catch(function (e) {
        box.innerHTML = '<div class="note err">' + esc(e.message) + '</div>';
      });
  }

  // ── Forgotten password ─────────────────────────────────────────────────
  // A code to the mobile on the crew record, and then THEY choose the
  // password. It is deliberately not a way in: the code gets as far as
  // the choosing, and the sign-in that follows is the ordinary one, with
  // the password they have just typed. A code that signed you straight
  // in would make every crew phone a permanent key to the register, and
  // a phone is lost, lent and resold far more often than a password is
  // guessed.
  //
  // Everything that decides who may be sent a message — the caps, the
  // record being active, the login existing, the mobile being there —
  // lives in the database behind the staff-reset function. Nothing here
  // is a check; it is a form.
  var resetCooldown = 0, resetTimer = null;

  function resetCall(bodyObj) {
    return fetch(cfg.supabaseUrl + '/functions/v1/staff-reset', {
      method: 'POST',
      headers: { 'apikey': cfg.supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj)
    }).catch(asOffline).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || d.error) throw new Error(d.error || 'That did not work. Try again.');
        return d;
      });
    });
  }

  function showReset(on) {
    hide($('resetAskError')); hide($('resetDoError'));
    if (on) {
      // Carry over whatever they already typed on the sign-in screen —
      // somebody who has just failed a sign-in has their staff ID in
      // front of them and should not have to find it again.
      $('resetId').value = $('staffId').value.trim() || $('resetId').value;
      $('resetAskForm').classList.remove('hidden');
      $('resetDoForm').classList.add('hidden');
      hide($('loginScreen')); show($('resetScreen'));
      try { $('resetId').focus(); } catch (e) {}
    } else {
      if (resetTimer) { clearInterval(resetTimer); resetTimer = null; }
      $('resetCode').value = $('resetPw').value = $('resetPw2').value = '';
      hide($('resetScreen')); show($('loginScreen'));
    }
  }

  // The resend button is held for exactly as long as the DATABASE will
  // refuse another code. The number travels back with the permission
  // rather than being written here as well: two copies of one setting is
  // how the office changes a limit in one of them.
  function holdResend(sec) {
    var btn = $('resetAgain');
    resetCooldown = sec || 0;
    if (resetTimer) clearInterval(resetTimer);
    function tick() {
      if (resetCooldown <= 0) {
        clearInterval(resetTimer); resetTimer = null;
        btn.disabled = false; btn.textContent = 'Send another code';
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Send another code (' + resetCooldown + 's)';
      resetCooldown--;
    }
    tick();
    resetTimer = setInterval(tick, 1000);
  }

  function sendResetCode(btn, errEl, label) {
    var id = $('resetId').value.trim();
    hide(errEl); btn.disabled = true; btn.textContent = 'Sending…';
    return resetCall({ action: 'request', staff_id: id })
      .then(function (d) {
        $('resetUser').value = id;
        $('resetSentNote').textContent =
          'We sent a code to ' + (d.masked || 'your mobile')
          + '. It is good for a few minutes.';
        $('resetAskForm').classList.add('hidden');
        $('resetDoForm').classList.remove('hidden');
        holdResend(d.cooldown_sec || 60);
        try { $('resetCode').focus(); } catch (e) {}
      })
      .catch(function (ex) { errEl.textContent = ex.message; show(errEl); })
      .then(function () { btn.disabled = false; btn.textContent = label; });
  }

  $('forgotLink').addEventListener('click', function (e) {
    e.preventDefault(); showReset(true);
  });
  $('resetBack').addEventListener('click', function () { showReset(false); });
  $('resetBack2').addEventListener('click', function () { showReset(false); });

  $('resetAskForm').addEventListener('submit', function (e) {
    e.preventDefault();
    sendResetCode($('resetAskBtn'), $('resetAskError'), 'Text me a code');
  });

  $('resetAgain').addEventListener('click', function () {
    sendResetCode($('resetAgain'), $('resetDoError'), 'Send another code');
  });

  $('resetDoForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('resetDoBtn'), err = $('resetDoError');
    var id = $('resetUser').value || $('resetId').value.trim();
    var code = $('resetCode').value.trim();
    var a = $('resetPw').value, b = $('resetPw2').value;
    hide(err);
    // The two cheap checks are made here as well as in the function, so
    // that a mistyped second password does not spend one of the handful
    // of codes a number is allowed in a day.
    if (a !== b) { err.textContent = 'The two new passwords do not match.'; show(err); return; }
    if (a.length < 8) { err.textContent = 'Use at least 8 characters.'; show(err); return; }
    btn.disabled = true; btn.textContent = 'Setting…';
    resetCall({ action: 'confirm', staff_id: id, code: code, new_password: a })
      // Straight in with the password they have just chosen. Signing in
      // here rather than sending them back to the form is the whole
      // point: somebody standing at a poolside with a class in the water
      // has typed enough.
      .then(function () { return doLogin(id, a, true); })
      .then(function () { rememberStaffId(id, true); offerCredentialSave(id, a); })
      .then(loadProfile)
      .then(function () {
        if (resetTimer) { clearInterval(resetTimer); resetTimer = null; }
        $('resetCode').value = $('resetPw').value = $('resetPw2').value = '';
        hide($('resetScreen'));
      })
      .catch(function (ex) {
        err.textContent = ex.message; show(err);
        clearSession(); session = null;
      })
      .then(function () { btn.disabled = false; btn.textContent = 'Set it and sign in'; });
  });

  // ── Wiring ─────────────────────────────────────────────────────────────
  $('loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('loginBtn'), err = $('loginError');
    hide(err); btn.disabled = true; btn.textContent = 'Signing in…';
    var id = $('staffId').value.trim(), pw = $('password').value, keep = $('keepMe').checked;
    doLogin(id, pw, keep)
      .then(function () {
        // Only once the credentials are known good — no point remembering a
        // staff ID that was mistyped, or offering to save a wrong password.
        rememberStaffId(id, keep);
        offerCredentialSave(id, pw);
      })
      .then(loadProfile)
      .catch(function (ex) {
        err.textContent = ex.message; show(err);
        clearSession(); session = null;
      })
      .then(function () { btn.disabled = false; btn.textContent = 'Sign in'; });
  });

  $('consentBtn').addEventListener('click', function () {
    var btn = $('consentBtn'), err = $('consentError');
    hide(err); btn.disabled = true; btn.textContent = 'Saving…';
    rpc('record_my_consent').then(function (at) {
      profile.consented_at = at || new Date().toISOString();
      enterApp();
    }).catch(function (e) {
      err.textContent = e.message; show(err);
    }).then(function () {
      btn.disabled = false; btn.textContent = 'I understand — continue';
    });
  });

  $('passwordForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('pwBtn'), err = $('pwError');
    var cur = $('curPw').value, a = $('newPw').value, b = $('newPw2').value;
    hide(err);
    if (a !== b) { err.textContent = 'The two new passwords do not match.'; show(err); return; }
    if (a.length < 8) { err.textContent = 'Use at least 8 characters.'; show(err); return; }
    if (a === cur) { err.textContent = 'Choose something different from the one you were given.'; show(err); return; }
    btn.disabled = true; btn.textContent = 'Saving…';
    fetch(cfg.supabaseUrl + '/functions/v1/staff-auth', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ action: 'change_own_password', current_password: cur, new_password: a })
    }).catch(asOffline).then(function (r) {
      return r.json().catch(function () { return {}; })
        .then(function (d) { if (!r.ok) throw new Error(d.error || 'Could not save that.'); });
    }).then(function () {
      profile.must_change_password = false;
      offerCredentialSave(profile.staff_id || $('pwUser').value, a);
      $('curPw').value = $('newPw').value = $('newPw2').value = '';
      enterApp();
    }).catch(function (ex) {
      err.textContent = ex.message; show(err);
    }).then(function () {
      btn.disabled = false; btn.textContent = 'Save password';
    });
  });
  // Skipping keeps the offer for next sign-in; it is spent only by using it.
  $('pwLater').addEventListener('click', function () {
    $('curPw').value = $('newPw').value = $('newPw2').value = '';
    enterApp();
  });

  // ── Account menu ───────────────────────────────────────────────────────
  // Sign out lived at the bottom of My summary, which nobody would think to
  // look for. It belongs with the name it signs out of.
  function closeMenu() {
    $('whoMenu').classList.add('hidden');
    $('whoBtn').setAttribute('aria-expanded', 'false');
  }
  function toggleMenu() {
    var open = $('whoMenu').classList.toggle('hidden') === false;
    $('whoBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  $('whoBtn').addEventListener('click', function (e) { e.stopPropagation(); toggleMenu(); });
  document.addEventListener('click', function (e) {
    if (!$('whoMenu').classList.contains('hidden') && !$('whoMenu').contains(e.target)) closeMenu();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeMenu(); });

  // Only shown while their one change is still available, so the menu never
  // offers something that would be refused.
  $('menuPassword').addEventListener('click', function () {
    closeMenu();
    pwOffered = false;
    maybeOfferPasswordChange();
  });

  $('leaveApplyBtn').addEventListener('click', openLeaveForm);

  // ── My week wiring ──
  $('wkmPrev').addEventListener('click', function () {
    wkStart = addDaysISO(wkStart || mondayOf(todayKL()), -7); loadWeek();
  });
  $('wkmNext').addEventListener('click', function () {
    wkStart = addDaysISO(wkStart || mondayOf(todayKL()), 7); loadWeek();
  });
  $('wkmToday').addEventListener('click', function () {
    wkStart = mondayOf(todayKL()); loadWeek();
  });

  // ── HR wiring ──
  $('hrToggle').addEventListener('click', function () { setMode(!hrMode); });
  // A coach on a Sunday is looking at tomorrow, and tomorrow is the next
  // week. Without these the strip is a wall on both sides.
  function clsShiftWeek(n) {
    clsWeek = addDaysISO(clsWeek, n);
    clsDay = (clsWeek === mondayOf(todayKL())) ? todayKL() : clsWeek;
    loadClasses();
  }
  $('clsPrev').addEventListener('click', function () { clsShiftWeek(-7); });
  $('clsNext').addEventListener('click', function () { clsShiftWeek(7); });

  $('wkPrev').addEventListener('click', function () {
    rsWeekStart = addDaysISO(rsWeekStart, -7); rsDay = rsWeekStart; rosterNote(''); loadRoster();
  });
  $('wkNext').addEventListener('click', function () {
    rsWeekStart = addDaysISO(rsWeekStart, 7); rsDay = rsWeekStart; rosterNote(''); loadRoster();
  });
  $('rsAdd').addEventListener('click', function () { openShiftSheet(null); });
  $('rsCopy').addEventListener('click', copyLastWeek);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });

  Array.prototype.forEach.call($('alertSeg').querySelectorAll('[data-seg]'), function (b) {
    b.addEventListener('click', function () {
      hrAlertSeg = b.getAttribute('data-seg');
      Array.prototype.forEach.call($('alertSeg').querySelectorAll('[data-seg]'), function (x) {
        x.classList.toggle('on', x === b);
      });
      loadHrAlerts();
    });
  });
  Array.prototype.forEach.call($('apprSeg').querySelectorAll('[data-seg]'), function (b) {
    b.addEventListener('click', function () {
      apprSeg = b.getAttribute('data-seg');
      Array.prototype.forEach.call($('apprSeg').querySelectorAll('[data-seg]'), function (x) {
        x.classList.toggle('on', x === b);
      });
      renderApprovals();
    });
  });

  $('consentSignOut').addEventListener('click', signOut);
  $('signOutBtn').addEventListener('click', signOut);

  Array.prototype.forEach.call(document.querySelectorAll('nav button'), function (b) {
    b.addEventListener('click', function () {
      var v = b.getAttribute('data-view');
      // The Me button on the HR bar is a way back, not a seventh view.
      if (hrMode && v === 'Today') { if (isOffice()) return; setMode(false); return; }
      showView(v);
      if (v === 'Today') loadToday();
    });
  });

  // Refresh Today when the app comes back to the foreground — a worker
  // typically reopens it at the pool, minutes after last looking at it.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && profile && !isOffice()
        && !$('viewToday').classList.contains('hidden')) loadToday();
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    });
  }

  boot();
})();
