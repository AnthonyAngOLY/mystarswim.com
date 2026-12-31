// ─────────────────────────────────────────────────────────────────────────
//  Ikan Do It! — the registration portal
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
  var status = null;      // ikan_my_status()
  var messages = [];
  var news = [];          // ikan_announcements — published only, by policy
  var program = [];       // ikan_program_items — locked only, by policy
  var picked = {};        // event code -> true, on the add form

  // ── Tiny helpers ──────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }
  function show(id) {
    ['s-login', 's-register', 's-code', 's-pass', 's-you', 's-portal'].forEach(function (s) {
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

  var OFFLINE = 'Cannot reach Ikan Do It!. Check your connection and try again.';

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
        // THE NUMBER NO LONGER DECIDES THIS. 300 is the line on the
        // poster, not a bolt on the door: places_left can sit at zero
        // with entries still wide open. The office's own switch is what
        // closes them, and registration_open is that switch.
        if (info.registration_open === false) {
          say($('phoneMsg'), 'Entries are closed — all ' + (info.capacity || 300)
            + ' places have been taken.', 'warn');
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
  // ONE CODE PATH, TWO DOORS INTO IT. Registering and having forgotten a
  // password are the same six digits and the same "choose a password"
  // afterwards -- the only difference is which box the number was typed
  // in. Keeping it one function is what stops the two drifting into two
  // behaviours that then have to be kept in step by hand.
  function sendCode(fromLogin) {
    var btn = fromLogin ? $('forgotBtn') : $('sendBtn');
    var box = fromLogin ? $('phone') : $('regPhone');
    var out = fromLogin ? $('phoneMsg') : $('regMsg');
    var raw = String(box.value || '').trim();
    var phone = e164(raw), digits = phone.replace(/\D/g, '');
    say(out, '');
    // ANYTHING THAT IS NOT A NUMBER IS REFUSED HERE, in words, rather
    // than passed on for Supabase to answer with "Invalid phone number
    // format (E.164 required)" -- which is a true sentence and a useless
    // one to a parent holding a phone.
    if (!raw) return say(out, fromLogin
      ? 'Type your mobile number above and we will send you a code.'
      : 'Please type your mobile number.');
    if (/[^0-9+\-()\s]/.test(raw))
      return say(out, 'That has letters or symbols in it. '
        + 'A mobile number is digits, and a + if it is not Malaysian.');
    if (digits.length < 10 || digits.length > 15)
      return say(out, 'That is ' + digits.length + ' digits. '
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
          return say(out, m || 'Could not send a code just now.');
        }
        window.__ikanPhone = phone;
        $('codeLede').textContent = 'We sent six digits to ' + phone
          + '. It is good for five minutes.';
        // Where "Use a different number" goes back to, so somebody who
        // mistyped lands on the door they came in by rather than the
        // other one.
        window.__ikanCameFrom = fromLogin ? 's-login' : 's-register';
        show('s-code');
        $('code').focus();
      })
      .catch(function (e) { busy(btn, false); say(out, e.message); });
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
      // A CODE ALWAYS ENDS IN A PASSWORD. There is no way to ask Supabase
      // whether this person already has one, and no need to: arriving by
      // code means either the first time or a forgotten password, and
      // both of those end the same way. Skipping it when they already had
      // one would leave somebody who came here BECAUSE they forgot it
      // signed in with the password they could not remember.
      show('s-pass');
      $('pw1').focus();
    }).catch(function (e) { busy(btn, false); say($('codeMsg'), e.message); });
  }

  // ── Signing in the ordinary way ───────────────────────────────────
  // Put every password box back to dots and every eye back to shut.
  // Called wherever a password is cleared, because clearing the value
  // and leaving the box in reveal mode is the half that gets forgotten.
  function hidePasswords() {
    [].forEach.call(document.querySelectorAll('.pw-eye'), function (b) {
      var box = $(b.getAttribute('data-for'));
      if (box) box.type = 'password';
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-label', 'Show password');
    });
  }

  function signInWithPassword() {
    var btn = $('inBtn');
    var phone = e164($('phone').value), pw = $('pass').value || '';
    say($('phoneMsg'), '');
    if (!phone || phone.length < 9) return say($('phoneMsg'), 'That does not look like a mobile number.');
    if (!pw) {
      return say($('phoneMsg'), 'Leave the password empty only if you want a code — '
        + 'use the button below for that.', 'warn');
    }
    window.__ikanPhone = phone;
    busy(btn, true, 'Signing in…');
    api('/auth/v1/token?grant_type=password', {
      method: 'POST', body: JSON.stringify({ phone: phone, password: pw })
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok || !r.body || !r.body.access_token) {
        // Never "no such number". Whether a number is ours is not a thing
        // to hand out one guess at a time, and a parent who mistypes the
        // password should read the same sentence either way.
        return say($('phoneMsg'), 'That number and password do not match. '
          + 'If you have forgotten it, ask for a code below.');
      }
      session = { access_token: r.body.access_token, refresh_token: r.body.refresh_token };
      saveSession();
      // Shut the box as well as empty it, or the next person at this
      // phone opens a login screen set to show whatever is typed next.
      $('pass').value = '';
      hidePasswords();
      afterSignIn();
    }).catch(function (e) { busy(btn, false); say($('phoneMsg'), e.message); });
  }

  // The password itself, set on the auth user. Supabase takes it on the
  // signed-in session, so there is no token to carry around and nothing
  // to send by SMS.
  function savePassword() {
    var btn = $('passBtn'), a = $('pw1').value || '', b2 = $('pw2').value || '';
    say($('passMsg'), '');
    if (a.length < 8) return say($('passMsg'), 'Eight characters or more, please.');
    if (a !== b2) return say($('passMsg'), 'Those two do not match.');
    busy(btn, true, 'Saving…');
    api('/auth/v1/user', { method: 'PUT', body: JSON.stringify({ password: a }) })
      .then(function (r) {
        busy(btn, false);
        if (!r.ok) return say($('passMsg'), reason(r, 'Could not save that password.'));
        $('pw1').value = ''; $('pw2').value = ''; hidePasswords();
        afterSignIn();
      }).catch(function (e) { busy(btn, false); say($('passMsg'), e.message); });
  }

  // ── Where a signed-in person belongs ──────────────────────────────
  //
  // THE ADMIN CHECK COMES FIRST, and not for tidiness. An admin passes
  // ikan_is_admin(), which the _admin_all policy reads as "may do
  // anything on everything" -- so the `limit 1` below would hand them
  // the first row of SOMEBODY ELSE'S family and draw the portal as if it
  // were theirs. Asking who they are before asking what they have is the
  // only order that cannot do that.
  function afterSignIn() {
    return api('/rest/v1/ikan_settings?select=id&limit=1').then(function (r) {
      // ikan_settings is the one table a signed-in non-admin cannot read,
      // because it holds the bank account. A row back means an admin.
      if (r.ok && Array.isArray(r.body) && r.body.length) {
        window.location.replace('./office.html');
        return;
      }
      return api('/rest/v1/ikan_accounts?select=*&limit=1').then(function (r2) {
        if (!r2.ok) { clearSession(); show('s-login'); return; }
        account = (r2.body && r2.body[0]) || null;
        if (!account) { show('s-you'); $('yourName').focus(); return; }
        return refresh();
      });
    });
  }

  // ── Changing the name afterwards ──────────────────────────────────
  // ikan_accounts_own_update has always allowed this; nothing in the
  // portal ever called it. The name is typed once on the way in, and
  // somebody who put their phone number in that box had no way back to
  // it -- nor did the office, short of SQL.
  function openName() {
    $('nameCard').hidden = false;
    $('newName').value = (account && account.full_name) || '';
    say($('nameMsg'), '');
    $('newName').focus();
  }

  function saveName() {
    var btn = $('nameSave'), name = String($('newName').value || '').trim();
    say($('nameMsg'), '');
    if (name.length < 2) return say($('nameMsg'), 'Please give your name.');
    busy(btn, true, 'Saving…');
    api('/rest/v1/ikan_accounts?id=eq.' + account.id, {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ full_name: name })
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok) return say($('nameMsg'), reason(r, 'Could not save that.'));
      account.full_name = name;
      $('nameCard').hidden = true;
      drawPortal();
    }).catch(function (e) { busy(btn, false); say($('nameMsg'), e.message); });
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
      refresh();
    }).catch(function (e) { busy(btn, false); say($('youMsg'), e.message); });
  }

  // ── Swimmers ──────────────────────────────────────────────────────
  function loadSwimmers() {
    // heat_no, lane, result, result_ms and stroke come back null until
    // somebody fills them in, and the Events room draws nothing at all
    // for a null. That is the design: a dash or a "pending" reads as a
    // number that is on its way.
    // WITHDRAWN SWIMMERS COME BACK TOO, and that is the fix. Filtering
    // them out here meant a family whose child the office had withdrawn
    // opened the portal to "Nothing entered yet" -- which reads as the
    // system having lost their child, not as a withdrawal. Anthony hit
    // exactly that himself and took it for a broken link between parent
    // and swimmer. They are drawn, greyed, and said to be withdrawn.
    return api('/rest/v1/ikan_swimmers?select=*,ikan_entries(id,event_id,withdrawn_at,'
             + 'heat_no,lane,result,result_ms,stroke,program_item_id)'
             + '&order=swimmer_no.asc')
      .then(function (r) { swimmers = (r.ok && r.body) || []; });
  }

  // Only what the office has PUBLISHED. The policy on the table says so
  // -- a draft is not greyed out here, it never arrives.
  function loadNews() {
    return api('/rest/v1/ikan_announcements?select=*'
             + '&order=pinned.desc,published_at.desc')
      .then(function (r) { news = (r.ok && r.body) || []; });
  }

  // Only once it is LOCKED, for the same reason: an order of events
  // still being shuffled is not something to print in a parent's hand.
  function loadProgram() {
    return api('/rest/v1/ikan_program_items?select=id,order_no,event_id,sex,age_group_id'
             + '&order=order_no.asc')
      .then(function (r) { program = (r.ok && r.body) || []; });
  }

  // One call for everything the screen decides from. Six separate
  // questions over a slow connection is six things appearing at six
  // different moments, and a parent reading a half-drawn page.
  function loadStatus() {
    return api('/rest/v1/rpc/ikan_my_status', { method: 'POST', body: '{}' })
      .then(function (r) { status = (r.ok && r.body) || null; });
  }

  function loadMessages() {
    return api('/rest/v1/ikan_messages?select=*&order=created_at.asc')
      .then(function (r) { messages = (r.ok && r.body) || []; });
  }

  function refresh() {
    return Promise.all([loadSwimmers(), loadStatus(), loadMessages(),
                        loadNews(), loadProgram()])
      .then(drawPortal);
  }

  // Everything that COUNTS -- the fee, the tiles, "where you stand" --
  // counts live swimmers. Everything that LISTS shows all of them, with
  // the withdrawn ones marked. The two are different questions and the
  // bug was answering both with one array.
  function liveSwimmers() {
    return swimmers.filter(function (sw) { return !sw.withdrawn_at; });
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

  // Sign-ups closed, for somebody already through the door. Everything
  // else they have stays: the swimmers, the reference, the Pay card. The
  // thing that has shut is taking NEW entries.
  function drawAddCard() {
    var shut = info && info.registration_open === false;
    var form = $('addCard').querySelectorAll('label, input, select, .evs, .age, #addBtn, #addMsg');
    [].forEach.call(form, function (el) { el.hidden = shut; });
    // The CLASS, not the hidden attribute: .msg.show sets display:block
    // in the page's own stylesheet, which beats the browser's rule for
    // [hidden] -- so a box hidden that way stays on screen. The test
    // that caught it is "with sign-ups open the form is there as usual".
    $('shutMsg').className = 'msg warn' + (shut ? ' show' : '');
    if (shut) {
      $('shutMsg').textContent = 'The 300 seat cap has been reached, so no more '
        + 'swimmers can be added. Everybody you have already entered is safe — '
        + 'their places are held. Ring ' + (info.contact_phone || '012 253 9655')
        + ' if you need to change something.';
    }
    $('addBtn').disabled = !!shut;
  }

  // ── Three rooms, not one scroll ───────────────────────────────────
  //
  // The Next step card said "the details are just below" and the details
  // were below the swimmer list AND the add-a-swimmer form. They are a
  // tab away now, and the card's button opens it.
  //
  // THE CARD ITSELF STAYS ABOVE THE TABS, on every one of them. It is
  // the only thing on this page that says what to do next, and a parent
  // who has wandered onto Messages should not lose it.
  var TABS = { entry: 'pane-entry', swim: 'pane-swim', pay: 'pane-pay',
               events: 'pane-events', news: 'pane-news', msg: 'pane-msg' };
  var tabNow = 'entry';

  function tab(which) {
    if (!TABS[which]) which = 'entry';
    tabNow = which;
    Object.keys(TABS).forEach(function (k) {
      var pane = $(TABS[k]), btn = $('pt-' + k);
      pane.hidden = k !== which;
      btn.className = 'ptab' + (k === which ? ' on' : '');
      btn.setAttribute('aria-selected', k === which ? 'true' : 'false');
    });
    if (which === 'news') markNewsSeen();
    // MY ENTRY IS THE NEXT STEP CARD, AT LENGTH. Showing both put the
    // same sentence and the same button on the screen twice, which reads
    // as the page having lost its place. The card stays on the other
    // five rooms, where it is the reminder it was built to be.
    $('nextCard').hidden = (which === 'entry');
    // A button offering to open the room you are standing in is noise,
    // so it goes while you are in it and comes back when you leave.
    var nb = $('nextBtn');
    if (nb.dataset.go) nb.style.display = (nb.dataset.go === which) ? 'none' : 'block';
    // Opening a tab puts you at its top. Carrying the old tab's scroll
    // over lands somebody in the middle of a form they have not seen.
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
  }

  function drawPortal() {
    show('s-portal');
    $('hello').textContent = account.full_name ? 'Hello, ' + account.full_name : 'Your entry';
    var n = String(account.account_no); while (n.length < 4) n = '0' + n;
    $('acctLine').textContent = 'Account ' + info.series_code + '-' + n
      + ' · ' + (account.phone || '');

    drawAddCard();

    var list = $('swList');
    list.innerHTML = '';
    swimmers.forEach(function (sw) {
      var live = (sw.ikan_entries || []).filter(function (e) { return !e.withdrawn_at; });
      var names = live.map(function (e) { return eventsById[e.event_id] || 'Event'; });
      var el = document.createElement('div');
      el.className = 'sw' + (sw.withdrawn_at ? ' gone' : '');
      el.innerHTML = '<div class="top"><div>'
        + '<div class="nm">' + esc(sw.full_name)
        + (sw.withdrawn_at ? ' <span class="chip stop">Withdrawn</span>' : '') + '</div>'
        + '<div class="meta">' + esc(sw.sex === 'girl' ? 'Girl' : 'Boy')
        + ' · age ' + ageAsOf(sw.dob) + (bandFor(ageAsOf(sw.dob)) ? ' · ' + esc(bandFor(ageAsOf(sw.dob))) : '')
        + (sw.club ? ' · ' + esc(sw.club) : '') + '</div></div>'
        + '<span class="ref">' + esc(refOf(sw)) + '</span></div>'
        + '<div class="chips">' + (names.length
            ? names.map(function (x) { return '<span class="chip">' + esc(x) + '</span>'; }).join('')
            : '<span class="chip none">No events chosen yet</span>') + '</div>'
        // Only while edits are open, and never on a withdrawn swimmer:
        // a button the database is about to refuse is worse than no
        // button, because the refusal arrives after the typing.
        + (sw.withdrawn_at ? '' :
            '<div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:2px">'
            // The name is locked once the heats are drawn; withdrawing
            // never is. Saying "we are not coming" breaks no heat sheet.
            + ((status && status.edits_open !== false)
                ? '<button class="linkish" data-fix="' + esc(sw.id) + '" '
                  + 'style="padding:4px 0;font-size:13px">Correct this name</button>' : '')
            + '<button class="linkish" data-pull="' + esc(sw.id) + '" '
            + 'style="padding:4px 0;font-size:13px;color:var(--stop-tx)">Withdraw</button>'
            + '</div>');
      list.appendChild(el);
    });

    var n = liveSwimmers().length, out = swimmers.length - n;
    $('swLede').textContent = (n
      ? (n === 1 ? 'One swimmer entered.' : n + ' swimmers entered.')
      : 'Nobody entered. Add your first swimmer below.')
      + (out ? ' ' + (out === 1 ? 'One other has' : out + ' others have')
               + ' been withdrawn — ring us if that is wrong.' : '');

    var fee = (info && info.entry_fee_cents) || 0;
    var due = status ? status.due_cents : n * fee;
    $('total').textContent = money(due);
    $('feeHint').textContent = money(fee) + ' per swimmer, whether they swim one event or '
      + 'all three.';

    drawNextStep();
    drawPay();
    drawSummary();
    drawStanding();
    drawRefunds();
    drawEvents();
    drawNews();
    drawMessages();
  }

  // ── What to do next ───────────────────────────────────────────────
  //
  // The portal used to end at "Added. You can add another, or stop
  // here." -- which tells a parent what they MAY do and nothing about
  // what they SHOULD. Every state below ends in one instruction.
  function drawNextStep() {
    var card = $('nextCard'), btn = $('nextBtn');
    var st = status || {};
    var n = liveSwimmers().length, paid = st.paid_cents || 0, due = st.due_cents || 0;
    card.className = 'card step-card';
    btn.style.display = 'none';
    btn.onclick = null;
    delete btn.dataset.go;
    say($('nextMsg'), '');

    if (!n) {
      $('nextKicker').textContent = 'Next step';
      $('nextTitle').textContent = 'Add your first swimmer';
      $('nextText').textContent = 'Name, date of birth and which events. '
        + 'You can add as many as you like to this one account.';
      return;
    }
    if (st.locked && paid >= due) {
      card.className = 'card step-card done';
      $('nextKicker').textContent = 'All done';
      $('nextTitle').textContent = 'You are entered. Nothing more to do.';
      $('nextText').textContent = 'Your heat, lane and reporting time will appear here '
        + 'before the day. If anything needs changing, send us a message below — '
        + 'the office can still edit a confirmed entry.';
      return;
    }
    if (!st.submitted_at) {
      $('nextKicker').textContent = 'Next step';
      $('nextTitle').textContent = 'Finished adding swimmers?';
      $('nextText').textContent = 'Check the names and events above. When they are right, '
        + 'confirm and we will show you how to pay. You can still add another afterwards.';
      btn.textContent = 'That is everybody — show me how to pay';
      btn.style.display = 'block';
      btn.onclick = submitEntry;
      return;
    }
    var sent = (st.payments || []).filter(function (p) { return p.status === 'submitted'; });
    var no = (st.payments || []).filter(function (p) { return p.status === 'rejected'; });
    if (no.length && !sent.length) {
      $('nextKicker').textContent = 'Needs your attention';
      $('nextTitle').textContent = 'We could not match your last slip';
      $('nextText').textContent = no[0].admin_note
        || 'Have a look at the note below, then send the slip again.';
      return;
    }
    if (sent.length) {
      $('nextKicker').textContent = 'With us';
      $('nextTitle').textContent = 'We are checking your payment';
      $('nextText').textContent = 'Nothing for you to do. This usually takes a day or so, '
        + 'and this page will say so when it is confirmed.';
      return;
    }
    $('nextKicker').textContent = 'Next step';
    $('nextTitle').textContent = 'Pay ' + money(due) + ' and send us the slip';
    // "Just below" was a lie: the details were below the swimmer list and
    // the add-a-swimmer form. They are one tap away instead.
    $('nextText').textContent = 'Quote ' + (st.reference || '')
      + ' on the transfer so we can match it.';
    btn.textContent = 'Open the Pay tab';
    btn.dataset.go = 'pay';
    btn.style.display = (tabNow === 'pay') ? 'none' : 'block';
    btn.onclick = function () { tab('pay'); };
  }

  function submitEntry() {
    var btn = $('nextBtn');
    busy(btn, true, 'Saving…');
    api('/rest/v1/ikan_accounts?id=eq.' + account.id, {
      method: 'PATCH',
      body: JSON.stringify({ submitted_at: new Date().toISOString() })
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok) return say($('nextMsg'), reason(r, 'Could not save that just now.'));
      // Straight to the money. "Show me how to pay" that leaves you where
      // you were is a button that did not do what it said.
      return refresh().then(function () { tab('pay'); });
    }).catch(function (e) { busy(btn, false); say($('nextMsg'), e.message); });
  }

  // ── Paying ────────────────────────────────────────────────────────

  // One tap instead of twelve digits. clipboard.writeText needs a secure
  // context and a user gesture; both hold here, but an older phone can
  // still refuse, so the fallback selects the text so it can be copied by
  // hand rather than leaving the parent with a button that does nothing.
  function copyBtn(value) {
    if (!value) return '';
    return '<button type="button" class="cp" data-copy="' + esc(value) + '">Copy</button>';
  }

  function copyClicked(ev) {
    var b = ev.target.closest && ev.target.closest('.cp');
    if (!b) return;
    var value = b.getAttribute('data-copy') || '';
    function done() {
      b.textContent = 'Copied';
      b.classList.add('done');
      setTimeout(function () { b.textContent = 'Copy'; b.classList.remove('done'); }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(done, function () { selectInstead(b); });
    } else selectInstead(b);
  }

  function selectInstead(b) {
    var target = b.previousElementSibling || b.parentNode;
    try {
      var r = document.createRange();
      r.selectNodeContents(target);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      b.textContent = 'Select and copy';
      setTimeout(function () { b.textContent = 'Copy'; }, 2600);
    } catch (e) { b.textContent = 'Copy by hand'; }
  }

  function drawPay() {
    var st = status || {};
    var on = !!st.submitted_at && liveSwimmers().length > 0;
    $('payCard').style.display = on ? '' : 'none';
    // A TAB THAT OPENS ON NOTHING READS AS BROKEN. Before the list is
    // confirmed there are no bank details to show, so the pane says why
    // and offers the way back rather than sitting empty.
    $('paySoon').style.display = on ? 'none' : '';
    if (!on) {
      $('paySoonText').textContent = liveSwimmers().length
        ? 'Check the names and events, then confirm the list. The amount, the '
          + 'reference and where to send it appear here the moment you do.'
        : 'Add a swimmer first. Once there is somebody to pay for, the amount and '
          + 'the bank details appear here.';
      return;
    }

    var owing = Math.max(0, (st.due_cents || 0) - (st.paid_cents || 0));
    $('payAmount').textContent = money(owing);
    $('payRef').innerHTML = esc(st.reference || '') + copyBtn(st.reference || '');
    if (!$('slipAmt').value) $('slipAmt').value = (owing / 100).toFixed(2);

    var to = st.pay_to || {};
    // THE BANK BLOCK IS NOT IN THE REPOSITORY. It lives in one settings
    // row, so the account can change without anybody deploying -- which
    // also means it can be EMPTY, and an empty bank panel that looks
    // like a bank panel is how a parent transfers to nothing.
    $('payTo').innerHTML = (to.account_no)
      ? '<div class="bank">'
        + '<div>Bank · <b>' + esc(to.bank_name || '—') + '</b></div>'
        + '<div>Account name · <b>' + esc(to.account_name || '—') + '</b></div>'
        + '<div class="row"><span>Account number · </span><b>' + esc(to.account_no)
          + '</b>' + copyBtn(to.account_no) + '</div>'
        + (to.qr_path
            ? '<div class="qrwrap"><img src="' + esc(to.qr_path)
              + '" alt="DuitNow QR for STAR SWIM SDN. BHD." />'
              + '<div class="qrcap">DuitNow QR. On a phone, save this picture '
              + 'and scan it from your gallery in your banking app.</div></div>'
            : '')
        + '</div>'
      : '<div class="msg show warn">The bank details are not set yet. '
        + 'Message us below and we will send them to you, or try again shortly.</div>';

    var list = $('payList');
    list.innerHTML = '';
    (st.payments || []).forEach(function (p) {
      var tag = p.status === 'confirmed' ? '<span class="tag ok">Confirmed</span>'
              : p.status === 'rejected' ? '<span class="tag no">Not matched</span>'
              : p.status === 'voided' ? '<span class="tag no">Cancelled</span>'
              : '<span class="tag wait">With us</span>';
      var amt = p.confirmed_cents != null ? p.confirmed_cents : p.declared_cents;
      var el = document.createElement('div');
      el.className = 'paid';
      el.innerHTML = '<span>' + money(amt || 0) + ' · sent '
        + shortDate(String(p.created_at).slice(0, 10)) + '</span>' + tag;
      list.appendChild(el);
      if (p.admin_note) {
        var n = document.createElement('p');
        n.className = 'hint';
        n.textContent = 'Note from us: ' + p.admin_note;
        list.appendChild(n);
      }
    });
  }

  function sendSlip() {
    var btn = $('slipBtn'), f = $('slip').files && $('slip').files[0];
    var amt = Math.round(parseFloat(String($('slipAmt').value || '0').replace(/[^\d.]/g, '')) * 100);
    say($('slipMsg'), '');
    if (!f) return say($('slipMsg'), 'Choose the slip from your bank first.');
    if (f.size > 5 * 1024 * 1024) return say($('slipMsg'), 'That file is over 5 MB.');
    if (!amt || amt < 0) return say($('slipMsg'), 'Fill in the transferred amount.');

    busy(btn, true, 'Sending…');
    // Under the ACCOUNT's own id, which is the only folder this account
    // may read or write. Anywhere else and the office sees a slip the
    // family cannot.
    var safe = (f.name || 'slip').replace(/[^\w.\- ]+/g, '_').slice(0, 80);
    var pathName = account.id + '/' + Date.now() + '-' + safe;
    fetch(URL + '/storage/v1/object/ikan-slips/' + encodeURI(pathName), {
      method: 'POST',
      headers: { apikey: KEY, Authorization: 'Bearer ' + session.access_token,
                 'Content-Type': f.type || 'application/octet-stream' },
      body: f
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) {
        throw new Error(/row-level security|not authorized|403/i.test(t)
          ? 'We could not file that slip. Send us a message and we will take it that way.'
          : /mime|content type/i.test(t)
          ? 'That kind of file is not accepted — a PDF, JPG, PNG or WebP.'
          : 'Could not upload that file.');
      });
      return api('/rest/v1/ikan_payments', {
        method: 'POST',
        body: JSON.stringify({ account_id: account.id, declared_amount_cents: amt,
                               slip_path: pathName, status: 'submitted',
                               reference: (status && status.reference) || null })
      });
    }).then(function (r) {
      if (r && !r.ok) throw new Error(reason(r, 'The slip went up but we could not record it.'));
      $('slip').value = '';
      return refresh();
    }).then(function () {
      busy(btn, false);
      say($('slipMsg'), 'Got it. We will check it and confirm here.', 'ok');
    }).catch(function (e) { busy(btn, false); say($('slipMsg'), e.message); });
  }

  // ── The entry on one sheet ────────────────────────────────────────
  function drawSummary() {
    var st = status || {};
    var on = liveSwimmers().length > 0;
    $('sumCard').style.display = on ? '' : 'none';
    if (!on) return;
    var rows = liveSwimmers().map(function (sw) {
      var live = (sw.ikan_entries || []).filter(function (e) { return !e.withdrawn_at; });
      return '<div class="sum"><div class="r"><b>' + esc(sw.full_name) + '</b>'
        + '<span>' + esc(refOf(sw)) + '</span></div>'
        + '<div class="r"><span>' + esc(sw.sex === 'girl' ? 'Girl' : 'Boy')
        + ' · age ' + ageAsOf(sw.dob) + ' · ' + esc(bandFor(ageAsOf(sw.dob)) || '')
        + (sw.club ? ' · ' + esc(sw.club) : '') + '</span></div>'
        + '<div class="r"><span>' + (live.length
            ? live.map(function (e) { return esc(eventsById[e.event_id] || ''); }).join(', ')
            : 'No events chosen') + '</span><span>' + money(info.entry_fee_cents) + '</span></div>'
        + '</div>';
    }).join('');
    $('sumBody').innerHTML = rows
      + '<div class="sum"><div class="r"><b>Total</b><b>' + money(st.due_cents || 0) + '</b></div>'
      + '<div class="r"><span>Paid and confirmed</span><span>' + money(st.paid_cents || 0) + '</span></div>'
      + '<div class="r"><b>Outstanding</b><b>'
      + money(Math.max(0, (st.due_cents || 0) - (st.paid_cents || 0))) + '</b></div></div>';
  }

  // ── Messages ──────────────────────────────────────────────────────
  function drawMessages() {
    var box = $('msgList');
    box.innerHTML = '';
    messages.forEach(function (m) {
      var el = document.createElement('div');
      el.className = 'bubble ' + (m.from_admin ? 'them' : 'me');
      el.innerHTML = '<div class="who">' + (m.from_admin ? esc(m.author || 'Ikan Do It!') : 'You')
        + ' · ' + shortDate(String(m.created_at).slice(0, 10)) + '</div>' + esc(m.body);
      box.appendChild(el);
    });
    if (!messages.length) {
      box.innerHTML = '<p class="hint">No messages yet.</p>';
    }
    var unread = (status && status.unread) || 0;
    $('unreadDot').style.display = unread ? 'inline-block' : 'none';
    // And on the tab, or a reply that lands while the parent is looking
    // at Swimmers is a reply nobody ever sees.
    $('tabDot').className = 'tdot' + (unread ? ' on' : '');
  }

  // ════════════════════════════════════════════════════════════════════
  //  THE THREE READING ROOMS
  //
  //  One rule runs through all of them: NOTHING IS DRAWN FOR A NULL.
  //  Not a dash, not a zero, not "pending", not "to be confirmed" --
  //  every one of those reads as a number that is on its way, and the
  //  whole point of these rooms is that they can exist before there is
  //  anything in them without promising a thing.
  // ════════════════════════════════════════════════════════════════════

  // ── Where you stand, in one line a parent can act on ──────────────
  function standing() {
    var st = status || {};
    var n = liveSwimmers().length;
    var due = st.due_cents || 0, paid = st.paid_cents || 0;
    var owing = Math.max(0, due - paid);
    var sent = (st.payments || []).filter(function (p) { return p.status === 'submitted'; });
    var no = (st.payments || []).filter(function (p) { return p.status === 'rejected'; });

    if (!n) return { tone: '', big: 'Nothing entered yet',
      sub: 'Add a swimmer and the rest of this fills itself in.' };
    if (owing === 0 && paid > 0) return { tone: 'good', big: 'All clear',
      sub: 'Paid in full. Nothing more for you to do before the day.' };
    if (sent.length) return { tone: 'wait', big: 'With us',
      sub: 'We are checking your slip. Usually a day or so.' };
    if (no.length) return { tone: 'owe', big: 'Slip not matched',
      sub: 'Have a look at the note on the Payment tab, then send it again.' };
    if (!st.submitted_at) return { tone: 'wait', big: 'Not finished',
      sub: 'Confirm your list on the Swimmers tab and we will show you how to pay.' };
    return { tone: 'owe', big: money(owing) + ' to pay',
      sub: 'Quote ' + (st.reference || '') + ' on the transfer.' };
  }

  function drawStanding() {
    var st = status || {}, w = standing();
    $('standBox').className = 'stand' + (w.tone ? ' ' + w.tone : '');
    $('standBig').textContent = w.big;
    $('standSub').textContent = w.sub;

    var f = [];
    f.push(['Your account', st.reference || '—']);
    f.push(['Swimmers entered', String(liveSwimmers().length)]);
    if (liveSwimmers().length) {
      f.push(['Entry fee', money(st.due_cents || 0)]);
      f.push(['Paid so far', money(st.paid_cents || 0)]);
    }
    $('entryFacts').innerHTML = f.map(function (r) {
      return '<div class="f"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
    }).join('');
    // Only when there is money to move. A button to a room with nothing
    // in it for you is a button that teaches people to ignore buttons.
    $('toPayBtn').style.display = (w.tone === 'owe') ? 'block' : 'none';

    var m = [];
    if (info && info.meet_date) m.push(['Date', longDate(info.meet_date)]);
    if (info && info.report_time) m.push(['Reporting time', hhmm(info.report_time)]);
    if (info && info.venue_name) m.push(['Where', info.venue_name]);
    if (info && info.entries_close) m.push(['Entries close', longDate(info.entries_close)]);
    $('meetFacts').innerHTML = m.map(function (r) {
      return '<div class="f"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
    }).join('');
    $('meetNote').textContent = (info && info.venue_note) || '';
  }

  function hhmm(t) {
    var p = String(t || '').split(':');
    if (p.length < 2) return String(t || '');
    var h = Number(p[0]), ap = h < 12 ? 'am' : 'pm';
    var h12 = h % 12; if (!h12) h12 = 12;
    return h12 + ':' + p[1] + ap;
  }

  // ── What happens on the day ───────────────────────────────────────
  function swimTime(ms) {
    if (!ms || ms <= 0) return '';
    var cs = Math.round(ms / 10);            // hundredths
    var mins = Math.floor(cs / 6000);
    var secs = Math.floor((cs % 6000) / 100);
    var rest = cs % 100;
    var two = function (n) { return (n < 10 ? '0' : '') + n; };
    return (mins ? mins + ':' + two(secs) : String(secs)) + '.' + two(rest);
  }

  var RESULT_WORD = { finished: 'Swam', did_not_finish: 'Did not finish',
                      no_show: 'Did not start' };

  function orderNoFor(e) {
    if (!e.program_item_id) return null;
    var it = program.filter(function (x) { return x.id === e.program_item_id; })[0];
    return it ? it.order_no : null;
  }

  function drawEvents() {
    var box = $('evList');
    if (!swimmers.length) {
      $('evLede').textContent = 'Nobody entered yet.';
      box.innerHTML = '';
      $('evNote').textContent = 'Add a swimmer and their events will show here.';
      return;
    }
    $('evLede').textContent = 'What each of your swimmers is entered in.';
    var anyDetail = false;
    box.innerHTML = swimmers.map(function (sw) {
      var live = (sw.ikan_entries || []).filter(function (e) { return !e.withdrawn_at; });
      var rows = live.map(function (e) {
        var label = eventByIdLabel(e.event_id) || 'Event';
        var ev = (info.events || []).filter(function (x) { return x.id === e.event_id; })[0];
        // Left: what they are swimming, and the facts about the day that
        // actually exist. Each one is omitted entirely when it is null.
        var bits = [];
        var ord = orderNoFor(e);
        if (ord != null) { bits.push('Event ' + ord); anyDetail = true; }
        if (e.heat_no != null) { bits.push('Heat ' + e.heat_no); anyDetail = true; }
        if (e.lane != null) { bits.push('Lane ' + e.lane); anyDetail = true; }
        if (e.stroke) { bits.push(esc(e.stroke)); anyDetail = true; }

        // Right: the time if there is one, otherwise the result word if
        // there is one, otherwise the quiet "Entered".
        var t = swimTime(e.result_ms);
        var right;
        if (t) { right = '<span class="ev-time">' + esc(t) + '</span>'; anyDetail = true; }
        else if (e.result) {
          right = '<span class="pill ' + (e.result === 'finished' ? '' : 'mute') + '">'
            + esc(RESULT_WORD[e.result] || e.result) + '</span>';
          anyDetail = true;
        } else {
          right = '<span class="chip">Entered</span>';
        }
        return '<div class="ev-row"><div class="l"><b>' + esc(label) + '</b>'
          + (ev ? '<span class="d">' + ev.distance_m + ' m'
                  + (bits.length ? ' · ' + bits.join(' · ') : '') + '</span>'
                : (bits.length ? '<span class="d">' + bits.join(' · ') + '</span>' : ''))
          + '</div><div class="r">' + right + '</div></div>';
      }).join('');
      return '<div class="ev-sw' + (sw.withdrawn_at ? ' gone' : '') + '">'
        + '<div class="nm">' + esc(sw.full_name)
        + (sw.withdrawn_at ? ' <span class="chip stop">Withdrawn</span>' : '') + '</div>'
        + (rows || '<p class="hint">No events chosen yet.</p>') + '</div>';
    }).join('');

    // THE HONEST SENTENCE. It says what is not here; it does not say
    // when it will be, because nobody has promised a date and a portal
    // that invents one is a portal the office then has to answer for.
    $('evNote').textContent = anyDetail ? ''
      : 'Heats, lanes and the order of events are not drawn yet. When they are, '
        + 'they appear here.';
  }

  // ── What the office has said ──────────────────────────────────────
  var NEWS_SEEN = 'ikan.news.seen.v1';

  function newestNews() {
    var t = 0;
    news.forEach(function (a) {
      var at = Date.parse(a.published_at || a.created_at || 0) || 0;
      if (at > t) t = at;
    });
    return t;
  }

  function markNewsSeen() {
    try { localStorage.setItem(NEWS_SEEN, String(newestNews())); } catch (e) {}
    $('newsDot').className = 'tdot';
  }

  function drawNews() {
    var box = $('newsList');
    if (!news.length) {
      box.innerHTML = '<p class="hint">Nothing yet. Anything the organisers need '
        + 'everybody to know will appear here.</p>';
      $('newsDot').className = 'tdot';
      return;
    }
    box.innerHTML = news.map(function (a) {
      var kind = (a.kind === 'alert' || a.kind === 'highlight') ? a.kind : 'info';
      var when = a.published_at || a.created_at;
      return '<div class="ann ' + kind + '">'
        + '<div class="when">' + esc(shortDate(String(when).slice(0, 10))) + '</div>'
        + '<h3>' + esc(a.title) + (a.pinned ? '<span class="pin">Pinned</span>' : '') + '</h3>'
        + '<div class="body">' + esc(a.body) + '</div></div>';
    }).join('');

    // The dot is "since you last looked", kept on this phone. A read
    // receipt on a notice board would be a row per parent per notice,
    // for nothing anybody would ever read.
    var seen = 0;
    try { seen = Number(localStorage.getItem(NEWS_SEEN) || 0) || 0; } catch (e) {}
    var fresh = newestNews() > seen;
    $('newsDot').className = 'tdot' + (fresh && tabNow !== 'news' ? ' on' : '');
    if (tabNow === 'news') markNewsSeen();
  }


  // ── Money coming back ─────────────────────────────────────────────
  //
  // THE FAMILY HAS THE LAST WORD. A refund the office marks done and
  // nobody ever received is the dispute this exists to prevent, so
  // `received_at` is written here and nowhere else -- and once written
  // the database closes the row to everybody, the office included.
  var REFUND_SAY = {
    requested: ['Refund requested', 'We owe you this. It goes out by transfer; '
                + 'we will tell you here when it has.'],
    sent: ['Refund sent', 'Check your account, then press the button below. '
           + 'Nothing is closed until you say it arrived.'],
    received: ['Refund received', 'You confirmed this arrived. Closed.'],
    cancelled: ['Cancelled', 'This refund was raised by mistake and withdrawn.']
  };

  function drawRefunds() {
    var st = status || {}, list = st.refunds || [];
    $('refCard').style.display = list.length ? '' : 'none';

    // THE RULE IS STATED BEFORE ANYBODY NEEDS IT, not after. A parent
    // who finds out about the deadline at the moment they are refused
    // is a parent who rings, and rightly.
    var closes = st.entries_close;
    $('refRule').textContent = closes
      ? 'Withdrawing before ' + longDate(closes) + ' earns a refund of the entry fee. '
        + 'After that the lane is held and the programme is drawn around it, so no '
        + 'refund is possible — ring ' + (st.contact_phone || info.contact_phone || '')
        + ' if something has happened.'
      : '';

    if (!list.length) return;
    $('refList').innerHTML = list.map(function (r) {
      var k = REFUND_SAY[r.status] || [r.status, ''];
      return '<div class="ann ' + (r.status === 'received' ? 'info'
              : r.status === 'cancelled' ? 'info' : 'highlight') + '">'
        + '<div class="when">' + esc(shortDate(String(r.requested_at
             || r.created_at || '').slice(0, 10))) + '</div>'
        + '<h3>' + esc(k[0]) + ' · ' + esc(money(r.amount_cents)) + '</h3>'
        + '<div class="body">' + esc(k[1])
        + (r.reason ? '\n' + esc(r.reason) : '')
        + (r.admin_note ? '\n' + esc(r.admin_note) : '') + '</div>'
        + (r.status === 'sent'
            ? '<button class="btn" data-got="' + esc(r.id) + '" '
              + 'style="margin-top:10px">Yes, I have received it</button>'
            : '')
        + '</div>';
    }).join('');
  }

  function confirmRefund(id) {
    var r = (status.refunds || []).filter(function (x) { return x.id === id; })[0] || {};
    if (!window.confirm('Confirm you have received ' + money(r.amount_cents) + '?\n\n'
      + 'Only press this once the money is actually in your account. It closes the '
      + 'record and cannot be undone here.')) return;
    say($('refMsg'), '');
    api('/rest/v1/ikan_refunds?id=eq.' + id, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'received', received_at: new Date().toISOString() })
    }).then(function (res) {
      if (!res.ok) throw new Error(reason(res, 'Could not save that.'));
      return refresh();
    }).then(function () {
      say($('refMsg'), 'Thank you — that is closed now.', 'ok');
    }).catch(function (e) { say($('refMsg'), e.message); });
  }

  // ── Pulling out ───────────────────────────────────────────────────
  //
  // A FAMILY MAY WITHDRAW AND MAY NOT DELETE, which is the same rule the
  // office works under: the record that somebody entered and then did
  // not swim is the point. It is what a refund hangs off and what
  // answers a question about them in March. The database refuses a
  // delete outright, from either side.
  function pullOut(id) {
    var sw = swimmers.filter(function (x) { return x.id === id; })[0];
    if (!sw) return;
    var st = status || {};
    var closes = st.entries_close;
    var late = closes && (new Date().toISOString().slice(0, 10) > closes);
    var paid = (st.paid_cents || 0) > 0;
    if (!window.confirm('Withdraw ' + sw.full_name + ' from the meet?\n\n'
      + (late
          ? 'Entries closed on ' + longDate(closes) + ', so there is no refund — the '
            + 'lane is held and the programme is drawn around it.'
          : paid
          ? 'You have paid, so the office will raise a refund of the entry fee — unless '
            + 'it covers another swimmer on this account who has not been paid for.'
          : 'Nothing has been paid for them, so there is nothing to refund.')
      + '\n\nThey stay on your list marked withdrawn. Ring the office to put them back.'
      )) return;
    api('/rest/v1/ikan_swimmers?id=eq.' + id, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ withdrawn_at: new Date().toISOString() })
    }).then(function (r) {
      if (!r.ok) throw new Error(reason(r, 'Could not withdraw them.'));
      return refresh();
    }).then(function () {
      say($('addMsg'), sw.full_name + ' is withdrawn. The office can see it.', 'ok');
    }).catch(function (e) { say($('addMsg'), e.message); });
  }

  // ── Correcting a swimmer's name ───────────────────────────────────
  // ikan_swimmers_own_edit always allowed this and nothing ever called
  // it. The lock is in the database, not here: this button is hidden
  // once edits close, but the trigger is what actually refuses.
  var fixing = null;

  function openFix(id) {
    var sw = swimmers.filter(function (x) { return x.id === id; })[0];
    if (!sw) return;
    fixing = id;
    $('editSwCard').hidden = false;
    $('editSwWho').textContent = 'Entered as ' + sw.full_name + ' · ' + refOf(sw);
    $('editSwName').value = sw.full_name;
    say($('editSwMsg'), '');
    $('editSwName').focus();
  }

  function saveFix() {
    var btn = $('editSwSave'), name = String($('editSwName').value || '').trim();
    say($('editSwMsg'), '');
    if (name.length < 2) return say($('editSwMsg'), 'Please give the full name.');
    busy(btn, true, 'Saving…');
    api('/rest/v1/ikan_swimmers?id=eq.' + fixing, {
      method: 'PATCH', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ full_name: name })
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok) return say($('editSwMsg'), reason(r, 'Could not save that.'));
      $('editSwCard').hidden = true;
      return refresh();
    }).catch(function (e) { busy(btn, false); say($('editSwMsg'), e.message); });
  }

  function sendMessage() {
    var btn = $('msgBtn'), body = String($('msgBody').value || '').trim();
    say($('msgMsg'), '');
    if (body.length < 2) return say($('msgMsg'), 'Type your message first.');
    busy(btn, true, 'Sending…');
    api('/rest/v1/ikan_messages', {
      method: 'POST',
      body: JSON.stringify({ account_id: account.id, from_admin: false, body: body })
    }).then(function (r) {
      busy(btn, false);
      if (!r.ok) return say($('msgMsg'), reason(r, 'Could not send that just now.'));
      $('msgBody').value = '';
      return loadMessages().then(drawMessages).then(function () {
        say($('msgMsg'), 'Sent. We will reply here.', 'ok');
      });
    }).catch(function (e) { busy(btn, false); say($('msgMsg'), e.message); });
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
      return Promise.all([loadSwimmers(), loadStatus()]);
    }).then(function () {
      busy(btn, false);
      $('swName').value = ''; $('swDob').value = ''; $('swSex').value = ''; $('swClub').value = '';
      picked = {};
      drawEventPicker();
      $('ageOut').className = 'age';
      drawPortal();
      drawAddCard();
      say($('addMsg'), 'Added. You can add another, or stop here.', 'ok');
    }).catch(function (e) {
      busy(btn, false);
      say($('addMsg'), e.message || 'Could not add that swimmer.');
    });
  }

  // ── Wiring ────────────────────────────────────────────────────────
  // Delegated: the Pay card is redrawn on every refresh, so a listener
  // bound to the buttons themselves would be lost each time.
  document.addEventListener('click', copyClicked);
  // A refusal handed back by the office screen, so the sentence lands on
  // the page where somebody can do something about it.
  try {
    var refused = sessionStorage.getItem('ikan.office.refused');
    if (refused) { sessionStorage.removeItem('ikan.office.refused'); say($('phoneMsg'), refused, 'warn'); }
  } catch (_) {}

  // ── The eye on every password box ────────────────────────────────
  // One wiring for all three, so a box added later cannot quietly be the
  // one that stays shut. Pressing it puts the caret back where it was:
  // somebody reveals a password in order to carry on fixing it, and
  // being thrown to the end of the line is its own small mistake.
  [].forEach.call(document.querySelectorAll('.pw-eye'), function (b) {
    b.addEventListener('click', function () {
      var box = $(b.getAttribute('data-for'));
      if (!box) return;
      var at = box.selectionStart, to = box.selectionEnd;
      var show = box.type === 'password';
      box.type = show ? 'text' : 'password';
      b.setAttribute('aria-pressed', show ? 'true' : 'false');
      b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      box.focus();
      try { box.setSelectionRange(at, to); } catch (_) {}
    });
  });

  $('inBtn').addEventListener('click', signInWithPassword);
  $('pass').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') signInWithPassword();
  });
  $('forgotBtn').addEventListener('click', function () { sendCode(true); });
  $('sendBtn').addEventListener('click', function () { sendCode(false); });
  $('regPhone').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') sendCode(false);
  });
  // The two doors. The number already typed comes along, because being
  // sent to the other screen with an empty box reads as having lost it.
  $('toRegBtn').addEventListener('click', function () {
    if ($('phone').value && !$('regPhone').value) $('regPhone').value = $('phone').value;
    say($('regMsg'), ''); show('s-register'); $('regPhone').focus();
  });
  $('toLogBtn').addEventListener('click', function () {
    if ($('regPhone').value && !$('phone').value) $('phone').value = $('regPhone').value;
    say($('phoneMsg'), ''); show('s-login'); $('phone').focus();
  });
  $('verifyBtn').addEventListener('click', verifyCode);
  $('passBtn').addEventListener('click', savePassword);
  $('pw2').addEventListener('keydown', function (e) { if (e.key === 'Enter') savePassword(); });
  $('backBtn').addEventListener('click', function () {
    show(window.__ikanCameFrom || 's-login');
  });

  // Arriving from the public page's Register now button, which links
  // ./app.html#register. Anything else lands on Log in, because after
  // the first week most people coming here have already entered somebody
  // and only want to look at what they entered.
  if (String(window.location.hash || '').toLowerCase() === '#register') show('s-register');
  $('saveYouBtn').addEventListener('click', saveYou);
  $('nameBtn').addEventListener('click', openName);
  $('editSwSave').addEventListener('click', saveFix);
  $('editSwCancel').addEventListener('click', function () { $('editSwCard').hidden = true; });
  // Delegated: both lists are redrawn on every refresh, so a listener
  // bound to the buttons themselves would be lost each time.
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-fix],[data-got],[data-pull]') : null;
    if (!b) return;
    if (b.dataset.fix) openFix(b.dataset.fix);
    else if (b.dataset.got) confirmRefund(b.dataset.got);
    else if (b.dataset.pull) pullOut(b.dataset.pull);
  });
  $('nameSave').addEventListener('click', saveName);
  $('nameCancel').addEventListener('click', function () { $('nameCard').hidden = true; });
  $('addBtn').addEventListener('click', addSwimmer);
  Object.keys(TABS).forEach(function (k) {
    $('pt-' + k).addEventListener('click', function () { tab(k); });
  });
  // The summary's own Pay link, and the standing box's prompts, all go
  // through tab() rather than scrolling: there is nothing below to
  // scroll to any more.
  $('toPayBtn').addEventListener('click', function () { tab('pay'); });
  $('toSwimBtn').addEventListener('click', function () { tab('swim'); });
  $('swDob').addEventListener('change', drawAge);
  $('swDob').addEventListener('input', drawAge);
  $('outBtn').addEventListener('click', function () { clearSession(); show('s-login'); });
  $('slipBtn').addEventListener('click', sendSlip);
  $('msgBtn').addEventListener('click', sendMessage);
  $('printBtn').addEventListener('click', function () { window.print(); });
  $('phone').addEventListener('keydown', function (e) { if (e.key === 'Enter') sendCode(); });
  $('code').addEventListener('keydown', function (e) { if (e.key === 'Enter') verifyCode(); });

  // ── Start ─────────────────────────────────────────────────────────
  loadInfo().then(function () {
    (info && info.events || []).forEach(function (e) { eventsById[e.id] = e.label; });
    loadSession();
    if (session && session.access_token) {
      afterSignIn().catch(function () { clearSession(); show('s-login'); });
    }
  });
})();
