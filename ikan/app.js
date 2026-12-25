// ─────────────────────────────────────────────────────────────────────────
//  Ikan! Swim — the registration portal
// ─────────────────────────────────────────────────────────────────────────
//  Plain JavaScript against Supabase's own REST endpoints, the same way
//  parent/app.js works. No library, no build step: one file a browser
//  runs as written, which is also one file to read when something is
//  wrong on a phone at the poolside.
//
//  A DIFFERENT PROJECT FROM THE ACADEMY'S. A code sent here cannot open
//  mystarswim.com -- not because this file refuses, but because the two
//  databases share no auth at all.
// ─────────────────────────────────────────────────────────────────────────
(function () {
  'use strict';

  var cfg = window.APP_CONFIG || {};
  var KEY = cfg.supabaseAnonKey;
  var URL = cfg.supabaseUrl;
  var STORE = 'ikan.session.v1';

  var session = null;     // { access_token, refresh_token }
  var account = null;     // our ikan_accounts row
  var info = null;        // ikan_public_info()
  var swimmers = [];
  var picked = {};        // event code -> true, on the add form

  // ── Tiny helpers ──────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }
  function show(id) {
    ['s-phone', 's-code', 's-you', 's-portal'].forEach(function (s) {
      $(s).classList.toggle('on', s === id);
    });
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
    return 'RM ' + (cents / 100).toFixed(cents % 100 ? 2 : 0);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // A number typed on a phone, as E.164. Malaysian unless they gave a
  // country code -- the same three shapes the parent app accepts, so
  // somebody who writes their number the way they always write it gets
  // in rather than being told it is wrong.
  function e164(raw) {
    var s = String(raw || '').trim();
    if (s.charAt(0) === '+') return '+' + s.slice(1).replace(/\D/g, '');
    var d = s.replace(/\D/g, '');
    if (!d) return '';
    if (d.slice(0, 2) === '60') return '+' + d;
    if (d.charAt(0) === '0') return '+60' + d.slice(1);
    return '+60' + d;
  }

  // A PLAIN DATE, READ THE SAME EVERYWHERE ON EARTH.
  //
  // new Date('2027-01-31T00:00:00') is parsed in the BROWSER'S zone. In
  // Ipoh that is 2027-01-30T16:00Z, and formatting it back in UTC gives
  // Saturday 30 January for a meet held on Sunday 31 January. It went
  // live reading the wrong day, and a date is the one thing on a page
  // like this that nobody re-checks.
  //
  // The Z is what fixes it: parse as UTC, format as UTC, and a date with
  // no time attached means the same day in Ipoh, in Perth and in London.
  function ymd(value) {
    return value ? new Date(String(value) + 'T00:00:00Z') : null;
  }
  function longDate(value) {
    var d = ymd(value);
    return d ? d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric',
      month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';
  }
  function shortDate(value) {
    var d = ymd(value);
    return d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long',
      year: 'numeric', timeZone: 'UTC' }) : '';
  }

  var OFFLINE = 'Cannot reach Ikan! Swim. Check your connection and try again.';

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({
      apikey: KEY,
      'Content-Type': 'application/json'
    }, session ? { Authorization: 'Bearer ' + session.access_token } : {},
       opts.headers || {});
    return fetch(URL + path, opts).then(function (r) {
      return r.text().then(function (t) {
        var body = null;
        try { body = t ? JSON.parse(t) : null; } catch (e) { body = t; }
        return { ok: r.ok, status: r.status, body: body };
      });
    }, function () { throw new Error(OFFLINE); });
  }

  // Supabase and PostgREST both answer with a message, under different
  // names depending on which of them refused. A raw JSON blob on screen
  // tells a parent nothing, so this is the one place it is turned back
  // into a sentence.
  function reason(r, fallback) {
    var b = r && r.body;
    var m = b && (b.msg || b.message || b.error_description || b.error || b.hint);
    if (typeof b === 'string' && b) m = b;
    return m || fallback;
  }

  function saveSession() {
    try { localStorage.setItem(STORE, JSON.stringify(session)); } catch (e) {}
  }
  function loadSession() {
    try { session = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { session = null; }
  }
  function clearSession() {
    session = null; account = null; swimmers = [];
    try { localStorage.removeItem(STORE); } catch (e) {}
  }

  // ── The meet, as the public page reads it ─────────────────────────
  function loadInfo() {
    return api('/rest/v1/rpc/ikan_public_info', { method: 'POST', body: '{}' })
      .then(function (r) {
        info = (r.ok && r.body) || null;
        if (!info) return;
        $('meetline').textContent = info.meet_date
          ? longDate(info.meet_date) + ' · ' + (info.venue_name || '')
          : 'Perak Novice Swim Series';
        drawEventPicker();
        if (info.registration_open === false) {
          say($('phoneMsg'), (info.places_left === 0)
            ? 'Entries are full — all ' + info.capacity + ' places have gone.'
            : 'Entries have closed for this meet.', 'warn');
          $('sendBtn').disabled = true;
        }
      });
  }

  function drawEventPicker() {
    var box = $('evs');
    box.innerHTML = '';
    (info.events || []).forEach(function (e) {
      var row = document.createElement('label');
      row.className = 'ev';
      row.innerHTML = '<input type="checkbox" value="' + esc(e.code) + '" />'
        + '<span><span class="t">' + esc(e.label) + '</span>'
        + '<span class="d"> · ' + e.distance_m + ' m</span>'
        + '<div class="d">' + esc(e.blurb || '') + '</div></span>';
      var cb = row.querySelector('input');
      cb.addEventListener('change', function () {
        picked[e.code] = cb.checked;
        row.classList.toggle('on', cb.checked);
      });
      box.appendChild(row);
    });
  }

  // ── Age, by year of birth ─────────────────────────────────────────
  // Not by birthday, and the screen says so every time rather than
  // leaving a parent to work out why their nine-year-old is in with the
  // tens. The database computes the same thing from the same date; this
  // is only so they can see it as they type.
  function ageAsOf(dob) {
    if (!dob || !info || !info.age_as_of) return null;
    var y = Number(String(info.age_as_of).slice(0, 4));
    var by = Number(String(dob).slice(0, 4));
    if (!y || !by) return null;
    return y - by;
  }
  function bandFor(age) {
    var g = (info && info.age_groups) || [];
    for (var i = 0; i < g.length; i++) {
      if (age >= g[i].min_age && (g[i].max_age == null || age <= g[i].max_age)) return g[i].label;
    }
    return null;
  }
  function drawAge() {
    var out = $('ageOut'), a = ageAsOf($('swDob').value);
    if (a == null || a < 0 || a > 120) { out.className = 'age'; return; }
    var band = bandFor(a);
    var asOf = shortDate(info.age_as_of);
    out.className = 'age show';
    out.innerHTML = 'Age ' + a + (band ? ' · ' + esc(band) : '')
      + '<span> — as of ' + asOf + '. Age here is by year of birth, not by birthday.</span>';
  }

  // ── Sign in ───────────────────────────────────────────────────────
  function sendCode() {
    var btn = $('sendBtn'), raw = String($('phone').value || '').trim();
    var phone = e164(raw), digits = phone.replace(/\D/g, '');
    say($('phoneMsg'), '');
    // ANYTHING THAT IS NOT A NUMBER IS REFUSED HERE, in words, rather
    // than passed on for Supabase to answer with "Invalid phone number
    // format (E.164 required)" -- which is a true sentence and a useless
    // one to a parent holding a phone.
    if (!raw) return say($('phoneMsg'), 'Please type your mobile number.');
    if (/[^0-9+\-()\s]/.test(raw))
      return say($('phoneMsg'), 'That has letters or symbols in it. '
        + 'A mobile number is digits, and a + if it is not Malaysian.');
    if (digits.length < 10 || digits.length > 15)
      return say($('phoneMsg'), 'That is ' + digits.length + ' digits. '
        + 'A Malaysian mobile number is 10 or 11, like 012 345 6789.');
    busy(btn, true, 'Sending…');
    api('/auth/v1/otp', { method: 'POST', body: JSON.stringify({ phone: phone }) })
      .then(function (r) {
        busy(btn, false);
        if (!r.ok) {
          var m = reason(r, '');
          if (/E\.?164|invalid phone/i.test(m))
            m = 'That number was not accepted. Type it as 012 345 6789, '
              + 'or with + and the country code if it is not Malaysian.';
          return say($('phoneMsg'), m || 'Could not send a code just now.');
        }
        window.__ikanPhone = phone;
        $('codeLede').textContent = 'We sent six digits to ' + phone
          + '. It is good for five minutes.';
        show('s-code');
        $('code').focus();
      })
      .catch(function (e) { busy(btn, false); say($('phoneMsg'), e.message); });
  }

  function verifyCode() {
    var btn = $('verifyBtn'), token = String($('code').value || '').replace(/\D/g, '');
    say($('codeMsg'), '');
    if (token.length !== 6) return say($('codeMsg'), 'The code is six digits.');
    busy(btn, true, 'Checking…');
    api('/auth/v1/verify', {
      method: 'POST',
      body: JSON.stringify({ phone: window.__ikanPhone, token: token, type: 'sms' })
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok || !r.body || !r.body.access_token) {
        return say($('codeMsg'), reason(r, 'That code was not accepted. '
          + 'Check the digits, or ask for a new one.'));
      }
      session = { access_token: r.body.access_token, refresh_token: r.body.refresh_token };
      saveSession();
      afterSignIn();
    }).catch(function (e) { busy(btn, false); say($('codeMsg'), e.message); });
  }

  function afterSignIn() {
    return api('/rest/v1/ikan_accounts?select=*&limit=1').then(function (r) {
      if (!r.ok) { clearSession(); show('s-phone'); return; }
      account = (r.body && r.body[0]) || null;
      if (!account) { show('s-you'); $('yourName').focus(); return; }
      return loadSwimmers().then(drawPortal);
    });
  }

  function saveYou() {
    var btn = $('saveYouBtn'), name = String($('yourName').value || '').trim();
    say($('youMsg'), '');
    if (name.length < 2) return say($('youMsg'), 'Please tell us your name.');
    busy(btn, true, 'Saving…');
    // auth_user_id is read back from the token rather than trusted from
    // here: the insert policy only accepts a row whose auth_user_id is
    // the signed-in user, so a wrong value is refused by the database.
    api('/auth/v1/user').then(function (u) {
      var uid = u.ok && u.body && u.body.id;
      if (!uid) throw new Error('Your sign-in has expired. Please start again.');
      return api('/rest/v1/ikan_accounts', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          auth_user_id: uid, full_name: name,
          phone: window.__ikanPhone || (u.body.phone ? '+' + u.body.phone : null),
          relationship: $('rel').value
        })
      });
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok) return say($('youMsg'), reason(r, 'Could not save that just now.'));
      account = r.body[0];
      swimmers = [];
      drawPortal();
    }).catch(function (e) { busy(btn, false); say($('youMsg'), e.message); });
  }

  // ── Swimmers ──────────────────────────────────────────────────────
  function loadSwimmers() {
    return api('/rest/v1/ikan_swimmers?select=*,ikan_entries(id,event_id,withdrawn_at)'
             + '&withdrawn_at=is.null&order=swimmer_no.asc')
      .then(function (r) { swimmers = (r.ok && r.body) || []; });
  }

  function refOf(sw) {
    if (!info || !account) return '';
    var n = String(account.account_no);
    while (n.length < 4) n = '0' + n;
    return info.series_code + '-' + n + '-' + sw.swimmer_no;
  }

  function eventByIdLabel(id) {
    var ev = (info.events || []).filter(function (e) { return e.id === id; })[0];
    return ev ? ev.label : null;
  }

  function drawPortal() {
    show('s-portal');
    $('hello').textContent = account.full_name ? 'Hello, ' + account.full_name : 'Your entry';
    var n = String(account.account_no); while (n.length < 4) n = '0' + n;
    $('acctLine').textContent = 'Account ' + info.series_code + '-' + n
      + ' · ' + (account.phone || '');

    var list = $('swList');
    list.innerHTML = '';
    swimmers.forEach(function (sw) {
      var live = (sw.ikan_entries || []).filter(function (e) { return !e.withdrawn_at; });
      var names = live.map(function (e) { return eventsById[e.event_id] || 'Event'; });
      var el = document.createElement('div');
      el.className = 'sw';
      el.innerHTML = '<div class="top"><div>'
        + '<div class="nm">' + esc(sw.full_name) + '</div>'
        + '<div class="meta">' + esc(sw.sex === 'girl' ? 'Girl' : 'Boy')
        + ' · age ' + ageAsOf(sw.dob) + (bandFor(ageAsOf(sw.dob)) ? ' · ' + esc(bandFor(ageAsOf(sw.dob))) : '')
        + (sw.club ? ' · ' + esc(sw.club) : '') + '</div></div>'
        + '<span class="ref">' + esc(refOf(sw)) + '</span></div>'
        + '<div class="chips">' + (names.length
            ? names.map(function (x) { return '<span class="chip">' + esc(x) + '</span>'; }).join('')
            : '<span class="chip none">No events chosen yet</span>') + '</div>';
      list.appendChild(el);
    });

    $('swLede').textContent = swimmers.length
      ? (swimmers.length === 1 ? 'One swimmer entered.' : swimmers.length + ' swimmers entered.')
      : 'Nobody added yet. Add your first swimmer below.';

    var fee = (info && info.entry_fee_cents) || 0;
    $('total').textContent = money(swimmers.length * fee);
    $('feeHint').textContent = money(fee) + ' per swimmer, whether they swim one event or '
      + 'all three. Payment details appear here once you have added everybody.';
  }

  var eventsById = {};

  function addSwimmer() {
    var btn = $('addBtn');
    var name = String($('swName').value || '').trim();
    var dob = $('swDob').value, sex = $('swSex').value;
    var club = String($('swClub').value || '').trim();
    var codes = Object.keys(picked).filter(function (c) { return picked[c]; });
    say($('addMsg'), '');
    if (name.length < 2) return say($('addMsg'), 'Please give the swimmer\'s full name.');
    if (!dob) return say($('addMsg'), 'Please give a date of birth — it decides the age group.');
    var a = ageAsOf(dob);
    if (a == null || a < 3 || a > 25)
      return say($('addMsg'), 'That date of birth gives an age of ' + a + '. Please check it.');
    if (!sex) return say($('addMsg'), 'Please choose boy or girl — it is only used to build the heats.');
    if (!codes.length) return say($('addMsg'), 'Choose at least one event.');

    busy(btn, true, 'Adding…');
    api('/rest/v1/ikan_swimmers', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        account_id: account.id, full_name: name, dob: dob, sex: sex,
        club: club || null
      })
    }).then(function (r) {
      if (!r.ok) throw new Error(reason(r, 'Could not add that swimmer.'));
      var sw = r.body[0];
      var rows = codes.map(function (c) {
        var ev = (info.events || []).filter(function (e) { return e.code === c; })[0];
        return { swimmer_id: sw.id, event_id: ev && ev.id };
      }).filter(function (x) { return x.event_id; });
      if (!rows.length) return;
      return api('/rest/v1/ikan_entries', { method: 'POST', body: JSON.stringify(rows) })
        .then(function (e) {
          if (!e.ok) throw new Error(reason(e, 'The swimmer was added but their events were not.'));
        });
    }).then(function () {
      return loadSwimmers();
    }).then(function () {
      busy(btn, false);
      $('swName').value = ''; $('swDob').value = ''; $('swSex').value = ''; $('swClub').value = '';
      picked = {};
      drawEventPicker();
      $('ageOut').className = 'age';
      drawPortal();
      say($('addMsg'), 'Added. You can add another, or stop here.', 'ok');
    }).catch(function (e) {
      busy(btn, false);
      say($('addMsg'), e.message || 'Could not add that swimmer.');
    });
  }

  // ── Wiring ────────────────────────────────────────────────────────
  $('sendBtn').addEventListener('click', sendCode);
  $('verifyBtn').addEventListener('click', verifyCode);
  $('backBtn').addEventListener('click', function () { show('s-phone'); });
  $('saveYouBtn').addEventListener('click', saveYou);
  $('addBtn').addEventListener('click', addSwimmer);
  $('swDob').addEventListener('change', drawAge);
  $('swDob').addEventListener('input', drawAge);
  $('outBtn').addEventListener('click', function () { clearSession(); show('s-phone'); });
  $('phone').addEventListener('keydown', function (e) { if (e.key === 'Enter') sendCode(); });
  $('code').addEventListener('keydown', function (e) { if (e.key === 'Enter') verifyCode(); });

  // ── Start ─────────────────────────────────────────────────────────
  loadInfo().then(function () {
    (info && info.events || []).forEach(function (e) { eventsById[e.id] = e.label; });
    loadSession();
    if (session && session.access_token) {
      afterSignIn().catch(function () { clearSession(); show('s-phone'); });
    }
  });
})();
