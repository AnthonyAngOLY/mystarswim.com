// ─────────────────────────────────────────────────────────────────────────
//  Ikan Do It! — the office screen
// ─────────────────────────────────────────────────────────────────────────
//  Plain JavaScript against Supabase's own REST endpoints, the same way
//  ikan/app.js works. No library and no build step: one file a browser
//  runs as written, which is also one file to read when something is
//  wrong at the desk on the morning of the meet.
//
//  WHY THIS EXISTS
//  The meet had no organiser screen at all. The ROLE existed from the
//  first migration -- an auth user carrying app_metadata.ikan_role =
//  'admin' passes ikan_is_admin(), and all eleven tables already had a
//  policy for it -- but nothing rendered it, so "who has entered" could
//  only be answered by reading tables one at a time in the dashboard.
//
//  A PAGE OF ITS OWN, NOT A TAB IN THE SCHEDULER. The academy and the
//  meet are separate Supabase projects on purpose, and the scheduler
//  bundle holds no Ikan credentials. Folding this in would have meant
//  putting them there and signing the user into two systems at once on
//  one screen. This way the meet's data stays where the meet's data is,
//  and the page can be handed to whoever is running the desk without
//  handing them the academy.
//
//  WHAT "THE SAME CREDENTIAL" MEANS TODAY. The two projects share no
//  auth, so this signs in against the IKAN project. Use the same email
//  and the same password as the scheduler and it feels like one login --
//  but they are two accounts, and changing one does not change the
//  other. Real single sign-on would need an Edge Function holding the
//  Ikan service key and checking the academy's role before it answered,
//  which is a door through a wall that was put there deliberately. That
//  is Anthony's call to make, not a thing to build quietly.
//
//  EVERY ADMIN HAS FULL ACCESS, which is what was asked for. The Ikan
//  database has one administrative role and no gradations inside it, so
//  there is nothing here that one admin can do and another cannot.
// ─────────────────────────────────────────────────────────────────────────
(function () {
  'use strict';

  var cfg = window.APP_CONFIG || {};
  var KEY = cfg.supabaseAnonKey;
  var URL = cfg.supabaseUrl;
  // THE SAME KEY THE PORTAL USES. One login page, one session: somebody
  // who signs in at /app and turns out to be an admin is sent here and is
  // already signed in. A second store would have asked them twice.
  var STORE = 'ikan.session.v1';
  var LOGIN = './app.html';

  var session = null;
  var settings = null;      // ikan_settings — only an admin may read it
  var news = [];            // ikan_announcements — drafts included, for an admin
  var refunds = [];         // ikan_refunds — money going back out
  var summary = null;       // ikan_entry_summary() — where the meet stands
  // Whether the migration behind each has been run yet. A merge ships
  // this page; the SQL is Anthony's, afterwards.
  var refundsReady = true;
  var summaryReady = true;

  // The one sentence either panel shows while its file is still to be
  // run. It names the file, because "not set up" with no next step is a
  // dead end on a screen somebody is standing in front of.
  function notYet(file) {
    return '<p class="sub">Not set up yet. Run <b>' + esc(file) + '</b> in the '
      + 'Supabase SQL editor and reload this page. Everything else on this desk '
      + 'works without it.</p>';
  }
  var events = [];
  var groups = [];
  var rows = [];            // one per swimmer, with its account and entries
  var payments = [];
  var email = '';

  // ── Tiny helpers, same shapes as the portal ───────────────────────
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function show(id) {
    $('s-desk').classList.toggle('on', id === 's-desk');
    $('who').hidden = (id !== 's-desk');
    window.scrollTo(0, 0);
  }
  function say(el, text, kind) {
    el.className = 'msg' + (text ? ' show ' + (kind || 'bad') : '');
    el.textContent = text || '';
  }
  function busy(btn, on, label) {
    btn.disabled = on;
    if (on) { btn.dataset.was = btn.textContent; btn.textContent = label || 'Working…'; }
    else if (btn.dataset.was) { btn.textContent = btn.dataset.was; }
  }
  function money(cents) {
    return 'RM' + ((Number(cents) || 0) / 100).toFixed(2);
  }
  // A plain date read the same everywhere on earth. The portal learned
  // this the hard way: new Date('2027-01-31T00:00:00') is parsed in the
  // BROWSER's zone, and in Ipoh that formats back as the 30th.
  function shortDate(value) {
    if (!value) return '';
    var d = new Date(String(value).slice(0, 10) + 'T00:00:00Z');
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short',
      year: 'numeric', timeZone: 'UTC' });
  }

  var OFFLINE = 'Cannot reach Ikan Do It!. Check your connection and try again.';

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ apikey: KEY, 'Content-Type': 'application/json' },
      session ? { Authorization: 'Bearer ' + session.access_token } : {},
      opts.headers || {});
    return fetch(URL + path, opts).then(function (r) {
      return r.text().then(function (t) {
        var body = null;
        try { body = t ? JSON.parse(t) : null; } catch (e) { body = t; }
        return { ok: r.ok, status: r.status, body: body };
      });
    }, function () { throw new Error(OFFLINE); });
  }
  function reason(r, fallback) {
    var b = r && r.body;
    var m = b && (b.msg || b.message || b.error_description || b.error || b.hint);
    if (typeof b === 'string' && b) m = b;
    return m || fallback;
  }

  function loadSession() {
    try { session = JSON.parse(localStorage.getItem(STORE) || 'null'); }
    catch (e) { session = null; }
  }
  function signOut() {
    session = null; settings = null; rows = []; payments = [];
    try { localStorage.removeItem(STORE); } catch (e) {}
    window.location.replace(LOGIN);
  }

  // ── Who may be here ───────────────────────────────────────────────
  //
  // THE PROBE IS ikan_settings, and that is not arbitrary: it is the one
  // table a signed-in NON-admin cannot read, because it holds the bank
  // account. Everybody signed in may read the events and the age bands,
  // so neither of those could tell an admin from a parent. Asking the
  // database rather than reading a claim out of the token also means the
  // answer is the same one every later request will get.
  function checkAdmin() {
    return api('/rest/v1/ikan_settings?select=*&limit=1').then(function (r) {
      if (!r.ok) throw new Error(reason(r, 'Could not check this account.'));
      if (!Array.isArray(r.body) || !r.body.length) {
        throw new Error('That account is signed in, but it is not an office account '
          + 'for this meet. Ask Anthony to add ikan_role: admin to it.');
      }
      settings = r.body[0];
      // Whoever this is, as the token knows them: a phone for an admin
      // created the way everybody else signs in.
      return api('/auth/v1/user').then(function (u) {
        if (u.ok && u.body) email = u.body.phone ? ('+' + u.body.phone) : (u.body.email || '');
        return true;
      });
    });
  }

  // ── Everything the desk draws ─────────────────────────────────────
  //
  // Four reads, run together. A screen that asks four questions one
  // after another over a slow connection shows four different things at
  // four different moments.
  function loadAll() {
    return Promise.all([
      api('/rest/v1/ikan_events?select=*&order=sort_order.asc'),
      api('/rest/v1/ikan_age_groups?select=*&order=sort_order.asc'),
      api('/rest/v1/ikan_swimmers?select=*,account:ikan_accounts(*),'
          + 'entries:ikan_entries(id,event_id,withdrawn_at)&order=created_at.desc'),
      api('/rest/v1/ikan_payments?select=*,account:ikan_accounts(*)&order=created_at.desc'),
      api('/rest/v1/ikan_announcements?select=*&order=pinned.desc,created_at.desc'),
      api('/rest/v1/ikan_refunds?select=*,account:ikan_accounts(*),'
          + 'swimmer:ikan_swimmers(full_name)&order=created_at.desc'),
      api('/rest/v1/rpc/ikan_entry_summary', { method: 'POST', body: '{}' })
    ]).then(function (res) {
      // THE FIRST FIVE ARE THE DESK. Without them there is nothing to
      // draw and saying so is right.
      res.slice(0, 5).forEach(function (r) {
        if (!r.ok) throw new Error(reason(r, 'Could not read the entry list.'));
      });
      events   = res[0].body || [];
      groups   = res[1].body || [];
      rows     = res[2].body || [];
      payments = res[3].body || [];
      news     = res[4].body || [];

      // THE LAST TWO MAY NOT EXIST YET, AND THAT IS NORMAL. A merge
      // publishes this page; the SQL behind it is run by hand
      // afterwards, so there is always a window where ikan_refunds and
      // ikan_entry_summary() are not there. Treating that window as a
      // broken desk is what it did on the first live load: every panel
      // went dark behind "Nothing here is up to date" because one table
      // 404'd. The academy has had missingColumn() for this since the
      // venue work; this is the same rule, late.
      refundsReady = !!res[5].ok;
      summaryReady = !!res[6].ok;
      refunds = refundsReady ? (res[5].body || []) : [];
      summary = summaryReady ? (res[6].body || null) : null;
      index();
    });
  }

  // ── Derived, once, rather than in every cell ──────────────────────
  var byAccount = {};

  function ageOf(dob) {
    // Age is taken BY YEAR, as of a fixed date, not by birthday: a child
    // who turns 9 at any point in 2027 swims in the 9-10 group. The
    // database says it the same way in ikan_age().
    if (!dob || !settings) return null;
    return Number(String(settings.age_as_of).slice(0, 4)) - Number(String(dob).slice(0, 4));
  }
  function groupOf(dob) {
    var a = ageOf(dob);
    if (a == null) return null;
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      if (g.is_active === false) continue;
      if (a >= g.min_age && (g.max_age == null || a <= g.max_age)) return g;
    }
    return null;
  }
  function eventById(id) {
    for (var i = 0; i < events.length; i++) if (events[i].id === id) return events[i];
    return null;
  }
  function refOf(r) {
    var code = (settings && settings.series_code) || 'IK';
    var no = r.account ? r.account.account_no : 0;
    return code + '-' + String(no).padStart(4, '0') + '-' + r.swimmer_no;
  }

  // The money is per ACCOUNT, not per swimmer: the fee is flat per
  // swimmer and a family pays once. Worked out the same way the database
  // works it out, because a second arithmetic is a second answer.
  function index() {
    byAccount = {};
    var fee = (settings && settings.entry_fee_cents) || 0;
    rows.forEach(function (r) {
      var id = r.account_id;
      if (!byAccount[id]) byAccount[id] = { due: 0, paid: 0, waiting: 0, acct: r.account };
      if (!r.withdrawn_at) byAccount[id].due += fee;
    });
    payments.forEach(function (p) {
      var a = byAccount[p.account_id];
      if (!a) { a = byAccount[p.account_id] = { due: 0, paid: 0, waiting: 0, acct: p.account }; }
      if (p.status === 'confirmed') {
        a.paid += Number(p.confirmed_amount_cents != null
          ? p.confirmed_amount_cents : (p.declared_amount_cents || 0));
      } else if (p.status === 'submitted') { a.waiting += 1; }
    });
  }
  function moneyState(accountId) {
    var a = byAccount[accountId] || { due: 0, paid: 0, waiting: 0 };
    if (a.due > 0 && a.paid >= a.due) return 'paid';
    if (a.paid > 0) return 'part';
    if (a.waiting > 0) return 'waiting';
    return 'unpaid';
  }
  var MONEY_LABEL = { paid: 'Paid', part: 'Part paid', waiting: 'Slip waiting', unpaid: 'Unpaid' };
  var MONEY_PILL  = { paid: 'ok', part: 'warn', waiting: 'warn', unpaid: 'stop' };

  function liveEntries(r) {
    return (r.entries || []).filter(function (e) { return !e.withdrawn_at; });
  }
  function eventNames(r) {
    return liveEntries(r).map(function (e) {
      var ev = eventById(e.event_id); return ev ? ev.label : '?';
    });
  }

  // ── The switch ────────────────────────────────────────────────────
  //
  // 300 IS A SCARCITY LINE, NOT A BOLT ON THE DOOR. The poster says
  // "limited to 300 swimmers" to make a parent enter this week rather
  // than next; it is not a number the system refuses anybody over. Four
  // siblings arriving together taking it to 302 is a meet with 302
  // swimmers, not a fault. What closes sign-ups is this, and only this.
  //
  // The database holds the same rule in ikan_capacity_guard(), which is
  // what actually refuses a stale tab: somebody with the add-a-swimmer
  // screen already open taps Add ten minutes after it is shut, and a
  // switch that lived only here would let them through.
  function drawSwitch() {
    if (!settings) return;
    var open = settings.registration_open !== false;
    var live = rows.filter(function (r) { return !r.withdrawn_at; }).length;
    var cap = settings.capacity || 0;
    $('swCard').hidden = false;
    $('swCard').className = 'card sw' + (open ? '' : ' shut');
    $('swState').textContent = open ? 'Sign-ups are open' : 'Sign-ups are closed';
    $('swSub').textContent = open
      ? live + ' entered against a line of ' + cap + '. Nobody is refused for going past it.'
      : 'The page says the places have gone. You can still enter somebody here.';
    $('swBtn').textContent = open ? 'Close sign-ups' : 'Reopen sign-ups';
    $('swBtn').className = 'btn sm' + (open ? ' stop' : '');

    // THE SECOND SWITCH, and a different question. Sign-ups closed
    // stops NEW entries; this stops a family touching the ones already
    // in, once the heats are drawn and the lane cards are printed.
    var ed = settings.edits_open !== false;
    $('edState').textContent = ed
      ? 'Families may correct names and events'
      : 'Entries are locked';
    $('edSub').textContent = ed
      ? 'Lock this once the heats are drawn — three days before, by the rule we publish.'
      : 'A family cannot change a name or an event. You still can, from this desk.';
    $('edBtn').textContent = ed ? 'Lock entries' : 'Let families edit again';
    $('edBtn').className = 'btn sm' + (ed ? ' stop' : '');
  }

  function flipEdits() {
    var btn = $('edBtn'), ed = settings.edits_open !== false;
    if (!window.confirm(ed
      ? 'Lock entries?\n\nFamilies can no longer correct a swimmer\'s name or '
        + 'change events. They are told to ring the office.\n\nYou are never locked '
        + 'out — pool-side corrections on the morning still work from this desk.'
      : 'Let families edit again?')) return;
    say($('edMsg'), '');
    busy(btn, true, 'Saving…');
    api('/rest/v1/ikan_settings?id=eq.true', {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ edits_open: !ed })
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok) throw new Error(reason(r, 'Could not change that.'));
      settings.edits_open = !ed;
      drawSwitch();
      say($('edMsg'), !ed ? 'Families may edit again.'
        : 'Entries are locked. Families are told to ring you.', 'ok');
    }).catch(function (e) { busy(btn, false); say($('edMsg'), e.message, 'bad'); });
  }

  function flipSwitch() {
    var btn = $('swBtn'), open = settings.registration_open !== false;
    var msg = open
      ? 'Close sign-ups?\n\nThe public page will grey out Register now and say the '
        + 'places have gone. Families already entered keep their portal but cannot '
        + 'add another swimmer.\n\nYou can still enter somebody from this desk.'
      : 'Reopen sign-ups?\n\nRegister now goes live again on the public page.';
    if (!window.confirm(msg)) return;
    say($('swMsg'), '');
    busy(btn, true, 'Saving…');
    api('/rest/v1/ikan_settings?id=eq.true', {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ registration_open: !open })
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok) throw new Error(reason(r, 'Could not change that.'));
      settings = (r.body && r.body[0]) || settings;
      settings.registration_open = !open;
      drawSwitch();
      say($('swMsg'), !open
        ? 'Sign-ups are open again.'
        : 'Sign-ups are closed. The public page updates the next time somebody loads it.',
        'ok');
    }).catch(function (e) { busy(btn, false); say($('swMsg'), e.message, 'bad'); });
  }

  // ── Withdrawing somebody ──────────────────────────────────────────
  //
  // Void, do not delete. A withdrawn swimmer keeps their reference, keeps
  // their row, stops counting towards what the family owes, and greys
  // out in this list -- so a question about them in March still has an
  // answer. Reinstating is the same field set back to null.
  function withdraw(id, on) {
    var who = rows.filter(function (r) { return r.id === id; })[0];
    var name = (who && who.full_name) || 'this swimmer';
    if (!window.confirm(on
      ? 'Withdraw ' + name + '?\n\nThe row stays, greyed out, and they stop counting '
        + 'towards what the family owes. The family sees it marked withdrawn in their '
        + 'own portal. You can put them back.'
      : 'Put ' + name + ' back in?')) return;
    say($('deskMsg'), '');
    api('/rest/v1/ikan_swimmers?id=eq.' + id, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ withdrawn_at: on ? new Date().toISOString() : null })
    }).then(function (r) {
      if (!r.ok) throw new Error(reason(r, 'Could not save that.'));
      return loadAll();
    }).then(function () {
      // THE MONEY QUESTION IS ASKED HERE, while the office is looking at
      // the person it is about. Asked on another screen a week later it
      // is a question nobody connects to anything, and the family rings
      // instead. The amount is not typed: withdrawing drops what the
      // account owes, so paid - due IS the refund.
      if (!on || !who) return null;
      var owed = refundDue(who.account_id);
      if (owed <= 0) {
        // MOVING A PAID PLACE BETWEEN SIBLINGS NEEDS NO MACHINERY, but
        // it does need saying. Money is per ACCOUNT: withdrawing a paid
        // child drops what the account owes, so an unpaid sibling is
        // simply covered now. Silence here reads as the money having
        // gone missing, and the family rings.
        var acct = byAccount[who.account_id];
        if (acct && acct.paid > 0 && acct.due > 0 && acct.paid >= acct.due) {
          say($('deskMsg'), name + ' is withdrawn. No refund is due — what this '
            + 'account has already paid now covers the swimmers still in it.', 'ok');
          return 'said';
        }
        return null;
      }
      var closes = settings && settings.entries_close;
      if (closes && new Date().toISOString().slice(0, 10) > closes) {
        say($('deskMsg'), name + ' is withdrawn. Entries closed on ' + shortDate(closes)
          + ', so no refund is due — the database refuses one raised after that date.',
          'warn');
        return 'said';
      }
      if (!window.confirm(name + ' is withdrawn, and this account is now '
          + money(owed) + ' in credit.\n\nRaise a refund for ' + money(owed) + '?\n\n'
          + 'You transfer it and attach the slip on the Money tab. The family '
          + 'confirms it landed, and that is what closes it.')) return null;
      return raiseRefund(who.account_id, who.id, owed, 'Withdrew ' + name)
        .then(function (r) {
          if (!r.ok) throw new Error(reason(r, 'Could not raise the refund.'));
          return loadAll();
        }).then(function () { return 'raised'; });
    }).then(function (what) {
      drawAll();
      if (what === 'said') return;
      say($('deskMsg'), what === 'raised'
        ? name + ' is withdrawn and a refund is raised — it is on the Money tab.'
        : (on ? name + ' is withdrawn.' : name + ' is back in.'), 'ok');
    }).catch(function (e) { say($('deskMsg'), e.message, 'bad'); });
  }

  // ── The numbers across the top ────────────────────────────────────
  function drawTiles() {
    var live = rows.filter(function (r) { return !r.withdrawn_at; });
    var cap = (settings && settings.capacity) || 0;
    var left = Math.max(0, cap - live.length);
    var accounts = Object.keys(byAccount);
    var owed = 0, taken = 0, waiting = 0;
    accounts.forEach(function (id) {
      var a = byAccount[id];
      owed += a.due; taken += a.paid; waiting += a.waiting;
    });
    var paidAccounts = accounts.filter(function (id) { return moneyState(id) === 'paid'; }).length;
    var t = [
      ['Swimmers entered', live.length, accounts.length + ' account' + (accounts.length === 1 ? '' : 's'), ''],
      // Not a cap. Past the line this reads as how far past, because
      // "0 left" beside a door that is still open is a contradiction
      // somebody acts on.
      [left ? 'Places left' : 'Past the line', left || (live.length - cap),
       left ? 'of ' + cap : 'line is ' + cap + ', not a cap', left === 0 ? 'warn' : ''],
      ['Money in', money(taken), 'of ' + money(owed) + ' due', ''],
      ['Accounts paid', paidAccounts + ' / ' + accounts.length, '', ''],
      ['Slips waiting', waiting, waiting ? 'on the Money tab' : 'nothing to check', waiting ? 'warn' : '']
    ];
    $('tiles').innerHTML = t.map(function (x) {
      return '<div class="tile ' + x[3] + '"><div class="k">' + esc(x[0]) + '</div>'
        + '<div class="v">' + esc(String(x[1])) + '</div>'
        + (x[2] ? '<div class="s">' + esc(x[2]) + '</div>' : '') + '</div>';
    }).join('');
  }

  // ── The entry list ────────────────────────────────────────────────
  function filtered() {
    var q = ($('q').value || '').trim().toLowerCase();
    var ev = $('fEvent').value, gr = $('fGroup').value, mo = $('fMoney').value;
    return rows.filter(function (r) {
      if (ev !== 'all' && !liveEntries(r).some(function (e) { return e.event_id === ev; })) return false;
      if (gr !== 'all') { var g = groupOf(r.dob); if (!g || g.id !== gr) return false; }
      if (mo !== 'all' && moneyState(r.account_id) !== mo) return false;
      if (!q) return true;
      var hay = [r.full_name, r.club, refOf(r),
                 r.account && r.account.full_name, r.account && r.account.phone,
                 r.account && r.account.email].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function drawTable() {
    var list = filtered();
    $('count').textContent = list.length + ' of ' + rows.length + ' swimmer'
      + (rows.length === 1 ? '' : 's');
    if (!list.length) {
      $('tbl').innerHTML = '<tr><td class="empty">'
        + (rows.length ? 'Nothing matches that.' : 'No entries yet.') + '</td></tr>';
      return;
    }
    var head = '<thead><tr><th>Ref</th><th>Swimmer</th><th>Events</th>'
      + '<th>Entered by</th><th>Money</th><th>On the day</th><th></th></tr></thead>';
    // The peek column has no header: it is a repeat of two columns that
    // already have one, shown only where the table cannot fit.
    var body = list.map(function (r) {
      var g = groupOf(r.dob), a = r.account || {}, st = moneyState(r.account_id);
      var acct = byAccount[r.account_id] || { due: 0, paid: 0 };
      var evs = eventNames(r);
      // What the Water Buddy in that lane needs, on the row, because it
      // is no use in a different table on the morning of the meet.
      var care = [];
      if (String(r.medical_note || '').trim()) care.push('⚕ ' + r.medical_note);
      if (!r.photo_consent) care.push('no photos');
      if (r.emergency_phone) care.push('ICE ' + r.emergency_name + ' ' + r.emergency_phone);
      return '<tr class="' + (r.withdrawn_at ? 'gone' : '') + '">'
        // Phone only. Name, reference and the thing usually being looked
        // for -- the money -- then the rest on a tap.
        + '<td class="peek"><div class="nm">' + esc(r.full_name)
          + (r.withdrawn_at ? ' <span class="pill stop">withdrawn</span>' : '') + '</div>'
          + '<div class="rf">' + esc(refOf(r)) + ' · '
          + '<span class="pill ' + MONEY_PILL[st] + '">' + MONEY_LABEL[st] + '</span>'
          + '</div><span class="chev">›</span></td>'
        + '<td data-l="Ref"><span class="ref">' + esc(refOf(r)) + '</span>'
          + '<div class="sub">' + esc(shortDate(r.created_at)) + '</div></td>'
        + '<td data-l="Swimmer"><b>' + esc(r.full_name) + '</b>'
          + '<div class="sub">' + esc(r.sex) + ' · ' + esc(String(ageOf(r.dob)))
          + (g ? ' · ' + esc(g.label) : '')
          + (r.club ? ' · ' + esc(r.club) : '') + '</div></td>'
        + '<td data-l="Events">' + (evs.length
            ? evs.map(function (n) { return '<span class="pill">' + esc(n) + '</span>'; }).join(' ')
            : '<span class="pill mute">none yet</span>') + '</td>'
        + '<td data-l="Entered by">' + esc(a.full_name || '—')
          + '<div class="sub">' + esc(a.phone || '')
          + (a.email ? '<br>' + esc(a.email) : '') + '</div></td>'
        + '<td data-l="Money"><span class="pill ' + MONEY_PILL[st] + '">' + MONEY_LABEL[st] + '</span>'
          + '<div class="sub">' + money(acct.paid) + ' of ' + money(acct.due) + '</div></td>'
        + '<td data-l="On the day">' + (r.withdrawn_at ? '<span class="pill stop">withdrawn</span>'
              : r.checked_in_at ? '<span class="pill ok">checked in</span>'
              : '<span class="pill mute">not yet</span>')
          + (care.length ? '<div class="sub med">' + esc(care.join(' · ')) + '</div>' : '')
          + '</td>'
        + '<td class="acts">' + (r.withdrawn_at
            ? '<button class="btn ghost sm" data-back="' + esc(r.id) + '">Put back</button>'
            : '<button class="btn stop sm" data-out="' + esc(r.id) + '">Withdraw</button>')
          + '</td>'
        + '</tr>';
    }).join('');
    $('tbl').innerHTML = head + '<tbody>' + body + '</tbody>';
  }

  // A spreadsheet of exactly what is on screen, filters and all —
  // because the thing somebody wants in Excel is the list they have just
  // narrowed down, not the whole table again.
  function downloadCsv() {
    var list = filtered();
    var head = ['Ref', 'Entered on', 'Swimmer', 'Sex', 'Age', 'Age group', 'Club',
                'Events', 'Entered by', 'Phone', 'Email', 'Due', 'Paid', 'Money',
                'Medical note', 'Emergency name', 'Emergency phone', 'Photo consent',
                'Withdrawn'];
    var lines = [head].concat(list.map(function (r) {
      var g = groupOf(r.dob), a = r.account || {};
      var acct = byAccount[r.account_id] || { due: 0, paid: 0 };
      return [refOf(r), String(r.created_at || '').slice(0, 10), r.full_name, r.sex,
        ageOf(r.dob), g ? g.label : '', r.club || '', eventNames(r).join(' + '),
        a.full_name || '', a.phone || '', a.email || '',
        (acct.due / 100).toFixed(2), (acct.paid / 100).toFixed(2),
        MONEY_LABEL[moneyState(r.account_id)],
        r.medical_note || '', r.emergency_name || '', r.emergency_phone || '',
        r.photo_consent ? 'yes' : 'no', r.withdrawn_at ? 'yes' : 'no'];
    }));
    csvDownload(lines, 'ikan-entries');
  }

  // One writer for every CSV this desk makes. The BOM is what makes
  // Excel open a Malaysian name correctly rather than as mojibake, and
  // a second copy of this would be a second place to forget it.
  function csvDownload(lines, stem) {
    var csv = lines.map(function (row) {
      return row.map(function (c) {
        var s = String(c == null ? '' : c);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    }).join('\r\n');
    var blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = window.URL.createObjectURL(blob);
    a.download = stem + '-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    window.URL.revokeObjectURL(a.href);
  }



  // ── On paper ──────────────────────────────────────────────────────
  //
  // PLAIN TEXT, AND COLOUR ONLY WHERE IT CARRIES MEANING. A sheet that
  // colours every heading costs ink and tells a reader nothing; the two
  // things worth a second glance on a poolside printout are a family
  // that has not paid and a swimmer who is not swimming, so those are
  // the only two that are coloured.
  //
  // It prints WHAT IS ON SCREEN -- the filters apply -- and says so at
  // the top, because a list that silently ignored the filter somebody
  // had just set is a list they would act on wrongly.
  function printEntries() {
    var list = filtered();
    if (!list.length) return say($('deskMsg'), 'Nothing to print.', 'bad');

    var when = new Date();
    var filterBits = [];
    if ($('q').value.trim()) filterBits.push('search "' + $('q').value.trim() + '"');
    if ($('fEvent').value !== 'all')
      filterBits.push((events.filter(function (e) { return e.id === $('fEvent').value; })[0]
        || {}).label || 'one event');
    if ($('fGroup').value !== 'all')
      filterBits.push((groups.filter(function (g) { return g.id === $('fGroup').value; })[0]
        || {}).label || 'one age group');
    if ($('fMoney').value !== 'all') filterBits.push($('fMoney').value);

    var live = list.filter(function (r) { return !r.withdrawn_at; });
    var paidN = live.filter(function (r) { return moneyState(r.account_id) === 'paid'; }).length;

    var rowsHtml = list.map(function (r) {
      var g = groupOf(r.dob), a = r.account || {}, stt = moneyState(r.account_id);
      var acct = byAccount[r.account_id] || { due: 0, paid: 0 };
      var care = [];
      if (String(r.medical_note || '').trim()) care.push(esc(r.medical_note));
      if (!r.photo_consent) care.push('no photos');
      if (r.emergency_phone)
        care.push('ICE ' + esc(r.emergency_name || '') + ' ' + esc(r.emergency_phone));
      return '<tr' + (r.withdrawn_at ? ' class="out"' : '') + '>'
        + '<td class="mono">' + esc(refOf(r)) + '</td>'
        + '<td><b>' + esc(r.full_name) + '</b>'
          + (r.withdrawn_at ? ' <span class="no">WITHDRAWN</span>' : '')
          + (care.length ? '<div class="care">' + care.join(' · ') + '</div>' : '')
          + '</td>'
        + '<td>' + esc(r.sex === 'girl' ? 'G' : 'B') + '</td>'
        + '<td>' + esc(String(ageOf(r.dob))) + '</td>'
        + '<td>' + esc(g ? g.label : '—') + '</td>'
        + '<td>' + esc(r.club || '—') + '</td>'
        + '<td>' + esc(eventNames(r).join(', ') || 'none') + '</td>'
        + '<td>' + esc(a.full_name || '—')
          + '<div class="care">' + esc(a.phone || '') + '</div></td>'
        + '<td class="' + (stt === 'paid' ? '' : 'no') + '">' + esc(MONEY_LABEL[stt])
          + '<div class="care">' + esc(money(acct.paid)) + ' of ' + esc(money(acct.due))
          + '</div></td>'
        + '</tr>';
    }).join('');

    var doc = '<!doctype html><html><head><meta charset="utf-8">'
      + '<title>Ikan Do It! entry list</title><style>'
      + '@page{size:A4 landscape;margin:12mm}'
      + 'body{font:11px/1.35 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;'
        + 'color:#000;margin:0}'
      + 'h1{font-size:16px;margin:0 0 2px}'
      + '.sub{font-size:10.5px;color:#444;margin-bottom:2px}'
      + '.counts{font-size:11px;margin:8px 0 10px;padding:6px 0;'
        + 'border-top:1px solid #000;border-bottom:1px solid #000}'
      + '.counts b{font-size:13px}'
      + 'table{width:100%;border-collapse:collapse}'
      + 'th{text-align:left;font-size:9.5px;text-transform:uppercase;letter-spacing:.5px;'
        + 'border-bottom:1.5px solid #000;padding:4px 5px}'
      + 'td{border-bottom:1px solid #ccc;padding:5px;vertical-align:top}'
      + 'tr{break-inside:avoid}'
      + '.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10px}'
      + '.care{font-size:9.5px;color:#444}'
      // The only two colours on the sheet, and each means one thing.
      + '.no{color:#B91C1C;font-weight:700}'
      + '.out td{color:#777}'
      + '.out b{font-weight:600}'
      + 'tfoot td{border:none;padding-top:10px;font-size:9.5px;color:#444}'
      + '@media print{.noprint{display:none}}'
      + '</style></head><body>'
      + '<h1>' + esc((settings && settings.meet_name) || 'Ikan Do It!') + ' — entry list</h1>'
      + '<div class="sub">' + esc(fullMeetLine()) + '</div>'
      + '<div class="sub">Printed ' + esc(when.toLocaleString('en-GB'))
      + (filterBits.length ? ' · showing only: ' + esc(filterBits.join(' · '))
                           : ' · the whole list') + '</div>'
      + '<div class="counts"><b>' + live.length + '</b> swimming · '
      + '<b>' + paidN + '</b> paid · '
      + '<b>' + (live.length - paidN) + '</b> awaiting payment · '
      + '<b>' + (list.length - live.length) + '</b> withdrawn'
      + (settings && settings.entries_close
          ? ' · entries close ' + esc(shortDate(settings.entries_close)) : '')
      + '</div>'
      + '<table><thead><tr><th>Ref</th><th>Swimmer</th><th>B/G</th><th>Age</th>'
      + '<th>Group</th><th>Club</th><th>Events</th><th>Entered by</th><th>Money</th>'
      + '</tr></thead><tbody>' + rowsHtml + '</tbody>'
      + '<tfoot><tr><td colspan="9">Age is as at '
      + esc(settings && settings.age_as_of ? shortDate(settings.age_as_of) : 'the meet')
      + ', not by birthday. A line in grey is a withdrawn swimmer, kept on the sheet '
      + 'so the reference still means something.</td></tr></tfoot></table>'
      + '<p class="noprint" style="margin-top:14px">'
      + '<button onclick="window.print()">Print</button></p>'
      + '</body></html>';

    var w = window.open('', '_blank');
    if (!w) return say($('deskMsg'), 'Your browser blocked the print window.', 'bad');
    w.document.write(doc);
    w.document.close();
    // Printing before the document has laid out gives a blank first page.
    setTimeout(function () { try { w.focus(); w.print(); } catch (e) {} }, 350);
  }

  function fullMeetLine() {
    var s2 = settings || {};
    var bits = [];
    if (s2.meet_date) bits.push(shortDate(s2.meet_date));
    if (s2.report_time) bits.push('report ' + String(s2.report_time).slice(0, 5));
    if (s2.venue_name) bits.push(s2.venue_name);
    return bits.join(' · ') || 'Perak Novice Swim Series';
  }

  // ── Money going back out ──────────────────────────────────────────
  //
  // THE FAMILY CONFIRMS IT LANDED, NOT THE OFFICE. A refund marked done
  // by the person who sent it, and never received, is the dispute this
  // exists to prevent -- so this desk can take a refund as far as "sent"
  // and no further. received_at is written from the parent's portal, and
  // once it is, the database closes the row to everybody.
  var REF_PILL = { requested: 'warn', sent: '', received: 'ok', cancelled: 'stop' };
  var REF_WORD = { requested: 'refund requested', sent: 'refund made',
                   received: 'received — closed', cancelled: 'cancelled' };

  function refundDue(accountId) {
    var a = byAccount[accountId];
    if (!a) return 0;
    var raised = refunds.filter(function (r) {
      return r.account_id === accountId && r.status !== 'cancelled';
    }).reduce(function (n, r) { return n + (r.amount_cents || 0); }, 0);
    return Math.max(0, a.paid - a.due - raised);
  }

  function drawRefunds() {
    if (!refundsReady) {
      $('ref').innerHTML = '<tr><td class="empty">'
        + 'Refunds are not set up yet — run supabase_ikan_refunds.sql.</td></tr>';
      return;
    }
    if (!refunds.length) {
      $('ref').innerHTML = '<tr><td class="empty">No refunds raised.</td></tr>';
      return;
    }
    var head = '<thead><tr><th>Raised</th><th>Account</th><th>For</th>'
      + '<th>Amount</th><th>Status</th><th>Slip</th><th></th></tr></thead>';
    var body = refunds.map(function (r) {
      var a = r.account || {}, w = r.swimmer || {};
      var k = r.status;
      return '<tr class="' + (k === 'cancelled' ? 'gone' : '') + '">'
        + '<td data-l="Raised">' + esc(shortDate(r.requested_at || r.created_at)) + '</td>'
        + '<td data-l="Account"><b>' + esc(a.full_name || '—') + '</b>'
          + '<div class="sub">' + esc(a.phone || '') + '</div></td>'
        + '<td data-l="For">' + esc(w.full_name || 'the account')
          + (r.reason ? '<div class="sub">' + esc(r.reason) + '</div>' : '') + '</td>'
        + '<td data-l="Amount"><b>' + money(r.amount_cents) + '</b></td>'
        + '<td data-l="Status"><span class="pill ' + (REF_PILL[k] || '') + '">'
          + esc(REF_WORD[k] || k) + '</span>'
          + (r.received_at ? '<div class="sub">confirmed '
               + esc(shortDate(r.received_at)) + '</div>' : '')
          + (r.admin_note ? '<div class="sub">' + esc(r.admin_note) + '</div>' : '')
          + '</td>'
        + '<td data-l="Slip">' + (r.slip_path
            ? '<button class="btn ghost sm" data-rslip="' + esc(r.slip_path) + '">View</button>'
            : '<span class="sub">none</span>') + '</td>'
        + '<td class="acts">' + (k === 'requested'
            ? '<button class="btn sm" data-rsend="' + esc(r.id) + '">I have sent it</button> '
              + '<button class="btn stop sm" data-rcancel="' + esc(r.id) + '">Cancel</button>'
            : k === 'sent'
            ? '<span class="sub">waiting for the family to confirm</span>'
            : '') + '</td>'
        + '</tr>';
    }).join('');
    $('ref').innerHTML = head + '<tbody>' + body + '</tbody>';
  }

  // Raising one. Called from the withdrawal dialog, where the office
  // already knows the swimmer and the system already knows the money.
  function raiseRefund(accountId, swimmerId, cents, why) {
    if (!refundsReady) {
      return Promise.resolve({ ok: false, body: { message:
        'Refunds are not set up yet. Run supabase_ikan_refunds.sql, then withdraw '
        + 'again — the swimmer is already withdrawn either way.' } });
    }
    return api('/rest/v1/ikan_refunds', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ account_id: accountId, swimmer_id: swimmerId || null,
                             amount_cents: cents, reason: why || null })
    });
  }

  function markSent(id) {
    var r = refunds.filter(function (x) { return x.id === id; })[0] || {};
    var note = window.prompt('Transferred ' + money(r.amount_cents) + ' to '
      + ((r.account || {}).full_name || 'this family') + '?\n\n'
      + 'Add the bank reference or anything the family should see. '
      + 'They are asked to confirm it landed, and that is what closes it.', '');
    if (note === null) return;
    say($('refMsg'), '');
    api('/rest/v1/ikan_refunds?id=eq.' + id, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'sent', sent_at: new Date().toISOString(),
                             admin_note: String(note).trim() || null })
    }).then(function (res) {
      if (!res.ok) throw new Error(reason(res, 'Could not save that.'));
      return loadAll();
    }).then(function () {
      drawAll();
      say($('refMsg'), 'Marked as sent. The family is asked to confirm it landed.', 'ok');
    }).catch(function (e) { say($('refMsg'), e.message, 'bad'); });
  }

  function cancelRefund(id) {
    if (!window.confirm('Cancel this refund?\n\nUse this for one raised by mistake. '
      + 'The money goes back onto what the account is owed.')) return;
    say($('refMsg'), '');
    api('/rest/v1/ikan_refunds?id=eq.' + id, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'cancelled' })
    }).then(function (res) {
      if (!res.ok) throw new Error(reason(res, 'Could not cancel that.'));
      return loadAll();
    }).then(function () { drawAll(); say($('refMsg'), 'Cancelled.', 'ok'); })
      .catch(function (e) { say($('refMsg'), e.message, 'bad'); });
  }

  // ── Where the meet stands ─────────────────────────────────────────
  function drawSummary() {
    if (!summaryReady) {
      $('sumTiles').innerHTML = notYet('supabase_ikan_refunds.sql');
      $('grpTbl').innerHTML = '';
      return;
    }
    if (!summary) { $('sumTiles').innerHTML = ''; $('grpTbl').innerHTML = ''; return; }
    var r = summary.refunds || {};
    var t = [
      ['Signed up', summary.signed_up, 'live entries', ''],
      ['Confirmed', summary.confirmed, 'paid — these are the spots', ''],
      ['Awaiting payment', summary.awaiting_payment, 'not confirmed yet',
       summary.awaiting_payment ? 'warn' : ''],
      ['Withdrawn', summary.withdrawn, 'out of the heats', ''],
      ['Refunds to send', money(r.cents_owed || 0), (r.requested || 0) + ' raised',
       (r.requested || 0) ? 'warn' : ''],
      ['Refunded', money(r.cents_out || 0), (r.received || 0) + ' confirmed by the family', '']
    ];
    $('sumTiles').innerHTML = t.map(function (x) {
      return '<div class="tile ' + x[3] + '"><div class="k">' + esc(x[0]) + '</div>'
        + '<div class="v">' + esc(String(x[1])) + '</div>'
        + '<div class="s">' + esc(x[2]) + '</div></div>';
    }).join('');

    var g = (summary.by_group || []).slice().sort(function (a, b) {
      return String(a.event).localeCompare(String(b.event))
          || (a.sort - b.sort) || String(a.group).localeCompare(String(b.group));
    });
    if (!g.length) {
      $('grpTbl').innerHTML = '<tr><td class="empty">Nothing entered yet.</td></tr>';
      return;
    }
    $('grpTbl').innerHTML = '<thead><tr><th>Event</th><th>Age group</th><th>Boys</th>'
      + '<th>Girls</th><th>Total</th><th>Paid</th></tr></thead><tbody>'
      + g.map(function (x) {
          return '<tr>'
            + '<td data-l="Event"><b>' + esc(x.event) + '</b></td>'
            + '<td data-l="Age group">' + esc(x.group) + '</td>'
            + '<td data-l="Boys">' + x.boys + '</td>'
            + '<td data-l="Girls">' + x.girls + '</td>'
            + '<td data-l="Total"><b>' + x.total + '</b></td>'
            + '<td data-l="Paid">' + x.paid
            + (x.paid < x.total ? '<div class="sub">' + (x.total - x.paid)
                 + ' not paid</div>' : '') + '</td>'
            + '</tr>';
        }).join('') + '</tbody>';
  }

  function downloadGroups() {
    var g = summary && summary.by_group || [];
    if (!g.length) return say($('listMsg'), 'Nothing to download yet.', 'bad');
    var rows = [['Event', 'Age group', 'Boys', 'Girls', 'Total', 'Paid', 'Not paid']];
    g.forEach(function (x) {
      rows.push([x.event, x.group, x.boys, x.girls, x.total, x.paid, x.total - x.paid]);
    });
    csvDownload(rows, 'ikan-start-list-counts');
  }

  // ── Money ─────────────────────────────────────────────────────────
  function drawPayments() {
    if (!payments.length) {
      $('pay').innerHTML = '<tr><td class="empty">No payments yet.</td></tr>';
      return;
    }
    var head = '<thead><tr><th>When</th><th>Account</th><th>Declared</th>'
      + '<th>Reference</th><th>Slip</th><th>Status</th><th></th></tr></thead>';
    var body = payments.map(function (p) {
      var a = p.account || {};
      var acct = byAccount[p.account_id] || { due: 0, paid: 0 };
      var pend = p.status === 'submitted';
      return '<tr>'
        + '<td data-l="When">' + esc(shortDate(p.created_at)) + '</td>'
        + '<td data-l="Account"><b>' + esc(a.full_name || '—') + '</b>'
          + '<div class="sub">' + esc(a.phone || '') + ' · owes ' + money(acct.due)
          + ', paid ' + money(acct.paid) + '</div></td>'
        + '<td data-l="Declared">' + money(p.declared_amount_cents) + '</td>'
        + '<td class="sub" data-l="Reference">' + esc(p.reference || '—') + '</td>'
        + '<td data-l="Slip">' + (p.slip_path
            ? '<button class="btn ghost sm" data-slip="' + esc(p.slip_path) + '">View</button>'
            : '<span class="sub">none</span>') + '</td>'
        + '<td data-l="Status"><span class="pill ' + (p.status === 'confirmed' ? 'ok'
              : p.status === 'submitted' ? 'warn' : 'stop') + '">' + esc(p.status) + '</span>'
          + (p.admin_note ? '<div class="sub">' + esc(p.admin_note) + '</div>' : '') + '</td>'
        + '<td class="acts">' + (pend
            ? '<button class="btn sm" data-ok="' + p.id + '">Confirm</button> '
              + '<button class="btn stop sm" data-no="' + p.id + '">Reject</button>'
            : '') + '</td>'
        + '</tr>';
    }).join('');
    $('pay').innerHTML = head + '<tbody>' + body + '</tbody>';
  }

  function decide(id, status) {
    var p = payments.filter(function (x) { return x.id === id; })[0];
    if (!p) return;
    var note = '', amount = p.declared_amount_cents;
    if (status === 'confirmed') {
      var typed = window.prompt('Confirm how much, in ringgit?\n\n'
        + (p.account ? p.account.full_name + ' — ' : '')
        + 'they declared ' + money(p.declared_amount_cents) + '.',
        ((p.declared_amount_cents || 0) / 100).toFixed(2));
      if (typed === null) return;
      var n = Number(String(typed).replace(/[^0-9.]/g, ''));
      if (!(n > 0)) { say($('payMsg'), 'That is not an amount.', 'bad'); return; }
      amount = Math.round(n * 100);
    } else {
      note = window.prompt('Why is this being rejected?\n\n'
        + 'The family is shown this, so it has to say what to do next.', '');
      if (note === null) return;
      if (!String(note).trim()) { say($('payMsg'), 'A rejection needs a reason.', 'bad'); return; }
    }
    var patch = { status: status, decided_at: new Date().toISOString() };
    if (status === 'confirmed') patch.confirmed_amount_cents = amount;
    if (note) patch.admin_note = note;
    say($('payMsg'), '');
    api('/rest/v1/ikan_payments?id=eq.' + id, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch)
    }).then(function (r) {
      if (!r.ok) throw new Error(reason(r, 'Could not save that.'));
      return loadAll();
    }).then(function () {
      drawAll();
      say($('payMsg'), status === 'confirmed' ? 'Confirmed.' : 'Rejected, and the family can see why.', 'ok');
    }).catch(function (e) { say($('payMsg'), e.message, 'bad'); });
  }

  // A slip lives in a private bucket. A signed URL is the only way to
  // look at one, and it expires -- which is the point.
  function viewSlip(path) {
    api('/storage/v1/object/sign/ikan-slips/' + path, {
      method: 'POST', body: JSON.stringify({ expiresIn: 300 })
    }).then(function (r) {
      if (!r.ok || !r.body || !r.body.signedURL) {
        throw new Error(reason(r, 'Could not open that slip.'));
      }
      window.open(URL + '/storage/v1' + r.body.signedURL.replace(/^\/?/, '/'), '_blank');
    }).catch(function (e) { say($('payMsg'), e.message, 'bad'); });
  }

  // ── Wiring ────────────────────────────────────────────────────────
  function fillFilters() {
    $('fEvent').innerHTML = '<option value="all">Any event</option>'
      + events.map(function (e) {
          return '<option value="' + e.id + '">' + esc(e.label) + '</option>';
        }).join('');
    $('fGroup').innerHTML = '<option value="all">Any age</option>'
      + groups.map(function (g) {
          return '<option value="' + g.id + '">' + esc(g.label) + '</option>';
        }).join('');
  }

  function drawAll() {
    drawSwitch(); drawTiles(); drawTable(); drawPayments();
    drawRefunds(); drawSummary(); drawNews();
  }

  function openDesk() {
    $('whoName').textContent = email || 'Office';
    show('s-desk');
    fillFilters();
    drawAll(); drawPreview();
  }


  // ── Notices ───────────────────────────────────────────────────────
  //
  // A DRAFT IS INVISIBLE, NOT GREYED OUT. ikan_announcements_read is
  // `using (published_at is not null)`, so an unpublished notice never
  // reaches a parent's browser at all -- it is not hidden by a screen
  // that a stray call could skip. Writing one is safe; publishing is
  // the deliberate act, and it is one press.
  //
  // THE PREVIEW USES THE PARENT'S OWN .ann STYLES, copied into this
  // page. Two stylesheets drifting apart is how an "alert" ends up
  // looking like everything else on the phone it was written for.
  var newsKind = 'info';

  function annHtml(a, draft) {
    var kind = (a.kind === 'alert' || a.kind === 'highlight') ? a.kind : 'info';
    var when = a.published_at || a.created_at;
    return '<div class="ann ' + kind + (draft ? ' draft' : '') + '">'
      + '<div class="when">' + esc(when ? shortDate(String(when).slice(0, 10)) : 'Not published')
      + (draft ? ' · DRAFT' : '') + '</div>'
      + '<h3>' + esc(a.title || 'Untitled') + (a.pinned ? '<span class="pin">Pinned</span>' : '')
      + '</h3><div class="body">' + esc(a.body || '') + '</div>';
  }

  function drawPreview() {
    $('nPreview').innerHTML = annHtml({
      title: $('nTitle').value || 'Your heading',
      body: $('nBody').value || 'What it says will appear here.',
      kind: newsKind, pinned: $('nPin').checked,
      created_at: new Date().toISOString()
    }, false) + '</div>';
  }

  function writeNotice(publish) {
    var btn = publish ? $('nPub') : $('nDraft');
    var title = String($('nTitle').value || '').trim();
    var body = String($('nBody').value || '').trim();
    say($('nMsg'), '');
    if (title.length < 2) return say($('nMsg'), 'Give it a heading.', 'bad');
    if (body.length < 2) return say($('nMsg'), 'A notice with no words is not a notice.', 'bad');
    if (publish && !window.confirm('Publish "' + title + '"?\n\nEverybody with an entry '
        + 'sees it the next time they open the portal. You can take it down again.')) return;
    busy(btn, true, 'Saving…');
    api('/rest/v1/ikan_announcements', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ title: title, body: body, kind: newsKind,
                             pinned: $('nPin').checked,
                             published_at: publish ? new Date().toISOString() : null })
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok) throw new Error(reason(r, 'Could not save that.'));
      $('nTitle').value = ''; $('nBody').value = ''; $('nPin').checked = false;
      drawPreview();
      return loadNews().then(drawNews);
    }).then(function () {
      say($('nMsg'), publish ? 'Published.' : 'Saved as a draft. Nobody can see it yet.', 'ok');
    }).catch(function (e) { busy(btn, false); say($('nMsg'), e.message, 'bad'); });
  }

  function setNotice(id, patch, done) {
    say($('nMsg'), '');
    api('/rest/v1/ikan_announcements?id=eq.' + id, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(patch)
    }).then(function (r) {
      if (!r.ok) throw new Error(reason(r, 'Could not change that.'));
      return loadNews().then(drawNews);
    }).then(function () { say($('nMsg'), done, 'ok'); })
      .catch(function (e) { say($('nMsg'), e.message, 'bad'); });
  }

  function loadNews() {
    // An admin sees drafts as well, because _admin_all overrides the
    // published-only policy. That is the whole point of a draft.
    return api('/rest/v1/ikan_announcements?select=*&order=pinned.desc,created_at.desc')
      .then(function (r) { news = (r.ok && r.body) || []; });
  }

  function drawNews() {
    var box = $('nList');
    if (!news.length) {
      box.innerHTML = '<p class="sub">Nothing written yet.</p>';
      return;
    }
    box.innerHTML = news.map(function (a) {
      var live = !!a.published_at;
      return annHtml(a, !live)
        + '<div class="acts">'
        + (live
            ? '<button class="btn stop sm" data-unpub="' + esc(a.id) + '">Take it down</button>'
            : '<button class="btn sm" data-pub="' + esc(a.id) + '">Publish</button>')
        + (a.pinned
            ? '<button class="btn ghost sm" data-unpin="' + esc(a.id) + '">Unpin</button>'
            : '<button class="btn ghost sm" data-pin="' + esc(a.id) + '">Pin to top</button>')
        + '</div></div>';
    }).join('');
  }

  function tab(which) {
    ['entries', 'money', 'news', 'list'].forEach(function (k) {
      $('t-' + k).setAttribute('aria-selected', String(k === which));
      $('p-' + k).hidden = k !== which;
    });
  }

  $('out').addEventListener('click', signOut);
  $('t-entries').addEventListener('click', function () { tab('entries'); });
  $('t-money').addEventListener('click', function () { tab('money'); });
  $('t-news').addEventListener('click', function () { tab('news'); });
  $('t-list').addEventListener('click', function () { tab('list'); });
  $('grpCsv').addEventListener('click', downloadGroups);
  $('ref').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    if (b.dataset.rsend) markSent(b.dataset.rsend);
    else if (b.dataset.rcancel) cancelRefund(b.dataset.rcancel);
    else if (b.dataset.rslip) viewSlip(b.dataset.rslip);
  });

  // ── Writing a notice ──────────────────────────────────────────────
  $('nKinds').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.kind') : null;
    if (!b) return;
    newsKind = b.dataset.kind;
    [].forEach.call($('nKinds').querySelectorAll('.kind'), function (x) {
      x.className = 'kind' + (x === b ? ' on' : '');
    });
    drawPreview();
  });
  ['nTitle', 'nBody'].forEach(function (id) {
    $(id).addEventListener('input', drawPreview);
  });
  $('nPin').addEventListener('change', drawPreview);
  $('nPub').addEventListener('click', function () { writeNotice(true); });
  $('nDraft').addEventListener('click', function () { writeNotice(false); });
  $('nList').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    if (b.dataset.pub) setNotice(b.dataset.pub, { published_at: new Date().toISOString() },
      'Published. Everybody with an entry can see it now.');
    else if (b.dataset.unpub) setNotice(b.dataset.unpub, { published_at: null },
      'Taken down. Nobody can see it any more.');
    else if (b.dataset.pin) setNotice(b.dataset.pin, { pinned: true }, 'Pinned to the top.');
    else if (b.dataset.unpin) setNotice(b.dataset.unpin, { pinned: false }, 'Unpinned.');
  });
  ['q', 'fEvent', 'fGroup', 'fMoney'].forEach(function (id) {
    $(id).addEventListener('input', drawTable);
    $(id).addEventListener('change', drawTable);
  });
  $('csv').addEventListener('click', downloadCsv);
  $('printBtn').addEventListener('click', printEntries);
  $('swBtn').addEventListener('click', flipSwitch);
  $('edBtn').addEventListener('click', flipEdits);
  // Delegated: the table is redrawn on every filter keystroke, so a
  // listener bound to the buttons themselves would be lost each time.
  $('tbl').addEventListener('click', function (e) {
    var peek = e.target.closest ? e.target.closest('td.peek') : null;
    if (peek) {
      var tr = peek.closest('tr');
      if (tr) tr.classList.toggle('open');
      return;
    }
    var b = e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    if (b.dataset.out) withdraw(b.dataset.out, true);
    else if (b.dataset.back) withdraw(b.dataset.back, false);
  });
  $('pay').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    if (b.dataset.ok) decide(b.dataset.ok, 'confirmed');
    else if (b.dataset.no) decide(b.dataset.no, 'rejected');
    else if (b.dataset.slip) viewSlip(b.dataset.slip);
  });

  // ── Getting in ────────────────────────────────────────────────────
  //
  // THERE IS NO SIGN-IN FORM HERE. One login page for the whole meet:
  // /app takes a number and a password, works out whether the person is
  // an admin, and sends them here already signed in. A second form would
  // have been a second place to forget a password.
  //
  // No session, or one that has expired, goes back to that page without
  // an error: an expired token is not a mistake anybody made.
  loadSession();
  if (!session || !session.access_token) {
    window.location.replace(LOGIN);
    return;
  }
  // TWO DIFFERENT FAILURES, AND THEY MUST NOT SHARE AN ANSWER.
  //
  // Being refused is about who you are: there is nothing to do here, so
  // the sentence goes back to the page you came from. A read that falls
  // over is about the connection, and bouncing for that would tell an
  // admin they are not an admin -- which is a lie, and one they would
  // act on by going to find Anthony about their account.
  checkAdmin().catch(function (e) {
    try { sessionStorage.setItem('ikan.office.refused', e.message); } catch (_) {}
    window.location.replace(LOGIN);
    throw e;
  }).then(function () {
    return loadAll().then(openDesk).catch(function (e) {
      openDesk();
      say($('deskMsg'), e.message + ' Nothing here is up to date — reload the page.', 'bad');
    });
  }).catch(function () { /* already handled above */ });
})();
