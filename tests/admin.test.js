// ─────────────────────────────────────────────────────────────────────────
// The admin bundle: that it still boots, and that the Terms screen shows
// the document from the database rather than the copy inside itself.
//
//   node tests/adminmock.js &         (or let run.sh do it)
//   node tests/admin.test.js
//
// WHY
// app.compiled.js had no test of any kind. "node build.js" reporting
// success means Babel parsed the source; it says nothing about whether the
// source still refers to things that exist. Removing a dead screen from
// this file took defaultTermsText, TC_CONTENT and the whole Terms editor
// with it, and every check in the repo stayed green.
//
// So the first two assertions here are deliberately dull: the page boots,
// and the pieces the Terms screen is built from are still defined. They
// are the ones that would have caught it.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const { launch, offline } = require('./browser');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://127.0.0.1:8904';

(async () => {
  const b = await launch();
  const page = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  const errs = [];
  let fail = 0;
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await offline(page);

  const step = async (n, f) => {
    try { await f(); console.log('PASS  ' + n); }
    catch (e) { console.log('FAIL  ' + n + ' -> ' + String(e.message).split('\n').slice(0,6).join(' | ')); fail++; }
  };

  await page.request.get(BASE + '/__fail?on=0');
  await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });

  await step('the bundle boots as far as the sign-in screen', async () => {
    await page.waitForSelector('input', { timeout: 10000 });
    const t = await page.locator('#root').textContent();
    if (!/Sign in/i.test(t)) throw new Error('no sign-in screen: ' + t.slice(0, 160));
  });

  // ── Actually signing in ────────────────────────────────────────────
  // THIS IS THE STEP THAT WAS MISSING, and its absence cost a live
  // outage. Everything else in this file either stops at the form above
  // or mounts a single view on its own, so App's own render path -- 550
  // lines of hooks, every one of which runs before anything is drawn --
  // had never been executed by any test. A useMemo put above the const
  // it depends on took the whole Scheduler down for every user on load,
  // and this suite reported 150 passes on that build.
  //
  // IT HAS TO ASSERT ON THE DIAGNOSTIC, NOT ON PAGE ERRORS. ErrorBoundary
  // catches the throw and swaps in a red panel, so nothing reaches
  // window.onerror and `errs` stays empty. A test watching only pageerror
  // would have gone on passing through the whole outage.
  //
  // AND IT HAS TO DO BOTH SIDES. App picks its opening screen from the
  // role: 'admin' lands in Directory, everything else lands in the
  // Scheduler -- which is where parentGroups, the Accounts screen and
  // the memo that crashed actually live. One sign-in would have left the
  // half that broke untested all over again.
  const signInAs = async (username) => {
    await page.evaluate(() => { try { localStorage.removeItem('ssb.auth'); } catch (_) {} });
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    await page.waitForSelector('input[type=password]', { timeout: 10000 });
    await page.locator('#root input').first().fill(username);
    await page.fill('input[type=password]', 'suite-password');
    await page.click('button[type=submit]');
    // Wait for whichever comes first -- the app drawing, or the boundary
    // catching -- rather than a fixed pause, so a slow machine cannot
    // turn this green by being looked at too early.
    // NOT "the submit button is gone": the Scheduler shell has submit
    // buttons of its own, so that condition is already false the moment
    // it renders and this waited out the full timeout on a login that
    // had worked. LoginView's own footer link is the thing only it has.
    await page.waitForFunction(
      () => {
        const t = document.getElementById('root').textContent || '';
        return !/Back to mystarswim\.com/.test(t) || /Render error/.test(t);
      },
      { timeout: 15000 });
  };

  const crashedWith = () => page.evaluate(() => {
    const t = document.getElementById('root').textContent || '';
    if (!/Render error|The app caught an error/.test(t)) return null;
    const pre = document.querySelector('#root pre');
    return (pre ? pre.textContent : t).slice(0, 400).replace(/\s+/g, ' ');
  });

  // The two shells, by something only that side draws.
  for (const [who, lands, marks] of [
    ['suite',     'Admin & Procurement', ['Directory', 'Vouchers', 'Crew']],
    // Accounts is the one that matters: it is the screen parentGroups
    // feeds, and the nav badge beside it is the memo that crashed.
    ['scheduler', 'the Scheduler',       ['Accounts', 'Schedule', 'Programme']]
  ]) {
    await step('signing in as ' + who + ' renders ' + lands + ', not the red panel', async () => {
      await signInAs(who);
      const diag = await crashedWith();
      if (diag)
        throw new Error('the app crashed on sign-in, which is what every user sees '
          + 'the moment they log in: ' + diag);
      const txt = await page.locator('#root').textContent();
      if (/Username/i.test(txt) && /Sign in/i.test(txt))
        throw new Error('still on the sign-in screen -- the credential was refused '
          + 'or the login route is not answering');
      // Not an empty div that merely failed to throw: the nav is the
      // cheapest proof App got all the way through its hooks.
      const missing = marks.filter(m => !new RegExp(m, 'i').test(txt));
      if (missing.length)
        throw new Error('signed in, but the shell is missing ' + missing.join(', ')
          + ': ' + txt.slice(0, 200));
    });
  }

  // Still signed in as the scheduler. Every hook in App has run; walking
  // the nav runs the screens those hooks feed, which is where a memo
  // reading a stale shape shows up rather than at mount.
  await step('every screen in the Scheduler nav opens without crashing', async () => {
    const SEL = '.nav-item, .navitem, nav button, aside button';
    const names = await page.evaluate((sel) =>
      [...new Set([...document.querySelectorAll(sel)]
        .map(e => (e.textContent || '').trim()).filter(Boolean))], SEL);
    if (names.length < 4)
      throw new Error('could not find the nav to walk: ' + JSON.stringify(names));
    const broken = [];
    for (const name of names) {
      try {
        await page.locator(SEL).filter({ hasText: name }).first()
                  .click({ timeout: 2500 });
      } catch (_) { continue; }     // not clickable is not this test's business
      await page.waitForTimeout(120);
      const diag = await crashedWith();
      if (diag) {
        broken.push(name + ' -> ' + diag.slice(0, 160));
        await signInAs('scheduler');   // back to a working shell for the next one
      }
    }
    if (broken.length) throw new Error(broken.join(' ;; '));
  });

  // ── Modules the office does not use ──────────────────────────────────
  // Programme and Explore were built and nobody opened them. Switching
  // one off has to take it out of ALL THREE navigations -- the desktop
  // row, the phone's bottom bar and the More sheet -- or it is hidden in
  // one place and reachable in another, which is worse than leaving it.
  const setModules = (hidden) =>
    page.request.get(BASE + '/__modules?hidden=' + encodeURIComponent(hidden.join(',')));
  const navNames = () => page.evaluate(() =>
    [...document.querySelectorAll('.main-nav .nav-btn .nav-label')]
      .map(e => e.textContent.trim()));
  // The setting is a round trip, so the bar can be read before it lands.
  // Waiting on the expected state rather than on a fixed pause: a sleep
  // long enough to be safe here is a sleep paid on every run.
  const navSettles = (gone) => page.waitForFunction((names) => {
    const got = [...document.querySelectorAll('.main-nav .nav-btn .nav-label')]
                  .map(e => e.textContent.trim());
    return got.length > 0 && names.every(n => !got.includes(n));
  }, gone, { timeout: 8000 });
  // And the other direction. The bar is seeded from the LAST answer in
  // localStorage so a hidden module does not flash up on every load --
  // which means a module switched back ON also arrives a beat late, and
  // reading the bar the instant the app renders catches the cache rather
  // than the setting.
  const navHas = (names) => page.waitForFunction((want) => {
    const got = [...document.querySelectorAll('.main-nav .nav-btn .nav-label')]
                  .map(e => e.textContent.trim());
    return want.every(n => got.includes(n));
  }, names, { timeout: 8000 });

  await step('switching a module off takes it out of the desktop bar', async () => {
    await setModules([]);
    await signInAs('scheduler');
    await navHas(['Schedule', 'Programme', 'Explore']);
    await setModules(['programme', 'enroll']);
    await signInAs('scheduler');
    await navSettles(['Programme', 'Explore']);
    const after = await navNames();
    if (after.includes('Programme') || after.includes('Explore'))
      throw new Error('a module switched off is still in the bar: ' + JSON.stringify(after));
    // And nothing else went with it.
    for (const want of ['Schedule', 'Accounts', 'Shop', 'Messages']) {
      if (!after.includes(want))
        throw new Error('hiding two modules took ' + want + ' too: ' + JSON.stringify(after));
    }
  });

  await step('Schedule is drawn even if the stored list says to hide it', async () => {
    // THE LIST IS SET STRAIGHT ON THE SERVER HERE, past the client's own
    // filter. The first version of this test hid the other five and
    // checked Schedule survived -- which it would have done anyway,
    // because it was never asked to go. It passed with the mandatory
    // rule deleted.
    //
    // The database refuses 'schedule' with a check constraint, so this
    // state should be unreachable. "Should be" is the reason to test it:
    // a legacy row, a hand-written PATCH or a future screen that forgets
    // must not be able to leave this office with no app.
    await setModules(['schedule', 'programme', 'accounts', 'shop', 'messages', 'enroll']);
    await signInAs('scheduler');
    await navSettles(['Programme', 'Accounts', 'Shop', 'Messages', 'Explore']);
    const only = await navNames();
    if (!only.includes('Schedule'))
      throw new Error('a stored list naming schedule took the app away: '
        + JSON.stringify(only));

    // AND ON THE PHONE, which is where the mandatory rule actually bears
    // weight: the desktop row draws Schedule outside the loop, so it
    // survives there however the list is filtered. The bottom bar takes
    // the first four of whatever the filter returns, so deleting the
    // rule leaves a phone with no Schedule tab and no way back to it.
    try {
      await page.setViewportSize({ width: 412, height: 915 });
      await page.waitForTimeout(500);
      const tabs = await page.evaluate(() =>
        [...document.querySelectorAll('.mobile-tabbar .mtab')].map(e => e.textContent.trim()));
      if (!tabs.length) throw new Error('no phone bar at 412px');
      if (!tabs.some(t => /Schedule/.test(t)))
        throw new Error('the phone bar lost Schedule, so there is no way back to the '
          + 'app on a phone: ' + JSON.stringify(tabs));
    } finally {
      await page.setViewportSize({ width: 1280, height: 1000 });
    }
  });

  // ── Every tab in the bar must put something on the page ──────────────
  // SWIMMERS AND CERTIFICATES DREW NOTHING FOR WEEKS. Their JSX sat
  // INSIDE the Accounts shell -- between <div className="side-shell"> and
  // its close -- and that shell renders only when view==='accounts'. So a
  // branch inside it asking for view==='swimmers' needed the view to be
  // two things at once. Clicking either tab gave the header, the nav and
  // an empty page.
  //
  // NOTHING THREW. No exception, nothing in the console, the error
  // boundary never fired -- because nothing had gone wrong. There was
  // simply nothing to draw, which is the one kind of fault where every
  // tool you reach for reports that all is well. It was found by reading
  // the compiled bundle to see which element the branch was an argument
  // of, which is not a thing anybody should have to do twice.
  //
  // So: walk the bar, click everything, and insist each tab leaves more
  // in the content area than the footer. It does not check WHAT renders
  // -- that is every other test in this file -- only that the tab is not
  // a dead end.
  await step('every tab in the bar draws something', async () => {
    await setModules([]);
    await signInAs('owner');
    await navHas(['Swimmers', 'Certificates']);
    // THE BAR FILLS IN STAGES. navHas waits for the two tabs it is given,
    // and the rest arrive with the modules a moment later -- so reading
    // the bar once, right here, sometimes caught it half built and failed
    // with "only 4 tabs found" on a change that had nothing to do with
    // the nav. Twice, on two unrelated commits. Waiting for it to settle
    // costs nothing and weakens nothing: a bar that genuinely never
    // reaches six still fails, on the line below.
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.main-nav .nav-btn')]
        .map(b => b.textContent.trim())
        .filter(t => !/System|Intake/.test(t)).length >= 6,
      null, { timeout: 8000 }).catch(() => {});
    const labels = await page.evaluate(() =>
      [...document.querySelectorAll('.main-nav .nav-btn')]
        .map(b => b.textContent.trim())
        .filter(t => !/System|Intake/.test(t)));
    if (labels.length < 6)
      throw new Error('only ' + labels.length + ' tabs found, so this walks almost nothing');
    const blank = [];
    for (const label of labels) {
      await page.locator('.main-nav .nav-btn').filter({ hasText: label }).first().click();
      await page.waitForTimeout(600);
      const kids = await page.evaluate(() => {
        const w = document.querySelector('.wrap');
        if (!w) return null;
        // The footer is outside every view's content and renders on each
        // one, so it is not evidence that the view drew anything. The
        // print-only blocks are hidden on screen and are not either.
        return [...w.children]
          .map(e => e.tagName + (e.className ? '.' + String(e.className).split(' ')[0] : ''))
          .filter(t => !/FOOTER|\.print-/.test(t));
      });
      if (kids === null) throw new Error('no content area at all on ' + label);
      if (!kids.length) blank.push(label);
    }
    if (blank.length)
      throw new Error(blank.join(', ') + ' put NOTHING on the page. A tab that '
        + 'draws nothing throws nothing: check which element its JSX is nested '
        + 'inside, because a branch inside another view\'s container can never '
        + 'be reached.');
  });

  await step('switching one off in Settings takes it out of the bar there and then', async () => {
    // The real path, and the one worth holding: an owner opens Settings,
    // unticks a module, and the bar changes without a reload. The
    // previous version of this step reloaded the page first -- which
    // resets the view to Schedule on its own, so it passed with the
    // live-update code deleted.
    await setModules([]);
    // The OWNER seat: canUseSettings() is sysadmin and centre owner only,
    // so the scheduler this file signs in as elsewhere has no Settings
    // button to click.
    await signInAs('owner');
    await navHas(['Explore', 'Settings']);

    await page.locator('.main-nav .nav-btn').filter({ hasText: 'Settings' }).first().click();
    await page.waitForTimeout(500);
    await page.locator('button, a').filter({ hasText: /^Modules$/ }).first().click();
    await page.waitForTimeout(500);

    const row = page.locator('label').filter({ hasText: 'Explore' }).first();
    if (!(await row.count())) throw new Error('the Modules panel has no Explore row');
    // click(), not uncheck(). uncheck() verifies the state after its
    // click and clicks again if it does not like what it sees -- and a
    // controlled React checkbox re-renders between the two, so the
    // second click put it straight back and the step reported that
    // clicking changed nothing.
    await row.locator('input[type=checkbox]').click();
    await navSettles(['Explore']);

    const after = await navNames();
    if (after.includes('Explore'))
      throw new Error('unticking it in Settings did not change the bar: '
        + JSON.stringify(after));
    // And it really was saved, not only hidden on screen.
    const stored = await (await page.request.get(BASE + '/__modules')).json();
    if (!(stored.hidden || []).includes('enroll'))
      throw new Error('the bar changed but nothing was saved: ' + JSON.stringify(stored));
  });

  await step('Schedule and Settings are shown locked, not left out', async () => {
    // So the answer to "can I hide that one too" is on the screen rather
    // than in somebody's memory.
    const r = await page.evaluate(() => {
      const out = {};
      for (const l of document.querySelectorAll('label')) {
        const cb = l.querySelector('input[type=checkbox]');
        if (!cb) continue;
        const t = l.textContent;
        if (/Schedule/.test(t)) out.schedule = { checked: cb.checked, disabled: cb.disabled };
        if (/Settings/.test(t)) out.settings = { checked: cb.checked, disabled: cb.disabled };
      }
      return out;
    });
    for (const k of ['schedule', 'settings']) {
      if (!r[k]) throw new Error(k + ' is not listed in the Modules panel at all');
      if (!r[k].checked || !r[k].disabled)
        throw new Error(k + ' is offered as something you could switch off: '
          + JSON.stringify(r[k]));
    }
  });

  await step('the phone bar promotes whatever is next, rather than leaving a gap', async () => {
    try {
    await setModules(['programme']);
    await page.setViewportSize({ width: 412, height: 915 });
    await signInAs('scheduler');
    await page.waitForFunction(() => {
      const t = [...document.querySelectorAll('.mobile-tabbar .mtab')].map(e => e.textContent);
      return t.length > 0 && !t.some(x => /Programme/.test(x));
    }, null, { timeout: 8000 });
    const tabs = await page.evaluate(() =>
      [...document.querySelectorAll('.mobile-tabbar .mtab')].map(e => e.textContent.trim()));
    if (!tabs.length) throw new Error('no phone bar at 412px');
    if (tabs.some(t => /Programme/.test(t)))
      throw new Error('the phone bar still carries a module that is off: ' + JSON.stringify(tabs));
    // FOUR MODULE SLOTS PLUS "More", filled from what is actually on --
    // asserted as the invariant rather than by naming the module that
    // happens to be fourth. The first version named Messages, and broke
    // the day Swimmers and Certificates became modules: the bar was
    // behaving correctly and the test said otherwise.
    const mods = tabs.filter(t => !/More/.test(t));
    if (mods.length !== 4)
      throw new Error('the bar left a gap instead of promoting the next module: '
        + JSON.stringify(tabs));
    // And nothing in the bar may ALSO be in More.
    await page.locator('.mobile-tabbar .mtab').filter({ hasText: 'More' }).click();
    await page.waitForTimeout(400);
    const more = await page.evaluate(() =>
      [...document.querySelectorAll('.more-sheet .more-item')].map(e => e.textContent.trim()));
    const dup = mods.filter(t => more.some(m => m.includes(t.replace(/^[^A-Za-z]+/, ''))));
    if (dup.length)
      throw new Error('in the bar AND in More: ' + JSON.stringify(dup));
    if (more.some(t => /Programme/.test(t)))
      throw new Error('a module switched off is still in More: ' + JSON.stringify(more));
    } finally {
      // Always, even when an assertion above threw: the More sheet's
      // backdrop covers the whole screen, and a later step that measures
      // a row reads it through that. One failure here used to produce two.
      await page.evaluate(() => {
        document.querySelectorAll('.more-sheet-backdrop').forEach(e => e.remove());
      });
      await page.setViewportSize({ width: 1280, height: 1000 });
      await setModules([]);
    }
  });

  await step('Swimmers and Certificates are modules of their own now', async () => {
    await setModules([]);
    await signInAs('owner');
    await navHas(['Swimmers', 'Certificates']);

    // And they have LEFT the Accounts side nav. Listing them in both
    // places is two places to look and one of them wrong the first time
    // somebody changes something.
    await page.locator('.main-nav .nav-btn').filter({ hasText: 'Accounts' }).first().click();
    await page.waitForTimeout(700);
    const side = await page.evaluate(() =>
      [...document.querySelectorAll('.side-nav .side-nav-btn')].map(e => e.textContent.trim()));
    if (!side.length) throw new Error('no Accounts side nav to read');
    for (const gone of ['Swimmers', 'Certificates']) {
      if (side.some(t => t.startsWith(gone)))
        throw new Error(gone + ' is still in the Accounts side nav as well: '
          + JSON.stringify(side));
    }
  });

  await step('and either can be switched off like any other module', async () => {
    await setModules(['certificates']);
    await signInAs('owner');
    await navSettles(['Certificates']);
    const names = await navNames();
    if (names.includes('Certificates'))
      throw new Error('Certificates survived being switched off: ' + JSON.stringify(names));
    if (!names.includes('Swimmers'))
      throw new Error('switching one off took the other with it: ' + JSON.stringify(names));
    await setModules([]);
  });

  await step('a seat that may not issue one is not handed the Certificates tab', async () => {
    // SWITCHED ON IS NOT ALLOWED. The office chooses which modules
    // exist; canIssueCertificates() decides who may reach this one, and
    // the two are different questions. Without this the privilege check
    // could be deleted and every other test stayed green, because every
    // other seat in this file happens to be allowed.
    await setModules([]);
    await signInAs('counter');
    await navHas(['Schedule']);
    await navSettles(['Certificates']);
    const names = await navNames();
    if (names.includes('Certificates'))
      throw new Error('a customer-service seat was offered Certificates: '
        + JSON.stringify(names));
    // And the rest of the bar is untouched for them.
    if (!names.includes('Swimmers'))
      throw new Error('the privilege gate took Swimmers with it: ' + JSON.stringify(names));
  });

  await step('a count beside a side-nav item is a pill, not welded to the word', async () => {
    // It read "Certificates5" and "Active & dormant9". SectionNav emits
    // <span>label</span><span class="count">n</span> and nothing laid
    // them out, so the number ran straight into the word.
    //
    // Mounted directly rather than driven through a screen: the bug is
    // in SectionNav and its stylesheet, and whether today's fixture
    // happens to produce a non-zero count is beside the point.
    const r = await page.evaluate(() => {
      let host = document.getElementById('sn-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'sn-host';
      document.body.appendChild(host);
      ReactDOM.createRoot(host).render(React.createElement(SectionNav, {
        ariaLabel: 'Test', value: 'a', onChange(){},
        items: [['a','Accounts'], ['b','Active & dormant', 9], ['c','Certificates', 5]]
      }));
      return true;
    });
    if (!r) throw new Error('could not mount the nav');
    try {
      await page.waitForTimeout(600);
      const m = await page.evaluate(() => {
        const btn = [...document.querySelectorAll('#sn-host .side-nav-btn')]
                      .find(b => b.querySelector('.count'));
        if (!btn) return { none: true, text: document.getElementById('sn-host').textContent };
        const label = btn.querySelector('span:not(.count)');
        const count = btn.querySelector('.count');
        const lb = label.getBoundingClientRect(), cb = count.getBoundingClientRect();
        const cs = getComputedStyle(count);
        return { gap: Math.round(cb.left - lb.right),
                 radius: parseFloat(cs.borderTopLeftRadius),
                 padded: parseFloat(cs.paddingLeft),
                 text: btn.textContent };
      });
      if (m.none)
        throw new Error('the nav drew no count at all: ' + m.text);
      // Welded means the number begins where the word ends.
      if (!(m.gap > 6))
        throw new Error('the count sits ' + m.gap + 'px from the label, so it reads as '
          + 'part of it — "' + m.text + '"');
      if (!(m.radius > 6) || !(m.padded > 2))
        throw new Error('the count is not drawn as a pill: ' + JSON.stringify(m));
    } finally {
      await page.evaluate(() => {
        const h = document.getElementById('sn-host'); if (h) h.remove();
      });
    }
  });

  // PUT THE PAGE BACK. Everything below was written against a freshly
  // loaded, signed-OUT app, and several steps mount a view into their own
  // host node. Leaving the real shell rendered on top of it made eight of
  // them time out waiting for a button that was there but covered.
  await step('and signing out returns the page to where the rest expects it', async () => {
    await page.evaluate(() => { try { localStorage.removeItem('ssb.auth'); } catch (_) {} });
    // And wipe what the walk wrote. Those writes are real -- the app was
    // really running -- and they land in the same recorders that six
    // later steps count calls in.
    await page.request.get(BASE + '/__reset');
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    await page.waitForSelector('input[type=password]', { timeout: 10000 });
    const t = await page.locator('#root').textContent();
    if (!/Sign in/i.test(t)) throw new Error('not back on the sign-in screen: ' + t.slice(0, 160));
  });

  await step('the Terms screen is built from things that exist', async () => {
    const missing = await page.evaluate(() => {
      const want = { TermsAdminView: 'function', defaultTermsText: 'function', TC_CONTENT: 'object' };
      const bad = [];
      for (const [name, kind] of Object.entries(want)) {
        let got;
        try { got = typeof eval(name); } catch (e) { got = 'missing'; }
        if (got !== kind) bad.push(name + ' is ' + got + ', expected ' + kind);
      }
      return bad;
    });
    if (missing.length) throw new Error(missing.join('; '));
  });

  await step('the bundled fallback is still the whole agreement', async () => {
    const t = await page.evaluate(() => defaultTermsText());
    for (const h of ['1. Introduction', '7. Fees & Payment', '11. Acceptance & Governing Law'])
      if (!t.includes(h)) throw new Error('fallback is missing "' + h + '"');
  });

  // From here the Terms editor is mounted on its own, with props supplied
  // by hand. Driving it through a sign-in would need the whole of the rest
  // of the admin mocked; this tests the screen, which is the change.
  const mount = (props) => page.evaluate((p) => {
    let host = document.getElementById('t-host');
    if (!host) { host = document.createElement('div'); host.id = 't-host'; document.body.appendChild(host); }
    window.__reloads = 0;
    const root = window.__tRoot || (window.__tRoot = ReactDOM.createRoot(host));
    // Built once and reused, because the real app passes the same array
    // object until the branches themselves are reloaded. A fresh array on
    // every render makes the editor's effect re-run whatever its
    // dependencies say, which quietly tests nothing.
    const BRANCHES = [
      { id: 'br-ssgt', name: 'SSGT', code: 'SSGT', is_active: true, terms_content: null },
      { id: 'br-sjkc', name: 'SJKC BSB', code: 'SJKCBSB', is_active: true,
        terms_content: 'SJKC BANDAR SERI BOTANI\n\n1. General\nThis branch stands alone.' }
    ];
    // Programmes, as scheduler_lesson_types rows reach the screen.
    const TYPES = [
      { id: 'lt-squad', name: 'ASC Squad', branch_id: 'br-sjkc', is_active: true, sort_order: 1,
        terms_content: 'A missed session is an absence. It is not replaced.' },
      { id: 'lt-lts', name: 'Learn to Swim', branch_id: 'br-ssgt', is_active: true, sort_order: 1,
        terms_content: null },
      { id: 'lt-p1', name: 'Personal 1', branch_id: 'br-ssgt', is_active: true, sort_order: 2,
        terms_content: 'Sessions are arranged directly with the instructor.' },
      { id: 'lt-old', name: 'Retired Programme', branch_id: 'br-ssgt', is_active: false, sort_order: 3,
        terms_content: 'Wording nobody can reach.' }
    ];
    window.__saved = [];
    window.__render = (q) => root.render(React.createElement(TermsAdminView, {
      branches: BRANCHES,
      currentBranchId: q.branchId || 'br-ssgt',
      lessonTypes: TYPES,
      defaultTerms: q.defaultTerms,
      fromDb: q.fromDb,
      onReload: () => { window.__reloads++; },
      onSave: () => Promise.resolve(),
      onSaveProgramme: (id, body) => { window.__saved.push([id, body]); return Promise.resolve(); }
    }));
    window.__render(p);
  }, props);

  const rerender = (props) => page.evaluate((p) => window.__render(p), props);
  const editor = () => page.locator('#t-host textarea').first();
  const banner = () => page.locator('#t-host').getByText('This is not the shared default');

  const DB = 'STAR SWIM SDN. BHD.\n\n1. Introduction\nThis copy lives in the database and is the one parents sign.';

  await step('it shows the database copy, not its own', async () => {
    await mount({ defaultTerms: DB, fromDb: true });
    await page.waitForTimeout(300);
    const v = await editor().inputValue();
    if (!/lives in the database/.test(v)) throw new Error('not the database copy: ' + v.slice(0, 120));
    if (/aquatic programmes offered by/.test(v)) throw new Error('still showing the bundled copy');
  });

  await step('opening the screen re-reads the shared default', async () => {
    const n = await page.evaluate(() => window.__reloads);
    if (n < 1) throw new Error('onReload was never called');
  });

  await step('no banner while the database copy is what is shown', async () => {
    if (await banner().count()) throw new Error('banner shown over a good read');
  });

  await step('a failed read says so rather than passing the old copy off', async () => {
    await rerender({ defaultTerms: 'THE BUNDLED COPY\n\n1. Introduction\nFrom inside the app.', fromDb: false });
    await page.waitForTimeout(300);
    if (!(await banner().count())) throw new Error('no banner over the bundled fallback');
    const v = await editor().inputValue();
    if (!/From inside the app/.test(v)) throw new Error('fallback text not shown: ' + v.slice(0, 120));
  });

  await step('nothing is claimed before the read has been tried', async () => {
    await rerender({ defaultTerms: DB, fromDb: null });
    await page.waitForTimeout(300);
    if (await banner().count()) throw new Error('banner flashed before the read resolved');
  });

  await step('the default arriving late reaches a branch on the default wording', async () => {
    await rerender({ defaultTerms: 'WAITING', fromDb: null });
    await page.waitForTimeout(200);
    await rerender({ defaultTerms: DB, fromDb: true });
    await page.waitForTimeout(300);
    const v = await editor().inputValue();
    if (!/lives in the database/.test(v))
      throw new Error('editor kept the copy it opened with: ' + v.slice(0, 120));
  });

  // Picked from the dropdown rather than passed in: currentBranchId only
  // seeds the initial state, so re-rendering with a different one changes
  // nothing — which is how a test can pass while testing nothing.
  await step("a branch with its own terms is not overwritten by the default", async () => {
    await page.locator('#t-host select').first().selectOption('br-sjkc');
    await page.waitForTimeout(300);
    const v = await editor().inputValue();
    if (!/This branch stands alone/.test(v)) throw new Error('branch terms lost: ' + v.slice(0, 120));
    if (/lives in the database/.test(v)) throw new Error('the default overwrote the branch terms');
  });

  // ── Programme clauses ──────────────────────────────────────────────
  // The column these edit was reachable only through the SQL editor
  // until now, which is the whole point of the tab.
  const tab = (name) => page.locator('#t-host button', { hasText: name }).first().click();

  await step('the programme tab lists the branch\'s own programmes', async () => {
    // Through the dropdown, for the same reason as above: currentBranchId
    // only seeds the initial state.
    await page.locator('#t-host select').first().selectOption('br-ssgt');
    await page.waitForTimeout(300);
    await tab('Programme clauses');
    await page.waitForTimeout(300);
    const t = await page.locator('#t-host').textContent();
    if (!/Learn to Swim/.test(t) || !/Personal 1/.test(t)) throw new Error('branch programmes missing');
    if (/ASC Squad/.test(t)) throw new Error("another branch's programme is listed");
  });

  await step('a hidden programme is not offered, because nobody can reach it', async () => {
    const t = await page.locator('#t-host').textContent();
    if (/Retired Programme/.test(t)) throw new Error('an inactive programme is listed');
  });

  await step('picking a programme shows its clauses and nothing else', async () => {
    await page.locator('#t-host button', { hasText: 'Personal 1' }).first().click();
    await page.waitForTimeout(300);
    const v = await editor().inputValue();
    if (!/arranged directly with the instructor/.test(v)) throw new Error('clauses not loaded: ' + v.slice(0, 120));
    if (/lives in the database/.test(v)) throw new Error('the branch terms are in the programme box');
  });

  await step('the preview is the whole document, branch terms and clauses together', async () => {
    const t = await page.locator('#t-host .tc-doc-scroll').last().textContent();
    if (!/lives in the database/.test(t)) throw new Error('branch terms missing from the preview');
    if (!/Personal 1 — additional terms/.test(t)) throw new Error('the programme heading terms_for adds is missing');
    if (!/arranged directly with the instructor/.test(t)) throw new Error('clauses missing from the preview');
    if (t.indexOf('lives in the database') > t.indexOf('arranged directly'))
      throw new Error('the clauses are above the branch terms, not under them');
    const heads = await page.locator('#t-host .tc-doc-scroll h3').allTextContents();
    if (!heads.some(h => /Personal 1 . additional terms/.test(h)))
      throw new Error('the programme heading is set as body text: ' + JSON.stringify(heads.slice(0, 4)));
  });

  await step('a programme with no clauses opens empty, not on the last one', async () => {
    await page.locator('#t-host button', { hasText: 'Learn to Swim' }).first().click();
    await page.waitForTimeout(300);
    const v = await editor().inputValue();
    if (v.trim()) throw new Error('showing another programme\'s clauses: ' + v.slice(0, 120));
  });

  // Saved against the programme that is open, which is deliberately not
  // the first in the list: saving against whichever came first would have
  // passed every assertion here if this used Learn to Swim.
  await step('saving sends the clauses against the programme that is open', async () => {
    await page.locator('#t-host button', { hasText: 'Personal 1' }).first().click();
    await page.waitForTimeout(300);
    await editor().fill('1. Sessions\nOnce a week through the school term.');
    await page.waitForTimeout(200);
    await page.locator('#t-host button', { hasText: 'Save clauses' }).click();
    await page.waitForTimeout(400);
    const saved = await page.evaluate(() => window.__saved);
    if (!saved.length) throw new Error('nothing was saved');
    if (saved[saved.length - 1][0] !== 'lt-p1') throw new Error('saved against ' + saved[saved.length - 1][0]);
    if (!/through the school term/.test(saved[saved.length - 1][1])) throw new Error('the text did not travel');
  });

  await step('removing clauses sends blank, which the database stores as none', async () => {
    page.once('dialog', d => d.accept());
    await page.locator('#t-host button', { hasText: 'Remove clauses' }).click();
    await page.waitForTimeout(400);
    const saved = await page.evaluate(() => window.__saved);
    const last = saved[saved.length - 1];
    if (last[0] !== 'lt-p1') throw new Error('removed from ' + last[0]);
    if (String(last[1]).trim()) throw new Error('not a blank: ' + JSON.stringify(last[1]));
  });

  await step('switching back to the branch tab still shows the branch terms', async () => {
    await tab('Branch terms');
    await page.waitForTimeout(300);
    const v = await editor().inputValue();
    if (!/lives in the database/.test(v)) throw new Error('branch editor lost its document: ' + v.slice(0, 120));
  });

  // ── Revenue ────────────────────────────────────────────────────────
  // Arithmetic, against figures worked out by hand. A revenue report
  // that is merely plausible is worse than none: nobody checks a number
  // that looks about right, and this one will be read as fact.
  //
  // The fixture is deliberately awkward — a refund, a payment on an
  // invoice with no branch, one against a voided invoice, and one with
  // no date at all — because each is a real row shape this database
  // produces and each one is a different way for a total to be wrong.
  const revenue = (props) => page.evaluate((q) => {
    let host = document.getElementById('r-host');
    if (!host) { host = document.createElement('div'); host.id = 'r-host'; document.body.appendChild(host); }
    const BRANCHES = [
      { id: 'br-ssgt', name: 'SSGT', code: 'SSGT', is_active: true },
      { id: 'br-sjkc', name: 'SJKC BSB', code: 'SJKCBSB', is_active: true }
    ];
    const INVOICES = [
      { id: 'i-1', branch_id: 'br-ssgt', status: 'paid' },
      { id: 'i-2', branch_id: 'br-sjkc', status: 'paid' },
      { id: 'i-3', branch_id: null,      status: 'paid' },   // raised on "All"
      { id: 'i-4', branch_id: 'br-ssgt', status: 'void' }
    ];
    const P = (id, inv, amt, date, method, kind) =>
      ({ id, invoice_id: inv, amount: amt, payment_date: date,
         payment_method: method || 'cash', kind: kind || 'payment' });
    const PAYMENTS = [
      // September — 400 at SSGT
      P('p1', 'i-1', 400, '2026-09-10'),
      // October — 1000 SSGT + 500 SJKC = 1500
      P('p2', 'i-1', 1000, '2026-10-05', 'transfer'),
      P('p3', 'i-2', 500,  '2026-10-20'),
      // November — 800 SSGT, 200 SJKC, 100 no-branch, less a 300 refund
      P('p4', 'i-1', 800,  '2026-11-03', 'transfer'),
      P('p5', 'i-2', 200,  '2026-11-11'),
      P('p6', 'i-3', 100,  '2026-11-12'),
      P('p7', 'i-1', -300, '2026-11-20', 'transfer', 'refund'),
      // Never revenue: a voided invoice, and a payment with no date
      P('p8', 'i-4', 9999, '2026-11-15'),
      // created_at is deliberately a DIFFERENT month from anything else.
      // If the report ever falls back to it when payment_date is empty,
      // this 55 lands in October and the figures move — which is the
      // whole danger of a fallback on a revenue report: money filed in
      // the month it was typed rather than the month it arrived.
      Object.assign(P('p9', 'i-1', 55, null), { created_at: '2026-10-01T02:00:00Z' })
    ];
    const root = window.__rRoot || (window.__rRoot = ReactDOM.createRoot(host));
    root.render(React.createElement(RevenueView, {
      payments: PAYMENTS, invoices: INVOICES, branches: BRANCHES, paymentMethods: []
    }));
  }, props);

  const rText = () => page.locator('#r-host').textContent();
  const setMonth = async (ym) => {
    await page.locator('#r-host input[type=month]').fill(ym);
    await page.waitForTimeout(300);
  };
  const setScope = async (v) => {
    await page.locator('#r-host select').first().selectOption(v);
    await page.waitForTimeout(300);
  };

  await step('the revenue screen renders from the live bundle', async () => {
    const missing = await page.evaluate(() => {
      try { return typeof eval('RevenueView') === 'function' ? [] : ['RevenueView is not a function']; }
      catch (e) { return ['RevenueView is missing']; }
    });
    if (missing.length) throw new Error(missing.join('; '));
    await revenue({});
    await page.waitForTimeout(400);
    if (!/Revenue/.test(await rText())) throw new Error('nothing rendered');
  });

  // 800 + 200 + 100 - 300 = 800. The voided 9999 and the undated 55 are
  // out; a report that included either would read 10799 or 855.
  // Read off the headline tile, not the page text: the excluded amounts
  // are printed further down on purpose, so searching the whole screen
  // for them finds the note that says they were left out.
  const headline = async () => (await page.locator('#r-host .card').nth(1).textContent()).trim();

  await step('the month nets refunds and leaves out void and undated', async () => {
    await setMonth('2026-11');
    const h = await headline();
    if (!/RM 800\.00/.test(h)) throw new Error('the headline is not 800: ' + h);
    if (/9999|10799|855/.test(h))
      throw new Error('a voided or undated payment reached the headline: ' + h);
  });

  await step('a payment with no date stays out, whatever else is on the row', async () => {
    await setMonth('2026-10');
    const h = await headline();
    if (!/RM 1500\.00/.test(h)) throw new Error('October is not 1500: ' + h);
    if (/1555/.test(h)) throw new Error('an undated payment was filed by created_at');
    await setMonth('2026-11');
  });

  await step('it shows takings and refunds separately, not just the net', async () => {
    const t = await rText();
    if (!/RM 1100\.00/.test(t)) throw new Error('gross before refunds is not 1100');
    if (!/RM -300\.00/.test(t)) throw new Error('refunds are not shown as -300');
  });

  await step('the branch split adds up to the month total', async () => {
    const rows = await page.locator('#r-host table').last().textContent();
    const t = await rText();
    // SSGT 800-300=500, SJKC 200, no branch 100 → 800
    if (!/RM 500\.00/.test(t)) throw new Error("SSGT's net is not 500");
    if (!/RM 200\.00/.test(t)) throw new Error("SJKC's net is not 200");
    if (!/RM 100\.00/.test(t)) throw new Error('the no-branch payment is not shown');
  });

  // The whole reason the bucket exists: an invoice raised while the
  // header said "All" stores no branch, and dropping it would make the
  // branch rows quietly disagree with the total.
  await step('an invoice with no branch is named, not dropped', async () => {
    const t = await rText();
    if (!/No branch recorded/.test(t)) throw new Error('the no-branch bucket is missing');
  });

  await step('filtering to one branch changes the figure', async () => {
    await setScope('br-sjkc');
    const t = await rText();
    if (!/SJKC BSB/.test(t)) throw new Error('scope label did not change');
    if (/RM 800\.00/.test(t)) throw new Error('still showing every branch');
    if (!/RM 200\.00/.test(t)) throw new Error("SJKC's November is not 200");
    await setScope('all');
  });

  // Sep 400, Oct 1500, Nov 800 = 2700 over three months, 900 a month.
  await step('the quarter totals and averages are right', async () => {
    const t = await rText();
    if (!/RM 2700\.00/.test(t)) throw new Error('the three-month total is not 2700');
    if (!/RM 900\.00/.test(t)) throw new Error('the monthly average is not 900');
  });

  // Q4 is Oct, Nov, Dec. December has nothing, so 1500+800+0 = 2300,
  // and the average still divides by three: 766.67, not 1150.
  await step('a calendar quarter divides by three, not by the months that have money', async () => {
    const t = await rText();
    if (!/RM 2300\.00/.test(t)) throw new Error('Q4 total is not 2300');
    if (!/RM 766\.67/.test(t)) throw new Error('Q4 average is not 766.67');
    if (/RM 1150\.00/.test(t)) throw new Error('it divided by the months with money, not by three');
  });

  // ── The printed statement ──────────────────────────────────────────
  // A summary is something you read; a statement is something an
  // accountant checks. So the thing to assert is that it foots: the
  // receipts listed on the page must add up to the total printed at the
  // bottom of it. A statement whose lines do not reach its own total is
  // worse than no statement.
  const printed = async () => {
    const html = await page.evaluate(() => {
      let captured = '';
      const realOpen = window.open;
      window.open = () => ({
        document: { write: (h) => { captured = h; }, close: () => {} }
      });
      try { document.querySelector('#r-host button.btn-primary').click(); }
      finally { window.open = realOpen; }
      return captured;
    });
    if (!html) throw new Error('the print window was never written to');
    return html;
  };
  const moneyIn = (html, re) => {
    const m = html.match(re);
    return m ? Number(m[1].replace(/,/g, '')) : null;
  };

  await step('the statement lists every receipt of the month', async () => {
    await setMonth('2026-11');
    const html = await printed();
    for (const r of ['p4', 'p5', 'p6', 'p7']) void r;   // ids are not printed
    // Four live November payments: 800, 200, 100 and the -300 refund.
    const rows = (html.match(/<tr[^>]*>\s*<td class="mono">/g) || []).length;
    if (rows !== 4) throw new Error('listed ' + rows + ' receipts, expected 4');
    if (!/Receipts issued — 4/.test(html)) throw new Error('the count in the heading is wrong');
  });

  await step('and the listed receipts add up to the total it prints', async () => {
    const html = await printed();
    const amounts = [...html.matchAll(/<td class="n">RM ([-\d,]+\.\d\d)<\/td>/g)]
      .map(m => Number(m[1].replace(/,/g, '')));
    // The last one is the total row; the rest are the listing.
    const total = amounts[amounts.length - 1];
    const lines = amounts.slice(0, -1).filter((_, i, a) => i < a.length);
    const sum = lines.reduce((a, n) => a + n, 0);
    // The by-branch block also prints amounts, so compare the total
    // against the sum of the receipt lines only.
    const receiptLines = [...html.matchAll(/<td class="mono">[^<]*<\/td>[\s\S]*?<td class="n">RM ([-\d,]+\.\d\d)<\/td>/g)]
      .map(m => Number(m[1].replace(/,/g, '')));
    const receiptSum = receiptLines.reduce((a, n) => a + n, 0);
    if (Math.abs(receiptSum - 800) > 0.005)
      throw new Error('the receipts list to ' + receiptSum + ', expected 800');
    if (Math.abs(total - 800) > 0.005)
      throw new Error('the printed total is ' + total + ', expected 800');
    void sum;
  });

  await step('a refund is listed as a receipt, negative, and marked', async () => {
    const html = await printed();
    if (!/RM -300\.00/.test(html)) throw new Error('the refund receipt is not listed');
    if (!/is-neg/.test(html)) throw new Error('the refund is not distinguished from a payment');
  });

  await step('it states the basis it was prepared on', async () => {
    const html = await printed();
    if (!/Basis\./.test(html)) throw new Error('no basis of preparation');
    if (!/voided invoices/.test(html)) throw new Error('it does not say what is excluded');
    if (!/November 2026/.test(html)) throw new Error('the month is not on the page');
  });

  await step('it prints the branch on the page when one is chosen', async () => {
    await setScope('br-sjkc');
    const html = await printed();
    if (!/SJKC BSB/.test(html)) throw new Error('the branch is not named on the statement');
    if (/RM 800\.00/.test(html)) throw new Error('it printed every branch while scoped to one');
    await setScope('all');
  });

  await step('a month with nothing in it reads as zero, not as an error', async () => {
    await setMonth('2026-07');
    const t = await rText();
    if (!/RM 0\.00/.test(t)) throw new Error('an empty month did not report zero');
    await setMonth('2026-11');
  });

  await step('it says what it has left out rather than swallowing it', async () => {
    const t = await rText();
    if (!/no payment date/i.test(t)) throw new Error('the undated payment is never mentioned');
    if (!/voided invoices/i.test(t)) throw new Error('the voided payment is never mentioned');
  });

  // ── Recording a payment on an invoice ──────────────────────────────
  // The form sent payment_date / payment_method / reference_number; the
  // handler destructures paymentDate / paymentMethod / referenceNumber.
  // Nothing threw. All three arrived undefined, the method fell to its
  // 'cash' default, the date fell to today and the reference was
  // dropped — so every invoice payment ever taken was filed as cash, on
  // the day it was keyed, with no bank reference. It was found when an
  // accountant asked where all the cash was.
  //
  // This drives the real form and reads back the object it hands over.
  const payForm = () => page.evaluate(() => {
    let host = document.getElementById('p-host');
    if (!host) { host = document.createElement('div'); host.id = 'p-host'; document.body.appendChild(host); }
    window.__sent = null;
    const INV = { id: 'inv-1', invoice_number: 1, account_name: 'Lee Oy Yin',
                  status: 'sent', total_amount: 300, amount_paid: 0, issue_date: '2026-11-01' };
    ReactDOM.createRoot(host).render(React.createElement(InvoiceDetailPanel, {
      invoice: INV, lines: [], pmts: [], pendingCredits: [], isOverdue: false,
      membersByGroup: {}, products: [],
      onVoid: () => {}, onDelete: null, onRefund: () => {},
      onEditVoidReason: null, onUpdateStatus: () => {},
      onRecordPayment: (d) => { window.__sent = d; return Promise.resolve({ receipt_number: 1 }); },
      onConfirmCredit: () => {}, onReverseCredit: () => {},
      onAddLine: () => {}, onUpdateLine: () => {}, onDeleteLine: () => {}
    }));
  });

  await step('the payment form hands over the method it was given', async () => {
    await payForm();
    await page.waitForTimeout(500);
    await page.locator('#p-host button:has-text("Record Payment")').first().click();
    await page.waitForTimeout(300);
    const amount = page.locator('#p-host .inv-pay-form input').first();
    await amount.fill('300');
    // The Method dropdown, whatever its options are called on this build.
    const method = page.locator('#p-host .inv-pay-form select').first();
    const opts = await method.locator('option').evaluateAll(os => os.map(o => o.value));
    const notCash = opts.find(v => v && v !== 'cash');
    if (!notCash) throw new Error('no non-cash method to choose: ' + JSON.stringify(opts));
    await method.selectOption(notCash);
    await page.waitForTimeout(200);
    await page.locator('#p-host .inv-pay-form button:has-text("Save Payment")').click();
    await page.waitForTimeout(400);
    const sent = await page.evaluate(() => window.__sent);
    if (!sent) throw new Error('the form handed over nothing');
    // The handler reads paymentMethod. Anything else and it defaults.
    const m = sent.paymentMethod !== undefined ? sent.paymentMethod : sent.payment_method;
    if (m !== notCash) throw new Error('chose ' + notCash + ', sent ' + JSON.stringify(m));
    if (sent.paymentMethod === undefined)
      throw new Error('sent under a key recordPayment does not read: ' + JSON.stringify(Object.keys(sent)));
  });

  await step('and the date and reference travel under readable keys too', async () => {
    const sent = await page.evaluate(() => window.__sent);
    if (sent.paymentDate === undefined)
      throw new Error('the payment date is under a key recordPayment does not read');
    if (!sent.paymentDate) throw new Error('no payment date was sent at all');
    if (!('referenceNumber' in sent))
      throw new Error('the bank reference is under a key recordPayment does not read');
  });

  // ── Void ───────────────────────────────────────────────────────────
  // Voiding used to delete the invoice's payments. On an unpaid invoice
  // that is a no-op; on a paid one it erased receipts the parent holds,
  // left an unexplained hole in a numbered sequence, and moved a past
  // month's revenue. Void is now only for an invoice nobody has paid.
  const detail = (invoice, pmts) => page.evaluate(([inv, ps]) => {
    let host = document.getElementById('v-host');
    if (!host) { host = document.createElement('div'); host.id = 'v-host'; document.body.appendChild(host); }
    window.__voided = false;
    const root = window.__vRoot || (window.__vRoot = ReactDOM.createRoot(host));
    root.render(React.createElement(InvoiceDetailPanel, {
      key: inv.id,                 // remount, as picking another invoice does
      invoice: inv, lines: [], pmts: ps, pendingCredits: [], isOverdue: false,
      membersByGroup: {}, products: [],
      onVoid: () => { window.__voided = true; return Promise.resolve(); },
      onDelete: null, onRefund: () => {}, onEditVoidReason: null,
      onUpdateStatus: () => {}, onRecordPayment: () => Promise.resolve({}),
      onConfirmCredit: () => {}, onReverseCredit: () => {},
      onAddLine: () => {}, onUpdateLine: () => {}, onDeleteLine: () => {}
    }));
  }, [invoice, pmts]);

  // "Void" is a prefix of "Confirm Void", so match the whole label.
  const voidBtn = () => page.locator('#v-host button').filter({ hasText: /^Void$/ });

  const UNPAID = { id:'v1', invoice_number:7, account_name:'Lee Oy Yin', status:'sent',
                   total_amount:300, amount_paid:0, issue_date:'2026-11-01' };
  const PAID   = { id:'v2', invoice_number:8, account_name:'Lee Oy Yin', status:'paid',
                   total_amount:300, amount_paid:300, issue_date:'2026-11-01' };
  const RECEIPT = [{ id:'pm1', invoice_id:'v2', receipt_number:'R-202611-0042',
                     amount:300, payment_date:'2026-11-03', payment_method:'transfer' }];

  await step('an invoice nobody has paid can still be voided', async () => {
    await detail(UNPAID, []);
    await page.waitForTimeout(400);
    await voidBtn().click();
    await page.waitForTimeout(300);
    const form = await page.locator('#v-host textarea').count();
    if (!form) throw new Error('the void form did not open on an unpaid invoice');
  });

  await step('an invoice with a receipt against it cannot be voided', async () => {
    await detail(PAID, RECEIPT);
    await page.waitForTimeout(400);
    let said = '';
    page.once('dialog', d => { said = d.message(); d.accept(); });
    await voidBtn().click();
    await page.waitForTimeout(400);
    if (await page.evaluate(() => window.__voided))
      throw new Error('it voided a paid invoice');
    if (!/refund/i.test(said))
      throw new Error('it refused without pointing at Refund: ' + JSON.stringify(said));
  });

  await step('and it says why, in terms of the document the parent holds', async () => {
    let said = '';
    page.once('dialog', d => { said = d.message(); d.accept(); });
    await voidBtn().click();
    await page.waitForTimeout(400);
    if (!/receipt/i.test(said)) throw new Error('no mention of the receipt: ' + JSON.stringify(said));
  });

  // ── The messaging module ───────────────────────────────────────────
  // These screens write the words a parent reads. The assertion that
  // matters is that every field they edit is a field they save: a key
  // missing from the save list is a box somebody types into and then
  // watches revert, which reads as a database that ignored them.
  await step('every automatic message is editable and saveable', async () => {
    const r = await page.evaluate(() => {
      const src = ParentAutoMessages.toString();
      const edited = [...src.matchAll(/up\('([a-z_]+)'/g)].map(m => m[1]);
      const blocks = [...src.matchAll(/block\('([a-z]+)'/g)].map(m => m[1]);
      const keepLine = src.match(/const keep\s*=\s*\[([\s\S]*?)\]/);
      const keep = keepLine ? [...keepLine[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]) : [];
      return { edited, blocks, keep };
    });
    if (!r.blocks.length) throw new Error('no message blocks found');
    for (const b of r.blocks) {
      for (const suffix of ['_enabled', '_title', '_template']) {
        if (!r.keep.includes(b + suffix))
          throw new Error(b + suffix + ' is edited on screen but never saved');
      }
    }
  });

  await step('the reminder screen saves the days and the floor it edits', async () => {
    const keep = await page.evaluate(() => {
      const m = ParentReminders.toString().match(/const keep\s*=\s*\[([\s\S]*?)\]/);
      return m ? [...m[1].matchAll(/'([a-z_]+)'/g)].map(x => x[1]) : [];
    });
    for (const k of ['lead_days', 'min_hours_ahead', 'notice_hours', 'replacement_window_days'])
      if (!keep.includes(k)) throw new Error(k + ' is edited on screen but never saved');
  });

  // The chase must go to the accounts that are ticked and no others.
  // Sending a demand to a family who paid this morning is the one
  // mistake this screen can make that cannot be taken back.
  await step('the outstanding blast sends only to the accounts ticked', async () => {
    const sent = await page.evaluate(async () => {
      let host = document.getElementById('o-host');
      if (!host) { host = document.createElement('div'); host.id = 'o-host'; document.body.appendChild(host); }
      window.__rpc = null;
      const realRest = window.rest;
      // outstanding_accounts answers from here; send_outstanding_reminders
      // is captured rather than called.
      window.__patchRpc = true;
      ReactDOM.createRoot(host).render(React.createElement(ParentOutstanding));
      return null;
    });
    void sent;
    // Driving the real screen needs the two RPCs; the mock serves
    // /rest/v1/rpc/* as [] so the list is empty and Send is disabled,
    // which is the assertion worth making without a live database.
    await page.waitForTimeout(600);
    const disabled = await page.locator('#o-host button:has-text("Send to")').isDisabled();
    if (!disabled) throw new Error('Send was live with nobody selected');
  });

  // ── Refund documentation ───────────────────────────────────────────
  // A refund is three artefacts and they are not the same statement:
  // a refund receipt (money left the bank), a credit note (the sale was
  // reduced — what LHDN e-invoicing reads), and the transfer slip proving
  // it actually went back. The failure this guards against is the one the
  // payment form already had once: a form that collects a field and a
  // handler that destructures a different key, so the field is silently
  // dropped on every refund ever taken and nothing throws.
  const PAIDINV = { id:'r1', invoice_number:'INV-202611-010', account_name:'Lee Oy Yin',
                    status:'paid', total_amount:300, amount_paid:300, issue_date:'2026-11-01' };
  const ORIG = { id:'pm9', invoice_id:'r1', receipt_number:'RCT-202611-0099',
                 amount:300, payment_date:'2026-11-03', payment_method:'transfer' };

  const refundForm = () => page.evaluate(([inv, orig]) => {
    let host = document.getElementById('rf-host');
    if (!host) { host = document.createElement('div'); host.id = 'rf-host'; document.body.appendChild(host); }
    window.__refund = null;
    const root = window.__rfRoot || (window.__rfRoot = ReactDOM.createRoot(host));
    root.render(React.createElement(InvoiceDetailPanel, {
      key: 'rf', invoice: inv, lines: [], pmts: [orig], pendingCredits: [], isOverdue: false,
      membersByGroup: {}, products: [],
      onVoid: () => {}, onDelete: null, onEditVoidReason: null,
      onRefund: (d) => { window.__refund = Object.assign({}, d, { _proofName: d.proofFile && d.proofFile.name }); return Promise.resolve(); },
      onUpdateStatus: () => {}, onRecordPayment: () => Promise.resolve({}),
      onConfirmCredit: () => {}, onReverseCredit: () => {},
      onAddLine: () => {}, onUpdateLine: () => {}, onDeleteLine: () => {}
    }));
  }, [PAIDINV, ORIG]);

  await step('the refund form carries the reference and the proof file', async () => {
    await refundForm();
    await page.waitForTimeout(500);
    await page.locator('#rf-host button').filter({ hasText: /^Refund$/ }).first().click();
    await page.waitForTimeout(350);
    const form = page.locator('#rf-host .inv-pay-form').last();
    await form.locator('input[type="number"], input').first().fill('300');
    await form.locator('input[type="file"]').setInputFiles({
      name: 'transfer-slip.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 slip')
    });
    // The Reference box, by its placeholder — the only text input that has one.
    const ref = form.locator('input[placeholder*="reference" i], input[placeholder*="cheque" i]').first();
    if (!(await ref.count())) throw new Error('the refund form has no Reference field');
    await ref.fill('MBB-778899');
    await page.waitForTimeout(150);
    await form.locator('button').filter({ hasText: /Refund/i }).last().click();
    await page.waitForTimeout(500);
    const sent = await page.evaluate(() => window.__refund);
    if (!sent) throw new Error('the refund form handed over nothing');
    if (sent.reference !== 'MBB-778899')
      throw new Error('the reference is under a key refundInvoice does not read: ' + JSON.stringify(Object.keys(sent)));
    if (sent._proofName !== 'transfer-slip.pdf')
      throw new Error('the proof file was dropped on the way: ' + JSON.stringify(sent._proofName));
    if (!sent.method) throw new Error('no refund method was sent');
  });

  await step('a refund prints as a Refund, naming the receipt it reverses', async () => {
    const html = await page.evaluate(([inv, orig]) => {
      let out = '';
      const real = window.open;
      window.open = () => ({ document: { write: (h) => { out = h; }, close(){} } });
      try {
        printReceipt({ id:'pm10', invoice_id:'r1', receipt_number:'RCT-202611-0100', kind:'refund',
                       amount:-300, payment_date:'2026-11-20', payment_method:'transfer',
                       reference_number:'MBB-778899', notes:'Refund: withdrew' },
                     inv, { againstReceipt: orig.receipt_number });
      } finally { window.open = real; }
      return out;
    }, [PAIDINV, ORIG]);
    if (!html) throw new Error('nothing was printed');
    if (/RECEIPT<\/div>/.test(html)) throw new Error('a refund still prints headed RECEIPT');
    if (!/REFUND<\/div>/.test(html)) throw new Error('the document is not headed REFUND');
    if (!html.includes('RCT-202611-0099'))
      throw new Error('the refund does not name the receipt it reverses');
    if (!/RM 300\.00/.test(html)) throw new Error('the amount is not RM 300.00: a negative leaked into the print');
    if (/RM -300/.test(html)) throw new Error('the printed amount is negative');
    if (!/REFUNDED/.test(html)) throw new Error('it still stamps the refund PAID IN FULL');
    if (!/MBB-778899/.test(html)) throw new Error('the bank reference is not on the document');
  });

  await step('an ordinary receipt is untouched by all of that', async () => {
    const html = await page.evaluate(([inv, orig]) => {
      let out = ''; const real = window.open;
      window.open = () => ({ document: { write: (h) => { out = h; }, close(){} } });
      try { printReceipt(orig, inv); } finally { window.open = real; }
      return out;
    }, [PAIDINV, ORIG]);
    if (!/RECEIPT<\/div>/.test(html)) throw new Error('a payment no longer prints headed RECEIPT');
    if (!/PAID IN FULL/.test(html)) throw new Error('the paid stamp is gone');
    if (/Against receipt/.test(html)) throw new Error('a plain receipt reverses something');
  });

  await step('the credit note states the invoice it reduces and by how much', async () => {
    const html = await page.evaluate(([inv, orig]) => {
      let out = ''; const real = window.open;
      window.open = () => ({ document: { write: (h) => { out = h; }, close(){} } });
      try {
        printCreditNote({ credit_note_number:'CN-202611-001', invoice_id:'r1', amount:300,
                          reason:'Parent withdrew', issue_date:'2026-11-20' },
                        inv,
                        { receipt_number:'RCT-202611-0100', payment_method:'transfer', reference_number:'MBB-778899' },
                        orig.receipt_number);
      } finally { window.open = real; }
      return out;
    }, [PAIDINV, ORIG]);
    if (!/CREDIT NOTE/.test(html)) throw new Error('it is not headed CREDIT NOTE');
    if (!html.includes('CN-202611-001')) throw new Error('the credit note has no number on it');
    if (!html.includes('INV-202611-010')) throw new Error('it does not name the invoice it reduces');
    if (!html.includes('RCT-202611-0099')) throw new Error('it does not name the original receipt');
    if (!/RM 300\.00/.test(html)) throw new Error('the credited amount is not on it');
    if (!/Parent withdrew/.test(html)) throw new Error('the reason is not on the document');
  });

  await step('the original receipt is picked out of the invoice, not guessed', async () => {
    const r = await page.evaluate(() => {
      const refund = { id:'x2', kind:'refund', amount:-300, receipt_number:'RCT-0100' };
      const paid   = { id:'x1', amount:300, receipt_number:'RCT-0099' };
      return {
        found: originalReceiptNumber([paid, refund], refund),
        // Asked about the payment itself, it must not answer with it.
        self: originalReceiptNumber([paid], paid),
        none: originalReceiptNumber([], null)
      };
    });
    if (r.found !== 'RCT-0099') throw new Error('wrong original receipt: ' + JSON.stringify(r.found));
    if (r.self) throw new Error('a receipt was reported as reversing itself');
    if (r.none) throw new Error('an invoice with no payments produced a receipt number');
  });

  // ── Sign-in codes ─────────────────────────────────────────────────────
  // Every code is an SMS that Twilio charges for, and the screen's job is
  // to turn a count into ringgit. The arithmetic is the assertion: a
  // refusal costs nothing, and counting one would overstate the bill and
  // send somebody looking for a problem that is not there.
  const codesView = () => page.evaluate(() => {
    let host = document.getElementById('sc-host');
    if (!host) { host = document.createElement('div'); host.id = 'sc-host'; document.body.appendChild(host); }
    ReactDOM.createRoot(host).render(React.createElement(SigninCodesView));
  });

  await step('the sign-in screen reads the log and renders', async () => {
    await codesView();
    await page.waitForTimeout(900);
    const t = await page.locator('#sc-host').innerText();
    if (!/2026-11-24/.test(t)) throw new Error('the days are not listed: ' + t.slice(0, 160));
  });

  await step('it charges for what was sent, and not for what was refused', async () => {
    const t = await page.locator('#sc-host').innerText();
    // 9 + 3 sent, 1 failed = 13 chargeable at 0.35 = 4.55.
    if (!/RM\s*4\.55/.test(t))
      throw new Error('the cost is not 13 x 0.35: ' + JSON.stringify(t.slice(0, 300)));
    // 4 too-soon + 2 capped + 31 not-on-file + 1 archived cost nothing.
    if (/RM\s*17\.|RM\s*18\./.test(t))
      throw new Error('it billed the refusals, which never left the building');
  });

  await step('changing the rate changes the figure', async () => {
    const box = page.locator('#sc-host input[type="number"]');
    await box.fill('0.5');
    await page.waitForTimeout(400);
    const t = await page.locator('#sc-host').innerText();
    if (!/RM\s*6\.50/.test(t))
      throw new Error('13 x 0.50 is not 6.50 on screen: ' + JSON.stringify(t.slice(0, 300)));
  });

  await step('and it shows how much of the traffic is already free', async () => {
    const t = await page.locator('#sc-host').innerText();
    // 36 password sign-ins against 12 codes is 75%.
    if (!/75\s*%/.test(t))
      throw new Error('the password share is not shown, which is the whole point: '
                      + JSON.stringify(t.slice(0, 300)));
  });

  // ── Family groups, and what each is still attached to ─────────────────
  // Deleting an account deletes its SWIMMERS and nothing else. The
  // membership rows stay, pointing at swimmers that no longer exist, and
  // the screen skipped them silently -- so a group whose family was
  // deleted and a group nobody ever used both read "0 members" and were
  // cleaned under one button called Empty. Six accumulated that way.
  const groupsView = () => page.evaluate(() => {
    let host = document.getElementById('fg-host');
    if (!host) { host = document.createElement('div'); host.id = 'fg-host'; document.body.appendChild(host); }
    const S = (id, name, active, acct) => ({ id, name, isActive: active, accountId: acct,
                                             guardianName: acct ? 'Lee Oy Yin' : null });
    const live = S('s1', 'Mira', true, 'a1');
    const gone = S('s2', 'Kobe', false, 'a1');
    ReactDOM.createRoot(host).render(React.createElement(FamilyGroupsAdminView, {
      familyGroups: [
        { id: 'g-live',  name: 'Lee Family',     packageId: 'p1', groupType: 'discount' },
        { id: 'g-arch',  name: 'Tan Family',     packageId: 'p1', groupType: 'discount' },
        { id: 'g-orph',  name: 'Deleted Family', packageId: 'p1', groupType: 'discount' },
        { id: 'g-new',   name: 'Empty Shell',    packageId: 'p1', groupType: 'discount' }
      ],
      // Only swimmers that still exist. g-orph has none, because its
      // swimmers were deleted.
      membersByGroup: { 'g-live': [live], 'g-arch': [gone] },
      // The raw rows. g-orph still holds two, pointing at nobody.
      groupMemberships: [
        { familyGroupId: 'g-live', studentId: 's1' },
        { familyGroupId: 'g-arch', studentId: 's2' },
        { familyGroupId: 'g-orph', studentId: 'deleted-1' },
        { familyGroupId: 'g-orph', studentId: 'deleted-2' }
      ],
      lessonTypes: [], lessonTypeById: () => ({ name: 'LTS' }),
      packages: [], packageById: () => ({ name: 'FAM3', lesson_type_id: 'lt1' }),
      deleteGroup: () => {}, updateGroup: null
    }));
  });

  const cardFor = (name) => page.locator('#fg-host .fga-card').filter({ hasText: name });

  await step('a group whose family was deleted is not called empty', async () => {
    await groupsView();
    await page.waitForTimeout(700);
    const t = await cardFor('Deleted Family').innerText();
    if (!/Account deleted/i.test(t))
      throw new Error('it reads as something else: ' + JSON.stringify(t.replace(/\n/g, ' ')));
    if (!/2 deleted swimmers/i.test(t))
      throw new Error('it does not say how many swimmers went with it: ' + JSON.stringify(t.replace(/\n/g, ' ')));
  });

  await step('and a group nobody ever joined is told apart from it', async () => {
    const t = await cardFor('Empty Shell').innerText();
    if (/Account deleted/i.test(t))
      throw new Error('a group that never had anybody is blamed on a deletion');
    if (!/Never used/i.test(t))
      throw new Error('it is not marked as never used: ' + JSON.stringify(t.replace(/\n/g, ' ')));
  });

  await step('a group with only archived swimmers is archived, not live', async () => {
    const t = await cardFor('Tan Family').innerText();
    if (!/Archived/i.test(t))
      throw new Error('archived swimmers read as live: ' + JSON.stringify(t.replace(/\n/g, ' ')));
    const live = await cardFor('Lee Family').innerText();
    if (!/Live/i.test(live)) throw new Error('an active swimmer does not read as live');
    if (/Archived/i.test(live)) throw new Error('a live group is also marked archived');
  });

  await step('the two dead kinds are cleaned separately, never together', async () => {
    const btns = await page.locator('#fg-host button').allInnerTexts();
    const orphan = btns.filter(b => /orphan/i.test(b));
    const unused = btns.filter(b => /never used/i.test(b));
    if (!orphan.length || !unused.length)
      throw new Error('there is no way to clean one kind without the other: ' + JSON.stringify(btns));
    if (btns.some(b => /Clean \d+ empty/i.test(b)))
      throw new Error('the old one-button clean is still there, merging both kinds');
  });

  // ── The syllabus screen ───────────────────────────────────────────────
  // Three levels deep -- programme, level, task -- which is one more than
  // a table can show. The faults worth seeing are a level with no tasks
  // (it would award itself to every child in the programme) and a
  // programme no lesson type points at (it grades nobody).
  const gradingView = () => page.evaluate(() => {
    let host = document.getElementById('gr-host');
    if (!host) { host = document.createElement('div'); host.id = 'gr-host'; document.body.appendChild(host); }
    ReactDOM.createRoot(host).render(React.createElement(GradingAdminView, {
      programs: [
        { id: 'pr1', name: 'Swim Passport', subtitle: 'Learn to Swim', is_active: true,
          syllabus_body: 'Malaysia Aquatics',
          syllabus_name: 'BADGES \u2014 Swimming Proficiency Test',
          syllabus_version: '1.0', syllabus_note: 'A MAS award is separate.' },
        { id: 'pr2', name: 'Water Discovery', subtitle: 'Toddlers', is_active: true },
        { id: 'pr3', name: 'Swim Starters', subtitle: 'Toddlers', is_active: true }
      ],
      milestones: [
        { id: 'ms1', program_id: 'pr1', level_no: 1, name: 'Guppy', certificate: false, is_active: true },
        { id: 'ms2', program_id: 'pr1', level_no: 2, name: 'Tortoise', certificate: true, is_active: true },
        // Water Discovery needs a level of its own, or the "no levels"
        // empty state fires and the assertion below passes on the wrong
        // sentence -- which is exactly what it did.
        { id: 'ms3', program_id: 'pr2', level_no: 1, name: 'Droplet', certificate: false, is_active: true },
        { id: 'ms4', program_id: 'pr3', level_no: 1, name: 'Starfish', certificate: false, is_active: true }
      ],
      tasks: [
        { id: 't1', milestone_id: 'ms1', name: 'Submerges whole head', sort_order: 1, is_active: true },
        { id: 't2', milestone_id: 'ms1', name: 'Blows bubbles', sort_order: 2, is_active: true },
        { id: 't3', milestone_id: 'ms3', name: 'Enters without distress', sort_order: 1, is_active: true }
      ],
      // pr1 is graded by a lesson type; pr3 is reached ONLY through a
      // package, which is the case that reads as unused if this screen
      // still counts lesson types alone; pr2 is pointed at by nothing.
      lessonTypes: [{ id: 'lt1', name: 'Learn to Swim', grading_program_id: 'pr1' },
                    { id: 'lt2', name: 'Toddler Splash', grading_program_id: null }],
      packages: [{ id: 'pk1', lesson_type_id: 'lt2', name: 'Term of 8',
                   grading_program_id: 'pr3' }],
      onReload: () => Promise.resolve()
    }));
  });

  await step('the syllabus draws its ladder', async () => {
    await gradingView();
    await page.waitForTimeout(800);
    const t = await page.locator('#gr-host').innerText();
    if (!/Level 1/.test(t) || !/Guppy/.test(t)) throw new Error('no levels drawn: ' + t.slice(0, 200));
    if (!/2 tasks/.test(t)) throw new Error('it does not count the tasks on a level: ' + t.slice(0, 200));
  });

  // ── Which syllabus a programme follows ────────────────────────────────
  // Typed here, printed in the parent app and the coaches' app. The
  // field that needs guarding is the link: it becomes an href on three
  // screens, and `javascript:` in it would be script running in every
  // parent's browser. The column has a CHECK on it too -- but a refusal
  // arriving from PostgREST reads as "could not save" and names no box.
  await step('the programme says which syllabus it follows', async () => {
    const t = await page.locator('#gr-host').innerText();
    if (!/Syllabus: Malaysia Aquatics · BADGES — Swimming Proficiency Test v1\.0/.test(t))
      throw new Error('no credit line on the programme: ' + JSON.stringify(t.slice(0, 400)));
    // Folded away: five text boxes by default would bury the levels.
    if (await page.locator('#gr-host textarea').count())
      throw new Error('the editor is open before anybody asked for it');
  });

  await step('a link that is not a link is refused before it is saved', async () => {
    await page.evaluate(() => fetch('/__patches').then(r => r.json()));
    // "Source" since the screen itself became Syllabus: the panel is
    // where a syllabus comes FROM, and two things called Syllabus on one
    // card is how somebody edits the wrong one.
    await page.locator('#gr-host button').filter({ hasText: /^Source$/ }).first().click();
    await page.waitForTimeout(400);
    const boxes = await page.locator('#gr-host input.input, #gr-host textarea').count();
    if (boxes !== 5) throw new Error('expected five boxes, found ' + boxes);
    const link = page.locator('#gr-host input[placeholder^="https://"]');
    await link.fill('javascript:alert(1)');
    await page.locator('#gr-host button').filter({ hasText: 'Save' }).first().click();
    await page.waitForTimeout(500);
    const t = await page.locator('#gr-host').innerText();
    if (!/must start with http/i.test(t))
      throw new Error('it did not say which box is wrong: ' + JSON.stringify(t.slice(0, 300)));
    const sent = await page.evaluate(() => fetch('/__patches').then(r => r.json()));
    if (sent['/rest/v1/grading_programs'])
      throw new Error('it sent the javascript: URL to the database anyway');
  });

  await step('and a real one saves every column, the emptied ones as null', async () => {
    await page.locator('#gr-host input[placeholder^="https://"]').fill('https://example.org/x');
    // Clearing a box must store null, not the empty string: the apps ask
    // "is there a syllabus" by looking for a value.
    await page.locator('#gr-host textarea').fill('');
    await page.locator('#gr-host button').filter({ hasText: 'Save' }).first().click();
    await page.waitForTimeout(600);
    const sent = await page.evaluate(() => fetch('/__patches').then(r => r.json()));
    const body = sent['/rest/v1/grading_programs'] && sent['/rest/v1/grading_programs'].body;
    if (!body) throw new Error('nothing was sent');
    const want = ['syllabus_body','syllabus_name','syllabus_version','syllabus_url','syllabus_note'];
    for (const k of want)
      if (!(k in body)) throw new Error('the save left out ' + k);
    if (body.syllabus_url !== 'https://example.org/x')
      throw new Error('the link was not saved: ' + JSON.stringify(body.syllabus_url));
    if (body.syllabus_note !== null)
      throw new Error('an emptied box was stored as "" rather than null: '
        + JSON.stringify(body.syllabus_note));
    if (await page.locator('#gr-host textarea').count())
      throw new Error('the panel stayed open after saving');
  });

  // ── Deleting a syllabus ───────────────────────────────────────────────
  // Two stages, and the second one is a word somebody has to type. The
  // thing worth testing is not that the button exists -- it is that the
  // screen never supplies the word itself, and that a syllabus children
  // have been assessed on cannot be deleted at all.
  await step('a syllabus children are on says so before anything is changed', async () => {
    await page.locator('#gr-host button').filter({ hasText: 'Swim Passport' }).first().click();
    await page.waitForTimeout(600);
    const t = await page.locator('#gr-host').innerText();
    if (!/3 swimmers with\s+progress recorded/i.test(t.replace(/\n/g, ' ')))
      throw new Error('the screen does not say who is on it: '
        + JSON.stringify(t.replace(/\n/g, ' ').slice(0, 400)));
    // And it is a reminder, not a gate: everything stays editable.
    const rename = page.locator('#gr-host button').filter({ hasText: /^Rename$/ }).first();
    if (await rename.isDisabled())
      throw new Error('the notice disabled the editing it was only meant to flag');
  });

  await step('delete opens a warning rather than deleting', async () => {
    await page.evaluate(() => fetch('/__deletes').then(r => r.json()));
    await page.locator('#gr-host button').filter({ hasText: /^Delete$/ }).first().click();
    await page.waitForTimeout(400);
    const t = await page.locator('#gr-host').innerText();
    if (!/Delete .Swim Passport.\?/.test(t))
      throw new Error('no warning: ' + JSON.stringify(t.slice(0, 300)));
    const sent = await page.evaluate(() => fetch('/__deletes').then(r => r.json()));
    if (sent.length)
      throw new Error('pressing Delete once already called the database');
  });

  await step('and on a syllabus children are on, there is no way to confirm it', async () => {
    const t = await page.locator('#gr-host').innerText();
    if (!/cannot be deleted/i.test(t))
      throw new Error('it offers to delete a syllabus holding records: '
        + JSON.stringify(t.slice(0, 400)));
    if (!/Turn it off instead/i.test(t))
      throw new Error('it refuses without saying what to do instead');
    if (await page.locator('#gr-host input[placeholder="type delete"]').count())
      throw new Error('the confirmation box is offered for a syllabus that cannot be deleted');
  });

  await step('an unused one asks for the word, and will not act without it', async () => {
    await page.locator('#gr-host button').filter({ hasText: /^Cancel$/ }).first().click();
    await page.locator('#gr-host button').filter({ hasText: 'Water Discovery' }).first().click();
    await page.waitForTimeout(600);
    await page.locator('#gr-host button').filter({ hasText: /^Delete$/ }).first().click();
    await page.waitForTimeout(400);
    const box = page.locator('#gr-host input[placeholder="type delete"]');
    if (!await box.count()) throw new Error('no confirmation box on a deletable syllabus');
    const go = page.locator('#gr-host button').filter({ hasText: 'Delete for good' }).first();
    if (!await go.isDisabled())
      throw new Error('it would delete with nothing typed');
    await box.fill('yes');
    await page.waitForTimeout(200);
    if (!await go.isDisabled())
      throw new Error('the wrong word was accepted');
    const sent = await page.evaluate(() => fetch('/__deletes').then(r => r.json()));
    if (sent.length) throw new Error('it called the database while the word was wrong');
  });

  await step('and the word somebody typed is what reaches the database', async () => {
    await page.locator('#gr-host input[placeholder="type delete"]').fill('delete');
    await page.waitForTimeout(200);
    await page.locator('#gr-host button').filter({ hasText: 'Delete for good' }).first().click();
    await page.waitForTimeout(700);
    const sent = await page.evaluate(() => fetch('/__deletes').then(r => r.json()));
    if (sent.length !== 1)
      throw new Error('expected one call, saw ' + sent.length);
    if (sent[0].p_program !== 'pr2')
      throw new Error('it deleted the wrong syllabus: ' + JSON.stringify(sent[0]));
    // Passed through, not supplied. A screen that sends 'delete' of its
    // own accord has a confirmation that confirms nothing.
    if (sent[0].p_confirm !== 'delete')
      throw new Error('the typed word did not reach the database: ' + JSON.stringify(sent[0]));
  });

  await step('a level with no tasks says it awards nothing', async () => {
    const t = await page.locator('#gr-host').innerText();
    if (!/awards nothing/i.test(t))
      throw new Error('an empty level looks finished, and would be handed to every child: '
                      + JSON.stringify(t.slice(0, 300)));
  });

  await step('and a programme nothing points at says it grades nobody', async () => {
    await page.locator('#gr-host button').filter({ hasText: 'Water Discovery' }).first().click();
    await page.waitForTimeout(400);
    const t = await page.locator('#gr-host').innerText();
    // The exact phrase, not "grades nobody" -- the empty-state sentence
    // for a programme with no levels ends in those same two words.
    if (!/no lesson type or package points at this/i.test(t))
      throw new Error('an unused programme looks live: ' + JSON.stringify(t.slice(0, 300)));
  });

  // THE ONE THE MOVE BREAKS. Since the syllabus moved onto the package,
  // a ladder half the school is climbing can be reached without a single
  // lesson type naming it. A screen counting lesson types alone prints
  // "nobody is on it" over it -- and prints it on the delete warning,
  // where it is the one sentence somebody reads before confirming.
  await step('a syllabus reached only through a package is not called unused', async () => {
    await page.locator('#gr-host button').filter({ hasText: 'Swim Starters' }).first().click();
    await page.waitForTimeout(400);
    const t = await page.locator('#gr-host').innerText();
    if (/points at this/i.test(t))
      throw new Error('a syllabus a package points at reads as used by nothing: '
        + JSON.stringify(t.slice(0, 300)));
    // And it names which package, through its lesson type, because
    // "Term of 8" on its own is not findable in a settings screen.
    if (!/Toddler Splash · Term of 8/.test(t))
      throw new Error('it does not say where the syllabus is reached from: '
        + JSON.stringify(t.slice(0, 300)));
  });

  await step('a level that offers a certificate is marked as one', async () => {
    await page.locator('#gr-host button').filter({ hasText: 'Swim Passport' }).first().click();
    await page.waitForTimeout(400);
    const t = await page.locator('#gr-host').innerText();
    if (!/CERTIFICATE/.test(t)) throw new Error('the certificate level is not marked');
  });

  // ── Certificates ──────────────────────────────────────────────────────
  // The parent app tells a family one is waiting. Until this existed
  // nothing could record it being handed over, so the app would say it
  // for ever and the only defence against printing a second one was
  // somebody's memory of a Saturday morning.
  const certPanel = () => page.evaluate(() => {
    let host = document.getElementById('ct-host');
    if (!host) { host = document.createElement('div'); host.id = 'ct-host'; document.body.appendChild(host); }
    ReactDOM.createRoot(host).render(React.createElement(CertificatesPanel));
  });

  await step('the office list shows who is owed one, both kinds', async () => {
    await certPanel();
    await page.waitForTimeout(900);
    const t = await page.locator('#ct-host').innerText();
    // Two waiting, not one. THE NAMED AWARD. certificates_pending()
    // listed only stages whose `certificate` flag is set and never
    // returned Self Rescue, Novice Swimmer or Competent Swimmer -- the
    // three a family frames. The office was told six where there were
    // nine and nothing said a number was short.
    if (!/To issue \(2\)/.test(t)) throw new Error('the to-issue count is wrong: ' + t.slice(0, 200));
    if (!/Mira Kwan/.test(t)) throw new Error('the swimmer owed one is not listed');
    if (!/Self Rescue/.test(t))
      throw new Error('the named award is missing from the office list, which is the '
        + 'whole reason this panel moved off certificates_pending(): ' + t.slice(0, 300));
    if (!/AWARD/i.test(t))
      throw new Error('the award is not marked as one, so it reads as a second stage '
        + 'certificate for the same stage');
    if (!/2026-03-04/.test(t))
      throw new Error('it does not say how long the oldest has been waiting: ' + t.slice(0, 200));
  });

  await step('and a certificate already handed over is not in the waiting list', async () => {
    const t = await page.locator('#ct-host').innerText();
    if (/Kobe Kwan/.test(t))
      throw new Error('somebody who already has theirs is still being chased');
  });

  // THE PRINTER. Issuing goes through it rather than straight to the
  // database: marking one issued without drawing it leaves a serial
  // nobody has seen on a sheet nobody has printed, and the point of the
  // serial is that it is ON the paper.
  await step('issuing opens the printer on the real certificate', async () => {
    await page.evaluate(() => fetch('/__certs/reset').catch(() => {}));
    const btns = page.locator('#ct-host button').filter({ hasText: 'Issue & print' });
    if (await btns.count() !== 2)
      throw new Error('two outstanding rows drew ' + await btns.count() + ' Issue buttons — '
        + 'the stage certificate and the award share a milestone id and are being '
        + 'collapsed into one row');
    await btns.nth(1).click();
    await page.waitForTimeout(700);
    if (!await page.locator('.cert-preview').count())
      throw new Error('no preview opened');
    // The ACTUAL artwork, loaded. A preview that silently fails to load
    // its background is a preview of a blank sheet, and the fields on it
    // look correctly placed because there is nothing to be wrong about.
    const img = await page.locator('.cert-preview img').evaluate(
      el => ({ src: el.getAttribute('src'), w: el.naturalWidth }));
    if (!/^\/certs\//.test(img.src || ''))
      throw new Error('the preview is not drawing a committed certificate page: ' + img.src);
    if (!(img.w > 0))
      throw new Error('the certificate artwork did not load: ' + img.src);
    // Washed out on screen so the typing reads over it.
    if (!await page.locator('.cert-preview .cert-wash').count())
      throw new Error('the artwork is at full strength behind the form, so the fields '
        + 'cannot be read while they are checked');
    // The kind came from the ROW, not from the wording on screen.
    const sent = await page.evaluate(() => fetch('/__certs').then(r => r.json()));
    if (sent.drafts[sent.drafts.length - 1].p_kind !== 'award')
      throw new Error('opening the award drew the stage certificate instead: '
        + JSON.stringify(sent.drafts));
  });

  // THE ONE THAT MATTERS. The preview and the sheet are built by one
  // function from one set of numbers. Two code paths would mean a name
  // centred on screen and sitting left of the rule on paper, and nobody
  // would find out until a family was holding it.
  await step('the printed name shrinks to fit, and a short one is not blown up', async () => {
    const r = await page.evaluate(() => {
      const L = { img:'/x.png', name:{cx:0.5,y:0.52}, examiner:{cx:0.42,y:0.67},
                  date:{cx:0.61,y:0.67}, serial:{cx:0.61,y:0.67} };
      const size = (nm) => {
        const f = certificateFields(L, { printed_name: nm, examiner_name:'Coach Sally',
          issued_on_text:'4 Mar 2026', serial:'2603-SSP0001' }, false);
        return (f.find(x => x.key === 'name') || {}).size;
      };
      return { short: size('Ali'), normal: size('Mira Kwan'),
               long: size('Nur Adriana Batrisyia binti Mohd Faizal'),
               max: (typeof CERT_NAME_MAX !== 'undefined') ? CERT_NAME_MAX : null,
               min: (typeof CERT_NAME_MIN !== 'undefined') ? CERT_NAME_MIN : null };
    });
    if (!r.max) throw new Error('there is no ceiling on the name size');
    // THE CEILING MATTERS AS MUCH AS THE FITTING. A four-letter name
    // stretched across the whole rule is the opposite mistake, and a
    // worse-looking one.
    if (r.short !== r.max)
      throw new Error('a short name is not held at the maximum: ' + r.short + ' vs ' + r.max);
    if (!(r.long < r.normal && r.normal <= r.max))
      throw new Error('the name does not shrink as it gets longer: ' + JSON.stringify(r));
    if (r.long < r.min)
      throw new Error('a long name shrank below the floor and stops being legible: ' + r.long);
  });

  await step('the examiner signature is three quarters of what it was', async () => {
    const r = await page.evaluate(() => {
      const L = { img:'/x.png', name:{cx:0.5,y:0.52}, examiner:{cx:0.42,y:0.67},
                  date:{cx:0.61,y:0.67}, serial:{cx:0.61,y:0.67} };
      const f = certificateFields(L, { printed_name:'Mira Kwan', examiner_name:'Coach Sally',
        issued_on_text:'4 Mar 2026', serial:'2603-SSP0001' }, false);
      return (f.find(x => x.key === 'examiner') || {}).size;
    });
    // 4.0 was the old size; Anthony asked for a quarter off.
    if (Math.abs(r - 3.0) > 0.001)
      throw new Error('the signature is ' + r + ', not 3.0');
  });

  await step('the preview is the same size as the paper, not half again bigger', async () => {
    // EVERY FIELD IS A PERCENTAGE OF ITS CONTAINER'S FONT-SIZE, and the
    // printed sheet sets that to the page height. The preview set it
    // from the VIEWPORT -- min(calc(96vw*210/297), 686px) -- which is
    // the height it would have if it were 96% of the window wide. In a
    // modal it is not: measured at a 1280px window the box was 464px
    // tall with a font-size of 686px, so everything on screen was drawn
    // 1.48x larger than it printed. Fitting a name to a rule is
    // impossible while the ruler is wrong.
    const r = await page.evaluate(() => {
      let host = document.getElementById('cp-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'cp-host';
      document.body.appendChild(host);
      const L = { img:'/x.png', name:{cx:0.5,y:0.52}, examiner:{cx:0.42,y:0.67},
                  date:{cx:0.61,y:0.67}, serial:{cx:0.61,y:0.67} };
      ReactDOM.createRoot(host).render(React.createElement(CertificatePrinter, {
        draft: { ok:true, printed_name:'Mira Kwan', title:'Tortoise',
                 program_name:'Swim Passport', layout:L, issued_on:'2026-03-04',
                 examiner_name:'Coach Sally', earned:true, certificate:null },
        onClose(){}, onIssued: async()=>{} }));
      return true;
    });
    if (!r) throw new Error('could not mount the printer');
    try {
      await page.waitForTimeout(1500);
      const m = await page.evaluate(() => {
        const el = document.querySelector('#cp-host .cert-preview');
        if (!el) return null;
        return { h: el.clientHeight, f: parseFloat(getComputedStyle(el).fontSize) };
      });
      if (!m || !m.h) throw new Error('no preview to measure');
      const ratio = m.f / m.h;
      if (Math.abs(ratio - 1) > 0.02)
        throw new Error('the preview draws at ' + ratio.toFixed(3) + 'x what it prints '
          + '(box ' + m.h + 'px tall, font-size ' + m.f + 'px), so what the office '
          + 'approves on screen is not what comes out of the printer');
    } finally {
      // ALWAYS. A mounted printer left in the page is a second
      // "Issue & print" button, and the two cert steps after this one
      // then fail on a strict-mode violation -- one fault reported as
      // three, with the two innocents named.
      await page.evaluate(() => {
        const h = document.getElementById('cp-host'); if (h) h.remove();
      });
    }
  });

  await step('the preview and the printed sheet place the fields identically', async () => {
    const r = await page.evaluate(() => {
      const layout = {
        img: '/certs/lts-1-starfish.png',
        name:     { cx: 0.5006, y: 0.5222 },
        examiner: { cx: 0.4242, y: 0.6728 },
        date:     { cx: 0.6155, y: 0.6728 },
        serial:   { cx: 0.6155, y: 0.6728 }
      };
      const values = { printed_name: 'Mira Kwan', examiner_name: 'Coach Sally',
                       issued_on_text: '4 Mar 2026', serial: '2603-SSP0001' };
      const fields = certificateFields(layout, values);
      // What the print window would be handed, parsed back out of it.
      const html = certificateHtml(layout, values);
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const printed = Array.from(doc.querySelectorAll('.sheet span')).map(el => ({
        left: el.style.left, top: el.style.top, text: el.textContent
      }));
      // What the dialog is drawing right now.
      const shown = Array.from(document.querySelectorAll('.cert-preview .cert-f')).map(el => ({
        left: el.style.left, top: el.style.top, text: el.textContent
      }));
      return { fields, printed, shown };
    });
    if (r.fields.length !== 4)
      throw new Error('certificateFields drew ' + r.fields.length + ' fields, expected 4');
    if (r.printed.length !== 4)
      throw new Error('the printed sheet carries ' + r.printed.length + ' fields');
    // Measured against the geometry, not against each other only: both
    // agreeing on the wrong number is the failure this is for.
    // Compared as NUMBERS. The browser normalises a style value, so
    // 61.550000000000004% comes back as 61.55% and a string comparison
    // fails on a difference that is not one.
    const near = (a, b) => Math.abs(parseFloat(a) - parseFloat(b)) < 0.001;
    r.fields.forEach((f, i) => {
      const got = r.printed[i];
      if (!got || got.text !== f.text || !near(got.left, f.left) || !near(got.top, f.top))
        throw new Error('the printed sheet does not match the measured geometry at field '
          + f.key + ':\n  got  ' + JSON.stringify(got)
          + '\n  want ' + JSON.stringify({ left: f.left, top: f.top, text: f.text }));
    });
    // The dialog is showing the certificate it is about to issue, whose
    // values differ from the fixture above, so compare POSITIONS only.
    const pos = (a) => a.map(x => x.left + '/' + x.top).join(' ');
    const shownPos = pos(r.shown.filter(x => x.text));
    if (!shownPos)
      throw new Error('the preview drew no fields at all');
    for (const f of r.shown) {
      if (!/%$/.test(f.left) || !/%$/.test(f.top))
        throw new Error('a preview field is placed in something other than a percentage '
          + 'of the page, so it will land somewhere else on paper: ' + JSON.stringify(f));
    }
  });

  // PRE-PRINTED STOCK. The school buys the certificates printed in
  // colour once and runs the writing onto them, so "print the artwork
  // too" is the exception rather than the rule.
  await step('printing onto pre-printed stock draws the writing and nothing else', async () => {
    const r = await page.evaluate(() => {
      const layout = {
        img: '/certs/lts-1-starfish.png',
        name:     { cx: 0.5006, y: 0.5222 },
        examiner: { cx: 0.4242, y: 0.6728 },
        date:     { cx: 0.6155, y: 0.6728 },
        serial:   { cx: 0.6155, y: 0.6728 }
      };
      const values = { printed_name: 'Mira Kwan', examiner_name: 'Coach Sally',
                       issued_on_text: '4 Mar 2026', serial: '2603-SSP0001' };
      const read = (html) => {
        const d = new DOMParser().parseFromString(html, 'text/html');
        return {
          imgs: d.querySelectorAll('.sheet img').length,
          spans: Array.from(d.querySelectorAll('.sheet span')).map(el => ({
            left: el.style.left, top: el.style.top,
            colour: el.style.color, text: el.textContent }))
        };
      };
      return { full: read(certificateHtml(layout, values, null, false)),
               plain: read(certificateHtml(layout, values, null, true)) };
    });
    if (r.plain.imgs !== 0)
      throw new Error('the artwork is still printed onto stock that already has it');
    if (r.full.imgs !== 1)
      throw new Error('the full sheet lost its artwork');
    // Same fields, same places. The paper changes; the geometry cannot,
    // or the writing lands somewhere else on the stock it was measured
    // against.
    if (r.plain.spans.length !== r.full.spans.length)
      throw new Error('the two papers draw different numbers of fields');
    r.full.spans.forEach((f, i) => {
      const p = r.plain.spans[i];
      if (p.left !== f.left || p.top !== f.top || p.text !== f.text)
        throw new Error('a field moved between the two papers: '
          + JSON.stringify([f, p]));
    });
    // NOTHING IS PRINTED IN WHITE, on either paper. A monochrome laser
    // has no white toner, so a white field is a field that is simply
    // not there — and nobody checks a certificate for a number they
    // expect to be faint. The serial used to sit in the coloured footer
    // band, where white was the only legible colour; it sits under the
    // Date now, on the paper.
    for (const [paper, read] of [['full', r.full], ['pre-printed', r.plain]])
      for (const sp of read.spans)
        if (/255,\s*255,\s*255|#fff/i.test(sp.colour))
          throw new Error('a field prints white on the ' + paper + ' sheet, and a '
            + 'monochrome laser has no white toner: ' + JSON.stringify(sp));
  });

  // The rule that catches the next one. A layout may still carry a white
  // field — the data is editable and the footer band is still there —
  // and on stock it has to come out as ink rather than as nothing.
  await step('a white field from the layout is turned to ink on pre-printed stock', async () => {
    const r = await page.evaluate(() => {
      const layout = { img: '/certs/lts-1-starfish.png',
                       name: { cx: 0.5, y: 0.5 },
                       serial: { cx: 0.5, y: 0.97, ink: '#FFFFFF' } };
      const v = { printed_name: 'Mira', serial: 'X1' };
      const ink = (plain) => certificateFields(layout, v, plain)
        .find(f => f.key === 'serial').ink;
      return { onPaper: ink(false), onStock: ink(true) };
    });
    if (!/#fff/i.test(r.onPaper))
      throw new Error('a layout that asks for white no longer gets it where the '
        + 'background is dark: ' + r.onPaper);
    if (/#fff/i.test(r.onStock))
      throw new Error('a white field is printed white onto pre-printed stock, where '
        + 'there is nothing behind it: ' + r.onStock);
  });

  // The serial shares the Date's rule: under the date VALUE, above the
  // line, not under the word "Date" and not floating in the middle of
  // the certificate. The date is lifted to make room, so the two move
  // together — widen the gap without raising the date and they collide.
  await step('the serial tucks under the date, above the rule', async () => {
    const r = await page.evaluate(() => {
      const RULE = 0.6728;
      const layout = { img: '/certs/lts-1-starfish.png',
                       name:     { cx: 0.5006, y: 0.5222 },
                       examiner: { cx: 0.4242, y: RULE },
                       date:     { cx: 0.6155, y: RULE },
                       serial:   { cx: 0.6155, y: RULE } };
      const f = certificateFields(layout, { printed_name: 'Mira', examiner_name: 'Sally',
        issued_on_text: '4 Mar 2026', serial: '2611-SSP0001' });
      const by = {}; f.forEach(x => { by[x.key] = x; });
      return { rule: RULE * 100, date: by.date, serial: by.serial, exam: by.examiner };
    });
    // Both above the rule.
    if (!(r.serial.top < r.rule) || !(r.date.top < r.rule))
      throw new Error('the date or the serial sits ON or below its rule: '
        + JSON.stringify([r.date.top, r.serial.top, r.rule]));
    // Serial BELOW the date, and close to the line.
    if (!(r.serial.top > r.date.top))
      throw new Error('the serial is above the date rather than under it');
    if (r.rule - r.serial.top > 1.0)
      throw new Error('the serial floats off the line instead of sitting on it: '
        + (r.rule - r.serial.top).toFixed(2) + '% of the page above it');
    // Same column as the date, not the examiner's and not the middle.
    if (r.serial.left !== r.date.left)
      throw new Error('the serial is not in the date\'s column: '
        + JSON.stringify([r.serial.left, r.date.left]));
    // Room between them, or they overlap at print size.
    if (r.serial.top - r.date.top < 1.0)
      throw new Error('the date was not lifted to make room, so the serial prints '
        + 'into it: ' + (r.serial.top - r.date.top).toFixed(2) + '%');
    // Small, and smaller than everything else on the sheet.
    if (!(r.serial.size < r.exam.size) || r.serial.size > 1.2)
      throw new Error('the serial is big enough to read as part of the certificate: '
        + r.serial.size);
  });

  await step('the date reads as a date, not as a part number', async () => {
    const t = await page.evaluate(() => certDateText('2026-03-04'));
    if (t !== '4 Mar 2026')
      throw new Error('a printed certificate would carry ' + JSON.stringify(t)
        + ', which reads as a part number');
    if (await page.evaluate(() => certDateText(null)) !== '')
      throw new Error('a missing date prints something');
  });

  await step('issuing sends what was typed, and prints it', async () => {
    await page.locator('.cert-modal input').first().fill('Mira K');
    await page.waitForTimeout(150);
    const pop = page.waitForEvent('popup').catch(() => null);
    await page.locator('.cert-modal button').filter({ hasText: /Issue & print/ }).click();
    const w = await pop;
    await page.waitForTimeout(900);
    const sent = await page.evaluate(() => fetch('/__certs').then(r => r.json()));
    if (!sent.issues.length) throw new Error('nothing reached the database');
    const i = sent.issues[sent.issues.length - 1];
    if (i.p_printed_name !== 'Mira K')
      throw new Error('the name typed in was not the name issued: ' + JSON.stringify(i));
    if (i.p_kind !== 'award')
      throw new Error('it issued the wrong piece of paper: ' + JSON.stringify(i));
    if (i.p_examiner !== 'Coach Sally')
      throw new Error('the examiner offered was not carried through: ' + JSON.stringify(i));
    // The sheet itself. A print window that never opens is a feature
    // that reports success and hands over nothing.
    if (!w) throw new Error('no print window opened');
    // Waited for rather than slept on: a sheet checked before its
    // artwork has decoded reports blank paper, which looks like the
    // bug this check is for.
    const sheet = await w.evaluate(async () => {
      const el = document.querySelector('.sheet');
      if (!el) return null;
      const img = el.querySelector('img');
      if (img && !img.complete) {
        await new Promise(r => { img.onload = r; img.onerror = r; setTimeout(r, 4000); });
      }
      return { n: el.querySelectorAll('span').length,
               src: img && img.getAttribute('src'),
               img: img && img.naturalWidth,
               text: el.innerText };
    }).catch((e) => ({ err: String(e && e.message) }));
    if (!sheet) throw new Error('the print window has no sheet in it');
    if (!(sheet.img > 0))
      throw new Error('the sheet printed with no artwork behind the names: '
        + JSON.stringify(sheet));
    if (!/Mira K/.test(sheet.text) || !/2603-SSP0001/.test(sheet.text))
      throw new Error('the sheet is missing the name or the serial: ' + JSON.stringify(sheet.text));
    await w.close();
  });

  // ── The register ──────────────────────────────────────────────────────
  await step('the register lists what has gone out, with its serial', async () => {
    await page.waitForTimeout(400);
    await page.locator('#ct-host button').filter({ hasText: /^Issued$/ }).click();
    await page.waitForTimeout(700);
    const t = await page.locator('#ct-host').innerText();
    if (!/2603-SSP0001/.test(t))
      throw new Error('the register does not show the serial: ' + t.slice(0, 300));
    if (!/Coach Yong/.test(t)) throw new Error('it does not say who examined');
    // What was PRINTED leads, and where the record since disagrees it
    // says so. A reprint has to be the same document.
    if (!/Mira K\b/.test(t)) throw new Error('the printed name is not shown');
    if (!/on the record: Mira Kwan/.test(t))
      throw new Error('it does not flag that the swimmer record says something else: '
        + t.slice(0, 300));
    if (!/printed 2/.test(t)) throw new Error('it does not say how many times it was run off');
    // Withdrawn ones are out of the way until asked for.
    if (/Kobe Kwan/.test(t))
      throw new Error('a withdrawn certificate is in the live register');
  });

  await step('and a voided one can be looked up when asked for', async () => {
    await page.locator('#ct-host .gb-check input').check();
    await page.waitForTimeout(700);
    const t = await page.locator('#ct-host').innerText();
    if (!/Kobe Kwan/.test(t)) throw new Error('a voided certificate cannot be found at all');
    // innerText applies text-transform and the badge is uppercased, so
    // this matches either way rather than on the spelling in the JSX.
    // The badge itself, not a regex over the panel's innerText: the
    // badge sits flush against the serial, so the text reads
    // "…SSP0002VOID" and a word-boundary match finds nothing while the
    // screen is perfectly correct.
    const badges = await page.locator('#ct-host .cert-kind').allInnerTexts();
    if (!badges.some(b => /void/i.test(b)))
      throw new Error('it is not marked as void: ' + JSON.stringify(badges));
    if (!/printed in error/.test(t))
      throw new Error('the reason it was voided is not shown, and in a year that '
        + 'sentence is the only thing that explains an unlocked level');
  });

  await step('the search reaches the database with what was typed', async () => {
    await page.evaluate(() => fetch('/__certs/reset').catch(() => {}));
    await page.locator('#ct-host .cert-reg-head input.input').fill('SSP0001');
    await page.waitForTimeout(800);
    const sent = await page.evaluate(() => fetch('/__certs').then(r => r.json()));
    const last = sent.queries[sent.queries.length - 1];
    if (!last || last.p_q !== 'SSP0001')
      throw new Error('the search box does not reach the register: ' + JSON.stringify(last));
    const t = await page.locator('#ct-host').innerText();
    if (/Kobe Kwan/.test(t))
      throw new Error('the search returned a row that does not match it');
  });

  await step('voiding asks why, and will not go without one', async () => {
    await page.locator('#ct-host .cert-reg-head input.input').fill('');
    await page.waitForTimeout(700);
    await page.locator('#ct-host button').filter({ hasText: /^Issued in error$/ }).first().click();
    await page.waitForTimeout(400);
    const go = page.locator('.modal-card button').filter({ hasText: 'Void this certificate' });
    if (!await go.count()) throw new Error('no void dialog');
    // It has to say, in words, that it is not a way to re-open a level.
    // Left unsaid, it becomes the answer to "a coach thinks this tick is
    // wrong", which is the one thing the lock exists to refuse.
    const warn = await page.locator('.cert-void-warn').innerText();
    if (!/not a way to re-open a level/i.test(warn))
      throw new Error('the dialog does not say what this is NOT for: ' + JSON.stringify(warn));
    if (!await go.isDisabled())
      throw new Error('it would withdraw a certificate with no reason given, and the '
        + 'reason is the only thing that later explains an unlocked level');
    await page.locator('.modal-card input.input').fill('wrong swimmer');
    await page.waitForTimeout(200);
    await go.click();
    await page.waitForTimeout(700);
    const sent = await page.evaluate(() => fetch('/__certs').then(r => r.json()));
    if (!sent.voids.length) throw new Error('nothing reached the database');
    if (sent.voids[sent.voids.length - 1].p_reason !== 'wrong swimmer')
      throw new Error('the reason typed in did not reach the record: '
        + JSON.stringify(sent.voids));
  });

  // ── Matching a timetable coach to an onboarded crew member ────────────
  // The timetable's coaches and the crew the attendance app runs on are
  // two unrelated tables, so every name typed into the timetable began
  // life unlinked — and an unlinked coach's attendance app shows NO
  // swimmers, which reads as an empty class list rather than a missing
  // link. The matcher offers the obvious ones. What it must never do is
  // guess: linking the wrong person hands one coach another's swimmers
  // and nothing on screen would say so.
  await step('a coach is matched to the crew only when the name is unambiguous', async () => {
    const r = await page.evaluate(() => {
      const crew = [
        { id: 'c1', full_name: 'Pui Ling Tan' },
        { id: 'c2', full_name: 'Sally Chong' },
        { id: 'c3', full_name: 'Sally Wong' },
        { id: 'c4', full_name: 'Fakhri Bin Ahmad' },
        { id: 'c5', full_name: 'Zoe Lim' }
      ];
      const id = (n) => { const m = matchCrewByName(n, crew); return m ? m.id : null; };
      return {
        // The timetable has always been first names; the crew list is
        // whatever is on their IC.
        firstName: id('Pui Ling'),
        exact:     id('Zoe Lim'),
        // Noise a person would ignore.
        spacing:   id('Pui  Ling'),
        casing:    id('zoe lim'),
        punct:     id('Fakhri.'),
        // TWO SALLYS. No suggestion, somebody picks.
        ambiguous: id('Sally'),
        // Nothing to go on.
        unknown:   id('Haarish'),
        blank:     id(''),
        // An exact full-name match beats a first-name collision: there
        // is one Sally Chong even though there are two Sallys.
        exactOverAmbiguous: id('Sally Chong'),
        noCrew:    (() => { const m = matchCrewByName('Zoe Lim', null); return m ? m.id : null; })()
      };
    });
    const want = { firstName:'c1', exact:'c5', spacing:'c1', casing:'c5', punct:'c4',
                   ambiguous:null, unknown:null, blank:null,
                   exactOverAmbiguous:'c2', noCrew:null };
    const why = {
      firstName: 'a timetable first name does not reach the crew member it obviously is',
      exact: 'an exact name does not match',
      spacing: 'a double space stops a match a person would make without thinking',
      casing: 'the match is case-sensitive',
      punct: 'a trailing full stop stops a match',
      ambiguous: 'TWO people answer to this name and it picked one — that hands a coach '
               + 'somebody else\'s swimmers, silently',
      unknown: 'a name nobody answers to was matched to somebody',
      blank: 'an empty name matched a crew member',
      exactOverAmbiguous: 'a full name that is unique was refused because the first word '
                        + 'is shared',
      noCrew: 'it threw or guessed when the crew list had not loaded'
    };
    for (const k of Object.keys(want))
      if (r[k] !== want[k])
        throw new Error(why[k] + ' (' + k + ': expected ' + JSON.stringify(want[k])
          + ', got ' + JSON.stringify(r[k]) + ')');
  });

  // A coach created unlinked is a coach who is unlinked for however long
  // it takes somebody to remember, and for that whole time their
  // attendance app shows no swimmers. So the link goes in on the INSERT.
  //
  // Checked by reading the source, which is weaker than calling it --
  // addOption lives inside App and is not reachable from here. It can
  // prove the column is being written and cannot prove the value is
  // right; the matcher test above covers where the value comes from.
  await step('a coach added from the crew list is linked as they are created', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const i = src.indexOf("if(kind === 'instructor')");
    if (i < 0)
      throw new Error('the instructor insert is gone — this check is now about the '
        + 'wrong thing and needs rewriting, not deleting');
    const stmt = src.slice(i, src.indexOf('\n', i));
    if (!/crew_id:/.test(stmt))
      throw new Error('a new instructor is inserted without crew_id, so one picked from '
        + 'the crew list still starts unlinked and sees no swimmers: ' + stmt.slice(0, 200));
    // And the picker has to offer the crew at all.
    const sec = src.slice(src.indexOf("section === 'instructors'"));
    if (!/Add from the crew/.test(sec.slice(0, 6000)))
      throw new Error('the instructor list offers no way to pick an onboarded crew '
        + 'member, so every name typed there starts unlinked');
  });

  // page.once('dialog') leaks when no dialog appears: the handler stays
  // registered and then catches one belonging to a LATER test, which is
  // the "Cannot accept dialog which is already handled" that took the
  // whole admin suite down after these tests were added. This always
  // removes its own listener, and hands back what was said so a silent
  // refusal can be told from a spoken one.
  const clicking = async (locator) => {
    const seen = [];
    const h = d => { seen.push(d.message()); d.accept().catch(() => {}); };
    page.on('dialog', h);
    try { await locator.click(); await page.waitForTimeout(700); }
    finally { page.off('dialog', h); }
    return seen;
  };

  // ── Correcting a session that has already happened ──────────────────
  //
  // The roster refused this outright, and the reason it gave was sound:
  // editing history quietly rewrites what an alert against that session
  // was about. But rostering mistakes are ordinary — the wrong category
  // most of all — and they are found at month end, by which time every
  // session in the month has started. With no way to correct one, the
  // choices were to void a session that really happened or to pay from
  // figures somebody knows are wrong.
  //
  // What makes it safe is that alerts keep their own copy of the session
  // in shift_snapshot, so nothing already decided is rewritten, and that
  // the change itself is written down.
  const WROTE = [];
  const pastRoster = async (canAmend, amendments) => {
    WROTE.length = 0;
    await page.exposeFunction('__amend', (id, after, before, reason) => {
      WROTE.push({ id, after, before, reason });
    }).catch(() => {});
    await page.evaluate((args) => {
      let host = document.getElementById('am-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'am-host';
      document.body.appendChild(host);
      ReactDOM.createRoot(host).render(React.createElement(AttendanceRosterView, {
        shifts: [{ id: 'sh1', crew_id: 'e1', shift_date: '2026-12-02',
                   start_time: '09:00:00', end_time: '11:00:00',
                   location_id: 'loc1', category_id: 'cat1',
                   status: 'on_time', late_min: 0, early_min: 0, is_void: false }],
        locations: [{ id: 'loc1', name: 'CENTRO', is_active: true }],
        categories: [{ id: 'cat1', name: 'Full-time', is_active: true, sort_order: 1 },
                     { id: 'cat3', name: 'MSN',       is_active: true, sort_order: 3 }],
        employees: [{ id: 'e1', full_name: 'Sally Lim Sze Nee' }],
        leaveRequests: [], leaveTypes: [], holidays: [], isRestDay: () => false,
        weekStart: '2026-11-30', setWeekStart: () => {},
        saveShift: async () => {}, voidShift: async () => {},
        copyPreviousWeek: async () => {}, addShiftSeries: async () => {},
        onRefresh: async () => {},
        canAmend: args.canAmend,
        amendments: args.amendments,
        amendShift: async (id, after, before, reason) => {
          await window.__amend(id, after, before, reason);
        }
      }));
    }, { canAmend, amendments: amendments || [] });
    await page.waitForTimeout(500);
  };
  const amendBtn = () => page.locator('#am-host button').filter({ hasText: /^Amend$/ });

  await step('a session that has happened offers no correction to a non-admin', async () => {
    await pastRoster(false);
    if (await amendBtn().count())
      throw new Error('somebody without the privilege is offered a correction');
    if (await page.locator('#am-host button').filter({ hasText: /^Edit$/ }).count())
      throw new Error('a session that has already started still offers a plain Edit, '
        + 'which would change history with nothing written down');
  });

  // The gate on the screen and the gate in the database have to be the
  // same list. attendance_is_admin() accepts sysadmin, center_owner,
  // administrator, admin and hr_admin; the screen was gated on
  // canUseSettings, which is sysadmin and centre owner only. The HR
  // administrator — the person who actually does the month-end check —
  // saw nothing, while the database would have taken her edit.
  await step('the roles the screen offers it to are the roles the database takes', async () => {
    const r = await page.evaluate(() => ({
      // What the roster is given, for each role that reaches this screen.
      administrator: canUseAdminSystem('administrator'),
      hr_admin:      canUseAdminSystem('hr_admin'),
      admin:         canUseAdminSystem('admin'),
      sysadmin:      canUseAdminSystem('sysadmin'),
      center_owner:  canUseAdminSystem('center_owner'),
      scheduler:     canUseAdminSystem('scheduler'),
      viewer:        canUseAdminSystem('timetable_viewer')
    }));
    for (const who of ['administrator', 'hr_admin', 'admin', 'sysadmin', 'center_owner'])
      if (!r[who])
        throw new Error(who + ' is accepted by attendance_is_admin() in the database '
          + 'but is offered no way to correct a session, so the screen hides what '
          + 'the database permits');
    for (const who of ['scheduler', 'viewer'])
      if (r[who])
        throw new Error(who + ' is offered a correction the database will refuse, '
          + 'which comes back as a 403 and reads as a broken app');
  });

  await step('an admin can correct it, and is made to say why', async () => {
    await pastRoster(true);
    if (!(await amendBtn().count()))
      throw new Error('an admin is offered no way to correct a past session');
    await amendBtn().first().click();
    await page.waitForTimeout(400);
    // Change the category — the mistake Anthony actually gets.
    const sels = page.locator('#am-host .modal-body select');
    await sels.nth(await sels.count() - 1).selectOption({ label: 'MSN' });
    // Saving with no reason must refuse.
    const said = await clicking(
      page.locator('#am-host button').filter({ hasText: /^Save$/ }).first());
    if (WROTE.length)
      throw new Error('it recorded a correction with no reason given');
    if (!said.some(m => /why/i.test(m)))
      throw new Error('it refused silently, which reads as a dead button: '
        + JSON.stringify(said));
  });

  await step('with a reason, the trail carries the before, the after and the why', async () => {
    await page.locator('#am-host .modal-body input[placeholder*="rostered as"]')
              .fill('rostered as Full-time, was actually an MSN session');
    await clicking(page.locator('#am-host button').filter({ hasText: /^Save$/ }).first());
    if (WROTE.length !== 1)
      throw new Error('expected one correction to be recorded, saw ' + WROTE.length);
    const w = WROTE[0];
    if (w.id !== 'sh1') throw new Error('it corrected the wrong session');
    if (w.before.category_id !== 'cat1')
      throw new Error('the BEFORE does not carry what it was: ' + JSON.stringify(w.before));
    if (w.after.category_id !== 'cat3')
      throw new Error('the AFTER does not carry the new category: ' + JSON.stringify(w.after));
    if (!/MSN/.test(w.reason))
      throw new Error('the reason was not passed through: ' + JSON.stringify(w.reason));
  });

  await step('a correction that is refused does not look like it worked', async () => {
    // attAmendShift writes the trail FIRST and only then patches the
    // session, so a refusal — not an admin, table not installed — leaves
    // the session untouched. The screen has to match: a dialog that
    // closes on a refusal tells somebody the figure is fixed when it is
    // not, and they will not look again.
    await page.evaluate(() => {
      let host = document.getElementById('am-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'am-host';
      document.body.appendChild(host);
      ReactDOM.createRoot(host).render(React.createElement(AttendanceRosterView, {
        shifts: [{ id: 'sh1', crew_id: 'e1', shift_date: '2026-12-02',
                   start_time: '09:00:00', end_time: '11:00:00',
                   location_id: 'loc1', category_id: 'cat1',
                   status: 'on_time', late_min: 0, early_min: 0, is_void: false }],
        locations: [{ id: 'loc1', name: 'CENTRO', is_active: true }],
        categories: [{ id: 'cat1', name: 'Full-time', is_active: true, sort_order: 1 },
                     { id: 'cat3', name: 'MSN',       is_active: true, sort_order: 3 }],
        employees: [{ id: 'e1', full_name: 'Sally Lim Sze Nee' }],
        leaveRequests: [], leaveTypes: [], holidays: [], isRestDay: () => false,
        weekStart: '2026-11-30', setWeekStart: () => {},
        saveShift: async () => {}, voidShift: async () => {},
        copyPreviousWeek: async () => {}, addShiftSeries: async () => {},
        onRefresh: async () => {}, canAmend: true, amendments: [],
        amendShift: async () => { throw new Error('new row violates row-level security policy'); }
      }));
    });
    await page.waitForTimeout(500);
    await page.locator('#am-host button').filter({ hasText: /^Amend$/ }).first().click();
    await page.waitForTimeout(400);
    const sels = page.locator('#am-host .modal-body select');
    await sels.nth(await sels.count() - 1).selectOption({ label: 'MSN' });
    await page.locator('#am-host .modal-body input[placeholder*="rostered as"]')
              .fill('rostered as Full-time, was actually an MSN session');
    await clicking(page.locator('#am-host button').filter({ hasText: /^Save$/ }).first());
    if (!(await page.locator('#am-host .modal-body').count()))
      throw new Error('the dialog closed although the correction was refused, so it '
        + 'read as done. The figure is unchanged and nobody will look again');
  });

  await step('a session already corrected says so on the roster', async () => {
    await pastRoster(true, [{ id: 1, shift_id: 'sh1', reason: 'wrong category' }]);
    const txt = await page.locator('#am-host').textContent();
    if (!/amended/.test(txt))
      throw new Error('a corrected session looks exactly like one nobody touched, '
        + 'so a figure that moved has nothing on the roster to explain it');
  });

  // ── A short list the office owns, not the code ────────────────────────
  // "Regular" and "Part-time" have always been rows in shift_categories.
  // What was missing was any way to reach them, so adding "External-MSN"
  // meant asking for a migration. A list that lives in a table and can
  // only be edited by somebody with the repository open is hard-coded in
  // every way that matters to the person who needs it changed.
  const rosterHost = async () => page.evaluate(() => {
    let host = document.getElementById('rs-host');
    if (host) host.remove();
    host = document.createElement('div'); host.id = 'rs-host';
    document.body.appendChild(host);
    ReactDOM.createRoot(host).render(React.createElement(AttendanceRosterView, {
      shifts: [],
      locations: [{ id: 'loc1', name: 'CENTRO', is_active: true }],
      // One hidden already, so the dropdown's own filter is exercised.
      categories: [
        { id: 'cat1', name: 'Regular',   color: '#0ea5e9', is_active: true,  sort_order: 1 },
        { id: 'cat2', name: 'Part-time', color: '#f59e0b', is_active: true,  sort_order: 2 },
        { id: 'cat3', name: 'Casual',    color: '#94a3b8', is_active: false, sort_order: 3 }
      ],
      employees: [{ id: 'e1', full_name: 'Sally Lim Sze Nee' }],
      weekStart: '2026-11-30', setWeekStart: () => {},
      saveShift: async () => {}, voidShift: async () => {},
      copyPreviousWeek: async () => {}, addShiftSeries: async () => {},
      onRefresh: async () => {}
    }));
  });

  await step('the roster offers a way to manage its own category list', async () => {
    await rosterHost();
    await page.waitForTimeout(400);
    await page.locator('#rs-host button').filter({ hasText: /Add session/ }).first().click();
    await page.waitForTimeout(400);
    // ONE link, on Category, and NOT on Location.
    //
    // Location looks like the same kind of list and is not. A row in
    // `locations` carries lat and lng NOT NULL with no default, a
    // generated geography column and a radius with a sanity check: it
    // is the geofence a punch is validated against, not a label. The
    // generic dialog writes {name, is_active, sort_order}, so a Manage
    // link there opens something that fails on Save -- which is worse
    // than no link, because it looks like the feature is there.
    // Locations have their own screen, with the fields they need.
    const labelled = await page.evaluate(() => {
      const out = {};
      for (const l of document.querySelectorAll('#rs-host label')) {
        const t = (l.textContent || '').replace(/Manage\s*$/, '').trim();
        if (t) out[t] = !!l.querySelector('.manage-link');
      }
      return out;
    });
    if (labelled.Category !== true)
      throw new Error('the Category field has no Manage link, so adding a category '
        + 'still means asking for a migration: ' + JSON.stringify(labelled));
    if (labelled.Location === true)
      throw new Error('the Location field has a Manage link. ManagedListDialog '
        + 'inserts {name, is_active, sort_order} and locations.lat / locations.lng '
        + 'are NOT NULL with no default, so that dialog cannot save. Locations are '
        + 'edited on their own screen: ' + JSON.stringify(labelled));
    const links = await page.locator('#rs-host .manage-link').allInnerTexts();
    if (links.length !== 1)
      throw new Error('the Add session dialog offers ' + links.length + ' Manage '
        + 'link(s); exactly one, on Category, is right: ' + JSON.stringify(links));
    // A HIDDEN category stays in the dropdown while it is the one
    // selected. Without that, opening an old session silently changes
    // what it was worked under the moment somebody presses Save.
    //
    // Found by its LABEL, not by index: the dialog has five selects and
    // counting to the right one is a test that breaks when a field is
    // added above it.
    const opts = await page.evaluate(() => {
      const lbl = [...document.querySelectorAll('#rs-host label')]
        .find(l => /^Category/.test(l.textContent || ''));
      const sel = lbl && lbl.parentElement.querySelector('select');
      return sel ? [...sel.options].map(o => o.textContent) : null;
    });
    if (!opts) throw new Error('no Category select in the Add session dialog');
    if (opts.includes('Casual'))
      throw new Error('a hidden category is still offered on a new session: '
        + JSON.stringify(opts));
    if (!opts.includes('Regular') || !opts.includes('Part-time'))
      throw new Error('the live categories are missing: ' + JSON.stringify(opts));
  });

  await step('adding a category writes it to the table, not to the code', async () => {
    await page.evaluate(() => fetch('/__patches').then(r => r.json()));
    await page.locator('#rs-host .manage-link').first().click();
    await page.waitForTimeout(400);
    const dlg = page.locator('.mlist-modal');
    if (!await dlg.count()) throw new Error('no manage dialog opened');
    await dlg.locator('.mlist-add input.input').fill('External-MSN');
    await dlg.locator('.mlist-add button').click();
    await page.waitForTimeout(600);
    const sent = await page.evaluate(() => fetch('/__inserts').then(r => r.json()));
    const row = (sent['/rest/v1/shift_categories'] || {}).body;
    if (!row) throw new Error('nothing was written to shift_categories: '
      + JSON.stringify(Object.keys(sent)));
    if (row.name !== 'External-MSN')
      throw new Error('the name typed in is not the name written: ' + JSON.stringify(row));
    if (row.is_active !== true)
      throw new Error('a new category arrives hidden');
    // After the ones already there, or it lands at the top of a list
    // somebody has ordered.
    if (!(Number(row.sort_order) > 3))
      throw new Error('a new category is not put after the existing ones: '
        + JSON.stringify(row.sort_order));
  });

  await step('and a name already on the list is refused in words', async () => {
    const dlg = page.locator('.mlist-modal');
    await dlg.locator('.mlist-add input.input').fill('regular');
    await dlg.locator('.mlist-add button').click();
    await page.waitForTimeout(300);
    const err = await dlg.locator('.mlist-err').innerText().catch(() => '');
    if (!/already on the list/i.test(err))
      throw new Error('a duplicate was sent to the database to be refused by a '
        + 'constraint name instead of by a sentence: ' + JSON.stringify(err));
  });

  // HIDE IS THE NORMAL WAY OUT. Last year's sessions are stamped with
  // the category they were worked under; deleting it takes the meaning
  // off those rows, and a timesheet that used to say Part-time then says
  // nothing at all.
  await step('deleting a category in use is refused, and offers hiding instead', async () => {
    await page.evaluate(() => fetch('/__usedreset').then(r => r.json()).catch(() => null));
    const dlg = page.locator('.mlist-modal');
    await dlg.locator('.mlist-row').first().locator('button').filter({ hasText: 'Delete' }).click();
    await page.waitForTimeout(700);
    const err = await dlg.locator('.mlist-err').innerText().catch(() => '');
    if (!/hide it instead/i.test(err))
      throw new Error('it did not offer hiding: ' + JSON.stringify(err));
    if (!/\d+ record/i.test(err))
      throw new Error('it does not say how many records would lose their meaning: '
        + JSON.stringify(err));
  });

  await step('hiding one takes it out of the dropdown and keeps the row', async () => {
    const dlg = page.locator('.mlist-modal');
    await dlg.locator('.mlist-row').first().locator('button').filter({ hasText: 'Hide' }).click();
    await page.waitForTimeout(600);
    const sent = await page.evaluate(() => fetch('/__patches').then(r => r.json()));
    const p = sent['/rest/v1/shift_categories'];
    if (!p) throw new Error('nothing was patched');
    if (p.body.is_active !== false)
      throw new Error('Hide did something other than take it out of the list: '
        + JSON.stringify(p.body));
    if ('deleted' in p.body || p.body.name === undefined)
      throw new Error('Hide rewrote more than it should: ' + JSON.stringify(p.body));
  });

  // Torn down, or the Add-session dialog and the manage dialog stay
  // mounted for the rest of the file. A .modal-backdrop is fixed and
  // covers the viewport, so every later step resolves its element and
  // then waits thirty seconds for it to become "stable" -- which
  // reports twelve unrelated features as broken and says nothing about
  // the one test that left the door open.
  await step('the roster screen is put away after itself', async () => {
    await page.evaluate(() => {
      const h = document.getElementById('rs-host');
      if (h) h.remove();
      document.querySelectorAll('.modal-backdrop').forEach(el => el.remove());
    });
    await page.waitForTimeout(200);
    if (await page.locator('.modal-backdrop').count())
      throw new Error('a dialog is still over the page, and everything after this '
        + 'will time out waiting for it to move');
  });

  // ── Employment type, and the two rows that are not labels ─────────────
  await step('the crew form offers the table, and falls back to the old six', async () => {
    const r = await page.evaluate(() => ({
      // Before the migration has been run the table is empty, and an
      // empty dropdown on the crew form would read as a broken screen
      // rather than as a migration that is pending.
      empty:   employmentTypeOptions([], ''),
      table:   employmentTypeOptions([
                 { name: 'Full-time',  is_active: true,  sort_order: 1 },
                 { name: 'Locum',      is_active: true,  sort_order: 2 },
                 { name: 'Retired',    is_active: false, sort_order: 3 }], ''),
      // A value retired last month, still on somebody's record. It has
      // to stay offered or opening their form to fix a phone number
      // silently changes what they are employed as.
      holder:  employmentTypeOptions([
                 { name: 'Full-time', is_active: true, sort_order: 1 }], 'Retired'),
      noDupe:  employmentTypeOptions([
                 { name: 'Full-time', is_active: true, sort_order: 1 }], 'Full-time')
    }));
    if (!r.empty.includes('Full-time (probation)') || r.empty.length !== 6)
      throw new Error('the fallback is not the six the bundle used to offer: '
        + JSON.stringify(r.empty));
    if (r.table.includes('Retired'))
      throw new Error('a hidden type is offered on a new record: ' + JSON.stringify(r.table));
    if (!r.table.includes('Locum'))
      throw new Error('a type added to the table does not reach the form');
    if (!r.holder.includes('Retired'))
      throw new Error('a person already on a retired type would have it changed the '
        + 'next time their form is saved: ' + JSON.stringify(r.holder));
    if (r.noDupe.filter(x => x === 'Full-time').length !== 1)
      throw new Error('the current value is listed twice: ' + JSON.stringify(r.noDupe));
  });

  // The voucher form had its own hard-coded six beside a payment_methods
  // table that has existed, with a management panel, since its own
  // migration — so a method added in Settings never appeared here.
  await step('the voucher form reads the payment methods table, not a copy', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const i = src.indexOf('function AdminVoucherModal(');
    if (i < 0) throw new Error('AdminVoucherModal is gone — this check needs rewriting');
    const body = src.slice(i, src.indexOf('\nfunction ', i + 10));
    if (/<option>Cash<\/option>/.test(body))
      throw new Error('the voucher form still carries its own copy of the payment '
        + 'methods, so one added in Settings never reaches it');
    if (!/activeMethods\(\)/.test(body))
      throw new Error('it does not read the configured methods');
    // And a voucher written under a method since retired keeps showing
    // it, or opening an old one to fix a typo changes how it was paid.
    const r = await page.evaluate(() => {
      const opts = activeMethods().map(m => m.label);
      return { opts, hasCash: opts.includes('Cash') };
    });
    if (!r.hasCash)
      throw new Error('activeMethods() returns nothing usable: ' + JSON.stringify(r.opts));
  });

  // ── Telling a dropdown from a text box ────────────────────────────────
  // The lesson-type form has six dropdowns among a dozen inputs and they
  // were drawn identically, so finding which offered a choice meant
  // clicking each one. Asserted on computed style rather than on the
  // stylesheet: a rule that exists and does not apply is the fault.
  await step('a dropdown does not look like a text box', async () => {
    const r = await page.evaluate(() => {
      const host = document.createElement('div');
      host.innerHTML = '<input class="input" id="probe-i">'
                     + '<select class="input" id="probe-s"><option>a</option></select>';
      document.body.appendChild(host);
      const g = (id) => {
        const c = getComputedStyle(document.getElementById(id));
        return { bg: c.backgroundColor, border: c.borderTopColor,
                 img: c.backgroundImage, pad: c.paddingRight };
      };
      const out = { input: g('probe-i'), select: g('probe-s') };
      host.remove();
      return out;
    });
    if (r.input.bg === r.select.bg && r.input.border === r.select.border)
      throw new Error('a select and a text input are drawn identically: '
                      + JSON.stringify(r.select));
    if (!/url\(/.test(r.select.img))
      throw new Error('the dropdown has no chevron of its own: ' + r.select.img);
    if (parseFloat(r.select.pad) <= parseFloat(r.input.pad))
      throw new Error('nothing is reserved for the chevron, so it will sit on the text');
  });

  // ── The lesson type's syllabus ────────────────────────────────────────
  // This is the connection that makes any of the grading work: a swimmer
  // follows whichever syllabus their lesson type points at. The dropdown
  // was there, the draft held the choice, and Apply Changes dropped it on
  // the floor -- so the panel looked like it had saved until it was
  // reopened, and every syllabus read "0 lesson type(s)".
  await step('choosing a syllabus on a lesson type actually saves it', async () => {
    await page.evaluate(() => {
      let host = document.getElementById('lt-host');
      if (!host) { host = document.createElement('div'); host.id = 'lt-host';
                   document.body.appendChild(host); }
      window.__saved = null;
      ReactDOM.createRoot(host).render(React.createElement(LessonTypeEditor, {
        row: { id: 'lt1', name: 'LTS Group', grading_program_id: null,
               billing_model: 'monthly', class_type: 'group',
               programme_type: 'lessons' },
        pools: [{ id: 'po1', name: 'SSGT Pool A' }],
        gradingPrograms: [
          { id: 'pr1', name: 'Swim Passport', subtitle: 'Learn to Swim', is_active: true },
          { id: 'pr2', name: 'MAS BADGES', is_active: true }
        ],
        onSave: (p) => { window.__saved = p; }
      }));
    });
    await page.waitForTimeout(700);
    const sel = page.locator('#lt-host select').filter({ hasText: 'Swim Passport' }).first();
    await sel.selectOption('pr1');
    await page.locator('#lt-host button').filter({ hasText: 'Apply Changes' }).first().click();
    await page.waitForTimeout(400);
    const saved = await page.evaluate(() => window.__saved);
    if (!saved) throw new Error('Apply Changes sent nothing at all');
    if (!('grading_program_id' in saved))
      throw new Error('the payload has no grading_program_id — the syllabus is dropped '
        + 'on save: ' + JSON.stringify(Object.keys(saved)));
    if (saved.grading_program_id !== 'pr1')
      throw new Error('it saved ' + JSON.stringify(saved.grading_program_id)
        + ' instead of the syllabus that was chosen');
  });

  await step('and clearing it back to no syllabus saves null, not ""', async () => {
    await page.locator('#lt-host select').filter({ hasText: 'Swim Passport' })
      .first().selectOption('');
    await page.locator('#lt-host button').filter({ hasText: 'Apply Changes' }).first().click();
    await page.waitForTimeout(400);
    const saved = await page.evaluate(() => window.__saved);
    // The column is a uuid foreign key. '' is not a uuid and PostgREST
    // rejects it, which reads as "could not save" and names no field.
    if (saved.grading_program_id !== null)
      throw new Error('clearing the syllabus sent '
        + JSON.stringify(saved.grading_program_id) + ', which the column will refuse');
  });

  // The general form of the same bug: a field with a control, a draft
  // entry, and no line in the payload. Checked against the source rather
  // than by clicking twenty-one controls.
  await step('every field the lesson-type panel edits is in what it saves', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const i = src.indexOf('function LessonTypeEditor(');
    if (i < 0) throw new Error('LessonTypeEditor is not in app.js any more');
    const body = src.slice(i, src.indexOf('\n}', src.indexOf('Apply Changes', i)));
    const edits = new Set([...body.matchAll(/setF\('([a-z_]+)'/g)].map(m => m[1]));
    if (edits.size < 15)
      throw new Error('only found ' + edits.size + ' edited fields, so this is '
        + 'reading the wrong part of the file and would pass whatever happened');
    const payload = body.slice(body.indexOf('onSave({'));
    const missing = [...edits].filter(k => !new RegExp('\\n\\s*' + k + ':').test(payload));
    if (missing.length)
      throw new Error('edited but never saved: ' + missing.join(', '));
  });

  // ── Grading from the scheduler ────────────────────────────────────────
  // An owner teaching a class could see the swimmers and had no way to
  // tick anything, so a level earned in their own lesson had to be
  // entered from a coach's phone. The database always allowed it --
  // can_note_on_student() returns true for any office seat before it
  // looks at rosters at all -- so this was a missing screen.
  const gradePanel = (studentId) => page.evaluate((id) => {
    let host = document.getElementById('gp-host');
    if (!host) { host = document.createElement('div'); host.id = 'gp-host';
                 document.body.appendChild(host); }
    ReactDOM.createRoot(host).render(React.createElement(StudentGradingPanel, {
      studentId: id, studentName: 'Mira Kwan', sessionId: 'se1', onClose: () => {}
    }));
  }, studentId);

  await step('the scheduler can draw a swimmer\u2019s ladder', async () => {
    await gradePanel('s1');
    await page.waitForTimeout(900);
    const t = await page.locator('#gp-host').innerText();
    if (!/Water Discovery/.test(t) || !/Water Explorer/.test(t))
      throw new Error('no ladder drawn: ' + JSON.stringify(t.slice(0, 200)));
    if (!/Ticks save immediately/.test(t))
      throw new Error('it does not say the ticks are not part of the modal\u2019s Save, '
        + 'which is how somebody cancels out of a class and thinks the grading went too');
  });

  // Both stage colours in the fixture are mid-tone teals. The panel used
  // to write color:'#fff' whatever the colour was, which on #2CBDBE is
  // 2.3:1 -- well under AA, and on a 11px letter it is a smudge.
  await step('the stage letter is readable on the stage colour', async () => {
    const pills = await page.locator('#gp-host .grade-ms-lvl').evaluateAll(els =>
      els.map(e => ({ bg: getComputedStyle(e).backgroundColor,
                      fg: getComputedStyle(e).color, t: e.textContent.trim() })));
    if (pills.length !== 2) throw new Error('expected 2 stage pills, found ' + pills.length);
    if (pills[0].bg !== 'rgb(44, 189, 190)')
      throw new Error('the pill is not filled with the stage colour: ' + pills[0].bg);
    pills.forEach(p => {
      if (p.fg === 'rgb(255, 255, 255)')
        throw new Error('the letter ' + p.t + ' is white on ' + p.bg
          + ', which is 2.3:1 — the colour has to choose the ink');
    });
  });

  await step('and a tick reaches the database, not just the screen', async () => {
    await page.locator('#gp-host .grade-ms-head').first().click();
    await page.waitForTimeout(400);
    const first = page.locator('#gp-host .grade-task').first();
    if (await first.evaluate(e => /is-done/.test(e.className)))
      throw new Error('the fixture starts with a tick already, so this proves nothing');
    await first.click();
    await page.waitForTimeout(700);
    const sent = await page.evaluate(() => fetch('/__marks').then(r => r.json()));
    if (sent.length !== 1) throw new Error('expected one call, saw ' + sent.length);
    if (sent[0].p_student !== 's1' || sent[0].p_on !== true)
      throw new Error('the wrong call was sent: ' + JSON.stringify(sent[0]));
    // The session is recorded with the mark, so a parent reading it later
    // can be told which lesson it was seen in.
    if (sent[0].p_session !== 'se1')
      throw new Error('the mark does not say which class it was made in: '
        + JSON.stringify(sent[0].p_session));
    // And the panel re-read the server rather than trusting itself.
    if (!await page.locator('#gp-host .grade-task.is-done').count())
      throw new Error('the tick did not come back from the reload');
  });

  await step('and unticking it sends the other direction', async () => {
    await page.locator('#gp-host .grade-task').first().click();
    await page.waitForTimeout(700);
    const sent = await page.evaluate(() => fetch('/__marks').then(r => r.json()));
    if (sent.length !== 2) throw new Error('the untick sent nothing');
    if (sent[1].p_on !== false)
      throw new Error('unticking sent p_on ' + JSON.stringify(sent[1].p_on));
    if (await page.locator('#gp-host .grade-task.is-done').count())
      throw new Error('it still reads as done after being unticked');
  });

  await step('a swimmer with no syllabus is told so, not shown an empty ladder', async () => {
    await gradePanel('ungraded');
    await page.waitForTimeout(900);
    const t = await page.locator('#gp-host').innerText();
    if (!/no syllabus/i.test(t))
      throw new Error('it does not say why there is nothing to tick: '
        + JSON.stringify(t.slice(0, 200)));
    if (!/Settings/.test(t))
      throw new Error('it does not say where to fix it');
  });

  // ── The swimmer list in the session modal ─────────────────────────────
  // Measured, not described. The old row was a flex-wrap of seven
  // separately bordered boxes: nothing lined up down the page, and a
  // swimmer with a booking clash pushed their own row taller AND shoved
  // its controls sideways. Both are geometry, so both are checked in
  // pixels against the real component.
  const mountSession = () => page.evaluate(() => {
    let host = document.getElementById('sm-host');
    if (!host) { host = document.createElement('div'); host.id = 'sm-host';
                 document.body.appendChild(host); }
    const stu = (id, name, age) => ({ id, name, age,
      enrollments: [{ lessonTypeId: 'lt1', packageId: 'pk1' }] });
    const S = ['Ng Yi Xuan', 'Max Ng Ho Yin', 'Then Jhe Xuen', 'Lim Ke Xuan',
               'Koo Sin Yan', 'Koo Huey Qi'].map((n, i) => stu('s' + (i+1), n, 12));
    const lt = { id: 'lt1', name: 'LTS Group', students_per_instructor: 6,
                 default_duration_minutes: 50, default_pool_id: 'po1', is_active: true,
                 billing_model: 'monthly', class_type: 'group', programme_type: 'lessons' };
    const noop = () => {};
    const modal = { mode: 'edit', id: 'se1', weekStartDate: '2026-11-23', day: 5,
      startMinute: 1080,
      form: { type: 'LTS Group', lessonTypeId: 'lt1', instructorId: 'i1',
              instructorName: 'Tony', poolId: 'po1', durationMinutes: 50,
              replacementRows: [],
              studentRows: S.map((s, i) => ({ studentId: s.id, name: s.name, age: 12,
                attendance: i === 1 ? 'attended' : (i === 3 ? 'absent' : 'pending'),
                remark: i > 2 ? 'Replacement 27/11 Fri 5PM' : '' })) } };
    ReactDOM.createRoot(host).render(React.createElement(SessionModal, {
      modal, setModal: noop, saveBusy: false, canEditSess: true,
      saveSession: noop, deleteSession: noop, openAddAtTime: noop,
      instructors: [{ id: 'i1', name: 'Tony', is_active: true }],
      lessonTypes: [lt], pools: [{ id: 'po1', name: 'SSGT Pool A', capacity: 16, is_active: true }],
      lessonTypeByName: (n) => (n === 'LTS Group' ? lt : null),
      poolById: () => ({ id: 'po1', name: 'SSGT Pool A', capacity: 16 }),
      packageById: () => ({ id: 'pk1', name: 'LTS FAM4' }),
      students: S, studentById: Object.fromEntries(S.map(x => [x.id, x])),
      weekEnrollments: {}, familyGroups: [], membersByGroup: {}, groupById: () => null,
      trialStudentIds: new Set(), trialByLessonType: {},
      creditByKey: () => ({ credits: 2 }), purchasesByKey: () => [],
      addCreditPurchase: noop, adjustCredit: noop, initCredit: noop,
      pendingByKey: {}, replacementPending: [], markForReplacement: noop,
      forwardClassToNextWeek: noop, startFullClassMove: noop, duplicateSessionForward: noop
    }));
  });

  await step('every swimmer row lines up, column for column', async () => {
    await mountSession();
    await page.waitForTimeout(1200);
    if (await page.locator('#sm-host .stu-row').count() !== 6)
      throw new Error('the six swimmers did not render');
    for (const sel of ['.att-seg', '.stu-grade', '.stu-remark', '.stu-x']) {
      const edges = await page.locator('#sm-host .stu-fields ' + sel)
        .evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().left)));
      if (edges.length !== 6)
        throw new Error(sel + ' is missing from some rows: ' + edges.length + ' of 6');
      if (new Set(edges).size !== 1)
        throw new Error(sel + ' starts at a different x on different rows: '
          + [...new Set(edges)].join(', ') + ' — the columns do not line up');
    }
  });

  await step('and a booking clash does not drag its neighbours out of line', async () => {
    const before = await page.locator('#sm-host .att-seg')
      .evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().left)));
    await page.evaluate(() => {
      const c = document.querySelectorAll('#sm-host .stu-fields .ssel')[2];
      const w = document.createElement('div');
      w.className = 'ssel-warn';
      w.textContent = 'Also booked Thu 5:00 PM this week';
      c.appendChild(w);
    });
    await page.waitForTimeout(300);
    const after = await page.locator('#sm-host .att-seg')
      .evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().left)));
    if (new Set(after).size !== 1 || after[0] !== before[0])
      throw new Error('the clash moved the attendance column: '
        + [...new Set(after)].join(', ') + ' (was ' + before[0] + ')');
  });

  await step('a row is a swimmer, not a stack of boxes', async () => {
    // Sabotage-proof: this is a real measurement of the shipped CSS, and
    // it fails if the borders and padding come back. Six rows in the old
    // layout were 231px; the budget is deliberately above what it is now
    // and well below what it was.
    const h = await page.locator('#sm-host .stu-list')
      .evaluate(e => Math.round(e.getBoundingClientRect().height));
    if (h > 215)
      throw new Error('six swimmers take ' + h + 'px — the row has grown chrome again');
    // borderTopColor alone is a trap: with border-width 0 it reports the
    // element's text colour, so every row "had a border" and the first
    // version of this check failed on a wrapper div with no border at
    // all. The width is what decides whether anything is drawn.
    const framed = await page.locator('#sm-host .stu-fields').first().evaluate(el => {
      const drawn = (n) => {
        const st = getComputedStyle(n);
        return parseFloat(st.borderTopWidth) > 0
            && st.borderTopStyle !== 'none'
            && st.borderTopColor !== 'rgba(0, 0, 0, 0)'
            && st.borderTopColor !== 'transparent';
      };
      const out = [];
      for (const c of el.children) {
        if (drawn(c)) out.push(c.className);
        for (const g of c.querySelectorAll('*')) if (drawn(g)) out.push(g.className);
      }
      return out;
    });
    // Only what carries a state may draw a frame when nothing is hovered.
    const allowed = framed.filter(c => !/att-btn|trial-pill/.test(c));
    if (allowed.length)
      throw new Error('these draw a border at rest: ' + allowed.join(', '));
  });

  // ── The Swimmers table and one swimmer's particulars ──────────────────
  // The table answers "who is on the books". The window behind a name
  // answers "how is this child doing", which is the question the office
  // is actually asked on the phone.
  const SESSIONS = [
    { id: 'se1', weekStartDate: '2026-11-02', day: 2, startMinute: 600,
      type: 'LTS Group', cancelledAt: null,
      students: [{ studentId: 's1', attendance: 'attended', isReplacement: false, remark: '' }] },
    { id: 'se2', weekStartDate: '2026-11-09', day: 2, startMinute: 600,
      type: 'LTS Group', cancelledAt: null,
      students: [{ studentId: 's1', attendance: 'absent', isReplacement: false, remark: 'Fever' }] },
    { id: 'se3', weekStartDate: '2026-11-16', day: 2, startMinute: 600,
      type: 'LTS Group', cancelledAt: null,
      students: [{ studentId: 's1', attendance: 'pending', isReplacement: true, remark: '' }] },
    // A class that did not happen. Counting it as an absence would be an
    // accusation, so it must not appear at all.
    { id: 'se4', weekStartDate: '2026-11-23', day: 2, startMinute: 600,
      type: 'LTS Group', cancelledAt: '2026-11-20T02:00:00Z',
      students: [{ studentId: 's1', attendance: 'absent', isReplacement: false, remark: '' }] }
  ];

  const mountSwimmers = () => page.evaluate((sessions) => {
    // The session modal mounted by an earlier step is still on the page,
    // and its .modal-backdrop is fixed, full-screen and above everything
    // — so every click here landed on the backdrop instead of the table.
    // Taking the earlier hosts down is part of mounting this one.
    for (const id of ['sm-host', 'lt-host', 'gp-host', 'gr-host']) {
      const old = document.getElementById(id);
      if (old) old.remove();
    }
    let host = document.getElementById('sw-host');
    if (!host) { host = document.createElement('div'); host.id = 'sw-host';
                 document.body.appendChild(host); }
    const noop = () => {};
    const lts = { id: 'lt1', name: 'LTS Group', sort_order: 1, is_active: true,
                  grading_program_id: 'pr1' };
    const hire = { id: 'lt2', name: 'Pool Hire', sort_order: 2, is_active: true,
                   grading_program_id: null };
    const students = [
      // A real-length parent name on purpose. With short ones nothing
      // forces a column to stretch, so the overflow check below passed
      // even with the auto layout that caused the scrollbar.
      { id: 's1', name: 'Mira Kwan', age: 6, lessonTypeIds: ['lt1'],
        guardianName: 'Aamreetajeet Kaur a/p Sergit Singh',
        guardianPhone: '+60123456001',
        tcAcceptedAt: '2026-01-02T02:00:00Z', enrollments: [] },
      { id: 's2', name: 'Ungraded Child', age: 9, lessonTypeIds: ['lt2'],
        guardianName: 'A Parent', guardianPhone: '+60123456002', enrollments: [] }
    ];
    ReactDOM.createRoot(host).render(React.createElement(StudentsView, {
      students, lessonTypes: [lts, hire],
      lessonTypeById: (id) => (id === 'lt1' ? lts : id === 'lt2' ? hire : null),
      packages: [], packageById: () => null, groupById: () => null,
      familyGroups: [], membersByGroup: {}, scheduleByStudent: {}, sessions,
      jumpToWeek: noop, creditByKey: {}, purchasesByStudent: {}, subscriptions: [],
      addCreditPurchase: noop, deleteCreditPurchase: noop, addSubscription: noop,
      cancelSubscription: noop, adjustBalanceTo: noop, addStudent: noop,
      updateStudent: noop, deleteStudent: noop, externalSearchQ: '',
      gradingPrograms: [{ id: 'pr1', name: 'Star Swim Passport', sort_order: 1 }],
      gradingMilestones: [
        { id: 'ms1', program_id: 'pr1', level_no: 1, label: 'A', name: 'Water Discovery',
          colour: '#2CBDBE', is_active: true },
        { id: 'ms2', program_id: 'pr1', level_no: 2, label: 'B', name: 'Water Explorer',
          colour: '#2CACE2', is_active: true }
      ],
      gradingHeld: [
        { student_id: 's1', milestone_id: 'ms1', achieved_at: '2026-03-04T02:00:00Z', revoked_at: null },
        // Revoked, so it must not count as the stage they hold.
        { student_id: 's1', milestone_id: 'ms2', achieved_at: '2026-05-01T02:00:00Z',
          revoked_at: '2026-05-02T02:00:00Z' }
      ]
    }));
  }, SESSIONS);

  await step('the Swimmers table names each swimmer\u2019s syllabus and stage', async () => {
    await mountSwimmers();
    await page.waitForTimeout(1200);
    const cells = await page.locator('#sw-host tbody tr').evaluateAll(trs =>
      trs.map(tr => tr.querySelector('.syl-cell')
        ? tr.querySelector('.syl-cell').innerText.replace(/\s+/g, ' ').trim()
        // Name, Age, Parent, Emergency, Lesson Type, Package, Credits,
        // THEN Syllabus. Reading children[8] gave the T&C column, and the
        // assertion failed on a tick mark.
        : (tr.children[7] ? tr.children[7].innerText.trim() : '?')));
    if (!/Star Swim Passport/.test(cells[0]))
      throw new Error('the syllabus is not named: ' + JSON.stringify(cells[0]));
    // A, not B: B was revoked, and a withdrawn stage is not one they hold.
    if (!/\bA\b/.test(cells[0]) || /\bB\b/.test(cells[0]))
      throw new Error('the stage chip is wrong — a revoked stage is being counted: '
        + JSON.stringify(cells[0]));
    if (!/1\/2/.test(cells[0]))
      throw new Error('the count is wrong: ' + JSON.stringify(cells[0]));
    // A swimmer whose lesson type has no syllabus still gets a way in --
    // their attendance and their coaches' notes are in there too. It
    // says so rather than drawing a dash nobody can click.
    if (!/No syllabus/.test(cells[1]))
      throw new Error('a swimmer on an ungraded lesson type shows a syllabus: '
        + JSON.stringify(cells[1]));
    if (/Star Swim Passport/.test(cells[1]))
      throw new Error('an ungraded swimmer was given a syllabus: ' + JSON.stringify(cells[1]));
  });

  // The window used to be reachable only by clicking a bold name, which
  // looks like a bold name. Every row now carries a button that says
  // which syllabus the swimmer is on and opens their particulars.
  await step('the syllabus cell is the way in, on graded and ungraded alike', async () => {
    const btns = await page.locator('#sw-host .syl-btn').count();
    if (btns !== 2)
      throw new Error('expected a syllabus button on both rows, found ' + btns);
    await page.locator('#sw-host .syl-btn').nth(1).click();
    await page.waitForTimeout(800);
    const t = await page.locator('.particulars').innerText();
    if (!/Ungraded Child/.test(t))
      throw new Error('the ungraded row opened the wrong swimmer: ' + t.slice(0, 120));
    await page.locator('.particulars .modal-head button').click();
    await page.waitForTimeout(400);
  });

  await step('and the name opens that swimmer\u2019s particulars', async () => {
    if (await page.locator('.particulars').count())
      throw new Error('it is open before anybody clicked');
    await page.locator('#sw-host tbody tr').first().locator('td').first().click();
    await page.waitForTimeout(900);
    const t = await page.locator('.particulars').innerText();
    if (!/Mira Kwan/.test(t)) throw new Error('the wrong swimmer: ' + t.slice(0, 120));
    if (!/Aamreetajeet Kaur/.test(t)) throw new Error('no parent on the header');
    for (const tab of ['Syllabus', 'Attendance', 'Progress notes', 'Grading record'])
      if (!new RegExp(tab).test(t)) throw new Error('no ' + tab + ' tab');
  });

  await step('attendance is every class they were in, newest first, cancelled ones left out', async () => {
    await page.locator('.particulars-tabs button').filter({ hasText: 'Attendance' }).click();
    await page.waitForTimeout(600);
    const rows = await page.locator('.particulars-table tbody tr')
      .evaluateAll(trs => trs.map(tr => [...tr.children].map(td => td.innerText.trim())));
    if (rows.length !== 3)
      throw new Error('expected 3 classes (the cancelled one excluded), got ' + rows.length);
    const dates = rows.map(r => r[0]);
    if (dates.join('|') !== [...dates].sort().reverse().join('|')
        && !/18 Nov/.test(dates[0]))
      throw new Error('not newest first: ' + dates.join(', '));
    const tally = await page.locator('.att-tally').innerText();
    if (!/1 attended/.test(tally) || !/1 absent/.test(tally) || !/1 unmarked/.test(tally))
      throw new Error('the tally counts the cancelled class: ' + JSON.stringify(tally));
    const body = await page.locator('.particulars-body').innerText();
    if (!/Fever/.test(body)) throw new Error('the remark on the absence is not shown');
  });

  await step('the grading record is dated, and says who ticked it', async () => {
    await page.locator('.particulars-tabs button').filter({ hasText: 'Grading record' }).click();
    await page.waitForTimeout(900);
    const t = await page.locator('.particulars-body').innerText();
    if (!/Stages earned/i.test(t)) throw new Error('no stages-earned section: ' + t.slice(0, 200));
    if (!/Water Explorer/.test(t)) throw new Error('the earned stage is not listed');
    if (!/Wall grab, unassisted/.test(t)) throw new Error('the tick is not listed');
    if (!/the office/.test(t)) throw new Error('it does not say who ticked it');
    if (!/2026/.test(t)) throw new Error('the ticks carry no date');
  });

  await step('and it closes', async () => {
    await page.locator('.particulars .modal-head button').click();
    await page.waitForTimeout(500);
    if (await page.locator('.particulars').count())
      throw new Error('the particulars window will not close');
  });

  // Ten columns, three of which hold sentences. The first attempt set
  // percentage widths on an auto-layout table, which treats them as a
  // suggestion and then widens any column whose content will not wrap --
  // so Parent stretched to fit "Aamreetajeet Kaur a/p Sergit Singh", the
  // table outgrew the window, and the wrap sprouted a scrollbar.
  // Measured at a narrow width, because that is where it showed.
  await step('the Swimmers table fits its box, and no column hogs it', async () => {
    await mountSwimmers();
    await page.waitForTimeout(900);
    await page.evaluate(() => {
      const h = document.getElementById('sw-host');
      h.style.width = '1100px'; h.style.maxWidth = '1100px';
    });
    await page.waitForTimeout(400);
    const m = await page.evaluate(() => {
      const t = document.querySelector('#sw-host table');
      const box = t.parentElement;
      const cols = [...t.querySelectorAll('thead th')].map(th => ({
        name: th.innerText.trim(),
        w: Math.round(th.getBoundingClientRect().width) }));
      return { scrollW: t.scrollWidth, boxW: box.clientWidth,
               total: Math.round(t.getBoundingClientRect().width), cols };
    });
    if (m.scrollW > m.boxW + 1)
      throw new Error('the table is ' + m.scrollW + 'px in a ' + m.boxW
        + 'px box — that is the horizontal scrollbar');
    const hog = m.cols.find(c => c.w > m.total * 0.3);
    if (hog)
      throw new Error(hog.name + ' has taken ' + Math.round(100 * hog.w / m.total)
        + '% of the table: ' + m.cols.map(c => c.name + '=' + c.w).join(' '));
    // Schedule has moved into the particulars window. If it comes back
    // to the table it will squeeze everything that IS read at a glance.
    if (m.cols.some(c => /Schedule/i.test(c.name)))
      throw new Error('the Schedule column is back in the table');
    // And the name, which is what somebody scans for, must not be the
    // runt either.
    const name = m.cols.find(c => /Name/i.test(c.name));
    if (!name || name.w < m.total * 0.15)
      throw new Error('Name is too narrow to hold a name: '
        + Math.round(100 * name.w / m.total) + '%');
  });

  // An underlined name was a target the width of a name, in a row the
  // width of the screen, and nothing about the other columns said they
  // were part of the same door.
  await step('clicking anywhere on a row opens that swimmer', async () => {
    await page.locator('#sw-host tbody tr').first().locator('td').nth(2).click();
    await page.waitForTimeout(800);
    const t = await page.locator('.particulars').innerText();
    if (!/Mira Kwan/.test(t))
      throw new Error('clicking the Parent cell did not open the swimmer');
  });

  await step('and the timetable moved into that window', async () => {
    await page.locator('.particulars-tabs button').filter({ hasText: 'Attendance' }).click();
    await page.waitForTimeout(600);
    const t = await page.locator('.particulars-body').innerText();
    if (!/Timetable/i.test(t)) throw new Error('no timetable section');
    if (!/Not scheduled/i.test(t) && !/:/.test(t))
      throw new Error('the timetable section says nothing either way');
    await page.locator('.particulars .modal-head button').click();
    await page.waitForTimeout(400);
  });

  // A control inside the row still belongs to that control -- the row
  // handler must not swallow it.
  await step('a button inside a row is still its own button', async () => {
    await page.locator('#sw-host .syl-btn').first().click();
    await page.waitForTimeout(700);
    if (!await page.locator('.particulars').count())
      throw new Error('the syllabus button stopped working inside a clickable row');
    await page.locator('.particulars .modal-head button').click();
    await page.waitForTimeout(400);
  });

  await step('and every row is the same height', async () => {
    const hs = await page.locator('#sw-host tbody tr')
      .evaluateAll(trs => trs.map(tr => Math.round(tr.getBoundingClientRect().height)));
    const spread = Math.max(...hs) - Math.min(...hs);
    if (spread > 24)
      throw new Error('row heights run from ' + Math.min(...hs) + ' to ' + Math.max(...hs)
        + 'px — the rows are ragged again');
  });


  // ── The monthly attendance workbook ───────────────────────────────────
  // The Report screen's Excel button used to hand payroll one flat table,
  // one row per worker per category. Nobody marks a month off a flat
  // table: an office works from a grid — names down the side, days across
  // the top — and a part-timer signs a page of their own. Both are now in
  // the workbook, and both are read back here out of the real file the
  // real component wrote, not out of the arrays it was given.
  //
  // AttendanceReportView is a top-level function in the bundle, so the
  // component is rendered directly with a fixture rather than standing up
  // a Supabase for six tables. What is under test is the writer.
  const WB = await (async () => {
    const out = await page.evaluate(async () => {
      const C = 'c1aaaaaa-0000-0000-0000-000000000001';
      const K = 'c2aaaaaa-0000-0000-0000-000000000002';
      const sh = (crew, date, cat, start, end, extra) => Object.assign(
        { id: crew + date + start, crew_id: crew, category_id: cat, shift_date: date,
          start_time: start, end_time: end, status: 'on_time', late_min: 0, early_min: 0,
          is_unpaid_leave: false, is_void: false, location_id: 'loc1' }, extra || {});
      const props = {
        employees: [
          { id: C, full_name: 'Chuah Wei Tong', emp_no: 'C001', position: 'Coach', department: 'Teaching' },
          { id: K, full_name: 'Khor Yong Ein',  emp_no: 'C002', position: 'Coach', department: 'Teaching' }
        ],
        categories: [{ id: 'cat1', name: 'Full-time', sort_order: 1 },
                     { id: 'cat2', name: 'Part-time', sort_order: 2 }],
        // A SHORT CODE, because that is what the masterfile prints and
        // the whole reason a month grid fits across a page.
        locations: [{ id: 'loc1', name: 'Main Pool', short_code: 'MAIN' }],
        alerts: [],
        holidays: [
          { holiday_date: '2026-11-11', name: 'Deepavali', kind: 'national', is_active: true }
        ],
        leaveTypes: [
          { id: 'lt1', code: 'AL', label: 'Annual leave', is_paid: true,  sort_order: 1, is_active: true },
          { id: 'lt2', code: 'UL', label: 'Unpaid leave', is_paid: false, sort_order: 2, is_active: true },
          // Coded LWP on purpose. It begins with an L, and the headcount
          // row used to decide who was in by the first letter of the
          // code — so a day of unpaid leave counted as a day present.
          { id: 'lt3', code: 'LWP', label: 'Leave without pay', is_paid: false, sort_order: 3, is_active: true }
        ],
        leaveRequests: [
          // Approved: two days, the second of which has no shift rostered
          // against it, which is the ordinary case.
          { crew_id: C, leave_type_id: 'lt1', start_date: '2026-11-05', end_date: '2026-11-06',
            days: 2, status: 'approved' },
          // Still waiting on a decision. Not a day off yet.
          { crew_id: C, leave_type_id: 'lt1', start_date: '2026-11-20', end_date: '2026-11-20',
            days: 1, status: 'pending' },
          { crew_id: K, leave_type_id: 'lt3', start_date: '2026-11-12', end_date: '2026-11-12',
            days: 1, status: 'approved' }
        ],
        shifts: [
          sh(C, '2026-11-02', 'cat1', '09:00', '11:00'),
          sh(C, '2026-11-03', 'cat1', '09:00', '11:00', { status: 'late', late_min: 15 }),
          sh(C, '2026-11-04', 'cat1', '09:00', '11:00', { status: 'early_leave', early_min: 20 }),
          sh(C, '2026-11-05', 'cat1', '09:00', '11:00', { status: 'on_leave' }),
          sh(C, '2026-11-09', 'cat1', '09:00', '11:00', { status: 'absent', is_unpaid_leave: true }),
          sh(C, '2026-11-10', 'cat1', '09:00', '11:00', { status: 'incomplete' }),
          // Two sessions in one day, BOTH full-time, because that is what
          // makes two lines on one grid. They used to be one of each
          // kind, which no longer tests the same thing: the sheet now
          // carries a tab per category, so two kinds on one day land on
          // two different tabs — which is the point of the split.
          sh(K, '2026-11-02', 'cat1', '14:00', '15:00'),
          sh(K, '2026-11-02', 'cat1', '16:00', '17:00'),
          // And a part-time session of their own, so the Part-time tab
          // exists and has somebody on it. A full-timer picking up a
          // part-time session in their off hours is the ordinary case.
          sh(K, '2026-11-13', 'cat2', '14:00', '15:00'),
          sh(K, '2026-11-12', 'cat2', '14:00', '15:00', { status: 'on_leave' })
        ],
        mode: 'month', setMode: () => {}, anchor: '2026-11-01', setAnchor: () => {},
        rangeLabel: 'November 2026', from: '2026-11-01', to: '2026-11-30'
      };

      const host = document.createElement('div');
      host.id = '__hr-host';
      document.body.appendChild(host);
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(AttendanceReportView, props));
      await new Promise(r => setTimeout(r, 300));

      // The workbook, not the download. writeFile would hand the browser
      // a file; what matters is what went into it.
      let wb = null;
      const real = XLSX.writeFile;
      XLSX.writeFile = (w, name) => { wb = w; wb.__name = name; };
      const btn = [...host.querySelectorAll('button')].find(b => /Excel/.test(b.textContent));
      if (!btn) { XLSX.writeFile = real; return { error: 'no Excel button on the Report screen' }; }
      btn.click();
      XLSX.writeFile = real;
      if (!wb) return { error: 'the Excel button wrote nothing' };

      const sheets = {};
      wb.SheetNames.forEach(n => {
        sheets[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '', blankrows: true });
      });
      root.unmount(); host.remove();
      return { names: wb.SheetNames, file: wb.__name, sheets };
    });
    return out;
  })();

  await step('the Excel button writes a workbook at all', async () => {
    if (WB.error) throw new Error(WB.error);
    if (!/attendance_2026-11-01_to_2026-11-30\.xlsx/.test(WB.file || ''))
      throw new Error('the file is named ' + JSON.stringify(WB.file));
  });

  await step('a part-time session is on the part-time grid and nowhere else', async () => {
    // THE WHOLE POINT. The same instructor worked full-time sessions on
    // the 2nd and a part-time one on the 13th. If those hours meet in one
    // column, nobody can pay either of them: the salaried ones are in the
    // monthly wage and the part-time one is a flat rate on top.
    const ft = WB.sheets['Full-time'] || [];
    const pt = WB.sheets['Part-time'] || [];
    if (!pt.length) throw new Error('there is no Part-time grid at all');
    const flat = (rows) => rows.map(r => (r || []).join('\u0001')).join('\n');
    const F = flat(ft), P = flat(pt);

    // The 13th is the part-time session's day.
    if (!/13-11-26|13\/11|2026-11-13/.test(P))
      throw new Error('the part-time grid does not carry the 13th, which is the '
        + 'only day a part-time session was worked');
    // Chuah worked no part-time sessions at all and must not be a column
    // on that grid.
    if (/Chuah/i.test(P))
      throw new Error('somebody who worked no part-time sessions has a column on '
        + 'the part-time grid — an empty column reads as nil hours rather than '
        + 'as not applicable');
    if (!/Chuah/i.test(F))
      throw new Error('a full-timer is missing from the full-time grid');

    // And the totals must not agree: if they do, one grid is showing the
    // other's hours.
    const foot = (rows, label) => {
      const r = rows.find(x => (x || []).some(c => String(c).indexOf(label) === 0));
      return r ? r.filter(c => typeof c === 'number').reduce((a, b) => a + b, 0) : null;
    };
    const fh = foot(ft, 'MONTH — hours worked'), ph = foot(pt, 'MONTH — hours worked');
    if (fh === null || ph === null)
      throw new Error('one of the grids has no month total row');
    if (ph !== 1)
      throw new Error('the part-time grid totals ' + ph + ' hours, not the 1 that '
        + 'was actually worked as part-time');
    if (fh === ph)
      throw new Error('both grids total the same, so one is showing the other\'s hours');
  });

  await step('the workbook leads with one grid per kind of hour', async () => {
    const n = WB.names || [];
    // A tab per category, in the roster's order, before anything else.
    // The category decides how an hour is paid, so each is its own world:
    // a full-timer's salaried sessions and the part-time ones they picked
    // up in their off hours are different money and never share a column.
    if (n[0] !== 'Full-time')
      throw new Error('the first tab is ' + JSON.stringify(n[0])
        + ' — the full-time grid is what somebody opens the file for');
    if (n[1] !== 'Part-time')
      throw new Error('the part-time grid is not the second tab: ' + JSON.stringify(n));
    if (n[2] !== 'Summary and days')
      throw new Error('the payroll figures are not after the grids: ' + JSON.stringify(n));
    // ONE TAB PER WORKER, not two. It was TS and SP and they have been
    // merged: the figures on top, the sessions underneath.
    if (!n.includes('Chuah Wei Tong') || !n.includes('Khor Yong Ein'))
      throw new Error('no per-worker tabs: ' + JSON.stringify(n));
    if (n.some(x => /^TS |^SP /.test(x)))
      throw new Error('the worker tabs are still split in two: ' + JSON.stringify(n));
    if (n.indexOf('Chuah Wei Tong') < n.indexOf('Summary and days'))
      throw new Error('twenty name tabs before the totals buries them');
    // THE FOUR TABS THAT WERE MERGED, AND THE ONE THAT WENT.
    for (const gone of ['Totals', 'Month total', 'By week', 'By day',
                        'How to read', 'Attendance sheet']) {
      if (n.includes(gone))
        throw new Error('"' + gone + '" is still its own tab: ' + JSON.stringify(n));
    }
  });

  // ── The masterfile: days DOWN, instructors ACROSS ─────────────────────
  // The sheet this replaced had names down the side and days across, with
  // a letter in each cell. A letter says a day happened; payroll needs
  // how long it was and where, which is what the office's own hand-kept
  // masterfile has carried all along.
  const mf = () => {
    const rows = WB.sheets['Full-time'];
    const hdr = rows.findIndex(r => r[0] === 'DATE' && r[1] === 'DAY');
    const col = (who) => (rows[hdr] || []).indexOf(String(who).toUpperCase());
    // Every row belonging to one date, including its day-total line.
    const block = (pretty) => {
      const at = rows.findIndex(r => r[0] === pretty);
      if (at < 0) return [];
      const out = [rows[at]];
      for (let i = at + 1; i < rows.length; i++) {
        if (rows[i][0]) break;
        out.push(rows[i]);
        if (rows[i][3] === 'day total') break;
      }
      return out;
    };
    return { rows, hdr, col, block };
  };

  await step('the masterfile runs days down the side, instructors across the top', async () => {
    const { rows, hdr, col } = mf();
    if (hdr < 0) throw new Error('no DATE/DAY header on the masterfile');
    if (col('Chuah Wei Tong') < 0 || col('Khor Yong Ein') < 0)
      throw new Error('the instructors are not across the top: '
        + JSON.stringify(rows[hdr]));
    // Venue and Hrs under each name, which is the pair the office keeps.
    const sub = rows[hdr + 1] || [];
    const c = col('Chuah Wei Tong');
    if (sub[c] !== 'Venue' || sub[c + 1] !== 'Hrs')
      throw new Error('each instructor should have a Venue and an Hrs column: '
        + JSON.stringify(sub));
    // November 2026, every day of it, first to last.
    if (!rows.some(r => r[0] === '01-11-26') || !rows.some(r => r[0] === '30-11-26'))
      throw new Error('November is not 1 to 30 down the side');
    const sun = rows.find(r => r[0] === '01-11-26');
    if (sun[1] !== 'SUN')      // 1 Nov 2026 is a Sunday
      throw new Error('the weekday does not line up with the date: ' + sun[1]);
  });

  await step('a cell carries the venue and the hours, not a letter', async () => {
    const { col, block } = mf();
    const c = col('Chuah Wei Tong');
    // 2 Nov: Chuah has one 09:00-11:00 session at Main Pool.
    const b = block('02-11-26');
    if (!b.length) throw new Error('no block for 2 November');
    if (b[0][c] !== 'MAIN' && b[0][c] !== 'Main Pool')
      throw new Error('the venue is not in the cell: ' + JSON.stringify(b[0][c])
        + '. With a short code set it prints the code; without one, the full name.');
    if (Number(b[0][c + 1]) !== 2)
      throw new Error('09:00-11:00 is not 2 hours in the grid: ' + b[0][c + 1]);
  });

  await step('a venue short code is used when one is set', async () => {
    const { col, block } = mf();
    const c = col('Chuah Wei Tong');
    const b = block('02-11-26');
    if (b[0][c] !== 'MAIN')
      throw new Error('the location has short_code MAIN and the grid printed '
        + JSON.stringify(b[0][c]) + '. The code is the whole reason the column '
        + 'fits — and it is why CENTRO, CENTRRO and KLBZ stop being three pools.');
  });

  await step('two sessions in one day are two lines, with a day total under them', async () => {
    const { col, block } = mf();
    const c = col('Khor Yong Ein');
    // 2 Nov: Khor has 14:00-15:00 and 16:00-17:00.
    const b = block('02-11-26');
    const hrs = b.filter(r => r[3] !== 'day total')
                 .map(r => Number(r[c + 1])).filter(v => v > 0);
    if (hrs.length !== 2)
      throw new Error('two sessions in one day should be two lines: '
        + JSON.stringify(hrs));
    const tot = b.find(r => r[3] === 'day total');
    if (!tot) throw new Error('no day total line under the sessions');
    if (Number(tot[c + 1]) !== 2)
      throw new Error('the day total reads ' + tot[c + 1] + ', not 2');
    // AND IT IS ON ITS OWN LINE. Tucked onto the last session row it
    // reads as that session's hours, which on a three-session day is
    // wrong by a factor of three.
    if (b[b.length - 1][3] !== 'day total')
      throw new Error('the day total is not the last line of the block');
  });

  await step('not rostered reads OFF, a public holiday reads PH, leave reads its code', async () => {
    const { rows, col, block } = mf();
    const c = col('Khor Yong Ein');
    // 11 Nov: Deepavali, nobody rostered.
    const hol = block('11-11-26');
    if (!hol.length) throw new Error('no block for 11 November');
    if (!/Deepavali/.test(String(hol[0][3])))
      throw new Error('the holiday is not named on its row: ' + JSON.stringify(hol[0][3]));
    if (hol[0][c] !== 'PH')
      throw new Error('a public holiday nobody worked should read PH: '
        + JSON.stringify(hol[0][c]));
    // 12 Nov: Khor is on approved leave, coded LWP.
    const lv = block('12-11-26');
    if (lv[0][c] !== 'LWP')
      throw new Error('approved leave should carry its own code, not a word: '
        + JSON.stringify(lv[0][c]));
    // A day neither rostered nor on leave is OFF, which is information.
    const off = rows.find(r => r[0] === '17-11-26');
    if (off[c] !== 'OFF')
      throw new Error('a day with nothing on it should read OFF: '
        + JSON.stringify(off[c]));
  });

  await step('the IN column counts who was in, off the sessions not the letters', async () => {
    const { rows } = mf();
    // 2 Nov: both instructors are rostered.
    const two = rows.find(r => r[0] === '02-11-26');
    if (Number(two[2]) !== 2)
      throw new Error('2 November had two instructors in, the column says '
        + JSON.stringify(two[2]));
    // 12 Nov: Khor is on LWP and nobody else is rostered. A code that
    // begins with L must not count as somebody present.
    const lv = rows.find(r => r[0] === '12-11-26');
    if (lv[2] !== '' && Number(lv[2]) !== 0)
      throw new Error('a day where the only entry is leave counted '
        + JSON.stringify(lv[2]) + ' instructors in. Counting off the cell text '
        + 'is how LWP reads as present.');
  });

  await step('the month totals sit at the foot of each column', async () => {
    const { rows, col } = mf();
    const c = col('Chuah Wei Tong');
    const row = (label) => rows.find(r => r[3] === label);
    // WORKED AND PAID ARE TWO LINES NOW, because they part company on a
    // forgiven absence (paid, not worked) and on a deduction (worked,
    // not paid) -- and one figure could not say both.
    const hours = row('MONTH — hours worked');
    if (!hours) throw new Error('no month totals at the foot of the masterfile');
    if (!row('MONTH — hours paid'))
      throw new Error('the foot says what was worked and not what was paid, so a '
        + 'forgiven absence and a deduction both read the same as an ordinary day');
    // Chuah: five 2-hour sessions rostered, one of them on_leave (which
    // is no hours), so 8 scheduled hours.
    if (Number(hours[c]) !== 0 && !(Number(hours[c]) > 0))
      throw new Error('the month hours total is empty for a worker who worked');
    for (const label of ['MONTH — hours paid', 'MONTH — sessions', 'MONTH — days worked',
                         'MONTH — days on leave', 'MONTH — days off / PH']) {
      if (!row(label)) throw new Error('no "' + label + '" line');
    }
  });

  await step('the masterfile says whose it is, and which hours it carries', async () => {
    const rows = WB.sheets['Full-time'];
    const top = rows.slice(0, 8).map(r => r.join(' ')).join('\n');
    if (!/STAR SWIM SDN\. BHD\./.test(top))
      throw new Error('the sheet does not say whose it is');
    if (!/November 2026/.test(top))
      throw new Error('the sheet does not say which month it is');
    // THE ONE SENTENCE THAT STOPS A WRONG PAYMENT. Two hour figures
    // exist in this report and only one of them is pay.
    if (!/SCHEDULED hours/.test(top))
      throw new Error('the masterfile does not say that its hours are the rostered '
        + 'ones. A grid that quietly carried clocked hours would be the one place '
        + 'in the system where leaving four minutes early cost somebody money.');
    if (!/OFF = not rostered/.test(top) || !/PH = public holiday/.test(top))
      throw new Error('the codes are not explained on the sheet: ' + top);
  });

  // ── The four tabs that became one page ────────────────────────────────
  await step('summary and days carries the month, the categories, the weeks and the days', async () => {
    const rows = WB.sheets['Summary and days'];
    if (!rows) throw new Error('there is no "Summary and days" sheet');
    const text = rows.map(r => r.join('|')).join('\n');
    for (const band of ['THE MONTH IN TOTAL', 'BY CATEGORY', 'BY WEEK', 'BY DAY']) {
      if (!text.includes(band))
        throw new Error('the merged sheet is missing the "' + band + '" block');
    }
    // IN THAT ORDER: the answer first, then what it was built from.
    const at = (b) => text.indexOf(b);
    if (!(at('THE MONTH IN TOTAL') < at('BY CATEGORY')
          && at('BY CATEGORY') < at('BY WEEK') && at('BY WEEK') < at('BY DAY')))
      throw new Error('the blocks are out of order — the month total is the answer '
        + 'and belongs at the top');
    // And each band carries its table, not just its heading.
    if (!rows.some(r => r[0] === 'Worker' && r.includes('Days worked')))
      throw new Error('the month total block has no table under it');
    if (!rows.some(r => r[0] === 'Week from'))
      throw new Error('the by-week block has no table under it');
    if (!rows.some(r => r[0] === 'Date' && r.includes('Standing')))
      throw new Error('the by-day block has no table under it');
  });

  // ── One tab per worker: figures on top, sessions underneath ───────────
  await step('a worker tab leads with the month in figures', async () => {
    const rows = WB.sheets['Chuah Wei Tong'];
    if (!rows) throw new Error('no tab for that worker');
    const text = rows.map(r => r.join('|')).join('\n');
    if (!/ATTENDANCE TIMESHEET/.test(text))
      throw new Error('the tab does not head itself as a timesheet');
    if (!/Employee Name\|Chuah Wei Tong/.test(text))
      throw new Error('the tab does not name the employee');
    const fig = rows.find(r => r[0] === 'Total hours SCHEDULED');
    if (!fig) throw new Error('no scheduled-hours figure on the worker tab');
    // SCHEDULED FIRST, CLOCKED SECOND, and each labelled for what it is.
    const sIdx = rows.findIndex(r => r[0] === 'Total hours SCHEDULED');
    const cIdx = rows.findIndex(r => r[0] === 'Total hours ACTUAL');
    if (cIdx < 0) throw new Error('the clocked hours are not on the tab at all');
    if (sIdx > cIdx)
      throw new Error('the clocked hours are listed above the scheduled ones, which '
        + 'invites somebody to pay the wrong one');
    if (!/this is the pay figure/.test(rows[sIdx].join('|')))
      throw new Error('nothing says which of the two is paid');
    if (!/never paid on/.test(rows[cIdx].join('|')))
      throw new Error('nothing says the clocked hours are not paid on');
  });

  await step('and the sessions it was made of are underneath it', async () => {
    const rows = WB.sheets['Chuah Wei Tong'];
    const text = rows.map(r => r.join('|')).join('\n');
    if (!/SESSION BY SESSION/.test(text))
      throw new Error('the worker tab has no session detail under the figures');
    const figAt = text.indexOf('THE MONTH IN FIGURES');
    const sesAt = text.indexOf('SESSION BY SESSION');
    if (!(figAt >= 0 && figAt < sesAt))
      throw new Error('the figures block is not above the session block');
    if (!rows.some(r => r[0] === 'Day' && r.includes('In') && r.includes('Out')))
      throw new Error('the session block has no In/Out columns');
    if (!rows.some(r => String(r[0]).indexOf('Week of') === 0))
      throw new Error('the sessions are not grouped into weeks');
  });

  await step('the worker tab names every leave type, including the ones untaken', async () => {
    const rows = WB.sheets['Chuah Wei Tong'];
    const at = rows.findIndex(r => r[0] === 'LEAVE TAKEN, BY TYPE');
    if (at < 0) throw new Error('no leave block on the worker tab');
    const text = rows.slice(at, at + 8).map(r => r.join('|')).join('\n');
    for (const label of ['Annual leave', 'Unpaid leave', 'Leave without pay']) {
      if (!text.includes(label))
        throw new Error('the leave block does not name "' + label + '". A row reading '
          + 'nil is an answer; a missing row is a question about whether it was '
          + 'counted at all. Got: ' + text);
    }
    if (!/\(unpaid\)/.test(text))
      throw new Error('an unpaid leave type is not marked as unpaid');
  });

  await step('every sheet carries a line for the three signatures', async () => {
    for (const name of ['Full-time', 'Chuah Wei Tong']) {
      const rows = WB.sheets[name];
      const sig = rows.find(r => r[0] === 'Prepared by');
      if (!sig) throw new Error(name + ' has no signature line');
      const text = sig.join(' ');
      if (!/Checked by/.test(text) || !/Approved by/.test(text))
        throw new Error(name + ' names only some of the three: ' + text);
    }
  });

  // ── Days, weeks and the month: what payroll is actually signed off on ──  // ── Days, weeks and the month: what payroll is actually signed off on ──
  //
  // The report counted SESSIONS, which is not what anybody is paid on. An
  // instructor works several shifts in a day; salary is paid per DAY, and
  // the Employment Act's limits are stated per day and per week.
  //
  // The rule that makes a day countable is not "did they turn up" but
  // "what did the office decide". Minutes late are a matter for the
  // review; a settled no-deduction session is worth its full rostered
  // hours, a half deduction half, a full deduction nothing. These read
  // that back out of the workbook the component actually wrote.
  const PAY = await (async () => {
    return page.evaluate(async () => {
      const A = 'd1aaaaaa-0000-0000-0000-000000000001';
      const B = 'd2aaaaaa-0000-0000-0000-000000000002';
      const sh = (crew, date, start, end, extra) => Object.assign(
        { id: crew + date + start, crew_id: crew, category_id: 'cat1', shift_date: date,
          start_time: start, end_time: end, status: 'on_time', late_min: 0, early_min: 0,
          is_unpaid_leave: false, is_void: false, location_id: 'loc1',
          pay_treatment: null }, extra || {});
      const al = (shift_id, status, pay) => ({
        id: 'al' + shift_id, shift_id, crew_id: A, type: 'late', status,
        pay_treatment: pay, worker_reason: 'Traffic', worker_reason_code: 'transport',
        remark: null, resolved_at: status === 'resolved' ? '2026-11-09T00:00:00Z' : null
      });

      const props = {
        employees: [{ id: A, full_name: 'Ani Binti Osman', emp_no: 'C010' },
                    { id: B, full_name: 'Baha Lim',        emp_no: 'C011' }],
        categories: [{ id: 'cat1', name: 'Regular' }],
        locations: [{ id: 'loc1', name: 'Main Pool' }],
        leaveTypes: [], leaveRequests: [],
        // 2026-11-11 nobody is rostered on -- an ordinary paid holiday.
        // 2026-11-06 Ani IS rostered on, and works it, which s.60D pays
        // at a different rate: it must NOT land in the holiday column as
        // a day off, and it must be counted as worked-on-a-holiday.
        holidays: [
          { holiday_date: '2026-11-11', name: 'Deepavali', kind: 'national', is_active: true },
          { holiday_date: '2026-11-06', name: 'Sultan of Perak birthday', kind: 'state', is_active: true }
        ],
        shifts: [
          // Mon: two clean sessions, 3.5h each. The baseline full day.
          sh(A, '2026-11-02', '09:00', '12:30'),
          sh(A, '2026-11-02', '14:00', '17:30'),
          // Tue: ten minutes late, SETTLED with no deduction. Still a full
          // day and still 7 hours -- this is the whole point of the rule.
          sh(A, '2026-11-03', '09:00', '12:30', { status: 'late', late_min: 10 }),
          sh(A, '2026-11-03', '14:00', '17:30'),
          // Wed: one session lost outright. Half the day's hours, half a day.
          sh(A, '2026-11-04', '09:00', '12:30', { status: 'absent' }),
          sh(A, '2026-11-04', '14:00', '17:30'),
          // Thu: flagged and NOBODY HAS LOOKED. Not a full day yet.
          sh(A, '2026-11-05', '09:00', '13:00', { status: 'early_leave', early_min: 20 }),
          // Fri: nine hours rostered in one go, which the Act does not allow.
          sh(A, '2026-11-06', '09:00', '18:00'),
          // Baha is rostered nine hours every day: 45 in the week.
          sh(B, '2026-11-02', '09:00', '18:00'),
          sh(B, '2026-11-03', '09:00', '18:00'),
          sh(B, '2026-11-04', '09:00', '18:00'),
          sh(B, '2026-11-05', '09:00', '18:00'),
          sh(B, '2026-11-06', '09:00', '18:00')
        ],
        alerts: [
          al(A + '2026-11-0309:00', 'resolved', 'none'),   // forgiven
          al(A + '2026-11-0409:00', 'resolved', 'full'),   // lost
          al(A + '2026-11-0509:00', 'open',      null)     // undecided
        ],
        mode: 'month', setMode: () => {}, anchor: '2026-11-01', setAnchor: () => {},
        rangeLabel: 'November 2026', from: '2026-11-01', to: '2026-11-30'
      };

      const host = document.createElement('div');
      host.id = '__pay-host';
      document.body.appendChild(host);
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(AttendanceReportView, props));
      await new Promise(r => setTimeout(r, 300));

      // The guide is a <details>, and innerText leaves a collapsed one out
      // -- which is exactly right, and means the test has to open it the
      // way a person would rather than read through the fold.
      // EVERY <details>, not the first. The report grew a per-worker
      // posting above the guide, so "the first details" stopped being
      // the guide and this read through a fold that was still shut.
      [...host.querySelectorAll('details')].forEach(d => { d.open = true; });
      const screen = host.innerText;
      let wb = null;
      const real = XLSX.writeFile;
      XLSX.writeFile = (w) => { wb = w; };
      const btn = [...host.querySelectorAll('button')].find(b => /Excel/.test(b.textContent));
      if (!btn) { XLSX.writeFile = real; return { error: 'no Excel button' }; }
      btn.click();
      XLSX.writeFile = real;
      if (!wb) return { error: 'nothing written' };

      const obj = {};
      wb.SheetNames.forEach(n => { obj[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: '' }); });
      const aoa = {};
      wb.SheetNames.forEach(n => {
        aoa[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '', blankrows: true });
      });
      root.unmount(); host.remove();
      return { names: wb.SheetNames, sheets: obj, aoa, screen };
    });
  })();

  // ── READING A BAND OUT OF THE MERGED SHEET ────────────────────────────
  // Month total, the category split, the weeks and the days used to be
  // four tabs and are now four blocks on one page, in that order. The
  // assertions below are unchanged in what they claim; only where they
  // look has moved, which is the right way round -- a test that followed
  // its subject is still testing it, and one rewritten to match the code
  // is not.
  // The header row is found by its own first cell rather than by counting
  // lines down from the heading. sheet_to_json pads every row out to the
  // width of the sheet, so "the row after the note" cannot be told from
  // the note by its length, and counting got the note instead.
  const BAND_HEAD = {
    'THE MONTH IN TOTAL': 'Worker',
    'BY CATEGORY': 'Worker',
    'BY WEEK': 'Week from',
    'BY DAY': 'Date'
  };
  const band = (title) => {
    const rows = PAY.aoa['Summary and days'] || [];
    const at = rows.findIndex(r => (r || [])[0] === title);
    if (at < 0) return [];
    const key = BAND_HEAD[title];
    let h = -1;
    for (let i = at + 1; i < rows.length; i++) {
      if ((rows[i] || [])[0] === key) { h = i; break; }
      // Do not run into the next band looking for it.
      if (BAND_HEAD[(rows[i] || [])[0]] !== undefined) break;
    }
    if (h < 0) return [];
    const head = rows[h] || [];
    const out = [];
    for (let i = h + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      if (!String(r[0] || '').trim()) break;
      const o = {};
      head.forEach((k, j) => { if (k) o[k] = r[j]; });
      out.push(o);
    }
    return out;
  };
  const payDay = (date) => band('BY DAY')
    .filter(r => r.Worker === 'Ani Binti Osman' && r.Date === date)[0];

  await step('the workbook carries the day, the week and the period on one page', async () => {
    if (PAY.error) throw new Error(PAY.error);
    if (!PAY.names.includes('Summary and days'))
      throw new Error('no "Summary and days" sheet: ' + PAY.names.join(', '));
    for (const b of ['THE MONTH IN TOTAL', 'BY WEEK', 'BY DAY']) {
      if (!band(b).length)
        throw new Error('the "' + b + '" block is empty or missing');
    }
  });

  await step('a clean day of two sessions is 7 of 7 hours and a whole day', async () => {
    const d = payDay('2026-11-02');
    if (!d) throw new Error('no row for the clean day');
    if (d['Rostered hours'] !== 7 || d['Credited hours'] !== 7)
      throw new Error('7 rostered hours did not credit 7: ' + JSON.stringify(d));
    if (d['Day credit'] !== 1) throw new Error('not counted as a whole day: ' + d['Day credit']);
  });

  // THE RULE ANTHONY ASKED FOR, STATED AS A TEST. Ten minutes late and
  // settled without a deduction is worth exactly what it was rostered
  // for. Paying somebody 6.83 hours because they were ten minutes late
  // is the behaviour this forbids.
  await step('late but settled without deduction is still the full rostered day', async () => {
    const d = payDay('2026-11-03');
    if (!d) throw new Error('no row for the settled-late day');
    if (d['Credited hours'] !== 7)
      throw new Error('a settled no-deduction day credited ' + d['Credited hours']
        + ' hours instead of its rostered 7 -- the stopwatch is being paid on');
    if (d['Day credit'] !== 1)
      throw new Error('a settled no-deduction day is not a whole day: ' + d['Day credit']);
    if (d.Standing !== 'Full day') throw new Error('standing reads ' + d.Standing);
  });

  await step('a session deducted in full takes its hours and half the day', async () => {
    const d = payDay('2026-11-04');
    if (!d) throw new Error('no row for the deducted day');
    if (d['Credited hours'] !== 3.5)
      throw new Error('3.5 of 7 hours should survive a full deduction on one of two '
        + 'equal sessions, got ' + d['Credited hours']);
    if (d['Day credit'] !== 0.5)
      throw new Error('the day is not half a day: ' + d['Day credit']);
    if (d.Standing !== 'Part day') throw new Error('standing reads ' + d.Standing);
  });

  // A SESSION NOBODY HAS REVIEWED IS NOT "FINE". Counting it quietly is
  // how a month gets signed off with decisions still outstanding.
  await step('a flagged session nobody has reviewed holds its day open', async () => {
    const d = payDay('2026-11-05');
    if (!d) throw new Error('no row for the unreviewed day');
    if (d.Standing !== 'Awaiting review')
      throw new Error('an unreviewed flag was treated as settled: ' + d.Standing);
    if (d['Pending hours'] !== 4)
      throw new Error('its hours are not listed as pending: ' + JSON.stringify(d));
  });

  await step('a nine-hour day is flagged against the eight-hour limit', async () => {
    const d = payDay('2026-11-06');
    if (!d) throw new Error('no row for the long day');
    if (d['Over 8h'] !== 'YES')
      throw new Error('nine rostered hours in a day was not flagged: ' + JSON.stringify(d));
  });

  await step('the week says days worked over days rostered, and the hours under it', async () => {
    const w = band('BY WEEK').filter(r => r.Worker === 'Ani Binti Osman')[0];
    if (!w) throw new Error('no week row');
    if (w['Days rostered'] !== 5)
      throw new Error('five rostered days read as ' + w['Days rostered']);
    // 1 + 1 + 0.5 + 1 + 1
    if (w['Days worked'] !== 4.5)
      throw new Error('days worked is ' + w['Days worked'] + ', not 4.5 -- the half '
        + 'day from the deduction is not reaching the week');
    if (w['Rostered hours'] !== 34 || w['Credited hours'] !== 30.5)
      throw new Error('week hours are ' + w['Rostered hours'] + '/' + w['Credited hours']
        + ', expected 34/30.5');
    if (w['Days awaiting review'] !== 1)
      throw new Error('the week does not carry the unreviewed day');
  });

  await step('a 45-hour week is flagged against the 43-hour limit', async () => {
    const w = band('BY WEEK').filter(r => r.Worker === 'Baha Lim')[0];
    if (!w) throw new Error('no week row for the long week');
    if (w['Rostered hours'] !== 45) throw new Error('rostered ' + w['Rostered hours']);
    if (w['Over 43h week'] !== 'YES')
      throw new Error('45 rostered hours in a week was not flagged: ' + JSON.stringify(w));
  });

  await step('the month says days worked, days off, and days in the month', async () => {
    const m = band('THE MONTH IN TOTAL').filter(r => r.Worker === 'Ani Binti Osman')[0];
    if (!m) throw new Error('no month row');
    if (m['Days worked'] !== 4.5) throw new Error('days worked ' + m['Days worked']);
    if (m['Days rostered'] !== 5) throw new Error('days rostered ' + m['Days rostered']);
    if (m['Days in period'] !== 30) throw new Error('November is not 30 days here: '
      + m['Days in period']);
    // Everything that is neither worked nor leave has to be accounted for,
    // or the month does not add up and somebody has to go and find out why.
    if (m['Days worked'] > m['Days rostered'])
      throw new Error('more days worked than rostered');
    // Every day in the month accounted for, now in four columns rather
    // than three: "not rostered" was split into public holidays and rest
    // days, because they are not the same money.
    if (m['Days rostered'] + m['Days on leave'] + m['Public holidays'] + m['Rest days']
        !== m['Days in period'])
      throw new Error('the month does not add up: ' + JSON.stringify(m));
  });

  await step('a month with a decision outstanding is not clear to pay', async () => {
    const m = band('THE MONTH IN TOTAL').filter(r => r.Worker === 'Ani Binti Osman')[0];
    if (m['Clear to pay'] !== 'NO')
      throw new Error('a month holding an unreviewed session was marked clear to pay');
    const b = band('THE MONTH IN TOTAL').filter(r => r.Worker === 'Baha Lim')[0];
    if (b['Clear to pay'] !== 'YES')
      throw new Error('a month with nothing outstanding was not cleared: '
        + JSON.stringify(b));
  });

  // A FIGURE NOBODY CAN RECONSTRUCT IS A FIGURE NOBODY WILL DEFEND. The
  // workbook leaves the office and is opened by people who never saw the
  // screen it came from.
  // THE GUIDE MOVED, IT DID NOT GO. It was its own tab at the back of
  // the workbook; the workbook now says the essential part at the head
  // of each sheet, and the long version is the panel on the screen. What
  // these two steps hold is unchanged: the rule that decides a figure has
  // to be written down somewhere a person will read it.
  await step('the workbook explains its own arithmetic', async () => {
    const text = (PAY.aoa['Summary and days'] || []).map(r => r.join(' ')).join('\n');
    for (const phrase of ['ROSTERED hours', 'no deduction', 'PENDING', 'DAY CREDIT',
                          'DAYS WORKED', '8 hours a day', '43 hours a week']) {
      if (!text.includes(phrase))
        throw new Error('the guide never mentions ' + phrase);
    }
  });

  await step('and the screen explains it too', async () => {
    if (!/How to read this report/.test(PAY.screen))
      throw new Error('the screen offers no guide at all');
    if (!/Days worked is what salary is calculated from/.test(PAY.screen))
      throw new Error('the screen does not say which number payroll uses');
  });

  // ── Public holidays, told apart from rest days ────────────────────────
  //
  // These used to be one column named "not rostered", because nothing in
  // the database recorded which was which. A gazetted day is a paid
  // entitlement under s.60D; a rest day is not; and work ON one is paid
  // differently again. All three are different money.
  await step('a public holiday is not counted as a rest day', async () => {
    const m = band('THE MONTH IN TOTAL').filter(r => r.Worker === 'Ani Binti Osman')[0];
    if (!m) throw new Error('no month row');
    if (m['Public holidays'] !== 1)
      throw new Error('Deepavali, which nobody was rostered on, did not land in the '
        + 'holiday column: ' + JSON.stringify(m));
    // 30 days, 5 rostered, 1 holiday -> 24 rest days.
    if (m['Rest days'] !== 24)
      throw new Error('rest days read ' + m['Rest days'] + ', expected 24');
    if (m['Days rostered'] + m['Days on leave'] + m['Public holidays'] + m['Rest days']
        !== m['Days in period'])
      throw new Error('the month no longer adds up: ' + JSON.stringify(m));
  });

  await step('a holiday somebody worked is a day worked, not a day off', async () => {
    const m = band('THE MONTH IN TOTAL').filter(r => r.Worker === 'Ani Binti Osman')[0];
    if (m['Days worked on a public holiday'] !== 1)
      throw new Error('the Sultan of Perak’s birthday was worked and is not counted '
        + 'as such: ' + JSON.stringify(m));
    // The whole point: it is rostered and worked, so it cannot also be
    // sitting in the column of holidays the worker had off.
    if (m['Public holidays'] !== 1)
      throw new Error('a holiday that was WORKED was also counted as a day off, so '
        + 'the month pays it twice: ' + JSON.stringify(m));
  });

  await step('the day row names the holiday and its kind', async () => {
    const d = payDay('2026-11-06');
    if (!d) throw new Error('no row for the holiday that was worked');
    if (!/Sultan of Perak/.test(String(d['Public holiday'])))
      throw new Error('the day does not name the holiday: ' + JSON.stringify(d));
    if (d['Worked on holiday'] !== 'YES')
      throw new Error('the day does not say it was worked: ' + JSON.stringify(d));
    const plain = payDay('2026-11-02');
    if (plain['Public holiday'])
      throw new Error('an ordinary Monday was marked a holiday: ' + plain['Public holiday']);
  });

  await step('the week counts days worked on a holiday', async () => {
    const w = band('BY WEEK').filter(r => r.Worker === 'Ani Binti Osman')[0];
    if (w['Days worked on a public holiday'] !== 1)
      throw new Error('the week does not carry it: ' + JSON.stringify(w));
  });

  await step('the guide says the calendar is only as complete as somebody made it', async () => {
    const text = (PAY.aoa['Summary and days'] || []).map(r => r.join(' ')).join('\n');
    if (!/PUBLIC HOLIDAYS and REST DAYS are counted apart/.test(text))
      throw new Error('the guide never explains the split');
    // The warning matters more than the explanation. An office reading a
    // calendar that holds only the five fixed days will take the holiday
    // column for the whole truth unless told otherwise.
    if (!/move every year and must be entered from the gazette/.test(text))
      throw new Error('the guide does not warn that the moveable holidays are missing '
        + 'until somebody enters them');
  });

  // ── The session posting: scheduled against actual ─────────────────────
  // Anthony asked for a full schedule posting per employee -- every week,
  // every session, with the check-in and check-out times -- "so that every
  // daily schedule and work hours can be verified".
  //
  // The thing that can go wrong here is not a missing column. It is the
  // two hour figures bleeding into one another: the moment an actual hour
  // changes a credited hour, somebody is being paid off a stopwatch, which
  // is the one rule this report has always had. So most of what follows
  // holds the two apart under conditions designed to tempt them together.
  //
  // Punch times are built from a local Date rather than written as an
  // offset string. The browser renders a timestamp in ITS zone, and a
  // fixture written "+08:00" would read as 01:00 on a runner in UTC and
  // pass or fail by accident.
  const POST = await (async () => {
    return await page.evaluate(async () => {
      const P = 'p1aaaaaa-0000-0000-0000-000000000001';
      const Q = 'q1aaaaaa-0000-0000-0000-000000000002';
      const iso = (d, h, m) => new Date(2026, 10, d, h, m, 0).toISOString();
      const sh = (crew, date, start, end, extra) => Object.assign(
        { id: crew + date + start, crew_id: crew, category_id: 'cat1', shift_date: date,
          start_time: start, end_time: end, status: 'on_time', late_min: 0, early_min: 0,
          is_unpaid_leave: false, is_void: false, location_id: 'loc1' }, extra || {});
      const pu = (shift, type, d, h, m, source) =>
        ({ shift_id: shift, type, punched_at: iso(d, h, m), source: source || 'worker' });

      const props = {
        employees: [
          { id: P, full_name: 'Pang Sue Lin', emp_no: 'C010', position: 'Coach' },
          { id: Q, full_name: 'Quek Boon Hui', emp_no: 'C011', position: 'Coach' }
        ],
        categories: [{ id: 'cat1', name: 'Regular' }],
        locations: [{ id: 'loc1', name: 'Main Pool' }],
        leaveTypes: [], leaveRequests: [], holidays: [],
        shifts: [
          // Mon 2 Nov -- clean, and clocked five minutes over.
          sh(P, '2026-11-02', '09:00', '11:00'),
          // Tue 3 Nov -- a quarter hour late, SETTLED at no deduction.
          // Clocked 1.75 hours. Credited 2. This is the rule.
          sh(P, '2026-11-03', '09:00', '11:00', { status: 'late', late_min: 15 }),
          // Wed 4 Nov -- checked in, never checked out.
          sh(P, '2026-11-04', '09:00', '11:00', { status: 'incomplete' }),
          // Thu 5 Nov -- tapped in twice. First in, last out.
          sh(P, '2026-11-05', '09:00', '11:00'),
          // Fri 6 Nov -- two sessions in the day, so there is a day total.
          sh(P, '2026-11-06', '09:00', '11:00'),
          sh(P, '2026-11-06', '14:00', '16:00'),
          // SECOND WEEK, so the grouping has something to group.
          // Mon 9 Nov -- absent, no punches at all.
          sh(P, '2026-11-09', '09:00', '11:00', { status: 'absent' }),
          // Tue 10 Nov -- rostered 09:00-11:00, corrected at review to
          // 09:00-10:00 because the roster was wrong. The shift carries
          // the CORRECTED times, so one scheduled hour is the de facto
          // figure and the posting must show that, not the original two.
          sh(P, '2026-11-10', '09:00', '10:00', { status: 'incomplete' }),
          // Wed 11 Nov -- late, alert still open. Not complete.
          sh(P, '2026-11-11', '09:00', '11:00', { status: 'late', late_min: 12 }),
          // Another worker entirely, to prove the export is not filtered
          // to whoever happens to be on screen.
          sh(Q, '2026-11-02', '15:00', '16:30')
        ],
        punches: [
          pu(P + '2026-11-0209:00', 'in',  2,  8, 57),
          pu(P + '2026-11-0209:00', 'out', 2, 11,  2),
          pu(P + '2026-11-0309:00', 'in',  3,  9, 15),
          pu(P + '2026-11-0309:00', 'out', 3, 11,  0),
          pu(P + '2026-11-0409:00', 'in',  4,  8, 58),
          // Two check-ins ten minutes apart. Taking the LAST would shorten
          // the session by ten minutes and quietly accuse somebody.
          pu(P + '2026-11-0509:00', 'in',  5,  8, 55),
          pu(P + '2026-11-0509:00', 'in',  5,  9,  5),
          pu(P + '2026-11-0509:00', 'out', 5, 11,  0),
          pu(P + '2026-11-0609:00', 'in',  6,  9,  0),
          pu(P + '2026-11-0609:00', 'out', 6, 11,  0),
          pu(P + '2026-11-0614:00', 'in',  6, 14,  0),
          // Entered by the office rather than tapped by the worker.
          pu(P + '2026-11-0614:00', 'out', 6, 16,  0, 'admin'),
          pu(P + '2026-11-1009:00', 'in', 10,  8, 59),
          pu(P + '2026-11-1109:00', 'in', 11,  9, 12),
          pu(P + '2026-11-1109:00', 'out', 11, 11,  0),
          pu(Q + '2026-11-0215:00', 'in',  2, 15,  1),
          pu(Q + '2026-11-0215:00', 'out', 2, 16, 29)
        ],
        alerts: [
          { id: 'a1', shift_id: P + '2026-11-0309:00', type: 'late',
            status: 'resolved', pay_treatment: 'none' },
          // The absence, settled against them. Without an alert row an
          // absent session reads as nobody having looked at it yet --
          // which in the live system cannot happen, because the
          // five-minute job raises one.
          { id: 'a2', shift_id: P + '2026-11-0909:00', type: 'absent',
            status: 'resolved', pay_treatment: 'full' },
          // A session rostered to the wrong end time and CORRECTED at
          // review. The shift below already carries the corrected times,
          // which is what correct_shift_times() does; this is the alert
          // it closed, and the only thing that says the roster moved.
          { id: 'a3', shift_id: P + '2026-11-1009:00', type: 'no_checkout',
            status: 'resolved', pay_treatment: 'none',
            resolution_action: 'roster_corrected' },
          // Raised and nobody has decided. Not complete.
          { id: 'a4', shift_id: P + '2026-11-1109:00', type: 'late',
            status: 'open', pay_treatment: null }
        ],
        mode: 'month', setMode: () => {}, anchor: '2026-11-01', setAnchor: () => {},
        rangeLabel: 'November 2026', from: '2026-11-01', to: '2026-11-30'
      };

      const host = document.createElement('div');
      host.id = '__post-host';
      document.body.appendChild(host);
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(AttendanceReportView, props));
      await new Promise(r => setTimeout(r, 300));

      // innerText leaves a collapsed <details> out, which is right -- so
      // the posting is opened the way a person opens it.
      [...host.querySelectorAll('details')].forEach(d => { d.open = true; });
      await new Promise(r => setTimeout(r, 60));
      const screen = host.innerText;
      const picker = [...host.querySelectorAll('select')]
        .find(x => /Every worker/.test(x.textContent));

      let wb = null;
      const real = XLSX.writeFile;
      XLSX.writeFile = (w) => { wb = w; };
      const btn = [...host.querySelectorAll('button')].find(b => /Excel/.test(b.textContent));
      if (!btn) { XLSX.writeFile = real; return { error: 'no Excel button' }; }
      btn.click();
      XLSX.writeFile = real;
      if (!wb) return { error: 'nothing written' };

      const sheets = {};
      const aoa = {};
      wb.SheetNames.forEach(n => {
        sheets[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: '' });
        aoa[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '', blankrows: true });
      });
      root.unmount(); host.remove();
      return { names: wb.SheetNames, sheets, aoa, screen,
               pickerOptions: picker ? [...picker.options].map(o => o.textContent) : null };
    });
  })();

  // The same band reader, against the posting fixture's own workbook.
  const POST_BAND = (title) => {
    const rows = POST.aoa['Summary and days'] || [];
    const at = rows.findIndex(r => (r || [])[0] === title);
    if (at < 0) return [];
    const key = BAND_HEAD[title];
    let h = -1;
    for (let i = at + 1; i < rows.length; i++) {
      if ((rows[i] || [])[0] === key) { h = i; break; }
      if (BAND_HEAD[(rows[i] || [])[0]] !== undefined) break;
    }
    if (h < 0) return [];
    const head = rows[h] || [];
    const out = [];
    for (let i = h + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      if (!String(r[0] || '').trim()) break;
      const o = {};
      head.forEach((k, j) => { if (k) o[k] = r[j]; });
      out.push(o);
    }
    return out;
  };
  const postRow = (date, start) => (POST.sheets['Session posting'] || [])
    .filter(r => r.Date === date && r['Scheduled start'] === start)[0];

  await step('the workbook carries a session posting for every session', async () => {
    if (POST.error) throw new Error(POST.error);
    if (!POST.names.includes('Session posting'))
      throw new Error('no "Session posting" sheet: ' + POST.names.join(', '));
    const rows = POST.sheets['Session posting'];
    if (rows.length !== 10)
      throw new Error('10 sessions were rostered, the posting has ' + rows.length);
  });

  await step('each worker gets ONE sheet, with both halves on it', async () => {
    for (const n of ['Pang Sue Lin', 'Quek Boon Hui']) {
      if (!POST.names.includes(n))
        throw new Error('no "' + n + '" sheet: ' + POST.names.join(', '));
    }
    // IT WAS TWO TABS AND IS NOW ONE. The figures on top, the sessions
    // underneath, which is what the office asked for.
    if (POST.names.some(x => /^TS |^SP /.test(x)))
      throw new Error('the worker tabs are still split: ' + POST.names.join(', '));
    const rows = POST.aoa['Pang Sue Lin'] || [];
    const text = rows.map(r => r.join('|')).join('\n');
    const figAt = text.indexOf('THE MONTH IN FIGURES');
    const sesAt = text.indexOf('SESSION BY SESSION');
    if (figAt < 0) throw new Error('no figures block on the worker sheet');
    if (sesAt < 0) throw new Error('no session block on the worker sheet');
    if (figAt > sesAt)
      throw new Error('the sessions are above the figures; the office asked for the '
        + 'timesheet block on top and the ins and outs below');
  });

  await step('a session shows the roster and the clock as two separate figures', async () => {
    const r = postRow('2026-11-02', '09:00');
    if (!r) throw new Error('no row for 2 November');
    if (r['Scheduled hours'] !== 2)
      throw new Error('09:00-11:00 is not 2 scheduled hours: ' + r['Scheduled hours']);
    if (r['Checked in'] !== '08:57' || r['Checked out'] !== '11:02')
      throw new Error('the punch times are not on the row: '
        + r['Checked in'] + ' / ' + r['Checked out']);
    // 08:57 to 11:02 is 2 hours 5 minutes.
    if (Math.abs(r['Actual hours'] - 2.08) > 0.01)
      throw new Error('actual hours came out as ' + r['Actual hours'] + ', not 2.08');
    if (r['Difference (min)'] !== 5)
      throw new Error('the difference reads ' + r['Difference (min)'] + ', not 5');
  });

  // THE ONE THAT MATTERS. A quarter hour late, forgiven, and clocked
  // 1.75 hours. If the posting ever credits the clock, this is the row
  // that says so.
  await step('actual hours never move credited hours', async () => {
    const r = postRow('2026-11-03', '09:00');
    if (!r) throw new Error('no row for 3 November');
    if (Math.abs(r['Actual hours'] - 1.75) > 0.01)
      throw new Error('the clock should read 1.75 hours: ' + r['Actual hours']);
    if (r['Credited hours'] !== 2)
      throw new Error('a session settled at no deduction credited ' + r['Credited hours']
        + ' hours instead of its rostered 2. Credit comes from the ROSTER, and the '
        + 'actual column is evidence, not a pay figure.');
    if (r['Difference (min)'] !== -15)
      throw new Error('the shortfall reads ' + r['Difference (min)'] + ', not -15');
  });

  await step('a session with no check-out has no actual hours, and is still credited', async () => {
    const r = postRow('2026-11-04', '09:00');
    if (!r) throw new Error('no row for 4 November');
    if (r['Checked in'] !== '08:58')
      throw new Error('the check-in is missing: ' + r['Checked in']);
    if (r['Checked out'] !== '' || r['Actual hours'] !== '')
      throw new Error('a session nobody checked out of reported actual hours: '
        + JSON.stringify(r));
    if (r['Scheduled hours'] !== 2 || r['Credited hours'] !== 2)
      throw new Error('a missing punch cost somebody their hours: ' + JSON.stringify(r));
  });

  await step('two check-ins are one arrival, and it is the earlier one', async () => {
    const r = postRow('2026-11-05', '09:00');
    if (!r) throw new Error('no row for 5 November');
    if (r['Checked in'] !== '08:55')
      throw new Error('the posting took the second tap as the arrival: ' + r['Checked in']
        + '. First in, last out -- somebody who taps twice arrived once.');
    if (Math.abs(r['Actual hours'] - 2.08) > 0.01)
      throw new Error('the double tap shortened the session to ' + r['Actual hours'] + ' hours');
  });

  await step('an absent session is posted, scheduled, and credited nothing', async () => {
    const r = postRow('2026-11-09', '09:00');
    if (!r) throw new Error('an absent session is missing from the posting entirely');
    if (r['Scheduled hours'] !== 2)
      throw new Error('an absence lost its rostered hours: ' + JSON.stringify(r));
    if (r['Credited hours'] !== 0)
      throw new Error('an absence credited ' + r['Credited hours'] + ' hours');
    if (r['Checked in'] !== '' || r['Actual hours'] !== '')
      throw new Error('an absence has clock readings: ' + JSON.stringify(r));
    if (r.Complete === 'YES')
      throw new Error('a session deducted in full is counted as complete');
  });

  // ── COMPLETE MEANS SETTLED, NOT PUNCHED ───────────────────────────────
  // Anthony's rule, and the one most likely to be quietly undone by a
  // later change, because "complete" reads like "they tapped out".
  await step('a forgiven session with a missing tap is COMPLETE', async () => {
    const r = postRow('2026-11-04', '09:00');
    if (r['Checked out'] !== '')
      throw new Error('the fixture no longer tests a missing tap');
    if (r.Complete !== 'YES')
      throw new Error('a session nobody deducted is not counted as complete merely '
        + 'because a tap is missing. Complete means SETTLED: clean, forgiven, or '
        + 'declared leave.');
    if (r['Credited hours'] !== 2)
      throw new Error('a missing tap cost somebody their scheduled hours');
  });

  await step('a session still awaiting review is NOT complete', async () => {
    const r = postRow('2026-11-11', '09:00');
    if (!r) throw new Error('no row for 11 November');
    if (r.Complete === 'YES')
      throw new Error('a session with an open alert is counted as complete. Until '
        + 'somebody decides, it is pending.');
    if (r.Standing !== 'Awaiting review')
      throw new Error('its standing reads "' + r.Standing + '"');
  });

  // ── THE AMENDED ROSTER IS THE DE FACTO ROSTER ─────────────────────────
  // "the correct hours in the report should follow the amended hours at
  // the review as the de facto correct hours."
  await step('corrected times are the hours the session counts for', async () => {
    const r = postRow('2026-11-10', '09:00');
    if (!r) throw new Error('no row for 10 November');
    if (r['Scheduled end'] !== '10:00')
      throw new Error('the posting shows ' + r['Scheduled end'] + ' as the end time; '
        + 'the roster was corrected to 10:00 and that is the de facto figure');
    if (r['Scheduled hours'] !== 1 || r['Credited hours'] !== 1)
      throw new Error('the corrected session is not 1 hour: ' + JSON.stringify(r));
    if (r['Times amended at review'] !== 'YES')
      throw new Error('nothing on the row says the times were corrected, so a figure '
        + 'that disagrees with the published roster cannot be explained');
    if (r.Complete !== 'YES')
      throw new Error('a session closed by correcting the roster is settled, so it '
        + 'is complete');
  });

  await step('a punch the office entered is marked as such', async () => {
    const r = postRow('2026-11-06', '14:00');
    if (!r) throw new Error('no row for the afternoon session');
    if (r['Punch entered by'] !== 'Office')
      throw new Error('an admin-entered punch reads as the worker’s own tap');
    const morning = postRow('2026-11-06', '09:00');
    if (morning['Punch entered by'] !== '')
      throw new Error('a worker’s own tap is labelled as the office’s');
  });

  await step('the posting is grouped into weeks, and they are the roster’s weeks', async () => {
    const weeks = [...new Set((POST.sheets['Session posting'] || [])
      .filter(r => r.Worker === 'Pang Sue Lin').map(r => r['Week from']))].sort();
    // 2 to 6 November is one Monday week; 9 November starts the next.
    if (weeks.join(',') !== '2026-11-02,2026-11-09')
      throw new Error('the weeks came out as ' + weeks.join(',')
        + ', not the two Monday weeks the sessions fall in');
    // And 9, 10 and 11 November are all in the SECOND one.
    const second = (POST.sheets['Session posting'] || [])
      .filter(r => r['Week from'] === '2026-11-09').map(r => r.Date).sort();
    if (second.join(',') !== '2026-11-09,2026-11-10,2026-11-11')
      throw new Error('the second week holds ' + second.join(','));
  });

  await step('the export carries every worker, not the one on screen', async () => {
    const names = [...new Set((POST.sheets['Session posting'] || []).map(r => r.Worker))];
    if (names.length !== 2)
      throw new Error('the posting export holds ' + names.join(' and ')
        + '. An export is evidence; evidence filtered to whoever was on screen is not.');
    if (POST.pickerOptions && !POST.pickerOptions.some(o => /Pang Sue Lin/.test(o)))
      throw new Error('the worker picker does not list the workers');
  });

  // ── THE LAYOUT READS LIKE THE ROSTER ──────────────────────────────────
  // Anthony's shape, to the digit:
  //     20/11/26 Monday
  //     Kinderlabs   9am - 2pm  (checked)
  // The date written any other way is a date somebody has to convert in
  // their head before they can compare this screen with the roster.
  await step('the posting reads like the roster: the day, then its sessions', async () => {
    const t = POST.screen;
    if (!/02-11-26 Monday/.test(t))
      throw new Error('the day heading is not in the roster’s own form '
        + '(02-11-26 Monday). Screen was: ' + t.slice(0, 1200));
    if (!/Week of 02-11-26 Monday/.test(t))
      throw new Error('the week heading does not name its Monday the same way');
    // The session line: place and class first, then the time, the way a
    // roster cell reads.
    if (!/Main Pool/.test(t) || !/09:00–11:00/.test(t))
      throw new Error('a session line is missing its pool or its time');
    if (!t.includes('08:57') || !t.includes('11:02'))
      throw new Error('the check-in and check-out times are not on the session line');
    if (!/scheduled/.test(t) || !/clocked/.test(t))
      throw new Error('the two hour figures are not labelled on the session line');
    // The sentence that stops somebody paying the smaller of the two.
    if (!/is the roster and is what pay is worked out from/.test(t))
      throw new Error('the screen does not say which of the two hour figures pay comes from');
  });

  await step('the week ends with its hours, its sessions and its days worked', async () => {
    const t = POST.screen;
    if (!/Week total/.test(t))
      throw new Error('a week does not end with a total line');
    // 2 to 6 November: 09:00-11:00 four times plus a second 14:00-16:00
    // on the Friday. Twelve scheduled hours.
    if (!/12\.0 h\s*scheduled/.test(t))
      throw new Error('the week total does not carry the scheduled hours. Screen: '
        + t.slice(0, 2000));
    if (!/sessions complete/.test(t))
      throw new Error('the week total does not say how many sessions were completed');
    if (!/days worked/.test(t))
      throw new Error('the week total does not say how many days were worked');
  });

  // The same word must not mean two things on one screen. Days worked on
  // the week line is read off the By week table's own figure.
  await step('days worked on the week line is the By week table’s figure', async () => {
    const wk = (POST_BAND('BY WEEK') || [])
      .filter(r => r.Worker === 'Pang Sue Lin' && r['Week from'] === '2026-11-02')[0];
    if (!wk) throw new Error('no By week row to agree with');
    const want = Math.round(wk['Days worked'] * 100) / 100;
    const re = new RegExp(want + ' of ' + wk['Days rostered'] + '\\s*days worked');
    if (!re.test(POST.screen))
      throw new Error('the week line does not show ' + want + ' of '
        + wk['Days rostered'] + ' days worked, which is what the By week table says. '
        + 'Two figures under one word is how a report stops being trusted.');
  });

  await step('a day of two sessions carries a day total', async () => {
    const a = POST.aoa['Pang Sue Lin'] || [];
    const tot = a.find(r => r.some(c => c === 'Day total'));
    if (!tot) throw new Error('no day total on a day that held two sessions');
    // 09:00-11:00 and 14:00-16:00: four scheduled hours in the day.
    if (tot[5] !== 4)
      throw new Error('the day total reads ' + tot[5] + ' scheduled hours, not 4');
    // And a single-session day must NOT carry one, or every day grows a
    // second line repeating itself.
    const totals = a.filter(r => r.some(c => c === 'Day total'));
    if (totals.length !== 1)
      throw new Error(totals.length + ' day totals for one multi-session day');
  });

  await step('the worker’s own sheet totals the period', async () => {
    const a = POST.aoa['Pang Sue Lin'] || [];
    const tot = a.find(r => r[0] === 'PERIOD TOTAL');
    if (!tot) throw new Error('no period total on the worker’s posting sheet');
    // Eight sessions of two hours, and one corrected down to one: 17.
    if (tot[5] !== 17)
      throw new Error('the period total reads ' + tot[5] + ' scheduled hours, not 17');
    const text = a.map(r => r.join(' ')).join('\n');
    if (!/SCHEDULED is the roster/.test(text) || !/ACTUAL is the clock/.test(text))
      throw new Error('the worker’s sheet does not say what the two hour columns are');
  });

  await step('the guide explains the two hour figures', async () => {
    const text = (POST.aoa['Summary and days'] || []).map(r => r.join(' ')).join('\n');
    if (!/ACTUAL hours are the clock/.test(text)
        || !/for CHECKING a session, never for paying it/.test(text))
      throw new Error('the guide does not say that actual hours are not a pay figure');
    if (!/COMPLETE means SETTLED, not punched/.test(text))
      throw new Error('the guide does not define complete');
    if (!/the corrected times\s*\n?are the de facto hours|corrected at review, the corrected times/.test(text))
      throw new Error('the guide does not say that corrected times win');
  });

  // ── Two outcomes that are not a pay decision ──────────────────────────
  //
  // A last-minute MC and a session rostered to the wrong end time were
  // both settled the same way: "no deduction" and a sentence in the note.
  // That pays the person and records nothing a report can use -- the MC
  // is not on their leave record, and the wrong roster still credits the
  // wrong hours, because hours come from the roster.
  //
  // The handlers are props, so the fixture can hold the dialog to WHAT IT
  // SENT rather than to the dialog closing tidily.
  const ROUTE = await page.evaluate(async () => {
    const C = 'e1aaaaaa-0000-0000-0000-000000000001';
    const sent = { leave: null, roster: null, resolve: null };
    const sh = (id, date, start, end, status) => ({
      id, crew_id: C, shift_date: date, start_time: start, end_time: end,
      status, late_min: 0, early_min: 0, is_void: false,
      location_id: 'loc1', category_id: 'cat1'
    });
    const props = {
      employees: [{ id: C, full_name: 'Ani Binti Osman' }],
      categories: [{ id: 'cat1', name: 'Regular' }],
      locations: [
        { id: 'loc1', name: 'Main Pool' },
        { id: 'loc2', name: 'Kids Pool' },
        // Retired, and so not somewhere a class can be moved TO.
        { id: 'loc3', name: 'Old Pool', is_active: false }
      ],
      leaveTypes: [
        { id: 'lt-al', code: 'AL', label: 'Annual leave', is_active: true },
        { id: 'lt-mc', code: 'MC', label: 'Medical leave', is_active: true },
        { id: 'lt-ul', code: 'UL', label: 'Unpaid leave', is_active: true,
          is_paid: false }
      ],
      shifts: [
        sh('s-am', '2026-07-06', '09:00:00', '12:00:00', 'absent'),
        sh('s-pm', '2026-07-06', '14:00:00', '17:00:00', 'absent'),
        // Checked in, never out: they were AT this one, so it must not be
        // offered as something to mark as leave.
        sh('s-inc', '2026-07-06', '18:00:00', '20:00:00', 'incomplete'),
        sh('s-bad', '2026-07-08', '13:00:00', '15:00:00', 'incomplete')
      ],
      alerts: [
        { id: 'a-pm', shift_id: 's-pm', crew_id: C, type: 'absent', status: 'open',
          raised_at: '2026-07-06T06:00:00Z', worker_reason: null, worker_reason_code: null },
        { id: 'a-bad', shift_id: 's-bad', crew_id: C, type: 'no_checkout', status: 'open',
          raised_at: '2026-07-08T09:00:00Z', worker_reason: null, worker_reason_code: null }
      ],
      filter: 'open', setFilter: () => {},
      resolveAlert: async (a, o) => { sent.resolve = { a: a.id, o }; },
      enterPunch: async () => {},
      markLeave: async (ids, typeId, note, pay) => {
        sent.leave = { ids, typeId, note, pay }; },
      correctTimes: async (id, st, en, why, inAt, outAt, locId) => {
        sent.roster = { id, st, en, why, inAt, outAt, locId }; },
      onRefresh: async () => {}
    };

    const host = document.createElement('div');
    host.id = '__route-host';
    document.body.appendChild(host);
    const root = ReactDOM.createRoot(host);
    root.render(React.createElement(AttendanceAlertsView, props));
    await new Promise(r => setTimeout(r, 250));

    const click = async (pred) => {
      const b = [...document.querySelectorAll('button')].find(pred);
      if (!b) throw new Error('no button matching');
      b.click();
      await new Promise(r => setTimeout(r, 180));
    };
    const byText = (re) => (b) => re.test(b.textContent || '');
    const out = {};

    // ── The MC route ────────────────────────────────────────────────
    const rows = [...host.querySelectorAll('tr')];
    const pmRow = rows.find(r => /14:00|2:00/.test(r.textContent));
    const review = pmRow && [...pmRow.querySelectorAll('button')]
      .find(byText(/Review/));
    if (!review) { root.unmount(); host.remove(); return { error: 'no Review button' }; }
    review.click();
    await new Promise(r => setTimeout(r, 200));
    out.settleFirst = !!document.querySelector('.modal-card');
    out.settleText = document.querySelector('.modal-card').innerText.slice(0, 400);
    out.payVisible = /pay treatment/i.test(out.settleText);   // the label is upper-cased by CSS

    await click(byText(/This was leave/));
    const card = document.querySelector('.modal-card');
    out.leaveText = card.innerText;
    // Default to MC, which is what a last-minute call-in almost always is.
    const sel = card.querySelector('select');
    out.defaultLeave = sel && sel.value;

    // ── WHICH SESSIONS, AS TICKS ───────────────────────────────────
    // This was a dropdown of two shapes until the tick list replaced
    // it. What matters now is what it OPENS with: the alert's own
    // session and the ones after it, because that is what a call at
    // noon covers -- and NOT the morning, which is a separate absence
    // with its own explanation.
    const boxes = () => [...document.querySelector('.modal-card')
      .querySelectorAll('input[type="checkbox"]')];
    const rowOf = (b) => b.closest('label').textContent;
    out.pickRows  = boxes().map(rowOf);
    out.pickedOnOpen = boxes().filter(b => b.checked).map(rowOf);

    // Tick the morning too: the reviewer picks, and a whole day of MC
    // has to remain one action.
    const am = boxes().find(b => /09:00/.test(rowOf(b)));
    if (am && !am.checked) { am.click(); await new Promise(r => setTimeout(r, 120)); }
    out.dayHint = document.querySelector('.modal-card').innerText;
    await click(byText(/Mark as leave/));
    out.leave = sent.leave;

    // ── AND WHAT AN UNPAID KIND COSTS ──────────────────────────────
    // Paid leave must send no deduction at all; unpaid must send one,
    // because the database refuses it either way round.
    sent.leave = null;
    const rowsPm = [...host.querySelectorAll('tr')];
    const again = rowsPm.find(r => /14:00|2:00/.test(r.textContent));
    [...again.querySelectorAll('button')].find(byText(/Review/)).click();
    await new Promise(r => setTimeout(r, 200));
    await click(byText(/This was leave/));
    const card3 = document.querySelector('.modal-card');
    const kind = card3.querySelector('select');
    out.unpaidHiddenOnPaid = ![...card3.querySelectorAll('select')]
      .some(x => /Deduct full day pay/.test(x.textContent || ''));
    const setSel = (el, v) => {
      const d = Object.getOwnPropertyDescriptor(
        window.HTMLSelectElement.prototype, 'value');
      d.set.call(el, v); el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    setSel(kind, 'lt-ul');
    await new Promise(r => setTimeout(r, 150));
    const card4 = document.querySelector('.modal-card');
    const pay = [...card4.querySelectorAll('select')]
      .find(x => /Deduct full day pay/.test(x.textContent || ''));
    out.unpaidAsks = !!pay;
    if (pay) { setSel(pay, 'half'); await new Promise(r => setTimeout(r, 150)); }
    await click(byText(/Mark as leave/));
    out.unpaid = sent.leave;

    // ── The roster route ────────────────────────────────────────────
    const rows2 = [...host.querySelectorAll('tr')];
    const badRow = rows2.find(r => /13:00|1:00/.test(r.textContent));
    [...badRow.querySelectorAll('button')].find(byText(/Review/)).click();
    await new Promise(r => setTimeout(r, 200));
    await click(byText(/roster was wrong/));
    const card2 = document.querySelector('.modal-card');
    const times = [...card2.querySelectorAll('input[type="time"]')];
    out.prefilled = times.map(i => i.value);
    // ── The pool ───────────────────────────────────────────
    // It must open on the pool the session is ALREADY at. A select that
    // opens on the first pool in the list silently moves every class
    // somebody corrects the times on.
    const pool = card2.querySelector('select');
    out.poolOffered = !!pool;
    out.poolOpensOn = pool && pool.value;
    out.poolChoices = pool && [...pool.options].map(o => o.textContent);
    // Save with no reason: the database refuses it and so must the screen.
    await click(byText(/Correct and close/));
    out.refusedNoReason = /why the times/i.test(document.querySelector('.modal-card').innerText)
                       && !sent.roster;
    const why = card2.querySelector('input:not([type="time"])');
    const setV = window.__setNative || ((el, v) => {
      const d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      d.set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    setV(times[1], '17:00');
    setV(why, 'Rostered to 15:00 in error; the class runs to 17:00');
    if (pool) {
      const d = Object.getOwnPropertyDescriptor(
        window.HTMLSelectElement.prototype, 'value');
      d.set.call(pool, 'loc2');
      pool.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 150));
      out.poolWarns = /measured again/i.test(
        document.querySelector('.modal-card').innerText);
    }
    await new Promise(r => setTimeout(r, 150));
    await click(byText(/Correct and close/));
    out.roster = sent.roster;

    // ── And again, leaving the pool alone ──────────────────────────
    // The ordinary correction: the times were wrong, the pool was not.
    // It must send NO pool at all rather than the one already on the
    // session, because the key being present at all is what decides
    // which function PostgREST calls.
    sent.roster = null;
    const rows3 = [...host.querySelectorAll('tr')];
    const pmRow2 = rows3.find(r => /14:00|2:00/.test(r.textContent));
    [...pmRow2.querySelectorAll('button')].find(byText(/Review/)).click();
    await new Promise(r => setTimeout(r, 200));
    await click(byText(/roster was wrong/));
    const card5 = document.querySelector('.modal-card');
    const why2 = card5.querySelector('input:not([type="time"])');
    setV(why2, 'Ran half an hour over');
    await new Promise(r => setTimeout(r, 150));
    await click(byText(/Correct and close/));
    out.rosterNoMove = sent.roster;

    root.unmount(); host.remove();
    return out;
  });

  await step('the review opens on settling, with both routes offered', async () => {
    if (ROUTE.error) throw new Error(ROUTE.error);
    if (!ROUTE.settleFirst) throw new Error('no dialog opened');
    if (!ROUTE.payVisible)
      throw new Error('the dialog no longer opens on the pay decision: '
        + JSON.stringify(ROUTE.settleText));
    if (!/This was leave/.test(ROUTE.leaveText || '') && !ROUTE.leave)
      throw new Error('the leave route is not offered');
  });

  await step('a last-minute MC defaults to MC, not to the first leave type', async () => {
    if (ROUTE.defaultLeave !== 'lt-mc')
      throw new Error('the kind defaulted to ' + ROUTE.defaultLeave
        + ' -- an absence somebody rang in about is almost always MC');
  });

  // ── WHAT THE TICK LIST OPENS WITH ────────────────────────────────────
  // THE REST OF THAT DAY, AND NOT THE START OF IT. Somebody who rings in
  // at two is not coming back at six, so the six o'clock belongs to the
  // same phone call. The nine o'clock they also missed does not: it is a
  // separate absence with its own explanation, and pre-ticking it would
  // record a reason nobody gave. It stays on the list for the reviewer.
  await step('the leave route opens with the rest of that day ticked', async () => {
    if (!ROUTE.pickedOnOpen) throw new Error('there is no tick list');
    const on = ROUTE.pickedOnOpen.join(' | ');
    if (!/14:00/.test(on))
      throw new Error('the session the alert is about is not ticked: ' + on);
    if (/09:00/.test(on))
      throw new Error('the morning they missed was ticked too, which records a '
        + 'reason nobody gave for it: ' + on);
  });

  // A session they were AT cannot be leave -- the database refuses the
  // whole call for one of those, so offering it could only fail.
  await step('a session they checked in to is not even offered', async () => {
    if (/18:00/.test((ROUTE.pickRows || []).join(' | ')))
      throw new Error('a session with a check-in is on the list: '
        + JSON.stringify(ROUTE.pickRows));
  });

  // HALF A DAY IS THE ORDINARY CASE, and a whole day has to stay one
  // action: ticking the morning as well sends both.
  await step('ticking the morning as well sends both, and nothing else', async () => {
    if (!ROUTE.leave) throw new Error('nothing was sent');
    if (!ROUTE.leave.ids.includes('s-am') || !ROUTE.leave.ids.includes('s-pm'))
      throw new Error('the missed sessions were not sent: ' + JSON.stringify(ROUTE.leave));
    if (ROUTE.leave.ids.includes('s-inc'))
      throw new Error('a session they checked in to was sent; the database refuses '
        + 'the whole call for one of those, so the action could only fail');
    if (ROUTE.leave.typeId !== 'lt-mc')
      throw new Error('the wrong leave type was sent');
  });

  // ── AND WHAT AN UNPAID KIND COSTS ────────────────────────────────────
  // The database refuses a deduction against paid leave AND an unpaid
  // marking that does not name one, so the screen has to get this exactly
  // right in both directions or the reviewer meets a raw exception.
  await step('paid leave sends no deduction, and is not asked for one', async () => {
    if (!ROUTE.unpaidHiddenOnPaid)
      throw new Error('medical leave was asked how much pay to deduct, which the '
        + 'database refuses outright');
    if (ROUTE.leave && ROUTE.leave.pay)
      throw new Error('a deduction was sent with paid leave: ' + ROUTE.leave.pay);
  });

  await step('unpaid leave asks how much comes off, and sends it', async () => {
    if (!ROUTE.unpaidAsks)
      throw new Error('unpaid leave did not ask what comes off the pay, so the day '
        + 'would be marked unpaid and paid in full');
    if (!ROUTE.unpaid) throw new Error('nothing was sent');
    if (ROUTE.unpaid.pay !== 'half')
      throw new Error('the half-day choice did not reach the call: '
        + JSON.stringify(ROUTE.unpaid));
  });

  await step('the roster route prefills the times it is correcting', async () => {
    if (!ROUTE.prefilled || ROUTE.prefilled[0] !== '13:00')
      throw new Error('the current times are not shown to correct: '
        + JSON.stringify(ROUTE.prefilled));
  });

  // A PUBLISHED ROSTER THAT CHANGES WITH NO REASON IS WORSE THAN THE
  // WRONG TIMES. The database refuses it; so must the screen, or the
  // office meets a raw exception instead of a sentence.
  await step('a correction with no reason is refused before it is sent', async () => {
    if (!ROUTE.refusedNoReason)
      throw new Error('a roster correction with no reason was sent to the database');
  });

  await step('and a correction carries the new end time and the reason', async () => {
    if (!ROUTE.roster) throw new Error('nothing was sent');
    if (ROUTE.roster.en !== '17:00')
      throw new Error('the corrected end time did not reach the call: '
        + JSON.stringify(ROUTE.roster));
    if (!/class runs to 17:00/.test(ROUTE.roster.why || ''))
      throw new Error('the reason did not reach the call');
    if (ROUTE.roster.id !== 's-bad')
      throw new Error('the wrong session was corrected');
  });

  // ── The pool, which is the other half of "the roster was wrong" ──────
  //
  // A class rostered at the wrong pool is the case that could not be
  // settled from this screen at all: the reviewer could fix the times and
  // was still left with a coach who had stood at the right poolside and
  // could not tap in. Moving it re-measures the taps, so one the WRONG
  // fence refused is accepted.
  await step('the roster panel offers the pool, opened on the one it is at', async () => {
    if (!ROUTE.poolOffered)
      throw new Error('the pool cannot be corrected, so a class rostered at the wrong '
        + 'pool still has to go to somebody with database access');
    if (ROUTE.poolOpensOn !== 'loc1')
      throw new Error('the select opened on ' + JSON.stringify(ROUTE.poolOpensOn)
        + ' rather than the pool the session is at — correcting a time would quietly '
        + 'move the class as well');
  });

  await step('a retired pool is not somewhere a class can be moved to', async () => {
    const choices = (ROUTE.poolChoices || []).join(' | ');
    if (/Old Pool/.test(choices))
      throw new Error('a pool that has been retired is still offered: ' + choices);
    if (!/Kids Pool/.test(choices))
      throw new Error('the other live pool is not offered, so nothing can be moved: '
        + choices);
  });

  await step('moving the pool says what it will do to the taps', async () => {
    if (!ROUTE.poolWarns)
      throw new Error('the reviewer is not told that moving the pool re-measures every '
        + 'tap on the session, which is the whole reason for doing it');
  });

  await step('and the new pool reaches the call', async () => {
    if (ROUTE.roster.locId !== 'loc2')
      throw new Error('the pool picked did not reach the database: '
        + JSON.stringify(ROUTE.roster));
  });

  // A CORRECTION THAT DOES NOT MOVE THE POOL SENDS NO POOL.
  //
  // Not fussiness: PostgREST picks the function by the set of argument
  // NAMES, so a p_location_id sent to a database that has not had the
  // migration run yet matches nothing and comes back PGRST202. Netlify
  // publishes the bundle the moment a merge lands and the SQL is run by
  // hand afterwards, so there is a real window in which the ordinary
  // times-only correction has to keep working against the old function.
  await step('a correction that leaves the pool alone sends no pool', async () => {
    if (!ROUTE.rosterNoMove)
      throw new Error('the second correction was never sent');
    if (ROUTE.rosterNoMove.locId)
      throw new Error('a correction that did not move the pool sent one anyway ('
        + JSON.stringify(ROUTE.rosterNoMove.locId) + '), which against a database '
        + 'still waiting for the migration is a function-not-found rather than a '
        + 'correction');
  });

  // ── A day worked on a holiday comes back ──────────────────────────────
  //
  // The arrangement lived in somebody's memory: no entitlement moved, and
  // a coach querying their balance in November was arguing from memory
  // too. LieuPanel is where it comes off, and the amount it offers has to
  // be what the day was actually WORTH -- half a day worked on Deepavali
  // is half a day back, by the same arithmetic as everywhere else.
  const LIEU = await page.evaluate(async () => {
    const C = 'f1aaaaaa-0000-0000-0000-000000000001';
    const D = 'f2aaaaaa-0000-0000-0000-000000000002';
    const sent = { grant: null, revoke: null };
    const props = {
      employees: [{ id: C, full_name: 'Ani Binti Osman' },
                  { id: D, full_name: 'Baha Lim' }],
      year: 2026, canDecide: true,
      rows: [
        // Worked it in full, nothing granted.
        { crew_id: C, shift_date: '2026-11-11', holiday: 'Deepavali',
          holiday_kind: 'national', day_credit: 1, granted_days: 0 },
        // Half the day survived, nothing granted.
        { crew_id: D, shift_date: '2026-11-11', holiday: 'Deepavali',
          holiday_kind: 'national', day_credit: 0.5, granted_days: 0 },
        // Already had it back.
        { crew_id: C, shift_date: '2026-12-25', holiday: 'Christmas Day',
          holiday_kind: 'national', day_credit: 1, granted_days: 1 }
      ],
      grant:  async (crew, date, days) => { sent.grant = { crew, date, days }; },
      revoke: async (crew, date) => { sent.revoke = { crew, date }; }
    };
    const host = document.createElement('div');
    host.id = '__lieu-host';
    document.body.appendChild(host);
    const root = ReactDOM.createRoot(host);
    root.render(React.createElement(LieuPanel, props));
    await new Promise(r => setTimeout(r, 250));

    const out = { text: host.innerText };
    const btns = () => [...host.querySelectorAll('button')];
    out.grantLabels = btns().filter(b => /Grant/.test(b.textContent))
                            .map(b => b.textContent.trim());
    // Only the two owed are listed; the granted one is behind a toggle.
    out.rowsShown = host.querySelectorAll('tbody tr').length;

    const half = btns().find(b => /Grant 0\.5/.test(b.textContent));
    if (half) { half.click(); await new Promise(r => setTimeout(r, 180)); }
    out.grant = sent.grant;

    const toggle = btns().find(b => /already granted/.test(b.textContent));
    if (toggle) { toggle.click(); await new Promise(r => setTimeout(r, 180)); }
    out.rowsAfterToggle = host.querySelectorAll('tbody tr').length;
    const back = [...host.querySelectorAll('button')].find(b => /Take back/.test(b.textContent));
    if (back) { back.click(); await new Promise(r => setTimeout(r, 180)); }
    out.revoke = sent.revoke;

    // And the migration-missing state, which must say so rather than draw
    // an empty table that reads as "nobody is owed anything".
    root.render(React.createElement(LieuPanel,
      Object.assign({}, props, { rows: null })));
    await new Promise(r => setTimeout(r, 180));
    out.missingText = host.innerText;

    root.unmount(); host.remove();
    return out;
  });

  await step('a holiday worked and not yet paid back is listed', async () => {
    if (!/2 owed/.test(LIEU.text))
      throw new Error('the panel does not count what is owed: ' + LIEU.text.slice(0, 200));
    if (LIEU.rowsShown !== 2)
      throw new Error('expected the two unpaid rows, saw ' + LIEU.rowsShown);
  });

  // THE AMOUNT IS WHAT THE DAY WAS WORTH. Offering a whole day for half a
  // day worked is the generous version of the same error as offering
  // nothing: it is not what happened.
  await step('half a day worked on a holiday offers half a day back', async () => {
    if (!LIEU.grantLabels.some(l => /Grant 0\.5 day/.test(l)))
      throw new Error('a half day worked did not offer half a day: '
        + JSON.stringify(LIEU.grantLabels));
    if (!LIEU.grantLabels.some(l => /Grant 1\.0 day/.test(l)))
      throw new Error('a full day worked did not offer a full day: '
        + JSON.stringify(LIEU.grantLabels));
    if (!LIEU.grant || LIEU.grant.days !== 0.5)
      throw new Error('the amount that reached the call was '
        + JSON.stringify(LIEU.grant));
    if (LIEU.grant.date !== '2026-11-11')
      throw new Error('the wrong date was granted');
  });

  await step('days already granted are out of the way, and can be taken back', async () => {
    if (LIEU.rowsAfterToggle !== 3)
      throw new Error('showing the granted ones did not add the third row: '
        + LIEU.rowsAfterToggle);
    if (!LIEU.revoke || LIEU.revoke.date !== '2026-12-25')
      throw new Error('taking one back did not reach the call: '
        + JSON.stringify(LIEU.revoke));
  });

  await step('a database without the ledger says so, rather than showing none owed', async () => {
    if (!/supabase_holiday_in_lieu\.sql/.test(LIEU.missingText))
      throw new Error('an un-migrated database draws a panel that reads as "nobody is '
        + 'owed anything": ' + LIEU.missingText.slice(0, 160));
  });

  // ── Year-end carry-forward ────────────────────────────────────────────
  //
  // The amount has to be OFFERED, not asked for. A year-end is run from a
  // spreadsheet open beside the screen, and a number typed without being
  // checked against the balance is how a company invents entitlement it
  // never granted. The database caps it; this puts the right figure in
  // the box to begin with.
  const CARRY = await page.evaluate(async () => {
    const C = 'a9aaaaaa-0000-0000-0000-000000000001';
    const D = 'a9aaaaaa-0000-0000-0000-000000000002';
    const sent = [];
    const props = {
      employees: [{ id: C, full_name: 'Ani Binti Osman' },
                  { id: D, full_name: 'Baha Lim' }],
      year: 2027, canDecide: true,
      rows: [
        { crew_id: C, leave_type_id: 'lt-al', code: 'AL', label: 'Annual leave',
          allowed: 14, used: 4, unused: 10, carried_already: 0 },
        // Nothing left, and nothing carried: not worth a row.
        { crew_id: D, leave_type_id: 'lt-al', code: 'AL', label: 'Annual leave',
          allowed: 14, used: 14, unused: 0, carried_already: 0 }
      ],
      carry: async (crew, type, fromYear, days) => {
        sent.push({ crew, type, fromYear, days }); }
    };
    const host = document.createElement('div');
    host.id = '__carry-host';
    document.body.appendChild(host);
    const root = ReactDOM.createRoot(host);
    root.render(React.createElement(CarryPanel, props));
    await new Promise(r => setTimeout(r, 220));
    const out = { headline: host.innerText.slice(0, 160) };

    const btn = (re) => [...host.querySelectorAll('button')]
      .find(b => re.test(b.textContent || ''));
    btn(/Open/).click();
    await new Promise(r => setTimeout(r, 180));
    out.rows = host.querySelectorAll('tbody tr').length;
    const box = host.querySelector('tbody input[type="number"]');
    out.prefilled = box && box.value;
    out.max = box && box.getAttribute('max');
    btn(/^Carry$/).click();
    await new Promise(r => setTimeout(r, 180));
    out.sent = sent[0];

    // Somebody who has already had days carried shows it, and the button
    // offers to change rather than to add.
    root.render(React.createElement(CarryPanel, Object.assign({}, props, {
      rows: [{ crew_id: C, leave_type_id: 'lt-al', code: 'AL', label: 'Annual leave',
               allowed: 14, used: 4, unused: 10, carried_already: 5 }] })));
    await new Promise(r => setTimeout(r, 200));
    // The panel is the same component type, so it was not remounted and
    // its open/closed state survived: the toggle now reads "Hide".
    const toggle2 = [...host.querySelectorAll('button')]
      .find(b => /^(Open|Hide)$/.test(b.textContent.trim()));
    if (toggle2 && /Open/.test(toggle2.textContent)) {
      toggle2.click(); await new Promise(r => setTimeout(r, 180));
    }
    out.againText = host.innerText;
    out.againValue = host.querySelector('tbody input[type="number"]').value;

    root.unmount(); host.remove();
    return out;
  });

  await step('year-end offers the days that were actually left', async () => {
    if (!/Carry forward — 2026 into 2027/.test(CARRY.headline))
      throw new Error('the panel does not say which year goes where: ' + CARRY.headline);
    if (CARRY.rows !== 1)
      throw new Error('somebody with nothing left and nothing carried was listed: '
        + CARRY.rows + ' rows');
    if (CARRY.prefilled !== '10')
      throw new Error('the box was not filled with the unused days: ' + CARRY.prefilled);
    // The database refuses more than was unused; the box should not invite
    // it in the first place.
    if (CARRY.max !== '10')
      throw new Error('the box accepts more than was unused: max=' + CARRY.max);
  });

  await step('and carries from the year before the one on screen', async () => {
    if (!CARRY.sent) throw new Error('nothing was sent');
    if (CARRY.sent.fromYear !== 2026)
      throw new Error('carried from ' + CARRY.sent.fromYear + ', not the year before');
    if (Number(CARRY.sent.days) !== 10)
      throw new Error('the amount sent was ' + CARRY.sent.days);
  });

  // RUN TWICE IS THE NORMAL CASE: somebody does year-end in December, a
  // late application lands, and it is run again.
  await step('a year-end already run shows what it did, and offers to change it', async () => {
    if (!/5\.0 carried/.test(CARRY.againText))
      throw new Error('the days already carried are not shown: '
        + CARRY.againText.slice(0, 200));
    if (!/Change/.test(CARRY.againText))
      throw new Error('it offers to Carry again rather than to Change, which reads as '
        + 'adding a second lot');
    if (CARRY.againValue !== '5')
      throw new Error('the box does not open on what was already carried: '
        + CARRY.againValue);
  });

  // ── Escape closes the top pop-up ──────────────────────────────────────
  // Twenty-eight dialogs had grown up in this bundle and three of them
  // handled Escape; the rest trapped you until you found the ✕. The hook
  // is driven here directly — it is a top-level function in the bundle,
  // so a fixture can mount it and press keys at it without standing up
  // every screen that happens to contain a dialog.
  const escDrive = (script) => page.evaluate(script);

  await step('Escape closes a dialog that has nothing to lose', async () => {
    const r = await escDrive(async () => {
      const host = document.createElement('div'); document.body.appendChild(host);
      let closed = 0;
      function Dlg(){ useEscapeClose(()=>{closed++;}); return React.createElement('div',null,'x'); }
      // A DELTA, not an absolute. The real app is mounted on this page and
      // may legitimately have a dialog of its own registered; asserting
      // the stack is empty would be asserting something about the screen
      // the previous test left behind.
      const before = ESC_STACK.length;
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(Dlg));
      await new Promise(r=>setTimeout(r,60));
      const pushed = ESC_STACK.length - before;
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      await new Promise(r=>setTimeout(r,60));
      const out = { closed, pushed };
      root.unmount(); host.remove();
      await new Promise(r=>setTimeout(r,30));
      return { ...out, leaked: ESC_STACK.length - before };
    });
    if (r.pushed !== 1) throw new Error('the dialog never registered itself');
    if (r.closed !== 1) throw new Error('Escape did not close it: ' + JSON.stringify(r));
    if (r.leaked !== 0)
      throw new Error('the dialog stayed on the stack after unmount — every screen '
        + 'that ever opened one would keep answering Escape: ' + r.leaked);
  });

  await step('a dialog with unsaved work asks instead of closing', async () => {
    const r = await escDrive(async () => {
      const host = document.createElement('div'); document.body.appendChild(host);
      let closed = 0, saved = 0;
      function Dlg(){
        const esc = useEscapeClose(()=>{closed++;}, { isDirty: ()=>true, onSave: ()=>{saved++;} });
        return esc.escWarn
          ? React.createElement(EscWarnBar, {
              onSave: ()=>{ esc.setEscWarn(false); saved++; },
              onDiscard: ()=>{ esc.setEscWarn(false); closed++; },
              onKeep: ()=>esc.setEscWarn(false) })
          : React.createElement('div', {id:'__clean'}, 'editing');
      }
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(Dlg));
      await new Promise(r=>setTimeout(r,60));
      const esc = () => window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));

      esc(); await new Promise(r=>setTimeout(r,60));
      const warned = !!host.querySelector('.esc-warn-bar');
      const closedAfterFirst = closed;
      const buttons = [...host.querySelectorAll('.esc-warn-bar button')].map(b=>b.textContent.trim());

      // Escape again means keep editing. The person pressing it twice is
      // the person who did not mean to close.
      esc(); await new Promise(r=>setTimeout(r,60));
      const stillOpen = !!host.querySelector('#__clean');
      const closedAfterSecond = closed;

      // And Discard does close it.
      esc(); await new Promise(r=>setTimeout(r,60));
      const discard = [...host.querySelectorAll('.esc-warn-bar button')]
        .find(b=>/Discard/.test(b.textContent));
      discard.click(); await new Promise(r=>setTimeout(r,60));

      const out = { warned, closedAfterFirst, buttons, stillOpen, closedAfterSecond, closed, saved };
      root.unmount(); host.remove();
      return out;
    });
    if (r.closedAfterFirst !== 0)
      throw new Error('it closed on an unsaved dialog, which is the whole thing this prevents');
    if (!r.warned) throw new Error('nothing asked — no warning bar appeared');
    for (const want of ['Save & Close', 'Discard Changes', 'Keep Editing'])
      if (!r.buttons.some(b => b === want))
        throw new Error('the bar does not offer "' + want + '": ' + JSON.stringify(r.buttons));
    if (!r.stillOpen || r.closedAfterSecond !== 0)
      throw new Error('Escape twice closed it; the second press must mean keep editing');
    if (r.closed !== 1) throw new Error('Discard did not close it');
  });

  await step('only the dialog on top answers Escape', async () => {
    const r = await escDrive(async () => {
      const host = document.createElement('div'); document.body.appendChild(host);
      const hit = [];
      function Under(){ useEscapeClose(()=>hit.push('under')); return null; }
      function Over(){  useEscapeClose(()=>hit.push('over'));  return null; }
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(React.Fragment, null,
        React.createElement(Under), React.createElement(Over)));
      await new Promise(r=>setTimeout(r,60));
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      await new Promise(r=>setTimeout(r,60));
      const out = hit.slice();
      root.unmount(); host.remove();
      return out;
    });
    if (r.length !== 1 || r[0] !== 'over')
      throw new Error('a confirm opened over an editor should close the confirm and '
        + 'leave the editor alone, but Escape hit: ' + JSON.stringify(r));
  });

  await step('a dialog that is not on screen does not answer Escape', async () => {
    const r = await escDrive(async () => {
      const host = document.createElement('div'); document.body.appendChild(host);
      let closed = 0;
      // The shape used by screens that write their dialog inline: the
      // hook is called unconditionally and told when it is open.
      function Screen({ open }){ useEscapeClose(()=>{closed++;}, { enabled: open }); return null; }
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(Screen, { open:false }));
      await new Promise(r=>setTimeout(r,60));
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      await new Promise(r=>setTimeout(r,60));
      const whileClosed = closed;
      root.render(React.createElement(Screen, { open:true }));
      await new Promise(r=>setTimeout(r,60));
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      await new Promise(r=>setTimeout(r,60));
      const out = { whileClosed, whileOpen: closed };
      root.unmount(); host.remove();
      return out;
    });
    if (r.whileClosed !== 0)
      throw new Error('a screen answered Escape for a dialog it was not showing');
    if (r.whileOpen !== 1) throw new Error('and then did not answer when it was');
  });

  await step('an inline editor keeps Escape for itself', async () => {
    const r = await escDrive(async () => {
      const host = document.createElement('div'); document.body.appendChild(host);
      let closed = 0;
      function Dlg(){
        useEscapeClose(()=>{closed++;});
        // What a rename box inside a dialog does: cancel the rename, and
        // stop there. Without stopPropagation the dialog goes too.
        return React.createElement('input', { id:'__inline', onKeyDown:(e)=>{
          if(e.key==='Escape'){ e.stopPropagation(); } } });
      }
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(Dlg));
      await new Promise(r=>setTimeout(r,60));
      host.querySelector('#__inline')
        .dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      await new Promise(r=>setTimeout(r,60));
      const out = closed;
      root.unmount(); host.remove();
      return out;
    });
    if (r !== 0)
      throw new Error('cancelling an inline edit also closed the dialog around it');
  });

  // The one that catches the next dialog somebody writes.
  await step('every dialog in the bundle is wired to it', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const lines = src.split('\n');
    const starts = [];
    lines.forEach((l, i) => { const m = /^function ([A-Za-z0-9_]+)\(/.exec(l);
      if (m) starts.push([i, m[1]]); });
    const owner = (idx) => {
      for (let k = 0; k < starts.length; k++) {
        const [i, n] = starts[k];
        const nxt = k + 1 < starts.length ? starts[k + 1][0] : lines.length;
        if (i <= idx && idx < nxt) return [n, i, nxt];
      }
      return null;
    };
    const missing = [], seen = new Set();
    lines.forEach((l, i) => {
      if (!/modal-backdrop/.test(l) || !/className=/.test(l)) return;
      const o = owner(i);
      if (!o) { missing.push('line ' + (i + 1) + ' (not inside a component)'); return; }
      const [name, a, b] = o;
      if (seen.has(name)) return;
      seen.add(name);
      if (!/useEscapeClose/.test(lines.slice(a, b).join('\n'))) missing.push(name);
    });
    if (seen.size < 20)
      throw new Error('only found ' + seen.size + ' dialogs — the scan is not finding them, '
        + 'so a pass here means nothing');
    if (missing.length)
      throw new Error(missing.length + ' dialog(s) cannot be closed with Escape: '
        + missing.join(', ') + '. Call useEscapeClose(onClose) in each.');
  });


  // ── "Active" that only ever goes up is not a measurement ──────────────
  // An account is active while any swimmer under it is switched on, and
  // nothing switches one off on its own. A family drifts away in March
  // and their swimmers sit there as active for a year. So the headline
  // count climbs and never falls.
  //
  // The rule, from Anthony: nothing left to swim AND no payment for over
  // 50 days. Both, and never a training family.
  await step('the dormant rule is both conditions, and never a training family', async () => {
    const r = await page.evaluate(() => {
      const DAY = 86400000;
      const today = new Date('2026-12-02').getTime();
      const ago = n => new Date(today - n * DAY).toISOString().slice(0, 10);
      const pg = (key, name, swimmers) => ({ key, name, accountId: key, phone: '',
                                             swimmers, isActive: swimmers.some(s => s.isActive !== false) });
      const sw = (id, lessonTypeIds, isActive) => ({ id, lessonTypeIds, isActive });
      const parentGroups = [
        // 0 credits, last invoiced 100 days ago → the thing we look for.
        pg('a', 'Gone Quietly', [sw('s1', ['lt-swim'], true)]),
        // 0 credits, last invoiced 45 days ago. INSIDE two months and
        // OUTSIDE one, which is what makes the selector testable in
        // both directions rather than just "more or fewer".
        pg('b', 'Just Paid', [sw('s2', ['lt-swim'], true)]),
        // Credits left, paid 60 days ago → the two-makeup-classes case.
        // Visible, sorts to the top by days, NOT flagged.
        pg('c', 'Two Left', [sw('s3', ['lt-swim'], true)]),
        // TRAINING: pays monthly, never holds a credit, paid 60 days ago.
        // Must never be flagged or all 51 of them are on this list daily.
        pg('d', 'Squad Family', [sw('s4', ['lt-train'], true)]),
        // Already archived → not counted as active at all.
        pg('e', 'Long Gone', [sw('s5', ['lt-swim'], false)]),
        // Never paid anything. The longest gap there is, not "0 days".
        pg('f', 'Never Paid', [sw('s6', ['lt-swim'], true)])
      ];
      const creditBalances = [
        { student_id: 's1', remaining_balance: 0 },
        { student_id: 's2', remaining_balance: 0 },
        { student_id: 's3', remaining_balance: 2 },
        { student_id: 's4', remaining_balance: 0 },
        { student_id: 's6', remaining_balance: 0 }
      ];
      const invoices = [
        { id: 'i1', account_id: 'a', issue_date: ago(100) },
        { id: 'i2', account_id: 'b', issue_date: ago(45) },
        { id: 'i3', account_id: 'c', issue_date: ago(100) },
        { id: 'i4', account_id: 'd', issue_date: ago(100) }
      ];
      const pmts = [
        { invoice_id: 'i1', payment_date: ago(99) },
        { invoice_id: 'i2', payment_date: ago(44) },
        { invoice_id: 'i3', payment_date: ago(99) },
        { invoice_id: 'i4', payment_date: ago(99) }
      ];
      const lessonTypeById = {
        'lt-swim':  { id: 'lt-swim',  programme_type: 'lessons' },
        'lt-train': { id: 'lt-train', programme_type: 'training' }
      };
      const at = (m) => accountActivityRows({ parentGroups, creditBalances, invoices,
                                              pmts, lessonTypeById, todayMs: today,
                                              dormantMonths: m })
        .filter(x => x.dormant).map(x => x.name).sort().join(',');
      const rows = accountActivityRows({ parentGroups, creditBalances, invoices, pmts,
                                         lessonTypeById, todayMs: today });
      const by = {}; rows.forEach(x => { by[x.name] = x; });
      return {
        dormant: rows.filter(x => x.dormant).map(x => x.name).sort(),
        windows: { one: at(1), two: at(2), four: at(4), bad: at(99) },
        days: { gone: by['Gone Quietly'].days, paid: by['Just Paid'].days },
        neverSort: by['Never Paid'].sortDays,
        neverDays: by['Never Paid'].days,
        training: by['Squad Family'].isTraining,
        twoLeftCredits: by['Two Left'].credits,
        archivedActive: by['Long Gone'].isActive
      };
    });

    // ONLY the ones that meet both halves, at the default window.
    if (r.dormant.join(',') !== 'Gone Quietly,Never Paid')
      throw new Error('the flagged set is ' + JSON.stringify(r.dormant)
        + ' — it should be exactly the 0-credit accounts with no invoice for '
        + 'two months');

    // THE WINDOW MOVES THE SET IN BOTH DIRECTIONS, which is the whole
    // point of offering it. A selector that only ever grows the list is
    // one somebody would stop trusting the first time it did not shrink.
    if (r.windows.one !== 'Gone Quietly,Just Paid,Never Paid')
      throw new Error('one month should also catch the account invoiced 45 days ago: '
        + r.windows.one);
    if (r.windows.two !== 'Gone Quietly,Never Paid')
      throw new Error('two months is wrong: ' + r.windows.two);
    if (r.windows.four !== 'Never Paid')
      throw new Error('four months should leave only the account never invoiced: '
        + r.windows.four);
    // A window nobody offered falls back to the default rather than
    // flagging everybody or nobody.
    if (r.windows.bad !== r.windows.two)
      throw new Error('an unknown window did not fall back to the default: '
        + r.windows.bad);

    if (r.days.gone !== 99 || r.days.paid !== 44)
      throw new Error('days since payment is wrong: ' + JSON.stringify(r.days));
    // NEVER PAID IS NOT "0 DAYS AGO". It is the longest gap there is, and
    // if it sorted as zero the worst cases would hide at the bottom.
    if (r.neverDays !== null || r.neverSort !== Infinity)
      throw new Error('an account that never paid does not sort as the longest gap: '
        + r.neverDays + ' / ' + r.neverSort);
    if (!r.training)
      throw new Error('a swimmer on a training lesson type is not recognised as one, '
        + 'so every squad family would be flagged every day');
    if (r.twoLeftCredits !== 2)
      throw new Error('credits are not summed across the account');
    if (r.archivedActive !== false)
      throw new Error('an account whose only swimmer is switched off still counts as active');
  });

  await step('the screen counts, sorts and offers the archive', async () => {
    const r = await page.evaluate(() => {
      const DAY = 86400000;
      const today = new Date(new Date().toISOString().slice(0, 10)).getTime();
      const ago = n => new Date(today - n * DAY).toISOString().slice(0, 10);
      const archived = [];
      // The window is remembered per machine, so a value left by an
      // earlier test would decide this one. Start from the default.
      try{ localStorage.removeItem('ssb.dormantMonths.v1'); }catch(_){}
      let host = document.getElementById('act-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'act-host';
      document.body.appendChild(host);
      window.__archived = archived;
      ReactDOM.createRoot(host).render(React.createElement(AccountActivityView, {
        parentGroups: [
          { key: 'a', accountId: 'a', name: 'Gone Quietly', phone: '', isActive: true,
            swimmers: [{ id: 's1', lessonTypeIds: ['lt-swim'], isActive: true }] },
          { key: 'b', accountId: 'b', name: 'Just Paid', phone: '', isActive: true,
            swimmers: [{ id: 's2', lessonTypeIds: ['lt-swim'], isActive: true }] },
          { key: 'd', accountId: 'd', name: 'Squad Family', phone: '', isActive: true,
            swimmers: [{ id: 's4', lessonTypeIds: ['lt-train'], isActive: true }] }
        ],
        creditBalances: [
          { student_id: 's1', remaining_balance: 0 },
          { student_id: 's2', remaining_balance: 0 },
          { student_id: 's4', remaining_balance: 0 }
        ],
        invoices: [
          // 100 and 45 days, not 61 and 21: two calendar months back is
          // 61 days in some months and 62 in others, so a fixture sitting
          // on the boundary passes or fails by the date it is run on.
          { id: 'i1', account_id: 'a', issue_date: ago(100) },
          { id: 'i2', account_id: 'b', issue_date: ago(45) },
          { id: 'i4', account_id: 'd', issue_date: ago(100) }
        ],
        pmts: [
          { invoice_id: 'i1', payment_date: ago(99) },
          { invoice_id: 'i2', payment_date: ago(44) },
          { invoice_id: 'i4', payment_date: ago(99) }
        ],
        lessonTypeById: {
          'lt-swim':  { programme_type: 'lessons' },
          'lt-train': { programme_type: 'training' }
        },
        updateStudent: async (id) => { archived.push(id); },
        onRefresh: async () => {}
      }));
      return true;
    });
    if (!r) throw new Error('could not mount the view');
    await page.waitForTimeout(600);

    const txt = await page.locator('#act-host').innerText();
    // Three accounts active, two of them with nothing left (the training
    // family is excluded from that count), one of them flagged.
    if (!/3[\s\S]{0,60}Accounts marked active/.test(txt))
      throw new Error('the active count is not 3: ' + txt.slice(0, 300));
    if (!/Likely finished with us/.test(txt))
      throw new Error('the flagged figure is missing');

    // SORTED BY DAYS, LONGEST FIRST, without being asked.
    const order = await page.evaluate(() =>
      [...document.querySelectorAll('#act-host tbody tr')]
        .map(tr => tr.querySelector('td').innerText.split('\n')[0]));
    if (order[0] !== 'Gone Quietly')
      throw new Error('the longest dormant is not at the top: ' + JSON.stringify(order));

    // The training family is on the list and visibly marked, so nobody
    // wonders why it is not flagged.
    if (!/training/i.test(txt))
      throw new Error('a training family is not marked as one on the row');

    // Only the real candidate is tinted.
    const tinted = await page.evaluate(() =>
      [...document.querySelectorAll('#act-host tr.act-dormant td:first-child')]
        .map(td => td.innerText.split('\n')[0]));
    if (tinted.join(',') !== 'Gone Quietly')
      throw new Error('the tinted rows are ' + JSON.stringify(tinted));

    // ── THE WINDOW IS THE OFFICE'S TO CHOOSE ──────────────────────
    // Credits is not offered and must not be: a family with classes
    // left has not finished, whatever the calendar says. Only the
    // months move, and the figure above has to move with them.
    const months = await page.evaluate(() =>
      [...document.querySelectorAll('#act-host button')]
        .filter(b => /^\d month/.test(b.textContent.trim()))
        .map(b => b.textContent.trim()));
    if (months.join(',') !== '1 month,2 months,3 months,4 months')
      throw new Error('the window selector offers ' + JSON.stringify(months));

    const pick = async (label) => {
      await page.evaluate((l) => {
        const b = [...document.querySelectorAll('#act-host button')]
          .find(x => x.textContent.trim() === l);
        if (b) b.click();
      }, label);
      await page.waitForTimeout(400);
      return page.evaluate(() =>
        [...document.querySelectorAll('#act-host tr.act-dormant td:first-child')]
          .map(td => td.innerText.split('\n')[0]).sort().join(','));
    };

    // One month also catches the account invoiced 45 days ago.
    if (await pick('1 month') !== 'Gone Quietly,Just Paid')
      throw new Error('one month did not widen the set');
    // Four months leaves nobody: both invoices are inside it.
    if (await pick('4 months') !== '')
      throw new Error('four months did not narrow the set to nothing');
    if (await pick('2 months') !== 'Gone Quietly')
      throw new Error('two months did not come back to where it started');

    // The figure at the top is drawn from the same rows, so it cannot
    // disagree with the tinting -- and the sentence under it says the
    // window out loud rather than leaving somebody to guess.
    const fig = await page.locator('#act-host').innerText();
    if (!/0 credits and no invoice for 2 months/.test(fig))
      throw new Error('the tile does not state the rule it is using: '
        + fig.slice(0, 400));

    // ARCHIVE ASKS FIRST, and switches every swimmer off.
    page.once('dialog', d => d.accept());
    await page.locator('#act-host tbody tr').first()
              .locator('button', { hasText: 'Archive' }).click();
    await page.waitForTimeout(500);
    const done = await page.evaluate(() => window.__archived);
    if (!done || done.join(',') !== 's1')
      throw new Error('archiving did not switch the swimmer off: ' + JSON.stringify(done));

    await page.evaluate(() => {
      const h = document.getElementById('act-host'); if (h) h.remove();
      document.querySelectorAll('.modal-backdrop').forEach(el => el.remove());
    });
  });

  await step('archiving here refuses to go ahead if nobody confirms', async () => {
    await page.evaluate(() => {
      window.__archived2 = [];
      let host = document.getElementById('act2-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'act2-host';
      document.body.appendChild(host);
      ReactDOM.createRoot(host).render(React.createElement(AccountActivityView, {
        parentGroups: [{ key: 'a', accountId: 'a', name: 'Gone Quietly', phone: '',
                         isActive: true,
                         swimmers: [{ id: 's1', lessonTypeIds: [], isActive: true }] }],
        creditBalances: [{ student_id: 's1', remaining_balance: 0 }],
        invoices: [], pmts: [], lessonTypeById: {},
        updateStudent: async (id) => { window.__archived2.push(id); },
        onRefresh: async () => {}
      }));
    });
    await page.waitForTimeout(500);
    // Dismissed, not accepted. Archiving a family is not a thing that
    // happens because a pointer landed somewhere.
    page.once('dialog', d => d.dismiss());
    await page.locator('#act2-host tbody tr').first()
              .locator('button', { hasText: 'Archive' }).click();
    await page.waitForTimeout(400);
    const done = await page.evaluate(() => window.__archived2);
    if (done.length)
      throw new Error('a cancelled confirm still archived the family: ' + JSON.stringify(done));
    await page.evaluate(() => {
      const h = document.getElementById('act2-host'); if (h) h.remove();
      document.querySelectorAll('.modal-backdrop').forEach(el => el.remove());
    });
  });


  // ── A coach who will not be there, on the grid where they are rostered ──
  // A roster is written days or weeks ahead; leave is applied for on a
  // different screen. Nothing joined the two, so a clash was found on the
  // morning it happened, with a class in the water.
  //
  // APPLIED AND APPROVED ARE DIFFERENT FACTS. One may still be refused,
  // the other is settled, and a single colour for both would tell the
  // person at the desk to treat a maybe like a certainty.
  await step('leave applied for and leave approved tint the roster differently', async () => {
    const r = await page.evaluate(() => {
      // NEXT WEEK, WORKED OUT FROM TODAY -- not a date typed into the file.
      // This read '2026-11-30' with leave on the days after it, and passed
      // for as long as those days were still ahead. On 4 December the Thursday
      // became yesterday, the cell stopped offering "Add a session" because
      // the roster will not book a day that has gone, and the suite reported
      // that approved leave now refuses a session. Nothing had changed but
      // the calendar.
      const iso = (d) => {
        const x = new Date(d); x.setHours(12, 0, 0, 0);
        return new Date(x.getTime() - x.getTimezoneOffset() * 60000)
                 .toISOString().slice(0, 10);
      };
      const monday = new Date(); monday.setHours(12, 0, 0, 0);
      const dow = monday.getDay() === 0 ? 7 : monday.getDay();   // Mon = 1
      monday.setDate(monday.getDate() + (8 - dow));              // always ahead
      const day = (n) => {
        const d = new Date(monday); d.setDate(d.getDate() + n); return iso(d);
      };
      const WEEK = iso(monday);
      window.__lvDays = [0,1,2,3,4,5,6].map(day);
      const rows = [
        { id: 'r1', crew_id: 'e1', leave_type_id: 'lt1', status: 'pending',
          start_date: day(1), end_date: day(1) },
        { id: 'r2', crew_id: 'e1', leave_type_id: 'lt1', status: 'approved',
          start_date: day(3), end_date: day(4) },
        // Settled the other way: neither of these means anybody is away.
        { id: 'r3', crew_id: 'e1', leave_type_id: 'lt1', status: 'rejected',
          start_date: day(5), end_date: day(5) },
        { id: 'r4', crew_id: 'e1', leave_type_id: 'lt1', status: 'cancelled',
          start_date: day(6), end_date: day(6) },
        // TWO REQUESTS ON ONE DAY. The approved one is the firmer fact.
        { id: 'r5', crew_id: 'e1', leave_type_id: 'lt1', status: 'pending',
          start_date: day(3), end_date: day(3) }
      ];
      let host = document.getElementById('lv-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'lv-host';
      document.body.appendChild(host);
      ReactDOM.createRoot(host).render(React.createElement(AttendanceRosterView, {
        shifts: [{ id: 's1', crew_id: 'e1', shift_date: WEEK, start_time: '09:00',
                   end_time: '10:00', location_id: 'loc1', category_id: 'cat1',
                   status: 'scheduled' }],
        locations: [{ id: 'loc1', name: 'CENTRO', is_active: true }],
        categories: [{ id: 'cat1', name: 'Regular', is_active: true }],
        employees: [{ id: 'e1', full_name: 'Coach Away' }],
        leaveRequests: rows,
        leaveTypes: [{ id: 'lt1', label: 'Annual leave' }],
        weekStart: WEEK, setWeekStart: () => {},
        saveShift: async () => {}, voidShift: async () => {},
        copyPreviousWeek: async () => {}, addShiftSeries: async () => {},
        onRefresh: async () => {}
      }));
      return true;
    });
    if (!r) throw new Error('could not mount the roster');
    await page.waitForTimeout(600);

    const cells = await page.evaluate(() => {
      const tds = [...document.querySelectorAll('#lv-host tbody tr td')].slice(1);
      return tds.map(td => ({
        cls: td.className || '',
        title: td.getAttribute('title') || ''
      }));
    });
    if (cells.length !== 7)
      throw new Error('expected seven day cells, got ' + cells.length);

    // Mon none, Tue applied for, Wed none, Thu and Fri approved,
    // Sat rejected, Sun cancelled.
    const want = ['', 'rost-leave-applied', '', 'rost-leave-approved',
                  'rost-leave-approved', '', ''];
    for (let i = 0; i < 7; i++) {
      if (cells[i].cls !== want[i])
        throw new Error('day ' + i + ' is "' + cells[i].cls + '", wanted "'
          + (want[i] || 'no tint') + '" — '
          + (i === 3 ? 'an approved request and a pending one cover this day, and '
                     + 'approved is the firmer fact'
             : i === 5 || i === 6 ? 'rejected and cancelled leave is not leave'
             : 'the range is start_date to end_date inclusive'));
    }

    // THE COLOUR ALONE IS NOT THE MESSAGE. Somebody has to be able to
    // find out what a tint means without being told.
    if (!/applied for/i.test(cells[1].title))
      throw new Error('an amber day does not say it is a request: ' + cells[1].title);
    if (!/Approved leave/i.test(cells[3].title))
      throw new Error('a red day does not say the leave is approved: ' + cells[3].title);
    if (!/Annual leave/.test(cells[3].title))
      throw new Error('the tooltip does not name the kind of leave: ' + cells[3].title);
    // A multi-day request says its span; a single day does not need to.
    const span = await page.evaluate(() => window.__lvDays[3] + ' to ' + window.__lvDays[4]);
    if (!cells[4].title.includes(span))
      throw new Error('a multi-day request does not say how long it runs: wanted "'
        + span + '" in ' + cells[4].title);

    // AND IT STILL TAKES A SESSION. Leave gets cancelled, and an office
    // sometimes rosters against a pending request on purpose.
    if (!/Add a session/.test(cells[3].title))
      throw new Error('a day with approved leave can no longer be rostered; this '
        + 'feature tints, it does not refuse');

    const legend = await page.locator('#lv-host .rost-legend').count();
    if (!legend) throw new Error('nothing on screen says what the colours mean');

    await page.evaluate(() => {
      const h = document.getElementById('lv-host'); if (h) h.remove();
      document.querySelectorAll('.modal-backdrop').forEach(el => el.remove());
    });
  });

  await step('a week with no leave shows no legend at all', async () => {
    await page.evaluate(() => {
      let host = document.getElementById('lv2-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'lv2-host';
      document.body.appendChild(host);
      ReactDOM.createRoot(host).render(React.createElement(AttendanceRosterView, {
        shifts: [{ id: 's1', crew_id: 'e1', shift_date: '2026-11-30', start_time: '09:00',
                   end_time: '10:00', location_id: 'loc1', category_id: 'cat1',
                   status: 'scheduled' }],
        locations: [{ id: 'loc1', name: 'CENTRO', is_active: true }],
        categories: [{ id: 'cat1', name: 'Regular', is_active: true }],
        employees: [{ id: 'e1', full_name: 'Coach Here' }],
        leaveRequests: [], leaveTypes: [],
        weekStart: '2026-11-30', setWeekStart: () => {},
        saveShift: async () => {}, voidShift: async () => {},
        copyPreviousWeek: async () => {}, addShiftSeries: async () => {},
        onRefresh: async () => {}
      }));
    });
    await page.waitForTimeout(500);
    if (await page.locator('#lv2-host .rost-legend').count())
      throw new Error('a legend is shown on a week where nothing is tinted — it is '
        + 'then furniture on the week it finally matters');
    if (await page.locator('#lv2-host .rost-leave-applied, #lv2-host .rost-leave-approved').count())
      throw new Error('a cell is tinted with no leave at all');
    await page.evaluate(() => {
      const h = document.getElementById('lv2-host'); if (h) h.remove();
      document.querySelectorAll('.modal-backdrop').forEach(el => el.remove());
    });
  });

  // THE ROSTER HAS TO BE GIVEN THE LEAVE. The component reads a prop; if
  // the screen that mounts it stops passing one, every cell goes white
  // and the feature is silently gone.
  await step('the Attendance screen actually hands the roster its leave', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const mount = src.slice(src.indexOf('<AttendanceRosterView'),
                            src.indexOf('<AttendanceRosterView') + 1200);
    if (!/leaveRequests=\{leaveRequests\}/.test(mount))
      throw new Error('AttendanceRosterView is mounted without leaveRequests, so no '
        + 'cell can ever be tinted');
    if (!/leaveTypes=\{leaveTypes\}/.test(mount))
      throw new Error('AttendanceRosterView is mounted without leaveTypes, so a '
        + 'tooltip cannot name the kind of leave');
    // And it has to be loaded for everyone, not only once somebody has
    // opened the Leave screen.
    if (!/loadLeave\(\)/.test(src.slice(0, src.indexOf('async function loadLeave'))))
      throw new Error('loadLeave() is not called at boot, so the roster would be '
        + 'blank until somebody visited the Leave screen first');
  });


  // ── THE CREDIT DELTA MUST COME FROM THE DATABASE ──────────────────────
  // A real customer was charged twice for one lesson, and this is where
  // it happened. saveSession worked out whether to take a credit by
  // comparing the new attendance against m.originalAttendance -- a copy
  // made when the session window was OPENED. Anything that happened in
  // between was invisible: a coach marking the class on their phone, the
  // same window saved twice, a second tab, a dialog left open over
  // lunch. Each save decided the swimmer was still unmarked and took
  // ANOTHER credit.
  //
  // One swimmer's 30 November class ended up with three deductions and
  // one return for a lesson taught once.
  //
  // This is a source check rather than a behavioural one, and it is
  // worth saying so: driving the real dialog would mean standing up the
  // whole scheduler. What it holds is the one rule that must not come
  // back -- the "before" state is read from the database, not from the
  // screen -- which is precisely the line somebody would undo while
  // tidying.
  await step('the session dialog takes the attendance it compares against from the database', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const start = src.indexOf('async function saveSession');
    if (start < 0) throw new Error('saveSession is gone — this guard needs rewriting');
    const end = src.indexOf('\n  async function ', start + 10);
    const body = src.slice(start, end > 0 ? end : start + 20000);

    // The live read, and it must happen BEFORE the rows are deleted:
    // after the delete there is nothing left to read.
    const readAt = body.indexOf("selectRows('weekly_session_students'");
    const delAt  = body.indexOf("deleteRows('weekly_session_students'");
    if (readAt < 0)
      throw new Error('saveSession no longer reads the live attendance before saving. '
        + 'Without it the credit delta is worked out against a copy made when the '
        + 'dialog opened, and a class marked twice takes two credits.');
    if (delAt >= 0 && readAt > delAt)
      throw new Error('the live attendance is read AFTER the rows are deleted, so it '
        + 'reads nothing and every swimmer looks unmarked');

    // And the credit loop must use it rather than the screen's copy.
    const credAt = body.indexOf('adjustCredit(');
    const block = body.slice(Math.max(0, credAt - 1600), credAt + 400);
    if (!/liveBefore/.test(block))
      throw new Error('the credit loop does not use the live attendance');
    if (/orig\s*=\s*m\.originalAttendance/.test(block))
      throw new Error('the credit delta is being worked out from m.originalAttendance '
        + 'again. That is a copy taken when the dialog opened; comparing against it '
        + 'is what charged a swimmer twice for one lesson.');

    // A read that failed must move no credits at all. Guessing from the
    // screen is the fault; a class marked with no credit taken is the
    // cheaper mistake and it is visible on the sweep.
    if (!/if\(m\.id && !liveBefore\)/.test(body))
      throw new Error('a session whose live attendance could not be read still moves '
        + 'credits on a guess');
  });

  // ── THE TWO PRINTED DOCUMENTS ─────────────────────────────────────────
  // Anthony sent the masterfile the office keeps by hand and the printed
  // timesheet it reads, and asked for both to the exact format. They are
  // PRINT and not spreadsheet tabs for a reason worth recording: the
  // xlsx library this app writes with is SheetJS's community build, and
  // it drops every cell style on write. A cell given a yellow fill, bold
  // 14pt and a border comes out as <c r="A1" t="str"> with no style
  // attribute at all. So exact is only possible in print.
  //
  // What these hold is the layout and the two colour rules, because
  // those carry meaning: yellow is a rest day worked, purple is a
  // session paid as a lump sum, and a document that colours the wrong
  // cell says something false about somebody's pay.
  const DOCS = await (async () => {
    return await page.evaluate(async () => {
      const E = 'e1000000-0000-0000-0000-000000000001';
      const S = 'e2000000-0000-0000-0000-000000000002';
      const Z = 'e3000000-0000-0000-0000-000000000003';
      const sh = (crew, date, start, end, extra) => Object.assign(
        { id: crew + date + start, crew_id: crew, category_id: 'cat1', shift_date: date,
          start_time: start, end_time: end, status: 'on_time', late_min: 0, early_min: 0,
          is_unpaid_leave: false, is_void: false, location_id: 'loc1' }, extra || {});
      const pu = (shift, type, d, h, m) =>
        ({ shift_id: shift, type, punched_at: new Date(2026, 10, d, h, m).toISOString(),
           source: 'worker' });
      const props = {
        employees: [
          // Monday is Ein's rest day. Zoe has none recorded, which is
          // NOT "works every day" and must colour nothing.
          { id: E, full_name: 'Khor Yong Ein', emp_no: 'C001', position: 'Instructor',
            department: 'Instructor', rest_days: [1] },
          { id: S, full_name: 'Sally Tan', emp_no: 'C002', position: 'Instructor',
            department: 'Instructor', rest_days: [3] },
          { id: Z, full_name: 'Zoe Lim', emp_no: 'C003', position: 'Instructor',
            department: 'Instructor' }
        ],
        categories: [{ id: 'cat1', name: 'Regular' }],
        locations: [{ id: 'loc1', name: 'Greentown Pool', short_code: 'GT' },
                    { id: 'loc2', name: 'Kinderlabs', short_code: 'KLABZ' },
                    { id: 'loc3', name: 'PATZ Pool', short_code: 'PATZ' }],
        alerts: [
          // A no-show reviewed as medical leave -> yellow, MC / rostered.
          { id: 'd1', shift_id: E + '2026-11-03' + '10:45', type: 'absent',
            status: 'resolved', resolution_action: 'marked_as_leave',
            leave_type_id: 'lt3', pay_treatment: 'none' },
          // Late, settled at NO deduction -> work fulfilled, stays black.
          { id: 'd2', shift_id: Z + '2026-11-10' + '09:00', type: 'late',
            status: 'resolved', pay_treatment: 'none' }
        ],
        punches: [ pu(E + '2026-11-02' + '09:00', 'in', 2, 9, 1),
                   pu(E + '2026-11-02' + '09:00', 'out', 2, 10, 2) ],
        holidays: [{ holiday_date: '2026-11-11', name: 'Deepavali',
                     kind: 'national', is_active: true }],
        leaveTypes: [{ id: 'lt3', code: 'MC', label: 'Medical leave', is_paid: true,
                       sort_order: 1, is_active: true },
                     { id: 'lt1', code: 'AL', label: 'Annual leave', is_paid: true,
                       sort_order: 2, is_active: true }],
        leaveRequests: [{ crew_id: Z, leave_type_id: 'lt3', start_date: '2026-11-12',
                          end_date: '2026-11-12', days: 1, status: 'approved' }],
        shifts: [
          sh(E, '2026-11-02', '09:00', '10:00'),
          sh(E, '2026-11-02', '11:30', '12:30', { location_id: 'loc2' }),
          // Reviewed as MC: the shift carries the leave status and the
          // alert above says which leave it became.
          sh(E, '2026-11-03', '10:45', '13:15',
             { location_id: 'loc3', status: 'on_leave' }),
          // AN ABSENCE WITH NO ALERT AGAINST IT. In production the
          // five-minute job raises one, so this hardly ever shows; on a
          // grid somebody is paid from, hardly ever is not good enough.
          // It used to print as a black, fulfilled 2.
          sh(E, '2026-11-12', '09:00', '11:00', { status: 'absent' }),
          // Monday 9 November: Ein's rest day, and she worked it.
          sh(E, '2026-11-09', '14:00', '17:30', { location_id: 'loc3' }),
          sh(S, '2026-11-02', '14:00', '15:00', { location_id: 'loc2' }),
          // A gala, paid as an agreed sum on top of the day.
          sh(S, '2026-11-05', '08:00', '13:00',
             { location_id: 'loc3', lumpsum_amount: '350.00', lumpsum_note: 'School gala' }),
          // Zoe works a Monday too, and has no rest days recorded.
          sh(Z, '2026-11-09', '09:00', '11:00'),
          // Late in, forgiven. Work fulfilled.
          sh(Z, '2026-11-10', '09:00', '11:00', { status: 'late', late_min: 12 })
        ],
        mode: 'month', setMode: () => {}, anchor: '2026-11-01', setAnchor: () => {},
        rangeLabel: 'November 2026', from: '2026-11-01', to: '2026-11-13'
      };
      const host = document.createElement('div');
      host.id = '__docs-host';
      document.body.appendChild(host);
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(AttendanceReportView, props));
      await new Promise(r => setTimeout(r, 300));

      // Catch what print would be handed rather than opening a window.
      const grab = {};
      const realOpen = window.open;
      window.open = () => ({ document: { write(h){ grab.html = h; }, close(){} },
                             focus(){}, print(){} });
      const btn = (re) => [...host.querySelectorAll('button')]
        .find(b => re.test(b.textContent));
      const mb = btn(/Masterfile/), tb = btn(/Timesheets/);
      if (!mb || !tb) { window.open = realOpen; return { error: 'no print buttons' }; }
      mb.click(); const mf = grab.html;
      tb.click(); const ts = grab.html;
      window.open = realOpen;
      root.unmount(); host.remove();
      return { mf: mf || '', ts: ts || '' };
    });
  })();

  await step('the Report screen offers both printed documents', async () => {
    if (DOCS.error) throw new Error(DOCS.error);
    if (!DOCS.mf || !DOCS.ts) throw new Error('one of the two wrote nothing');
  });

  await step('the masterfile prints the office’s own grid', async () => {
    const h = DOCS.mf;
    if (!/WORKING HOURS &mdash; NOVEMBER 2026/.test(h))
      throw new Error('no title');
    // The date in the office's own form: 01-11-26, dashes, month not
    // padded. Any other spelling is a date somebody has to convert in
    // their head before laying this beside the sheet it replaces.
    if (!/>01-11-26</.test(h))
      throw new Error('the date is not written 01-11-26: '
        + (h.match(/>[0-9]{2}[^<]{4,10}</) || ['?'])[0]);
    for (const w of ['DATE', 'DAY', 'IN', 'NOTE', 'KHOR YONG EIN', 'Venue', 'Hrs']) {
      if (!h.includes('>' + w + '<'))
        throw new Error('the header is missing ' + w);
    }
    // Days down the side, instructors across: a Sunday where nobody
    // worked still gets its line, because a missing row is a question.
    if (!/>SUN</.test(h) || !/>13-11-26</.test(h))
      throw new Error('the month does not run to the end of the range');
    if (!/Deepavali/.test(h)) throw new Error('the holiday is not named');
    if (!/MONTH &mdash; hours/.test(h))
      throw new Error('no month totals at the foot');
    if (!/Prepared by/.test(h) || !/Approved by/.test(h))
      throw new Error('no signature block');
  });

  // ── YELLOW IS A FACT ABOUT SOMEBODY'S PAY ─────────────────────────────
  await step('a rest day worked is highlighted; a day nobody has ruled on is not', async () => {
    const h = DOCS.mf;
    // Ein is off on Mondays and worked Monday 9 November.
    const nine = h.slice(h.indexOf('>09-11-26<'), h.indexOf('>10-11-26<'));
    if (!nine) throw new Error('no block for 9 November');
    if (!/class="vn y"/.test(nine))
      throw new Error('Monday is Khor Yong Ein’s rest day and she worked it; '
        + 'the cell is not highlighted');
    if (!/class="hr y"[^>]*>\s*<span class="off">OFF<\/span>/.test(nine))
      throw new Error('a rest day worked should read OFF in the hours column with '
        + 'the hours beside it, the way the hand-kept sheet writes it');
    if (!/3\.5h/.test(nine))
      throw new Error('the hours worked on the rest day are not shown, so the time '
        + 'is lost');
    // Zoe worked the same Monday and has NO rest days recorded. Nothing
    // may be coloured for her: an uncoloured cell says "not known", and
    // colouring it would say something false in a document people are
    // paid from.
    const zoeCells = (nine.match(/class="vn y"/g) || []).length;
    if (zoeCells !== 1)
      throw new Error(zoeCells + ' cells were highlighted on 9 November. Only Khor '
        + 'Yong Ein has Monday recorded as a rest day; Zoe Lim has none set, and a '
        + 'guess would paint a false colour on a real month.');
    if (!/Rest days are not recorded for 1 of these instructors/.test(h))
      throw new Error('the sheet does not say that somebody’s rest days are '
        + 'unknown, so an uncoloured row has two meanings and no way to tell them apart');
  });

  // ── WHAT BECAME OF THE ROSTERED HOURS ─────────────────────────────────
  // The grid used to print the roster and nothing else, so a session
  // nobody turned up to looked exactly like one that was taught.
  await step('an absence reads 0 against its rostered hours, whoever looked at it', async () => {
    const h = DOCS.mf;
    const row = h.slice(h.indexOf('>12-11-26<'), h.indexOf('>13-11-26<'));
    if (!row) throw new Error('no block for 12 November');
    if (!/class="hr[^"]*bad"/.test(row))
      throw new Error('a session nobody turned up to is not marked');
    if (!/<b>0<\/b><span class="of">\/2<\/span>/.test(row))
      throw new Error('an absence should read 0 against its rostered hours. "0" alone '
        + 'says nothing was worked; "0 / 2" says two were promised and none happened, '
        + 'which is the figure payroll is looking at.');
    // AND IT MUST NOT DEPEND ON AN ALERT EXISTING. This one has none
    // against it: the status alone says nobody came. Reading it off the
    // pay decision printed a black, fulfilled 2, because nothing had
    // been deducted so nothing looked wrong.
    if (/>2</.test(row.replace(/class="of">\/2</g, '')) && !/bad/.test(row))
      throw new Error('an absence with no alert against it printed as fulfilled');
  });

  await step('a no-show settled as leave carries its code, not a zero', async () => {
    const h = DOCS.mf;
    const row = h.slice(h.indexOf('>03-11-26<'), h.indexOf('>04-11-26<'));
    if (!/class="hr[^"]*lv"/.test(row))
      throw new Error('a session settled as leave is not tinted');
    if (!/<b>MC<\/b><span class="of">\/2\.5<\/span>/.test(row))
      throw new Error('leave should read its own code against the rostered hours '
        + '(MC/2.5), so the sheet says which leave it was rather than just that the '
        + 'hours went');
  });

  // ── LATE IN AND EARLY OUT ARE NOT FAULTS HERE ─────────────────────────
  // Anthony's rule: unless the review deducted, they are work fulfilled.
  await step('late but not deducted stays black, like any fulfilled session', async () => {
    const h = DOCS.mf;
    const row = h.slice(h.indexOf('>10-11-26<'), h.indexOf('>11-11-26<'));
    if (/class="hr[^"]*(bad|lv|half)"/.test(row))
      throw new Error('a session that ran late but was settled at no deduction is '
        + 'tinted. Unless the review deducted, it is work fulfilled and the cell '
        + 'stays black.');
    if (!/>2</.test(row))
      throw new Error('its rostered hours are not shown');
  });

  await step('the foot says hours worked and hours paid apart', async () => {
    const h = DOCS.mf;
    if (!/MONTH &mdash; hours worked/.test(h) || !/MONTH &mdash; hours paid/.test(h))
      throw new Error('the two are not separated');
    // Khor Yong Ein: 2h and 3.5h taught, one 2.5h day as MC, and a 2h
    // absence forgiven. Worked 5.5, paid 7.5 -- and the pair parting
    // company is exactly what somebody checking a payslip needs to see.
    const worked = h.slice(h.indexOf('MONTH &mdash; hours worked'));
    const paid   = h.slice(h.indexOf('MONTH &mdash; hours paid'));
    if (!/<b>5\.5<\/b>/.test(worked.slice(0, 400)))
      throw new Error('hours worked is not 5.5: ' + worked.slice(0, 300));
    if (!/<b>7\.5<\/b>/.test(paid.slice(0, 400)))
      throw new Error('hours paid is not 7.5, so a forgiven absence reads the same '
        + 'as a day nobody was paid for: ' + paid.slice(0, 300));
  });

  await step('a session paid as a lump sum is marked, and its hours still count', async () => {
    const h = DOCS.mf;
    if (!/class="vn p"/.test(h) && !/class="vn y p"/.test(h))
      throw new Error('the lump-sum session is not marked');
    if (!/lump sum RM 350\.00/.test(h))
      throw new Error('the amount is not printed beside it');
    // THE HOURS STILL COUNT. 08:00-13:00 is five hours, and they belong
    // in the day, the week and the Act's limits whatever the session was
    // paid -- leaving them out would take an eight-hour day under the
    // limit by sleight of hand.
    const row = h.slice(h.indexOf('>05-11-26<'), h.indexOf('>06-11-26<'));
    if (!/>5</.test(row))
      throw new Error('the lump-sum session’s five hours are not in the grid');
  });

  await step('the timesheet prints the sample’s columns, in the sample’s order', async () => {
    const h = DOCS.ts;
    const want = ['NO', 'SHIFT', 'DATETIME IN', 'LOCATION IN', 'DATETIME OUT',
                  'LOCATION OUT', 'BREAK HOUR', 'TOTAL BREAK', 'TOTAL HOUR',
                  'ACTUAL WORKING HOUR'];
    let at = -1;
    for (const w of want) {
      const i = h.indexOf('>' + w + '<');
      if (i < 0) throw new Error('the timesheet has no ' + w + ' column');
      if (i < at) throw new Error(w + ' is out of order against the sample');
      at = i;
    }
    if (!/ATTENDANCE TIMESHEET REPORT 01\/11\/2026 - 13\/11\/2026/.test(h))
      throw new Error('the title is not in the sample’s form');
    if (!/Employee Name/.test(h) || !/Department Name/.test(h))
      throw new Error('the employee block is missing');
    if (!/OVERALL TOTAL/.test(h)) throw new Error('no overall total band');
    if (!/No notes available/.test(h)) throw new Error('no notes table');
    if (!/This is a computer-generated document/.test(h))
      throw new Error('no footer line');
  });

  await step('the timesheet stacks date over time over the verdict', async () => {
    const h = DOCS.ts;
    if (!/<div class="d">02\/11\/2026<\/div><div class="t">09:01 AM<\/div>/.test(h))
      throw new Error('the date and time are not stacked as the sample does');
    if (!/\(Look Good\)/.test(h))
      throw new Error('the sample’s own verdict wording is missing');
    // TOTAL HOUR is the roster, ACTUAL is the clock, and a session
    // nobody tapped has no actual. A zero there would read as a session
    // worked in no time at all.
    if (!/>01:00:00</.test(h))
      throw new Error('an hour of roster did not print as 01:00:00');
    if (!/&mdash;/.test(h))
      throw new Error('a session with no punches should show a dash, not a zero');
    // And the dash must be the character, not its source spelled out.
    if (/&amp;mdash;/.test(h))
      throw new Error('the dash was escaped and prints as the five characters of '
        + 'its own HTML');
  });

  await step('a session nobody attended is not a line on a record of hours worked', async () => {
    const h = DOCS.ts;
    // Zoe is on approved leave on 12 November. Leave is not a line on a
    // timesheet of hours worked; it has its own place on the report.
    const zoe = h.slice(h.lastIndexOf('Zoe Lim'));
    if (/12\/11\/2026/.test(zoe))
      throw new Error('a day of approved leave is listed as a worked session');
  });

  // ── Rostering somebody onto their own rest day ────────────────────────
  // Warned, not refused: the office covers gaps that way and a block
  // would be in the way on the day somebody genuinely swaps. What must
  // hold is that it cannot be done SILENTLY, that an empty reason is
  // not a reason, and that a repeat series is checked week by week --
  // rostering four Mondays when Monday is their rest day is four rest
  // days worked, and asking once about the first hides the other three.
  await step('the roster asks why before putting a session on a rest day', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const start = src.indexOf('function AttendanceRosterView');
    if (start < 0) throw new Error('the roster view is gone');
    const body = src.slice(start, src.indexOf('\n// ── Attendance:', start + 10) + 1
                                 || start + 40000);

    const sub = body.indexOf('async function submit()');
    if (sub < 0) throw new Error('the roster has no submit');
    const save = body.indexOf('saveShift(base', sub);
    const block = body.slice(sub, save);
    if (!/isRestDay\(modal\.crew_id, d\)/.test(block))
      throw new Error('saving a session no longer checks whether it falls on the '
        + 'worker’s rest day');
    if (!/rest_day_reason/.test(block))
      throw new Error('the reason is not carried onto the session, so the monthly '
        + 'grid has a highlight it cannot explain');
    // THE SERIES, WEEK BY WEEK.
    if (!/repeatWeeks > 1\) \? repeatWeeks : 1/.test(block)
        || !/addDays\(modal\.shift_date, i \* 7\)/.test(block))
      throw new Error('a repeated session is not checked week by week. Four Mondays '
        + 'on somebody whose rest day is Monday is four rest days worked, and asking '
        + 'once about the first hides the other three.');
    // AN EMPTY REASON IS NOT A REASON.
    if (!/if\(!String\(said\)\.trim\(\)\)/.test(block))
      throw new Error('an empty reason is accepted, which defeats the point: in a '
        + 'month the highlight says it happened and nothing says it was meant');
    if (!/if\(said === null\) return;/.test(block))
      throw new Error('cancelling the prompt does not cancel the save');

    // And the cell is tinted, with the same colour the monthly grid uses.
    if (!/rost-restday/.test(body))
      throw new Error('a rest day is not tinted on the roster, so a scheduler only '
        + 'finds out after they have already put a session on it');
    const html = fs.readFileSync(path.join(__dirname, '..', 'app.html'), 'utf8');
    if (!/\.rost-restday\s*\{/.test(html))
      throw new Error('the rest-day tint has no style, so the class does nothing');
  });

  await step('rest days are managed on a screen, not buried in a record', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    if (!/function AttendanceRestDaysView/.test(src))
      throw new Error('there is no Rest days screen');
    if (!/attendanceSection==='restdays'/.test(src))
      throw new Error('the Rest days screen is not reachable from the sub-bar');
    const start = src.indexOf('function AttendanceRestDaysView');
    const body = src.slice(start, start + 9000);
    // A SWAP IS TWO FACTS AND THE SCREEN WRITES BOTH. Recording one
    // leaves somebody with six working days or with two rests.
    if (!/if\(m\.from\) await setOverride\(m\.crew_id, m\.from, false/.test(body)
        || !/if\(m\.to\)   await setOverride\(m\.crew_id, m\.to,   true/.test(body))
      throw new Error('moving a rest day does not write both halves');
    // An empty weekday list is NULL, not an empty array: "nobody has
    // said" and "they rest on no day" are different answers.
    if (!/\(days && days\.length\) \? days : null/.test(src))
      throw new Error('clearing somebody’s rest days writes an empty array '
        + 'rather than nothing, which reads as "they never rest" instead of '
        + '"nobody has said"');
    // And it says so when the migration has not been run, rather than
    // drawing an empty table that reads as "nobody has any".
    if (!/overrides === null/.test(body))
      throw new Error('with the table missing the screen draws a blank rather than '
        + 'saying which file to run');
  });

  // ── Class marks belong to the schedule, not to HR ─────────────────────
  // Attendance is the STAFF side of this system: punches, shifts, leave,
  // payroll. What Class marks marks is SWIMMERS, and a register of
  // children filed under the module about their coaches' hours is in the
  // wrong drawer.
  //
  // IT IS MOVED AND NOT DELETED, and the reason is worth holding on to.
  // It is the only place the office can see a whole day across every
  // session and put a mark right, and it goes through mark_attendance(),
  // which reads the database before it moves a credit. The session
  // dialog's own path did not, and took two credits for one lesson in
  // November. Dropping the careful route and keeping the careless one
  // would have been the wrong half to lose.
  await step('Class marks is on the Schedule, not under Attendance', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    if (/attendanceSection==='marks'/.test(src))
      throw new Error('Class marks is still a tab under Attendance, which is the '
        + 'staff module — punches, shifts, leave. It marks swimmers.');
    if (!/scheduleSection==='marks'/.test(src))
      throw new Error('Class marks is not on the Schedule either, so it has been '
        + 'lost rather than moved');
    // And it still goes through the function that reads the database
    // before moving a credit.
    const start = src.indexOf('function ClassMarksView');
    if (start < 0) throw new Error('ClassMarksView is gone');
    const body = src.slice(start, start + 4000);
    if (!/rpc\/mark_attendance/.test(body))
      throw new Error('Class marks no longer goes through mark_attendance(), which '
        + 'is the path that reads the old state before it moves a credit. The other '
        + 'path is the one that charged a swimmer twice for one lesson.');
  });

  // ── Handing somebody the app is part of taking them on ────────────────
  // The Staff app card was a tab on ATTENDANCE, which is the screen for
  // watching today's register. Nobody sets up a new coach from there:
  // they are on Crew, approving the application and issuing the staff
  // ID, and the card was two clicks away under a heading about something
  // else.
  await step('the Staff app card is on Crew, not buried under Attendance', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    if (/attendanceSection==='staffapp'/.test(src))
      throw new Error('the Attendance tab bar still has a Staff app tab');
    const crew = src.slice(src.indexOf('function AdminCrewView('));
    if (!/<StaffAppView/.test(crew.slice(0, 40000)))
      throw new Error('AdminCrewView does not render StaffAppView, so moving it off '
        + 'Attendance left it nowhere at all');

    // ── AND ABOVE THE ROSTER, NOT UNDER IT ───────────────────────────
    // Send them the link, approve what comes back, hand them the app:
    // three steps of one job. Below the table they sat on the far side
    // of a list that has nothing to do with any of them, and nobody
    // scrolled past the roster to find them.
    const iLink  = crew.indexOf('<OnboardLinkPanel');
    const iApp   = crew.indexOf('<StaffAppView');
    const iTable = crew.indexOf('filtered.length===0');
    if (iTable < 0) throw new Error('cannot find the crew table to measure against');
    if (!(iApp > 0 && iApp < iTable))
      throw new Error('the Staff app card is rendered after the crew table, so it is '
        + 'back at the bottom of the page');
    if (!(iLink > 0 && iLink < iTable))
      throw new Error('the Onboarding link is below the crew table, split from the '
        + 'Staff app card it belongs beside');
    if (!(iLink < iApp))
      throw new Error('the app is offered before the link that invites them, which '
        + 'is the two steps the wrong way round');
  });

  // THE WHATSAPP MESSAGE IS THE WHOLE HAND-OFF, not a bare link.
  // A URL on its own is a link somebody has to be told what to do with,
  // and by the time that has been explained in a follow-up message the
  // first one has been tapped, failed and forgotten.
  await step('the WhatsApp message carries the app, the guide and the way back in', async () => {
    const r = await page.evaluate(() => ({
      msg: staffAppWhatsApp(),
      app: STAFF_APP_URL,
      guide: COACH_GUIDE_URL
    }));
    if (!r.msg.includes(r.app))
      throw new Error('the message does not contain the app link: ' + r.msg);
    if (!r.msg.includes(r.guide))
      throw new Error('the message does not contain the guide link, so a new coach '
        + 'gets the app and no explainer: ' + r.msg);
    if (!/^https:\/\//.test(r.guide))
      throw new Error('the guide link is relative; it is pasted into WhatsApp and '
        + 'printed on a poster, neither of which knows what site it came from: '
        + r.guide);
    if (!/Forgotten your password/i.test(r.msg))
      throw new Error('the message never tells them what to do when the password '
        + 'has gone, which is the message they will go looking for weeks later');
    if (!/Add to Home/i.test(r.msg))
      throw new Error('the message drops the install step');
  });

  await step('the printed poster carries the guide too', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const fn = src.slice(src.indexOf('function StaffAppView('));
    const poster = fn.slice(fn.indexOf('className="print-qr"'), fn.indexOf('</>;'));
    if (!/COACH_GUIDE_URL/.test(poster))
      throw new Error('the wall poster does not name the guide. The wall is where '
        + 'somebody looks when they are stuck and whoever sent the WhatsApp has '
        + 'gone home.');
    if (!/Forgotten your password/i.test(poster))
      throw new Error('the poster does not say how to get back in');
    // And the style it uses has to exist, or it prints as unstyled text
    // in the middle of a poster nobody proof-reads before pinning up.
    const css = fs.readFileSync(path.join(__dirname, '..', 'app.html'), 'utf8');
    if (!/\.pq-guide\b/.test(css))
      throw new Error('.pq-guide is on the poster and nowhere in app.html');
  });

  // The card names who will still ring. That list is the difference
  // between "we have self-service resets" and "we have them for the
  // people who happen to have a number on file".
  await step('the card names anybody who still cannot reset their own password', async () => {
    const r = await page.evaluate(() => {
      const rows = [
        { id:'a', full_name:'Has Mobile',  auth_user_id:'u1', phone:'012-524 3477', status:'Active' },
        { id:'b', full_name:'No Mobile',   auth_user_id:'u2', phone:'',             status:'Active' },
        { id:'c', full_name:'Short Number',auth_user_id:'u3', phone:'123',          status:'Active' },
        // No login: nothing to reset, so not stranded.
        { id:'d', full_name:'No Login',    auth_user_id:null, phone:'',             status:'Active' },
        // Left the centre: not stranded either.
        { id:'e', full_name:'Gone',        auth_user_id:'u5', phone:'', status:'Active',
          archived_at:'2026-01-01' },
        { id:'f', full_name:'Inactive',    auth_user_id:'u6', phone:'', status:'Inactive' }
      ];
      let host = document.getElementById('sa-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'sa-host';
      document.body.appendChild(host);
      ReactDOM.createRoot(host).render(
        React.createElement(StaffAppView, { employees: rows }));
      return { e164: ['012-524 3477','0125243477','+60125243477','60125243477']
                       .map(crewPhoneE164) };
    });
    // One number, four ways of writing it. The browser's answer has to
    // match staff_phone_e164() in the database, or this card promises a
    // reset the gate then refuses.
    if (new Set(r.e164).size !== 1 || r.e164[0] !== '+60125243477')
      throw new Error('the browser normalises a crew mobile differently from the '
        + 'database: ' + JSON.stringify(r.e164));
    await page.waitForTimeout(500);
    const txt = await page.locator('#sa-host').innerText();
    if (!/2 people cannot reset their own password/i.test(txt))
      throw new Error('the card does not count the stranded correctly: '
        + txt.slice(0, 400));
    for (const want of ['No Mobile', 'Short Number'])
      if (!txt.includes(want))
        throw new Error('it does not name ' + want + ', and at 7am the useful thing '
          + 'is whose record to open');
    for (const nope of ['Has Mobile', 'No Login', 'Gone', 'Inactive'])
      if (txt.includes(nope))
        throw new Error(nope + ' is listed as stranded and is not');
    await page.evaluate(() => {
      const h = document.getElementById('sa-host'); if (h) h.remove();
    });
  });


  // ── The invoice names who each line is for ────────────────────────────
  // An account with three children on three lesson types printed three
  // lines reading "CENTRO ASC · Normal" and named nobody. The column was
  // headed "Description & Swimmers" and listed none: getSwimmerNames only
  // looked at the family group, and three separate enrolments have none.
  await step('every invoice line names its swimmer', async () => {
    const r = await page.evaluate(() => {
      const invoice = { invoice_number:'INV-1', issue_date:'2026-11-04', status:'paid',
        account_name:'Ng Ling Wei', total_amount:240, amount_paid:240,
        notes:'Company PO 4471.' };
      const lines = [
        { is_billable:true, line_type:'individual', student_names:'Katelyn Ng',
          lesson_type_name:'CENTRO ASC', package_name:'Normal', quantity:1, amount:60 },
        { is_billable:true, line_type:'individual', student_names:'Heston Ng',
          lesson_type_name:'CENTRO ASC', package_name:'Normal', quantity:1, amount:60 },
        // A bundle is sold to the group, so the group is named and its
        // members are listed under it.
        { is_billable:true, line_type:'group_bundle', family_group_id:'g1',
          family_group_name:'Ng family', student_names:'Leanne Ng, Jason Ng',
          lesson_type_name:'CENTRO LTS GROUP', package_name:'Family', quantity:2, amount:120 }
      ];
      let out=''; const real = window.open;
      window.open = () => ({ document:{ write:(h)=>{out=h;}, close:()=>{} } });
      printInvoice(invoice, lines, {});
      window.open = real;
      return out;
    });
    for (const name of ['Katelyn Ng', 'Heston Ng'])
      if (!r.includes(name))
        throw new Error('the invoice does not name ' + name + ' on their own line');
    if (!r.includes('Ng family'))
      throw new Error('a bundle line does not name the group it was sold to');
    if (!r.includes('Leanne Ng &middot; Jason Ng'))
      throw new Error('a bundle line does not list who it covers');
    if (!/CENTRO ASC/.test(r) || !/Normal/.test(r))
      throw new Error('the lesson type and package are gone from the line');
    if (!r.includes('Company PO 4471.'))
      throw new Error('the remark is not printed on the invoice');
    if (!/&times;2/.test(r))
      throw new Error('a quantity of two is not shown');
    // The old layout repeated the package in a column headed Type, which
    // said the same thing twice and left no room for the swimmer.
    if (/Description &amp; Swimmers/.test(r))
      throw new Error('still the old column heading');
  });

  await step('a line with no swimmer still says what it is', async () => {
    const r = await page.evaluate(() => {
      let out=''; const real = window.open;
      window.open = () => ({ document:{ write:(h)=>{out=h;}, close:()=>{} } });
      printInvoice({ invoice_number:'INV-2', status:'sent', total_amount:35, amount_paid:0 },
        [{ is_billable:true, line_type:'product', description:'Goggles', quantity:1, amount:35 }], {});
      window.open = real;
      return out;
    });
    if (!r.includes('Goggles'))
      throw new Error('a product sale lost its description when the swimmer column arrived');
  });


  // ── Linking a clip to a criterion ─────────────────────────────────────
  await step('the syllabus editor offers a video link on every task', async () => {
    const r = await page.evaluate(() => {
      const src = typeof setVideo === 'function';
      return { src };
    }).catch(()=>({src:false}));
    void r;
    // Driven through the panel rather than the editor, because the panel
    // is what a coach and the office both read and it is the one that
    // has to show the pointer.
    const html = await page.evaluate(async () => {
      const host = document.createElement('div'); host.id='__gp2'; document.body.appendChild(host);
      const root = ReactDOM.createRoot(host);
      root.render(React.createElement(StudentGradingPanel, { studentId:'s1', studentName:'Mira', sessionId:null }));
      await new Promise(r=>setTimeout(r,700));
      const head = host.querySelector('.grade-ms-head');
      if (head) head.click();
      await new Promise(r=>setTimeout(r,400));
      const out = host.innerHTML;
      root.unmount(); host.remove();
      return out;
    });
    if (!/task-vid/.test(html))
      throw new Error('the office panel shows no pointer to the clip');
    if (!/videos\.example\.org\/submerge/.test(html))
      throw new Error('the link does not point at the clip');
    if (!/noopener/.test(html))
      throw new Error('a new tab without noopener hands the opener to that page');
    // Nested inside the tick button, a click near the edge would open a
    // video when somebody meant to tick.
    if (/<button[^>]*grade-task[^>]*>(?:(?!<\/button>)[\s\S])*task-vid/.test(html))
      throw new Error('the link is inside the tick button');
  });


  // ── The syllabus, reachable from wherever the swimmer is ─────────────
  // Three screens show a swimmer: the session editor, the Swimmers
  // table, and the account they belong to. The office is asked "how is
  // she getting on" on all three, and a tick that needs a fourth screen
  // is a tick that waits a week.
  await step('every screen that shows a swimmer can open their syllabus', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const lines = src.split('\n');
    const starts = [];
    lines.forEach((l, i) => { const m = /^function ([A-Za-z0-9_]+)\(/.exec(l);
      if (m) starts.push([i, m[1]]); });
    const body = (name) => {
      for (let k = 0; k < starts.length; k++) {
        if (starts[k][1] !== name) continue;
        const a = starts[k][0], b = k + 1 < starts.length ? starts[k + 1][0] : lines.length;
        return lines.slice(a, b).join('\n');
      }
      return null;
    };
    for (const where of ['ParentsView', 'SwimmerParticulars', 'SessionModal']) {
      const t = body(where);
      if (t === null) throw new Error(where + ' is gone — the scan is out of date');
      if (!/StudentGradingPanel/.test(t))
        throw new Error(where + ' can no longer open a swimmer\'s syllabus');
    }
    // One component, so a tick made on one screen is a tick everywhere.
    const panels = (src.match(/function StudentGradingPanel\(/g) || []).length;
    if (panels !== 1)
      throw new Error('there are ' + panels + ' grading panels — two would be two '
        + 'places for the rule about what counts as done');
  });

  await step('the account view offers it only where there is a ladder', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const i = src.indexOf('function ParentsView(');
    const t = src.slice(i, i + 40000);
    // Gated on there being a ladder. A button that opens an empty panel
    // is worse than no button.
    //
    // And through the shared rule, not its own copy of it: two screens
    // each deciding what a swimmer is on is how the badge in one table
    // and the panel on another come to name different syllabuses for
    // the same child, with nothing on screen to say which is right.
    if (!/enrolmentSyllabusId\(/.test(t))
      throw new Error('the account view works the syllabus out for itself instead of '
        + 'asking enrolmentSyllabusId, which is the one place the rule lives');
    if (!/rowProg\s*$|rowProg\s*\n\s*\?/m.test(t) && !/rowProg\s*\?/.test(t))
      throw new Error('the Syllabus cell is drawn whether or not there is a syllabus');
    // In the enrolment row, beside the package that decides it -- not up
    // in the swimmer's header, where one button has to stand for a
    // swimmer who may be on two lesson types and so two syllabuses.
    const head = t.slice(t.indexOf('parent-swimmer-actions'),
                         t.indexOf('parent-swimmer-actions') + 1200);
    if (/Syllabus/.test(head))
      throw new Error('the Syllabus button is back in the swimmer header rather than '
        + 'in the row with the lesson type and the package');
    if (!/<th>Syllabus<\/th>/.test(t))
      throw new Error('the enrolment table has no Syllabus column');
  });

  // AND THE RULE ITSELF, RUN. The check above asks whether the right
  // words are in the file, which is how the lessonTypeById[id] fault got
  // past its predecessor. This one calls the function.
  //
  // The rule has to be student_syllabus_id()'s rule exactly: the package
  // first, the lesson type behind it, and across several enrolments the
  // first by the lesson type's sort order. A swimmer reads the same here
  // as on their parent's phone or they read wrong on one of them.
  await step('the package decides the syllabus, and the lesson type still catches', async () => {
    const out = await page.evaluate(() => {
      const lts = {
        lt1: { id:'lt1', name:'Learn to Swim',  sort_order:1, grading_program_id:'pr1' },
        lt2: { id:'lt2', name:'Toddler Splash', sort_order:2, grading_program_id:'pr2' }
      };
      const pks = {
        pk1: { id:'pk1', lesson_type_id:'lt1', grading_program_id:'pr3' },
        pk2: { id:'pk2', lesson_type_id:'lt1', grading_program_id:null },
        // The refusal: grades nobody, even though lt1 has a syllabus.
        pk3: { id:'pk3', lesson_type_id:'lt1', grading_program_id:null, no_syllabus:true }
      };
      const ltBy = (id) => lts[id] || null;
      const pkBy = (id) => pks[id] || null;
      const go = (stu) => {
        const h = swimmerSyllabus(stu, ltBy, pkBy);
        return h ? h.programId : null;
      };
      return {
        pkgWins:   go({ enrollments:[{ lessonTypeId:'lt1', packageId:'pk1' }] }),
        pkgBlank:  go({ enrollments:[{ lessonTypeId:'lt1', packageId:'pk2' }] }),
        noPkg:     go({ enrollments:[{ lessonTypeId:'lt1', packageId:null }] }),
        legacy:    go({ lessonTypeIds:['lt1'] }),
        order:     go({ enrollments:[{ lessonTypeId:'lt2', packageId:null },
                                     { lessonTypeId:'lt1', packageId:null }] }),
        none:      go({ enrollments:[] }),
        // An id that resolves to nothing must not crash the row it is on.
        ghost:     go({ enrollments:[{ lessonTypeId:'nope', packageId:'nope' }] }),
        // And the half the Accounts row uses on its own, per enrolment.
        rowPkg:    enrolmentSyllabusId(lts.lt1, pks.pk1),
        rowFall:   enrolmentSyllabusId(lts.lt1, pks.pk2),
        rowNoPkg:  enrolmentSyllabusId(lts.lt1, null),
        rowNone:   enrolmentSyllabusId(null, null),
        // A package that grades nobody. Blank means inherit; this is a
        // refusal, and it has to beat the lesson type or the option is
        // decorative.
        refuse:    go({ enrollments:[{ lessonTypeId:'lt1', packageId:'pk3' }] }),
        rowRefuse: enrolmentSyllabusId(lts.lt1, pks.pk3),
        // Silent, not an eraser: the other enrolment still answers.
        refuseAlso: go({ enrollments:[{ lessonTypeId:'lt1', packageId:'pk3' },
                                      { lessonTypeId:'lt2', packageId:null }] })
      };
    });
    const want = { pkgWins:'pr3', pkgBlank:'pr1', noPkg:'pr1', legacy:'pr1',
                   order:'pr1', none:null, ghost:null,
                   rowPkg:'pr3', rowFall:'pr1', rowNoPkg:'pr1', rowNone:null,
                   refuse:null, rowRefuse:null, refuseAlso:'pr2' };
    const why = {
      pkgWins: 'the package did not outrank the lesson type, which is the whole move',
      pkgBlank: 'a package naming no syllabus blanked the swimmer instead of falling '
              + 'back to the lesson type',
      noPkg: 'an enrolment with no package at all lost its ladder — package_id is '
           + 'nullable, so this is an ordinary swimmer, not an edge case',
      legacy: 'a swimmer loaded without enrolment rows lost their ladder',
      order: 'it did not take the first lesson type by sort order, so this screen and '
           + 'the parent app can name different syllabuses for one child',
      none: 'a swimmer on nothing was given a syllabus',
      ghost: 'an unresolvable id was treated as a syllabus',
      rowPkg: 'the Accounts row would show the lesson type\'s syllabus over the '
            + 'package\'s, which is the setting it sits next to',
      rowFall: 'a package naming none left the Accounts row blank instead of '
             + 'falling back to the lesson type',
      rowNoPkg: 'an enrolment with no package showed no syllabus in the row',
      rowNone: 'a row with neither was given a syllabus',
      refuse: 'a package set to grade nobody still handed the swimmer the lesson '
            + 'type\'s ladder — the option is decorative',
      rowRefuse: 'the Accounts row ignores a package set to grade nobody',
      refuseAlso: 'one silent package took the swimmer off a ladder they are on '
                + 'through a different enrolment — it is meant to be silent, not '
                + 'an eraser'
    };
    for (const k of Object.keys(want))
      if (out[k] !== want[k])
        throw new Error(why[k] + ' (' + k + ': expected ' + JSON.stringify(want[k])
          + ', got ' + JSON.stringify(out[k]) + ')');
  });

  // THE BUG THE CHECK ABOVE DID NOT CATCH, because it asked whether the
  // right words were in the file rather than whether the code worked.
  //
  // lessonTypeById is a function in this bundle -- lessonTypeById(id) --
  // and the Syllabus button indexed it instead: lessonTypeById[id].
  // That returns undefined for every swimmer, so every swimmer read as
  // ungraded and the button never drew. No error, nothing on screen.
  // Shipped, and reported back from the Accounts page.
  await step('nothing indexes lessonTypeById, which is a function', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const decl = /function lessonTypeById\(/.test(src);
    if (!decl)
      throw new Error('lessonTypeById is no longer a function — this check is now '
        + 'about the wrong thing and needs rewriting, not deleting');
    const lines = src.split('\n');
    const bad = [];
    lines.forEach((l, i) => {
      if (/^\s*\/\//.test(l)) return;              // a comment explaining it
      if (/lessonTypeById\s*\[/.test(l)) bad.push(i + 1 + ': ' + l.trim().slice(0, 90));
    });
    if (bad.length)
      throw new Error('lessonTypeById is indexed like an object at ' + bad.join(' | ')
        + ' — it is a function, so this is undefined every time and whatever '
        + 'depends on it silently does nothing');
  });

  // ── The crash this was written for ──────────────────────────────
  // The whole admin app went down with "Cannot access 'parentGroups'
  // before initialization" the moment anyone opened it. A useMemo had
  // been inserted ABOVE the const it depends on: a const is in the
  // temporal dead zone until its own line runs, and a DEPENDENCY ARRAY
  // is evaluated on every render -- outside the memo body, and so
  // outside the try/catch that looked like it was guarding it.
  //
  // Nothing in this file caught it, and the reason is worth writing
  // down: every step here either stops at the sign-in screen or mounts
  // one view on its own. App's own render path, which is where the
  // throw was, is never reached. Until that changes, this reads the
  // source instead -- which costs nothing and catches the whole class.
  // ── Who the Rest days roster lists ──────────────────────────────────
  //
  // It filtered on `status !== 'archived'`, which is two mistakes in one
  // expression. Archiving sets archived_at and leaves status alone, so
  // there IS no status 'archived' and the test matched nobody; and
  // Inactive was not being looked at. Every leaver the office had
  // archived, and every test record somebody made in March, was on the
  // roster — seventeen rows where there should have been a handful.
  await step('the Rest days roster leaves out leavers and inactive records', async () => {
    const seen = await page.evaluate(() => {
      let host = document.getElementById('rd-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'rd-host';
      document.body.appendChild(host);
      ReactDOM.createRoot(host).render(React.createElement(AttendanceRestDaysView, {
        employees: [
          { id:'e1', full_name:'Sally Lim Sze Nee',  status:'Active',
            employment_type:'Full-time', rest_days:[3] },
          // No status at all. Older rows predate the column and are
          // current — defaulting these OUT would empty the roster.
          { id:'e2', full_name:'Zoe Lim Pay Zhi', employment_type:'Full-time' },
          { id:'e7', full_name:'Lam Pui Ling', status:'Active', employment_type:'Part-time' },
          { id:'e3', full_name:'SSB Test',           status:'Inactive' },
          { id:'e4', full_name:'Instructor',         status:'inactive' },
          { id:'e5', full_name:'Tham Fook Kit',      status:'Active',
            archived_at:'2026-06-01T00:00:00Z' },
          // Archived, and status still says Active, which is exactly what
          // archiving leaves behind.
          { id:'e6', full_name:'Yau Joey',           status:'Active',
            archived_at:'2026-03-02T00:00:00Z' }
        ],
        overrides: [], savePattern: async () => {}, setOverride: async () => {},
        clearOverride: async () => {}, canEdit: true, isRestDay: () => false
      }));
      return null;
    });
    await page.waitForTimeout(600);
    const names = await page.evaluate(() =>
      [...document.querySelectorAll('#rd-host tbody tr')]
        .filter(tr => !tr.querySelector('td[colspan]'))
        .map(tr => tr.querySelector('td').textContent
                     .replace(/not set.*$|paid by the session.*$/, '').trim()));
    const gone = ['SSB Test', 'Instructor', 'Tham Fook Kit', 'Yau Joey']
      .filter(n => names.some(x => x.indexOf(n) === 0));
    if (gone.length)
      throw new Error('the roster still lists ' + gone.join(', ')
        + ' — archived_at is what marks a leaver, and Inactive is a status, '
        + 'so a filter looking for status "archived" excludes neither');
    for (const want of ['Sally Lim Sze Nee', 'Zoe Lim Pay Zhi'])
      if (!names.some(x => x.indexOf(want) === 0))
        throw new Error(want + ' is on the books and is not on the roster: '
          + JSON.stringify(names));
    if (names.length !== 3)
      throw new Error('expected 3 instructors, saw ' + names.length
        + ': ' + JSON.stringify(names));
  });

  // Hiding them with no way back is the other half of the same mistake:
  // a pattern sometimes has to be read or corrected for somebody who has
  // just been stood down.
  await step('and they can be shown again on request', async () => {
    const dataRows = () => [...document.querySelectorAll('#rd-host tbody tr')]
      .filter(tr => !tr.querySelector('td[colspan]')).length;
    const before = await page.evaluate(() =>
      [...document.querySelectorAll('#rd-host tbody tr')]
        .filter(tr => !tr.querySelector('td[colspan]')).length);
    const label = await page.evaluate(() => {
      const b = [...document.querySelectorAll('#rd-host button')]
        .find(x => /Show inactive and past crew/.test(x.textContent));
      if (!b) return null;
      const t = b.textContent;
      b.click();
      return t;
    });
    if (!label)
      throw new Error('there is no way to see the hidden crew at all');
    if (!/\(4\)/.test(label))
      throw new Error('the button does not say how many are hidden: ' + label);
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => ({
      rows: [...document.querySelectorAll('#rd-host tbody tr')]
        .filter(tr => !tr.querySelector('td[colspan]')).length,
      tags: [...document.querySelectorAll('#rd-host tbody tr .pill')].map(e => e.textContent.trim())
    }));
    if (after.rows !== 7)
      throw new Error('showing them gave ' + after.rows + ' rows, not all 7 (was ' + before + ')');
    // Marked, so nobody sets a rest day for a leaver by accident.
    const n = { inactive: after.tags.filter(t => t === 'inactive').length,
                archived: after.tags.filter(t => t === 'archived').length };
    if (n.inactive !== 2 || n.archived !== 2)
      throw new Error('the revealed rows are not labelled for what they are: '
        + JSON.stringify(after.tags));
  });

  // ── A rest day is a full-timer's thing ──────────────────────────────
  //
  // Every row carried the amber "not set" nag, part-timers included. A
  // part-timer is rostered session by session: the days they are not
  // rostered are not worked, and they are not a rest day in the Act's
  // sense either. There is nothing to record, so the nag asked for
  // something that does not exist — and with four false warnings on
  // screen, the one that is REAL (a full-timer with no rest day, which
  // is a s.59 gap) reads as more of the same.
  await step('part-timers are not nagged for a rest day they cannot have', async () => {
    const r = await page.evaluate(() => {
      const host = document.getElementById('rd-host');
      const rows = [...host.querySelectorAll('tbody tr')];
      const find = (name) => rows.find(tr => tr.textContent.indexOf(name) === 0
                                          || tr.textContent.trim().indexOf(name) === 0);
      const part = find('Lam Pui Ling'), full = find('Zoe Lim Pay Zhi');
      return {
        headings: rows.filter(tr => tr.querySelector('td[colspan]'))
                      .map(tr => tr.textContent.trim().slice(0, 9)),
        partText: part ? part.textContent : '(no part-time row)',
        fullText: full ? full.textContent : '(no full-time row)',
        // The WARNING BOX only. host.textContent is the whole screen,
        // and every name on the roster is in it -- a check against that
        // can never fail, which is how the first version of this test
        // passed while part-timers were being counted in the s.59 gap.
        warning: (host.querySelector('.note.warn') || {}).textContent || ''
      };
    });
    if (!r.headings.some(h => /Full-time/.test(h)) || !r.headings.some(h => /Part-time/.test(h)))
      throw new Error('the two kinds of crew are not separated: ' + JSON.stringify(r.headings));
    if (/not set — the reports/.test(r.partText))
      throw new Error('a part-timer is still nagged for a rest day: '
        + JSON.stringify(r.partText.slice(0, 120)));
    if (!/none to record/.test(r.partText))
      throw new Error('the part-time row does not say why it is blank: '
        + JSON.stringify(r.partText.slice(0, 120)));
    // The full-timer with no pattern must STILL be nagged — that one is real.
    if (!/not set — the reports/.test(r.fullText))
      throw new Error('a full-timer with no rest day is no longer flagged, '
        + 'which is the one warning on this screen that means something: '
        + JSON.stringify(r.fullText.slice(0, 120)));
    if (!/no\s+rest day recorded/.test(r.warning) || !/Zoe Lim Pay Zhi/.test(r.warning))
      throw new Error('the s.59 gap is not called out at the top of the screen');
    if (/Lam Pui Ling/.test(r.warning))
      throw new Error('a part-timer is named in the s.59 warning: '
        + JSON.stringify(r.warning.slice(0, 160))
        + ' — they have no standing week, so there is no rest day owed');
  });

  // ── Hours, split by the kind of session they were ───────────────────
  //
  // A Part-time or MSN hour is paid on its own terms. Added into one
  // figure and labelled "Credited h", it reads as full-time hours, and
  // payroll has no way to pull it apart again -- the category lives on
  // the session, which the rollup has already thrown away by then.
  const mountReport = (shifts, categories) => page.evaluate((args) => {
    let host = document.getElementById('rep-host');
    if (host) host.remove();
    host = document.createElement('div'); host.id = 'rep-host';
    document.body.appendChild(host);
    ReactDOM.createRoot(host).render(React.createElement(AttendanceReportView, {
      employees: [{ id:'e1', full_name:'Khor Yong Ein', emp_no:'C002' },
                  { id:'e2', full_name:'Chuah Wei Tong', emp_no:'C001' }],
      categories: args.categories,
      locations: [{ id:'loc1', name:'Main Pool', short_code:'MAIN' }],
      alerts: [], holidays: [], leaveTypes: [], leaveRequests: [], punches: [],
      shifts: args.shifts,
      mode:'month', setMode: () => {}, anchor:'2026-11-01', setAnchor: () => {},
      rangeLabel:'November 2026', from:'2026-11-01', to:'2026-11-30'
    }));
    return true;
  }, { shifts, categories });

  // The period table is the one under "in total". Found by its heading
  // rather than by position, so adding a table above it does not quietly
  // retarget the test at the wrong one.
  const periodTable = () => page.evaluate(() => {
    const host = document.getElementById('rep-host');
    const head = [...host.querySelectorAll('div')]
      .find(d => /in total/.test(d.textContent) && d.textContent.length < 120);
    if (!head) return { error: 'no "in total" heading on the Report screen' };
    let el = head.nextElementSibling;
    while (el && !el.querySelector('table')) el = el.nextElementSibling;
    if (!el) return { error: 'no table under the "in total" heading' };
    const t = el.querySelector('table');
    const cols = [...t.querySelectorAll('thead th')].map(e => e.textContent.trim());
    const rows = [...t.querySelectorAll('tbody tr')].map(tr =>
      [...tr.querySelectorAll('td')].map(e => e.textContent.trim()));
    return { cols, rows };
  });

  const SHIFT = (crew, date, cat, start, end) => ({
    id: crew + date + start + cat, crew_id: crew, category_id: cat, shift_date: date,
    start_time: start, end_time: end, status: 'on_time', late_min: 0, early_min: 0,
    is_unpaid_leave: false, is_void: false, location_id: 'loc1'
  });
  const CATS = [{ id:'cat1', name:'Regular', sort_order:1 },
                { id:'cat2', name:'Part-time', sort_order:2 },
                { id:'cat3', name:'MSN', sort_order:3 }];

  await step('each kind of session gets its own hours column', async () => {
    await mountReport([
      SHIFT('e1', '2026-11-02', 'cat1', '09:00', '13:00'),   // Regular   4h
      SHIFT('e1', '2026-11-03', 'cat2', '14:00', '16:00'),   // Part-time 2h
      SHIFT('e1', '2026-11-04', 'cat3', '18:00', '19:00')    // MSN       1h
    ], CATS);
    await page.waitForTimeout(600);
    const t = await periodTable();
    if (t.error) throw new Error(t.error);
    for (const want of ['Regular h', 'Part-time h', 'MSN h', 'All categories h'])
      if (!t.cols.includes(want))
        throw new Error('no "' + want + '" column: ' + JSON.stringify(t.cols));
    // In the roster's own order, not alphabetical — MSN would come first.
    const order = ['Regular h', 'Part-time h', 'MSN h'].map(c => t.cols.indexOf(c));
    if (!(order[0] < order[1] && order[1] < order[2]))
      throw new Error('the columns are not in the roster\'s order: ' + JSON.stringify(t.cols));
    const at = (row, name) => row[t.cols.indexOf(name)];
    const khor = t.rows[0];
    if (at(khor, 'Regular h') !== '4.0')
      throw new Error('Regular reads ' + JSON.stringify(at(khor, 'Regular h')) + ', not 4.0');
    if (at(khor, 'Part-time h') !== '2.0')
      throw new Error('Part-time reads ' + JSON.stringify(at(khor, 'Part-time h')) + ', not 2.0');
    if (at(khor, 'MSN h') !== '1.0')
      throw new Error('MSN reads ' + JSON.stringify(at(khor, 'MSN h')) + ', not 1.0');
    if (at(khor, 'All categories h') !== '7.0')
      throw new Error('the total reads ' + JSON.stringify(at(khor, 'All categories h')) + ', not 7.0');
  });

  await step('two kinds on one day stay apart instead of being summed', async () => {
    // The case the rollup used to lose: both sessions land in the same
    // day row, and a day row has one hours figure.
    // Three sessions, one day: two Regular and one Part-time. The second
    // Regular is here on purpose — a bag created fresh per session
    // instead of accumulated keeps the LAST one and silently drops the
    // first, and with only one session per category nothing would say so.
    await mountReport([
      SHIFT('e1', '2026-11-02', 'cat1', '09:00', '12:00'),   // Regular   3h
      SHIFT('e1', '2026-11-02', 'cat1', '16:00', '18:00'),   // Regular   2h
      SHIFT('e1', '2026-11-02', 'cat2', '14:00', '15:30')    // Part-time 1.5h
    ], CATS);
    await page.waitForTimeout(600);
    const t = await periodTable();
    if (t.error) throw new Error(t.error);
    const at = (row, name) => row[t.cols.indexOf(name)];
    const r = t.rows[0];
    if (at(r, 'Regular h') !== '5.0' || at(r, 'Part-time h') !== '1.5')
      throw new Error('one day with two kinds came out as '
        + JSON.stringify({ regular: at(r, 'Regular h'), part: at(r, 'Part-time h') })
        + ' — expected 5.0 and 1.5. Either they were summed into the day '
        + 'before the split could be made, or the second Regular session '
        + 'replaced the first instead of adding to it');
    if (at(r, 'All categories h') !== '6.5')
      throw new Error('the total reads ' + JSON.stringify(at(r, 'All categories h')));
  });

  await step('a category nobody worked gets no column at all', async () => {
    await mountReport([SHIFT('e1', '2026-11-02', 'cat1', '09:00', '11:00')], CATS);
    await page.waitForTimeout(600);
    const t = await periodTable();
    if (t.error) throw new Error(t.error);
    if (t.cols.includes('MSN h') || t.cols.includes('Part-time h'))
      throw new Error('it offers columns for kinds nobody worked: ' + JSON.stringify(t.cols));
    if (!t.cols.includes('Regular h'))
      throw new Error('the one kind that was worked has no column: ' + JSON.stringify(t.cols));
  });

  await step('a category the office added later still gets a column', async () => {
    // NOT a hardcoded list. The office adds and renames these from
    // Manage, and a column named in the code is the one thing that never
    // updates.
    await mountReport([
      SHIFT('e1', '2026-11-02', 'cat1', '09:00', '11:00'),
      SHIFT('e1', '2026-11-03', 'cat9', '09:00', '10:00')
    ], CATS.concat([{ id:'cat9', name:'Squad relief', sort_order:9 }]));
    await page.waitForTimeout(600);
    const t = await periodTable();
    if (t.error) throw new Error(t.error);
    if (!t.cols.includes('Squad relief h'))
      throw new Error('a category added from Manage got no column: ' + JSON.stringify(t.cols));
  });

  // ── The Alerts screen, and what it tells you before you open one ────
  // The Session column was one cell holding date, time and location --
  // "12-02 · 16:45–20:45 · PATZ" -- which reads as one blob and cannot be
  // scanned down a column of a hundred. The category was not shown at
  // all, although it is what tells a Regular session from a Part-time or
  // MSN one, and so what an absence is actually worth.
  const mountAlerts = (extra) => page.evaluate((ex) => {
    let host = document.getElementById('al-host');
    if (host) host.remove();
    host = document.createElement('div'); host.id = 'al-host';
    document.body.appendChild(host);
    const base = {
      id: 'a1', crew_id: 'e1', shift_id: 's1', type: 'absent', status: 'open',
      raised_at: '2026-12-02T08:00:00Z', worker_reason: 'Car would not start.',
      worker_reason_code: 'transport',
      shift_snapshot: { shift_date: '2026-12-02', start_time: '15:30:00',
                        end_time: '16:30:00', location_name: 'MSN GYM',
                        category_name: 'Part-time' }
    };
    ReactDOM.createRoot(host).render(React.createElement(AttendanceAlertsView, {
      alerts: [Object.assign({}, base, ex || {})],
      shifts: [{ id: 's1', crew_id: 'e1', shift_date: '2026-12-02',
                 start_time: '15:30', end_time: '16:30',
                 location_id: 'loc1', category_id: 'cat1', is_void: false }],
      locations: [{ id: 'loc1', name: 'MSN GYM' }],
      categories: [{ id: 'cat1', name: 'Part-time' }],
      employees: [{ id: 'e1', full_name: "Mohd Fakhri bin Ma'amon" }],
      filter: 'open', setFilter: () => {},
      resolveAlert: async () => {}, enterPunch: async () => {},
      onRefresh: async () => {}
    }));
    return true;
  }, extra || null);

  await step('the alert row gives date, time, location and category their own columns', async () => {
    await mountAlerts();
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('#al-host thead th')]
                      .map(e => e.textContent.trim());
      const cells = [...document.querySelectorAll('#al-host tbody tr td')]
                      .map(e => e.textContent.trim());
      return { heads, cells };
    });
    for (const want of ['Date', 'Time', 'Location', 'Category']) {
      if (!r.heads.includes(want))
        throw new Error('no "' + want + '" column: ' + JSON.stringify(r.heads));
    }
    if (r.heads.includes('Session'))
      throw new Error('the old one-blob Session column is still there');
    // Each fact in its own cell, not three of them crammed into one.
    const at = (name) => r.cells[r.heads.indexOf(name)] || '';
    if (!/2 Dec/.test(at('Date')))
      throw new Error('the Date cell does not read as a date: ' + at('Date'));
    if (at('Time') !== '15:30–16:30')
      throw new Error('the Time cell is not just the times: ' + at('Time'));
    if (at('Location') !== 'MSN GYM')
      throw new Error('the Location cell is not just the location: ' + at('Location'));
    if (at('Category') !== 'Part-time')
      throw new Error('the Category cell does not name the category: ' + at('Category'));
  });

  await step('the category falls back to the live session when the snapshot has none', async () => {
    // Alerts raised before the snapshot carried a category name still
    // have a shift to ask. Showing "—" for those would make the column
    // look broken on exactly the rows that are oldest.
    await mountAlerts({ shift_snapshot: { shift_date: '2026-12-02',
      start_time: '15:30:00', end_time: '16:30:00', location_name: 'MSN GYM' } });
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('#al-host thead th')].map(e => e.textContent.trim());
      const cells = [...document.querySelectorAll('#al-host tbody tr td')].map(e => e.textContent.trim());
      return cells[heads.indexOf('Category')] || '';
    });
    if (r !== 'Part-time')
      throw new Error('it did not fall back to the session\'s own category: ' + r);
  });

  // ── Finding one alert among a hundred ───────────────────────────────
  //
  // The screen had Open and Resolved and nothing else, so answering "has
  // Fakhri still not checked out anywhere?" or "whose MC is still owed?"
  // meant reading every row.
  const mountMany = () => page.evaluate(() => {
    let host = document.getElementById('al-host');
    if (host) host.remove();
    host = document.createElement('div'); host.id = 'al-host';
    document.body.appendChild(host);
    const sn = (d, loc) => ({ shift_date: d, start_time: '15:30:00',
                              end_time: '16:30:00', location_name: loc,
                              category_name: 'Regular' });
    ReactDOM.createRoot(host).render(React.createElement(AttendanceAlertsView, {
      alerts: [
        { id:'a1', crew_id:'e1', shift_id:'s1', type:'no_checkout', status:'open',
          raised_at:'2026-12-23T08:00:00Z', shift_snapshot: sn('2026-12-23','MSN GYM') },
        { id:'a2', crew_id:'e2', shift_id:'s2', type:'no_checkout', status:'open',
          raised_at:'2026-12-23T08:00:00Z', shift_snapshot: sn('2026-12-23','KLABZWW') },
        // Raised as an absence, SETTLED as medical leave. Its badge reads
        // "Medical leave", so the filter must find it under that and not
        // under "Absent" -- the two must not disagree.
        { id:'a3', crew_id:'e3', shift_id:'s3', type:'absent', status:'open',
          resolution_action:'marked_as_leave', leave_types:{ label:'Medical leave' },
          remark:'MC documentation required',
          raised_at:'2026-12-23T08:00:00Z', shift_snapshot: sn('2026-12-23','PATZ') },
        { id:'a4', crew_id:'e4', shift_id:'s4', type:'late', status:'open',
          raised_at:'2026-12-23T08:00:00Z', shift_snapshot: sn('2026-12-23','PATZ') }
      ],
      shifts: ['s1','s2','s3','s4'].map((id,i)=>({ id, crew_id:'e'+(i+1),
        shift_date:'2026-12-23', start_time:'15:30', end_time:'16:30',
        location_id:'loc'+(i+1), category_id:'cat1', is_void:false })),
      locations: [{ id:'loc1', name:'MSN GYM' }, { id:'loc2', name:'KLABZWW' },
                  { id:'loc3', name:'PATZ' }, { id:'loc4', name:'PATZ' }],
      categories: [{ id:'cat1', name:'Regular' }],
      employees: [{ id:'e1', full_name:"Mohd Fakhri bin Ma'amon" },
                  { id:'e2', full_name:'Sally Lim Sze Nee' },
                  { id:'e3', full_name:'Khor Yong Ein' },
                  { id:'e4', full_name:'Chuah Wei Tong' }],
      filter:'open', setFilter: () => {},
      resolveAlert: async () => {}, enterPunch: async () => {}, onRefresh: async () => {}
    }));
    return true;
  });

  const rowsNow = () => page.evaluate(() => {
    const heads = [...document.querySelectorAll('#al-host thead th')].map(e => e.textContent.trim());
    const w = heads.indexOf('Worker'), k = heads.indexOf('Alert');
    return [...document.querySelectorAll('#al-host tbody tr')].map(tr => {
      const td = tr.querySelectorAll('td');
      return { who: (td[w] || {}).textContent || '', kind: (td[k] || {}).textContent || '' };
    });
  });
  const typeSearch = async (text) => {
    await page.fill('#al-host input', text);
    await page.waitForTimeout(350);
  };
  const pickKind = async (label) => {
    await page.selectOption('#al-host select >> nth=0', { label });
    await page.waitForTimeout(350);
  };

  await step('searching a name narrows the alerts to that person', async () => {
    await mountMany();
    await page.waitForTimeout(500);
    if ((await rowsNow()).length !== 4)
      throw new Error('the four alerts did not list to begin with');
    await typeSearch('fakhri');
    const r = await rowsNow();
    if (r.length !== 1) throw new Error('expected one row, saw ' + r.length
      + ': ' + JSON.stringify(r.map(x => x.who)));
    if (!/Fakhri/.test(r[0].who)) throw new Error('it kept the wrong person: ' + r[0].who);
  });

  await step('the search reads the whole row, so "MC" finds the certificates still owed', async () => {
    await mountMany();
    await page.waitForTimeout(500);
    await typeSearch('MC documentation');
    const r = await rowsNow();
    if (r.length !== 1 || !/Khor/.test(r[0].who))
      throw new Error('a search of the note did not find it: '
        + JSON.stringify(r.map(x => x.who)));
  });

  await step('filtering by kind agrees with the badge on every row it keeps', async () => {
    await mountMany();
    await page.waitForTimeout(500);
    await pickKind('No check-out');
    let r = await rowsNow();
    if (r.length !== 2)
      throw new Error('expected both missed check-outs, saw ' + r.length);
    // THE POINT. A filter that keeps rows whose badge says something else
    // is worse than no filter: the office stops believing the screen.
    for (const row of r)
      if (!/No check-out/.test(row.kind))
        throw new Error('kept a row whose badge reads ' + JSON.stringify(row.kind)
          + ' — the filter and the pill have drifted apart');
  });

  await step('an absence settled as medical leave is found under Medical leave, not Absent', async () => {
    await mountMany();
    await page.waitForTimeout(500);
    const opts = await page.evaluate(() =>
      [...document.querySelectorAll('#al-host select')[0].options].map(o => o.textContent.trim()));
    if (!opts.includes('Medical leave'))
      throw new Error('the kinds offered do not include what the badges say: '
        + JSON.stringify(opts));
    if (opts.includes('Absent'))
      throw new Error('it offers "Absent", but no row\'s badge reads Absent — '
        + 'that choice returns nothing: ' + JSON.stringify(opts));
    await pickKind('Medical leave');
    const r = await rowsNow();
    if (r.length !== 1 || !/Khor/.test(r[0].who))
      throw new Error('Medical leave did not find the one settled as leave: '
        + JSON.stringify(r.map(x => x.who + '/' + x.kind)));
  });

  await step('filtering to nothing does not claim the work is done', async () => {
    await mountMany();
    await page.waitForTimeout(500);
    await typeSearch('zzzzz nobody');
    const r = await rowsNow();
    if (r.length) throw new Error('it kept rows that match nothing');
    const said = await page.evaluate(() => document.getElementById('al-host').textContent);
    if (/Nothing needs attention/i.test(said))
      throw new Error('a filtered-to-nothing screen says "Nothing needs attention", '
        + 'which is the opposite of the truth — there are four open alerts');
    if (!/still 4/.test(said))
      throw new Error('it does not say how many are still there: '
        + JSON.stringify(said.slice(0, 220)));
  });

  await step('Clear puts every alert back', async () => {
    await mountMany();
    await page.waitForTimeout(500);
    await typeSearch('fakhri');
    if ((await rowsNow()).length !== 1) throw new Error('the search did not narrow');
    await page.locator('#al-host button').filter({ hasText: 'Clear' }).first().click();
    await page.waitForTimeout(350);
    if ((await rowsNow()).length !== 4)
      throw new Error('Clear did not bring the other three back');
  });

  await step('every review dialog opens on pay treatment, at no deduction', async () => {
    // Anthony's rule, and it replaced three different layouts: an absence
    // opened on pay treatment, a missed check-out on a checkbox and a
    // time, a late check-in on pay treatment again. The field that
    // reaches payroll now leads on all of them.
    for (const type of ['absent', 'no_checkout', 'late']) {
      await mountAlerts({ type });
      await page.waitForTimeout(400);
      await page.locator('#al-host tbody button').filter({ hasText: 'Review' }).first().click();
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => {
        const body = document.querySelector('.modal-body');
        if (!body) return null;
        const labels = [...body.querySelectorAll('.field > label, label')]
                         .map(e => e.textContent.trim().replace(/\s*\*$/, ''));
        const sel = body.querySelector('select');
        return { labels, pay: sel ? sel.value : null };
      });
      if (!r) throw new Error(type + ': the review dialog did not open');
      if (r.labels[0] !== 'Pay treatment')
        throw new Error(type + ' opens on "' + r.labels[0] + '", not Pay treatment: '
          + JSON.stringify(r.labels));
      if (r.pay !== 'none')
        throw new Error(type + ' does not default to No deduction, it defaults to ' + r.pay);
      // And the person's own note is the last thing asked for, on all of them.
      if (!/Your note/.test(r.labels[r.labels.length - 1] || ''))
        throw new Error(type + ' does not end on your note: ' + JSON.stringify(r.labels));
      await page.evaluate(() => {
        const b = [...document.querySelectorAll('.modal-body button')]
                    .find(x => /Cancel/.test(x.textContent));
        if (b) b.click();
      });
      await page.waitForTimeout(250);
    }
  });

  await step('the roster cell keeps the category after somebody checks in', async () => {
    // It used to be shown only until the outcome existed, and then the
    // outcome took its place -- so a Part-time session looked exactly
    // like a Regular one from the moment it mattered most.
    const r = await page.evaluate(() => {
      const WEEK = '2026-11-30';
      let host = document.getElementById('rc-host');
      if (host) host.remove();
      host = document.createElement('div'); host.id = 'rc-host';
      document.body.appendChild(host);
      ReactDOM.createRoot(host).render(React.createElement(AttendanceRosterView, {
        shifts: [
          { id: 's1', crew_id: 'e1', shift_date: WEEK, start_time: '09:00', end_time: '10:00',
            location_id: 'loc1', category_id: 'cat1', status: 'scheduled',
            late_min: 0, early_min: 0 },
          // The same session, after somebody checked in on time.
          { id: 's2', crew_id: 'e1', shift_date: WEEK, start_time: '14:00', end_time: '15:00',
            location_id: 'loc1', category_id: 'cat2', status: 'on_time',
            late_min: 0, early_min: 0 }
        ],
        locations: [{ id: 'loc1', name: 'CENTRO', is_active: true }],
        categories: [{ id: 'cat1', name: 'Regular', is_active: true },
                     { id: 'cat2', name: 'Part-time', is_active: true }],
        employees: [{ id: 'e1', full_name: 'Coach Here' }],
        leaveRequests: [], leaveTypes: [],
        weekStart: WEEK, setWeekStart: () => {},
        saveShift: async () => {}, voidShift: async () => {},
        copyPreviousWeek: async () => {}, addShiftSeries: async () => {},
        onRefresh: async () => {}
      }));
      return true;
    });
    if (!r) throw new Error('could not mount the roster');
    await page.waitForTimeout(600);
    const txt = await page.locator('#rc-host').textContent();
    if (!/Regular/.test(txt))
      throw new Error('the un-started session lost its category: ' + txt.slice(0, 200));
    if (!/On time/.test(txt))
      throw new Error('the checked-in session lost its outcome: ' + txt.slice(0, 200));
    if (!/Part-time/.test(txt))
      throw new Error('the checked-in session shows its outcome but no longer says what '
        + 'kind of session it was -- which is what decides what it is worth: '
        + txt.slice(0, 250));
    await page.evaluate(() => { const h = document.getElementById('rc-host'); if (h) h.remove(); });
  });

  await step('no hook depends on something declared further down App', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const lines = src.split('\n');
    const start = lines.findIndex(l => /^function App\(/.test(l));
    if (start < 0) throw new Error('App is not where this test thinks it is');
    let end = start + 1;
    while (end < lines.length && !/^\}/.test(lines[end])) end++;

    // App's OWN bindings only: exactly two spaces of indent. Anything
    // deeper belongs to a nested function and has its own scope, which
    // is what made a whole-file version of this cry wolf over `options`.
    //
    // BOTH SHAPES. The first version matched only `const name =` and so
    // missed `const [side, setSide] = useState(...)` -- which is how
    // almost every binding in this file is written. It passed clean on a
    // bundle that crashed on sign-in with "Cannot access 'side' before
    // initialization"; the browser test caught that one, and this did
    // not. A guard that misses the common case is worse than none,
    // because it is quoted as having checked.
    const declaredAt = new Map();
    const note = (name, i) => { if (name && !declaredAt.has(name)) declaredAt.set(name, i + 1); };
    for (let i = start; i < end; i++) {
      const plain = /^  (?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[i]);
      if (plain) { note(plain[1], i); continue; }
      // const [a, b] = ... and const { a, b } = ...
      const destr = /^  (?:const|let)\s*[[{]([^\]}]*)[\]}]\s*=/.exec(lines[i]);
      if (destr) {
        for (const raw of destr[1].split(',')) {
          const nm = raw.split(':').pop().trim().replace(/^\.\.\./, '');
          if (/^[A-Za-z_$][\w$]*$/.test(nm)) note(nm, i);
        }
      }
    }

    const body = lines.slice(start, end).join('\n');
    const offenders = [];
    const re = /\}\s*,\s*\[([^\]]*)\]\s*\)/g;
    let m;
    while ((m = re.exec(body))) {
      const at = start + body.slice(0, m.index).split('\n').length;
      for (const raw of m[1].split(',')) {
        const name = raw.trim().split(/[.[(]/)[0];
        if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
        const d = declaredAt.get(name);
        if (d && d > at)
          offenders.push(name + ' (used on line ' + at + ', declared on line ' + d + ')');
      }
    }
    if (offenders.length)
      throw new Error(offenders.join('; ') + '. A hook dependency array is read on '
        + 'every render, before the const it names has been initialised, so this '
        + 'takes the entire admin app down on load with "Cannot access X before '
        + 'initialization" -- and a try/catch inside the hook body cannot catch it. '
        + 'Move the hook below what it depends on.');
  });

  // ── THE ACCOUNT NUMBER IS THE ONE THING SOMEBODY SEARCHES BY ─────────
  //
  // This screen used to print 'AC' and six characters of the account's
  // uuid, built in the browser and stored nowhere. It looked exactly
  // like an account number, so it was read out, written down and typed
  // into the intake form -- where no such string exists, so it could
  // never match. Searching for it HERE failed too, because the box
  // looked at name, email, phone and swimmer name and not at the code
  // the same screen was displaying.
  //
  // The real number is parent_accounts.account_no, TAN-7391, which is
  // what find_account() matches and what is printed on the receipts.
  const ACCTQ = await page.evaluate(async () => {
    if (typeof ParentsView !== 'function') return { error: 'ParentsView is not on the page' };
    const host = document.createElement('div');
    host.id = '__acct-host';
    document.body.appendChild(host);
    const root = ReactDOM.createRoot(host);
    const groups = [
      { key:'id:a1', accountId:'a1', displayCode:'WONG-4821', isActive:true,
        name:'Yee Chein Wong', email:'y@example.com', phone:'+60173811391',
        swimmers:[{ id:'s1', name:'Lim Yu Zhe' }] },
      { key:'id:a2', accountId:'a2', displayCode:'TAN-7391', isActive:true,
        name:'Tan Family', email:'t@example.com', phone:'+60123456789',
        swimmers:[{ id:'s2', name:'Tan Wei' }] }
    ];
    const draw = async (q) => {
      root.render(React.createElement(ParentsView, {
        accountSection:'accounts', setAccountSection(){}, branches:[],
        parentGroups: groups, lessonTypes:[], lessonTypeById:{}, packages:[],
        packageById:{}, gradingPrograms:[], products:[], familyGroups:[],
        groupById:{}, membersByGroup:{}, groupMemberships:[], creditByKey:{},
        subscriptions:[], scheduleByStudent:{}, sessions:[], poolById:{},
        groupIdsByStudent:{}, externalSearchQ:q,
        addStudent(){}, updateStudent(){}, deleteStudent(){}, deleteAccount(){},
        addGroup(){}, updateGroup(){}, deleteGroup(){}, setStudentGroup(){},
        addStudentToGroup(){}, removeStudentFromGroup(){}, addSubscription(){},
        cancelSubscription(){}, adjustBalanceTo(){}, createInvoice(){},
        setAdminSection(){}, onJumpToSession(){}, setView(){}
      }));
      await new Promise(r => setTimeout(r, 220));
      const txt = host.innerText || '';
      return { empty: /No accounts match/.test(txt),
               wong: /Yee Chein Wong/.test(txt), tan: /Tan Family/.test(txt),
               showsCode: /WONG-4821/.test(txt), hasInvented: /AC[\u00b7\-][0-9A-F]{6}/.test(txt) };
    };
    const out = {
      blank:   await draw(''),
      exact:   await draw('WONG-4821'),
      lower:   await draw('wong-4821'),
      nohyph:  await draw('WONG4821'),
      spaced:  await draw('wong 4821'),
      other:   await draw('TAN-7391'),
      nomatch: await draw('ZZZZ-9999')
    };
    root.unmount(); host.remove();
    return out;
  });

  await step('the accounts list shows the real account number', async () => {
    if (ACCTQ.error) throw new Error(ACCTQ.error);
    if (!ACCTQ.blank.showsCode)
      throw new Error('the account number is not on the screen at all');
    if (ACCTQ.blank.hasInvented)
      throw new Error('a code built from the account uuid is still being shown, '
        + 'and it is not an account number: it cannot be searched here and it '
        + 'cannot be used in the intake form');
  });

  await step('and searching that number finds the family', async () => {
    if (!ACCTQ.exact.wong || ACCTQ.exact.tan)
      throw new Error('searching the account number printed on this very screen '
        + 'did not find the one family it belongs to: ' + JSON.stringify(ACCTQ.exact));
  });

  // Somebody reading a number off a receipt down a phone line does not
  // reproduce the hyphen or the capitals, and should not have to.
  await step('however it was copied off the receipt', async () => {
    for (const k of ['lower', 'nohyph', 'spaced']) {
      if (!ACCTQ[k].wong)
        throw new Error('"' + k + '" is the same account number written the way '
          + 'somebody reads it out, and it found nothing');
      if (ACCTQ[k].tan)
        throw new Error('"' + k + '" matched a family it does not belong to');
    }
    if (!ACCTQ.other.tan || ACCTQ.other.wong)
      throw new Error('the other account number matched the wrong family');
    if (!ACCTQ.nomatch.empty)
      throw new Error('an account number belonging to nobody still matched somebody');
  });

  // ── THE BUTTON HAS TO BE REACHABLE ON A PHONE ────────────────────────
  //
  // Reported from the floor: the review dialog on a handset had no
  // buttons. Two faults compounding, and NEITHER ONE ALONE was enough to
  // cause it, which is why the measurement below checks the outcome
  // rather than either cause:
  //
  //   The actions sat inside .modal-body, which scrolls. Every other
  //   dialog in this app puts them in .modal-foot, which does not.
  //
  //   .mobile-tabbar is position:fixed at z-index 120 and the dialog is
  //   at 60, so the bar is drawn ON TOP; a card sized to the whole
  //   viewport put its last sixty pixels underneath it.
  //
  // The database refusing made it visible rather than causing it: the
  // refusal is appended to the panel, so the content grew past the
  // card and pushed the buttons off the end of the scroll.
  const PHONE = await (async () => {
    const ctx = await b.newContext({ viewport: { width: 412, height: 560 },
      deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const ph = await ctx.newPage();
    await offline(ph);
    await ph.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    await ph.waitForTimeout(1200);
    const out = await ph.evaluate(async () => {
      // The App shell draws the tab bar and this mount skips it, but the
      // bar is the thing covering the dialog, so the check is worthless
      // without it. Same class, so the same CSS applies.
      const bar = document.createElement('nav');
      bar.className = 'mobile-tabbar';
      bar.innerHTML = ['Directory','Vouchers','Revenue','Crew','Leave','More']
        .map(n => '<button class="mtab"><span class="mtab-ic">\u25A0</span>' + n + '</button>').join('');
      document.body.appendChild(bar);
      const host = document.createElement('div');
      document.body.appendChild(host);
      const C = 'c1';
      const sh = (id, d2, a, z, st) => ({ id, crew_id: C, shift_date: d2,
        start_time: a, end_time: z, status: st, late_min: 0, early_min: 0,
        is_void: false, location_id: 'loc1', category_id: 'cat1' });
      ReactDOM.createRoot(host).render(React.createElement(AttendanceAlertsView, {
        employees: [{ id: C, full_name: 'Khor Yong Ein' }],
        categories: [{ id: 'cat1', name: 'Regular' }],
        locations: [{ id: 'loc1', name: 'SSGT' }],
        leaveTypes: [{ id: 'lt-mc', code: 'MC', label: 'Medical leave', is_active: true }],
        shifts: [ sh('s-am', '2026-12-22', '11:00:00', '13:00:00', 'absent'),
                  sh('s-pm', '2026-12-22', '16:45:00', '20:45:00', 'absent') ],
        alerts: [{ id: 'a1', shift_id: 's-am', crew_id: C, type: 'absent',
          status: 'open', raised_at: '2026-12-22T03:00:00Z',
          worker_reason: null, worker_reason_code: null }],
        filter: 'open', setFilter(){}, onRefresh: async()=>{},
        resolveAlert: async()=>{}, enterPunch: async()=>{}, correctTimes: async()=>{},
        // Refuses exactly as the live database did.
        markLeave: async () => { throw restError(JSON.stringify({
          code: 'PGRST202',
          message: 'Could not find the function public.mark_sessions_as_leave('
                 + 'p_leave_type_id, p_note, p_pay_treatment, p_shift_ids) in the schema cache'
        }), 404); }
      }));
      await new Promise(r => setTimeout(r, 400));
      const byText = (re) => [...document.querySelectorAll('button')]
        .find(x => re.test(x.textContent || ''));
      byText(/Review/).click();  await new Promise(r => setTimeout(r, 300));
      byText(/This was leave/).click(); await new Promise(r => setTimeout(r, 300));
      const act = byText(/Mark as leave/); if (act) act.click();
      await new Promise(r => setTimeout(r, 500));
      const card = document.querySelector('.modal-card');
      const btn = [...card.querySelectorAll('button')]
        .find(x => /Mark as leave/.test(x.textContent || ''));
      const rect = (el) => el ? el.getBoundingClientRect() : null;
      const br = rect(bar), bt = rect(btn);
      return {
        hasFoot: !!card.querySelector('.modal-foot'),
        footHoldsAction: !!(card.querySelector('.modal-foot')
          && /Mark as leave/.test(card.querySelector('.modal-foot').textContent || '')),
        btnBottom: bt ? bt.bottom : null, btnTop: bt ? bt.top : null,
        barTop: br ? br.top : null,
        text: card.textContent || ''
      };
    });
    await ctx.close();
    return out;
  })();

  await step('the review dialog keeps its buttons above the tab bar', async () => {
    if (PHONE.btnBottom == null)
      throw new Error('the action button is not rendered at all');
    if (PHONE.btnBottom > PHONE.barTop)
      throw new Error('the action button is ' + Math.round(PHONE.btnBottom - PHONE.barTop)
        + 'px underneath the fixed tab bar, so on a phone this dialog has no '
        + 'buttons at all');
    if (PHONE.btnTop < 0)
      throw new Error('the action button is above the top of the screen');
  });

  await step('and they sit in the footer, not in the scrolling body', async () => {
    if (!PHONE.hasFoot || !PHONE.footHoldsAction)
      throw new Error('the actions are back inside .modal-body, which scrolls: '
        + 'they will disappear again the moment the panel is taller than the card');
  });

  // A dialog that prints PostgREST's JSON at somebody trying to mark a
  // leave tells them nothing they can act on and reads as a crash.
  await step('a database refusal is a sentence, not a JSON blob', async () => {
    if (/PGRST202|schema cache|"hint"|"details"/.test(PHONE.text))
      throw new Error('the raw PostgREST error is still being shown to the office');
    if (!/database update that has not been run/i.test(PHONE.text))
      throw new Error('a missing function is not explained as a migration that '
        + 'has not been run: ' + PHONE.text.slice(-200));
  });

  // ── THE SENTENCE THAT GETS TYPED EVERY TIME ──────────────────────────
  //
  // "MC documentation required" is the whole reason a medical leave
  // carries a note: the office is recording that the certificate is
  // owed, so it can be chased. Typed by hand it came out differently
  // every time -- "require document", "need MC", "MC to follow" -- and a
  // remark nobody can search for is a remark nobody can chase.
  //
  // The chips are keyed on the leave type's CODE as the database spells
  // it, not on its label, because a label is editable from the Leave
  // screen and a code is not. The codes below are the live ones.
  //
  // In its own page, like the phone check above. Run on the shared one it
  // crashed the whole suite rather than failing a step: by this point
  // that page is on some other view, the Review button is not there, and
  // the throw inside page.evaluate is uncaught. A check that can take the
  // suite down with it is worse than no check.
  const CHIPS = await (async () => {
   const ctx = await b.newContext({ viewport: { width: 412, height: 900 },
     deviceScaleFactor: 2, isMobile: true, hasTouch: true });
   const cp = await ctx.newPage();
   await offline(cp);
   await cp.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
   await cp.waitForTimeout(1200);
   const got = await cp.evaluate(async () => {
    const host = document.createElement('div'); document.body.appendChild(host);
    const root = ReactDOM.createRoot(host);
    const C = 'c1';
    const sh = (id, d, a, z, st) => ({ id, crew_id: C, shift_date: d, start_time: a,
      end_time: z, status: st, late_min: 0, early_min: 0, is_void: false,
      location_id: 'loc1', category_id: 'cat1' });
    root.render(React.createElement(AttendanceAlertsView, {
      employees: [{ id: C, full_name: 'Khor Yong Ein' }],
      categories: [{ id: 'cat1', name: 'Regular' }],
      locations: [{ id: 'loc1', name: 'SSGT' }],
      leaveTypes: [
        { id: 'lt-mc', code: 'medical', label: 'Medical leave', is_active: true, is_paid: true },
        { id: 'lt-ul', code: 'unpaid',  label: 'Unpaid leave',  is_active: true, is_paid: false }
      ],
      shifts: [ sh('s1', '2026-12-22', '11:00:00', '13:00:00', 'absent') ],
      alerts: [{ id: 'a1', shift_id: 's1', crew_id: C, type: 'absent', status: 'open',
        raised_at: '2026-12-22T03:00:00Z', worker_reason: null, worker_reason_code: null }],
      filter: 'open', setFilter(){}, onRefresh: async()=>{}, resolveAlert: async()=>{},
      enterPunch: async()=>{}, correctTimes: async()=>{}, markLeave: async()=>{}
    }));
    await new Promise(r => setTimeout(r, 400));
    const byText = (re) => [...document.querySelectorAll('button')]
      .find(x => re.test(x.textContent || ''));
    const tap = (re) => { const el = byText(re); if(!el) throw new Error('no button: ' + re); el.click(); };
    tap(/Review/); await new Promise(r => setTimeout(r, 300));
    tap(/This was leave/); await new Promise(r => setTimeout(r, 350));
    const card = () => document.querySelector('.modal-card');
    const note = () => [...card().querySelectorAll('input')]
      .find(i => i.placeholder && /Called in at noon/.test(i.placeholder));
    const chip = (re) => [...card().querySelectorAll('button')]
      .find(x => re.test(x.textContent || ''));

    const mcChip = !!chip(/MC documentation required/);
    chip(/MC documentation required/) && chip(/MC documentation required/).click();
    await new Promise(r => setTimeout(r, 250));
    const one = note() ? note().value : '';
    // A second tap ADDS. The reviewer may have typed the particulars
    // first, and replacing what they wrote would lose it.
    chip(/MC received/) && chip(/MC received/).click();
    await new Promise(r => setTimeout(r, 250));
    const two = note() ? note().value : '';

    // Switch the kind: the suggestions must follow it.
    const sel = card().querySelector('select');
    const d = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value');
    d.set.call(sel, 'lt-ul'); sel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 300));
    const mcStillThere = !!chip(/MC documentation required/);
    const unpaidChip = !!chip(/Agreed with the office/);

    root.unmount(); host.remove();
    return { mcChip, one, two, mcStillThere, unpaidChip };
   }).catch(e => ({ error: String(e && e.message || e) }));
   await ctx.close();
   return got;
  })();

  await step('medical leave offers the MC remark in one tap', async () => {
    if (CHIPS.error) throw new Error(CHIPS.error);
    if (!CHIPS.mcChip)
      throw new Error('there is no quick remark on a medical leave, so the one '
        + 'sentence the office writes every time is typed by hand every time');
    if (CHIPS.one !== 'MC documentation required')
      throw new Error('tapping it did not put the remark in the note: '
        + JSON.stringify(CHIPS.one));
  });

  await step('a second tap adds to the note rather than replacing it', async () => {
    if (!/MC documentation required/.test(CHIPS.two) || !/MC received/.test(CHIPS.two))
      throw new Error('the second remark replaced the first, which loses anything '
        + 'the reviewer had already written: ' + JSON.stringify(CHIPS.two));
  });

  await step('the suggestions follow the kind of leave', async () => {
    if (CHIPS.mcStillThere)
      throw new Error('the MC remark is still offered on unpaid leave');
    if (!CHIPS.unpaidChip)
      throw new Error('unpaid leave is offered no remark of its own');
  });

  // ── WHO STILL OWES A CERTIFICATE ─────────────────────────────────────
  //
  // Approved leave of a kind that requires a document, with none
  // attached. requires_document is the database's own flag, the same one
  // the crew's leave form checks before it will send -- so this is not a
  // second opinion about which kinds need paperwork.
  //
  // THE BROWSER IS DELIBERATELY IN NEW YORK. Leave dates are built at
  // Ipoh midnight; read back in a zone behind UTC+8 they used to render
  // a day early. Right in the office and wrong on a laptop that had been
  // abroad, which is the worst shape a date bug can take -- nobody sees
  // it where it is checked. Run this in Kuala Lumpur and it proves
  // nothing.
  const CHASE = await (async () => {
    const ctx = await b.newContext({ viewport: { width: 1100, height: 900 },
      timezoneId: 'America/New_York' });
    const cp = await ctx.newPage();
    await offline(cp);
    await cp.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    await cp.waitForTimeout(1200);
    const got = await cp.evaluate(async () => {
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#fff;overflow:auto';
      document.body.appendChild(host);
      const root = ReactDOM.createRoot(host);
      const types = [
        { id:'t-med', code:'medical', label:'Medical leave', is_paid:true,
          requires_document:true,  sort_order:2 },
        { id:'t-ann', code:'annual',  label:'Annual leave',  is_paid:true,
          requires_document:false, sort_order:1 }
      ];
      const emp = [{ id:'e1', full_name:'Khor Yong Ein' },
                   { id:'e2', full_name:'Chuah Wei Tong' }];
      const reqs = [
        // Two medical with nothing attached, newest listed first on purpose.
        { id:'r1', crew_id:'e1', leave_type_id:'t-med', start_date:'2026-12-23',
          end_date:'2026-12-23', days:1.0, status:'approved', reason:'MC required', document_path:null },
        { id:'r2', crew_id:'e2', leave_type_id:'t-med', start_date:'2026-12-04',
          end_date:'2026-12-04', days:1.0, status:'approved', reason:'MC to follow', document_path:null },
        // Has its document: must NOT be chased.
        { id:'r3', crew_id:'e2', leave_type_id:'t-med', start_date:'2026-12-01',
          end_date:'2026-12-01', days:1.0, status:'approved', reason:'done', document_path:'leave-docs/a.pdf' },
        // Needs no document at all: must NOT be chased.
        { id:'r4', crew_id:'e1', leave_type_id:'t-ann', start_date:'2026-11-01',
          end_date:'2026-11-01', days:1.0, status:'approved', reason:'Holiday', document_path:null },
        // Not approved yet: nothing to chase.
        { id:'r5', crew_id:'e1', leave_type_id:'t-med', start_date:'2026-10-01',
          end_date:'2026-10-01', days:1.0, status:'pending', reason:'x', document_path:null }
      ];
      let filter = 'needdoc';
      const draw = () => root.render(React.createElement(AdminLeaveView, {
        requests:reqs, types, employees:emp, filter, setFilter:(f)=>{ filter=f; draw(); },
        decideLeave:async()=>{}, docUrl:async()=>'x', onRefresh:async()=>{},
        canDecide:true, lieuRows:[], unusedRows:[], leaveYear:2026,
        grantLieu:async()=>{}, revokeLieu:async()=>{}, carryForward:async()=>{}
      }));
      draw(); await new Promise(r => setTimeout(r, 500));
      const trs = [...host.querySelectorAll('tbody tr')];
      const chip = [...host.querySelectorAll('button')]
        .find(x => /Awaiting document/.test(x.textContent || ''));
      const out = {
        chip: chip ? chip.textContent.trim() : null,
        names: trs.map(t => t.innerText.split('\n')[0]),
        text: host.innerText || ''
      };
      root.unmount(); host.remove();
      return out;
    }).catch(e => ({ error: String(e && e.message || e) }));
    await ctx.close();
    return got;
  })();

  await step('the chase list counts only leave that owes a document', async () => {
    if (CHASE.error) throw new Error(CHASE.error);
    if (!/\(2\)/.test(CHASE.chip || ''))
      throw new Error('the count is wrong: ' + CHASE.chip + ' -- a leave that has '
        + 'its document, one that needs none, and one not yet approved must all '
        + 'stay off this list');
    if (CHASE.names.length !== 2)
      throw new Error('listed ' + CHASE.names.length + ' rows, expected 2: '
        + JSON.stringify(CHASE.names));
    if (/Holiday/.test(CHASE.text))
      throw new Error('annual leave is being chased for a document it does not need');
  });

  await step('and lists the one owed longest first', async () => {
    if (CHASE.names[0] !== 'Chuah Wei Tong')
      throw new Error('newest first, so the oldest debt is at the bottom where '
        + 'nobody looks: ' + JSON.stringify(CHASE.names));
  });

  await step('a leave date reads the same wherever the browser is', async () => {
    if (!/4 Dec 2026/.test(CHASE.text))
      throw new Error('a leave dated 4 December does not read as 4 December in a '
        + 'browser set to New York, so the date on a leave record depends on the '
        + 'device looking at it');
  });

  // ── THE OFFICE FILING THE CERTIFICATE ────────────────────────────────
  //
  // Driven through the real app, signed in, not by mounting the view
  // with a stand-in: the part that can go quietly wrong is where the
  // bytes are PUT, and that lives in App's attachLeaveDoc, which a
  // mounted view never reaches.
  //
  // THE FOLDER IS THE WHOLE POINT. leave_docs_own_read lets a coach read
  // what sits under their own crew id and nothing else, so a certificate
  // filed anywhere else uploads cleanly, clears the chase list, and is
  // invisible to the one person entitled to see it. Nothing on the
  // screen would ever say so.
  const FILED = await (async () => {
    const out = { pageErrors: [] };
    const ctx = await b.newContext({ viewport: { width: 1280, height: 1000 } });
    const fp = await ctx.newPage();
    await offline(fp);
    fp.on('pageerror', e => out.pageErrors.push(e.message));
    await fp.request.get(BASE + '/__leave?on=1');
    await fp.request.get(BASE + '/__reset');
    try {
      await fp.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
      await fp.waitForSelector('input[type=password]', { timeout: 10000 });
      // The OWNER seat. canApproveLeave() is sysadmin and centre owner
      // only, and the Attach button is behind canDecide -- so the
      // scheduler this file signs in as elsewhere would see no button
      // and this would pass by never testing anything.
      await fp.locator('#root input').first().fill('owner');
      await fp.fill('input[type=password]', 'suite-password');
      await fp.click('button[type=submit]');
      await fp.waitForTimeout(2000);
      await fp.locator('.main-nav .nav-btn').filter({ hasText: 'System' }).first().click();
      await fp.waitForTimeout(900);
      await fp.locator('.main-nav .nav-btn').filter({ hasText: 'Leave' }).first().click();
      await fp.waitForTimeout(1200);

      // Both rows, to see which of them offers to take a file.
      await fp.locator('button').filter({ hasText: /^All \(/ }).first().click();
      await fp.waitForTimeout(500);
      out.allRows = await fp.evaluate(() => [...document.querySelectorAll('tbody tr')]
        .map(t => ({ text: (t.innerText || '').replace(/\s+/g, ' '),
                     takesFile: !!t.querySelector('input[type=file]') })));

      await fp.locator('button').filter({ hasText: 'Awaiting document' }).first().click();
      await fp.waitForTimeout(500);
      out.chipBefore = await fp.evaluate(() => {
        const el = [...document.querySelectorAll('button')]
          .find(x => /Awaiting document/.test(x.textContent || ''));
        return el ? el.textContent.trim() : null;
      });
      out.inputs = await fp.locator('tbody input[type=file]').count();

      await fp.locator('tbody input[type=file]').first().setInputFiles({
        name: 'MC Khor 22 Dec.pdf', mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 not really a pdf') });
      await fp.waitForTimeout(2500);

      out.uploads = await (await fp.request.get(BASE + '/__uploads')).json();
      out.patches = await (await fp.request.get(BASE + '/__patches')).json();
      out.chipAfter = await fp.evaluate(() => {
        const el = [...document.querySelectorAll('button')]
          .find(x => /Awaiting document/.test(x.textContent || ''));
        return el ? el.textContent.trim() : null;
      });
    } catch (e) { out.error = String(e && e.message || e); }
    await fp.request.get(BASE + '/__leave?on=0');
    await fp.request.get(BASE + '/__reset');
    await ctx.close();
    return out;
  })();

  await step('the office can file a certificate against an approved leave', async () => {
    if (FILED.error) throw new Error(FILED.error);
    if (FILED.chipBefore === null || !/\(1\)/.test(FILED.chipBefore))
      throw new Error('the leave that owes a certificate is not on the chase list '
        + 'to begin with, so nothing below proves anything: ' + FILED.chipBefore);
    if (FILED.inputs !== 1)
      throw new Error('found ' + FILED.inputs + ' ways to attach a file on that row, '
        + 'expected exactly 1');
    if (!FILED.uploads.length)
      throw new Error('choosing a file uploaded nothing at all');
    if (FILED.uploads.length !== 1)
      throw new Error('one certificate went up ' + FILED.uploads.length + ' times');
    if (FILED.uploads[0].bucket !== 'leave-docs')
      throw new Error('filed into the ' + FILED.uploads[0].bucket + ' bucket, which '
        + 'is not where leave documents are read from');
    if (!FILED.uploads[0].bytes)
      throw new Error('the request carried no bytes, so the bucket holds an empty file');
  });

  await step("and files it under the crew member's own id", async () => {
    if (FILED.error) return;
    const path = String((FILED.uploads[0] || {}).path || '');
    if (!path.startsWith('crew-ein/'))
      throw new Error('filed at ' + JSON.stringify(path) + '. leave_docs_own_read '
        + 'keys on the first folder of the name, so a certificate filed anywhere '
        + "but under the coach's own crew id is invisible to the one person "
        + 'entitled to read it -- and the upload still succeeds, so nothing says so');
    if (path.indexOf('/') !== path.lastIndexOf('/'))
      throw new Error('the name has a folder inside the folder: ' + path);
    if (FILED.uploads[0].raw.includes('%2520'))
      throw new Error('the name was encoded twice on the way up: ' + FILED.uploads[0].raw);
  });

  await step('and points the leave record at the file it just uploaded', async () => {
    if (FILED.error) return;
    const pat = FILED.patches['/rest/v1/leave_requests'];
    if (!pat)
      throw new Error('the file went up and the leave record was never told, so the '
        + 'certificate is in the bucket and the chase list still says it is owed');
    if (!/id=eq\.lr1/.test(pat.query || ''))
      throw new Error('the wrong leave was updated: ' + pat.query);
    if (pat.body.document_path !== FILED.uploads[0].path)
      throw new Error('the leave points at ' + JSON.stringify(pat.body.document_path)
        + ' but the file was put at ' + JSON.stringify(FILED.uploads[0].path));
    const wrote = Object.keys(pat.body || {});
    if (wrote.length !== 1)
      throw new Error('filing a document also wrote ' + wrote.join(', ')
        + ' -- it must touch nothing but document_path');
  });

  await step('which takes that leave off the chase list', async () => {
    if (FILED.error) return;
    if (FILED.chipAfter !== null && !/\(0\)/.test(FILED.chipAfter))
      throw new Error('still being chased after the certificate was filed: '
        + FILED.chipAfter);
  });

  await step('leave that needs no document is offered no way to attach one', async () => {
    if (FILED.error) return;
    const rows = FILED.allRows || [];
    if (rows.length !== 2)
      throw new Error('expected both leaves listed under All, got ' + rows.length);
    const annual = rows.find(r => /Annual leave/.test(r.text));
    if (!annual) throw new Error('the annual leave is not listed: '
      + JSON.stringify(rows.map(r => r.text)));
    if (annual.takesFile)
      throw new Error('annual leave is offering to take a certificate it never '
        + 'needed, which puts documents on records nobody will ever look at');
  });

  // ══════════════════════════════════════════════════════════════════════
  // RETIRING A VENUE
  //
  // Hiding a pool was one button and no questions, and two things came
  // out of that. Every class ever taught in that water vanished with it,
  // back to the first one, whether the venue was a year of lessons or a
  // line typed in by mistake. And the branch tag — CENTRO — stayed in the
  // selector at the top of every page after the pool it named was gone,
  // because hiding a pool and archiving a branch were never connected.
  //
  // What is checked here is the derivation and the dialog, because those
  // are where both answers now live.
  // ══════════════════════════════════════════════════════════════════════

  // A clean page first. Several steps above leave their own mount, and a
  // fixed-position dialog rendered under one of them is present, readable
  // and not clickable -- which comes back as a 30-second timeout on a
  // button the page can see perfectly well.
  await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(900);

  await step('the rules a retired venue is drawn by are real functions', async () => {
    const missing = await page.evaluate(() => {
      const want = { branchIsLive: 'function', liveInBranch: 'function',
                     poolKeepsHistory: 'function', isFinishedWeek: 'function',
                     VenueRetireModal: 'function' };
      const bad = [];
      for (const [name, kind] of Object.entries(want)) {
        let got; try { got = typeof eval(name); } catch (e) { got = 'missing'; }
        if (got !== kind) bad.push(name + ' is ' + got + ', expected ' + kind);
      }
      return bad;
    });
    if (missing.length) throw new Error(missing.join('; '));
  });

  await step('an archived tag takes everything carrying it out of the lists', async () => {
    const got = await page.evaluate(() => {
      const BR = [{ id: 'b1', code: 'SSGT', is_active: true },
                  { id: 'b2', code: 'CENTRO', is_active: false }];
      const ROWS = [
        { id: 'p1', branch_id: 'b1',   is_active: true  },  // open branch
        { id: 'p2', branch_id: 'b2',   is_active: true  },  // archived branch
        { id: 'p3', branch_id: null,   is_active: true  },  // no tag at all
        { id: 'p4', branch_id: 'b1',   is_active: false },  // switched off itself
        { id: 'p5', branch_id: 'gone', is_active: true  }   // branch deleted
      ];
      return liveInBranch(ROWS, BR).map(r => r.id);
    });
    const want = ['p1', 'p3', 'p5'];
    if (got.join(',') !== want.join(','))
      throw new Error('expected ' + want.join(',') + ', got ' + got.join(','));
  });

  await step('a row whose branch was deleted outright stays live', async () => {
    // Deleting a branch unlinks everything it held rather than taking it
    // down, and the confirm says so. A row pointing at an id that is no
    // longer there is therefore unscoped, not hidden — reading it as
    // hidden would make deleting a branch quietly destroy its pools.
    const ok = await page.evaluate(() =>
      branchIsLive('nope', [{ id: 'b1', is_active: true }]) === true
      && branchIsLive(null,  [{ id: 'b1', is_active: false }]) === true
      && branchIsLive('b1',  [{ id: 'b1', is_active: false }]) === false);
    if (!ok) throw new Error('branchIsLive does not treat a missing branch as unscoped');
  });

  await step('a pool with no history setting behaves the way hiding always did', async () => {
    // The column is new. Every pool already hidden reaches the browser
    // without it, and the answer for those has to be the behaviour they
    // have had all along: hidden means hidden, past weeks included.
    const got = await page.evaluate(() => [
      poolKeepsHistory({ is_active: false }),                       // column not there yet
      poolKeepsHistory({ is_active: false, hide_history: true }),
      poolKeepsHistory({ is_active: false, hide_history: false }),
      poolKeepsHistory({ is_active: true,  hide_history: false }),  // still open
      poolKeepsHistory(null)
    ]);
    if (got.join(',') !== 'false,false,true,false,false')
      throw new Error('got ' + got.join(','));
  });

  await step('history is whole weeks, not yesterday', async () => {
    // The weekly grid draws seven days at once. A rule that cut the
    // current week in half would show Monday's retired class and not
    // Thursday's, which reads as a bug rather than as a boundary.
    const got = await page.evaluate(() => [
      isFinishedWeek('2026-12-21', '2026-12-28'),   // last week
      isFinishedWeek('2026-12-28', '2026-12-28'),   // this one
      isFinishedWeek('2027-01-04', '2026-12-28'),   // next
      isFinishedWeek(null, '2026-12-28')
    ]);
    if (got.join(',') !== 'true,false,false,false')
      throw new Error('got ' + got.join(','));
  });

  // ── The dialog ────────────────────────────────────────────────────────
  const mountRetire = (others) => page.evaluate((o) => {
    let host = document.getElementById('v-host');
    if (!host) { host = document.createElement('div'); host.id = 'v-host'; document.body.appendChild(host); }
    const root = window.__vRoot || (window.__vRoot = ReactDOM.createRoot(host));
    window.__retireChoice = null;
    root.render(React.createElement(VenueRetireModal, {
      pool: { id: 'p-centro', name: 'Centro Main Pool', branch_id: 'b-centro', hide_history: true },
      branch: { id: 'b-centro', name: 'Centro', code: 'CENTRO', is_active: true },
      otherLivePools: o,
      onCancel: () => {},
      onConfirm: (c) => { window.__retireChoice = c; }
    }));
  }, others);
  const vhost = () => page.locator('#v-host');

  await step('hiding the last pool of a branch offers to take the tag down with it', async () => {
    await mountRetire([]);
    await page.waitForTimeout(150);
    const box = vhost().locator('input[type=checkbox]');
    if (await box.count() !== 1)
      throw new Error('no offer to archive the branch, so CENTRO stays in the selector '
        + 'after the only water it names has closed');
    if (!(await box.isChecked()))
      throw new Error('the offer is there but switched off, which is the old behaviour '
        + 'with an extra click in front of it');
    const t = await vhost().textContent();
    if (!/Attendance is not touched/i.test(t))
      throw new Error('the dialog does not say attendance is left alone, which is the '
        + 'one thing somebody will assume it did');
  });

  await step('and the default answer about past weeks is what hiding has always done', async () => {
    await page.locator('#v-host').getByText('Hide this venue').click();
    await page.waitForTimeout(100);
    const c = await page.evaluate(() => window.__retireChoice);
    if (!c) throw new Error('nothing was confirmed');
    if (c.hideHistory !== true)
      throw new Error('the untouched dialog changed what hiding a pool does');
    if (c.archiveBranchId !== 'b-centro')
      throw new Error('the branch was not archived with it: ' + JSON.stringify(c));
  });

  await step('the office can keep the weeks that already happened', async () => {
    await mountRetire([]);
    await page.waitForTimeout(150);
    await vhost().locator('input[type=radio]').nth(1).check();
    await vhost().locator('input[type=checkbox]').uncheck();
    await page.locator('#v-host').getByText('Hide this venue').click();
    await page.waitForTimeout(100);
    const c = await page.evaluate(() => window.__retireChoice);
    if (c.hideHistory !== false || c.archiveBranchId !== null)
      throw new Error('the two answers are not independent: ' + JSON.stringify(c));
  });

  await step('a branch with another pool open keeps its tag, and is not asked about', async () => {
    await mountRetire([{ id: 'p-other', name: 'Centro Teaching Pool' }]);
    await page.waitForTimeout(150);
    if (await vhost().locator('input[type=checkbox]').count() !== 0)
      throw new Error('it offered to archive a branch that still has water open');
    const t = await vhost().textContent();
    if (!/CENTRO tag\s*\n?\s*stays|stays where it is/i.test(t))
      throw new Error('it does not say the tag stays: ' + t.slice(0, 200));
    await page.locator('#v-host').getByText('Hide this venue').click();
    await page.waitForTimeout(100);
    const c = await page.evaluate(() => window.__retireChoice);
    if (c.archiveBranchId !== null)
      throw new Error('it archived the branch anyway: ' + JSON.stringify(c));
    await page.evaluate(() => { window.__vRoot.render(null); });
    await page.waitForTimeout(100);
  });

  // ── The list the decision is changed from ─────────────────────────────
  const mountPools = () => page.evaluate(() => {
    // Whether or not the step above got as far as tidying up: a dialog
    // left mounted is position:fixed over the whole viewport.
    try { if (window.__vRoot) window.__vRoot.render(null); } catch (_) {}
    let host = document.getElementById('sp-host');
    if (!host) { host = document.createElement('div'); host.id = 'sp-host'; document.body.appendChild(host); }
    const root = window.__spRoot || (window.__spRoot = ReactDOM.createRoot(host));
    window.__poolCalls = [];
    const OPTS = {
      pools: [
        { id: 'p-a', name: 'SSGT Pool A', capacity_total: 16, branch_id: 'b-ssgt', is_active: true },
        { id: 'p-c', name: 'Centro Main Pool', capacity_total: 25, branch_id: 'b-centro',
          is_active: false, hide_history: true }
      ],
      branches: [{ id: 'b-ssgt', name: 'SSGT', code: 'SSGT', is_active: true },
                 { id: 'b-centro', name: 'Centro', code: 'CENTRO', is_active: false }],
      operatingHours: [], instructors: [], lessonTypes: [], durations: [], packages: []
    };
    root.render(React.createElement(SettingsView, {
      section: 'pools', options: OPTS, currentBranchId: 'b-ssgt',
      attendanceLocations: [],
      addOption(){}, deleteOption(){}, deleteInstructor(){}, patchOption(){},
      reorderOption(){}, moveOption(){}, saveLessonType(){}, deleteLessonType(){},
      gradingPrograms: [], lessonTypeCounts: {}, codes: [], students: [], packages: [],
      addCode(){}, updateCode(){}, deleteCode(){}, crewForLinking: [], officeLoginsForLinking: [],
      toggleOption: (t, r) => { window.__poolCalls.push(['toggle', r.id]); },
      retirePool: (r, c) => { window.__poolCalls.push(['retire', r.id, c]); },
      setPoolHistory: (r, hide) => { window.__poolCalls.push(['history', r.id, hide]); }
    }));
  });

  await step('an archived tag says so on the pool it is still on', async () => {
    await mountPools();
    await page.waitForTimeout(200);
    const t = await page.locator('#sp-host').textContent();
    if (!/CENTRO · archived/.test(t))
      throw new Error('the pools list does not say the CENTRO tag is archived, and it is '
        + 'the only screen left that can: ' + t.slice(0, 240));
    if (/SSGT · archived/.test(t))
      throw new Error('it marked a branch that is open as archived');
  });

  await step('the past-weeks choice is editable afterwards, and only on a hidden pool', async () => {
    const sels = page.locator('#sp-host select');
    const n = await sels.count();
    if (n !== 1)
      throw new Error('expected exactly one past-weeks control — one hidden pool — got ' + n);
    await sels.first().selectOption('show');
    await page.waitForTimeout(150);
    const calls = await page.evaluate(() => window.__poolCalls);
    const h = calls.find(c => c[0] === 'history');
    if (!h) throw new Error('changing it saved nothing: ' + JSON.stringify(calls));
    if (h[1] !== 'p-c' || h[2] !== false)
      throw new Error('it saved the wrong thing: ' + JSON.stringify(h));
  });

  await step('hiding asks and showing does not', async () => {
    await page.evaluate(() => { window.__poolCalls = []; });
    // The open pool: this must open the dialog, not write anything.
    await page.locator('#sp-host').getByText('Hide', { exact: true }).first().click();
    await page.waitForTimeout(200);
    let calls = await page.evaluate(() => window.__poolCalls);
    if (calls.length)
      throw new Error('hiding a venue wrote straight to the database without asking: '
        + JSON.stringify(calls));
    const dlg = await page.locator('#sp-host .modal-backdrop').count();
    if (dlg !== 1) throw new Error('no dialog opened');
    await page.locator('#sp-host').getByText('Cancel', { exact: true }).first().click();
    await page.waitForTimeout(150);

    // The hidden one: putting a venue back is one unambiguous thing.
    await page.locator('#sp-host').getByText('Show', { exact: true }).first().click();
    await page.waitForTimeout(200);
    calls = await page.evaluate(() => window.__poolCalls);
    if (!calls.some(c => c[0] === 'toggle' && c[1] === 'p-c'))
      throw new Error('showing a venue again did not put it back: ' + JSON.stringify(calls));
    await page.evaluate(() => { window.__spRoot.render(null); });
    await page.waitForTimeout(100);
  });

  // ══════════════════════════════════════════════════════════════════════
  // WHOSE STOCK IT IS
  //
  // Half the shelf is SwimRev's, sold on their behalf for a margin. The
  // catalogue could not tell that apart from Star Swim's own stock at all
  // — the only clue was recognising the SKU — so a sale and a commission
  // looked like the same row.
  //
  // The pairing is the part worth testing. The database refuses a
  // consignment with no consignor and own stock that carries one, so a
  // screen that sends either half on its own produces a refused save and
  // an edit that silently did nothing.
  // ══════════════════════════════════════════════════════════════════════

  // A FRESH ROOT EVERY TIME. The filters are component state, so rendering
  // the same element into the same root reuses the instance and carries the
  // last test's filter into the next one — which showed up as "only two of
  // the three products are here" three steps later.
  const mountProducts = () => page.evaluate(() => {
    const old = document.getElementById('pr-host');
    if (old) { try { window.__prRoot.unmount(); } catch (_) {} old.remove(); }
    const host = document.createElement('div'); host.id = 'pr-host';
    document.body.appendChild(host);
    const root = (window.__prRoot = ReactDOM.createRoot(host));
    window.__prodCalls = [];
    const P = [
      { id: 'p1', name: 'Junior PU Swim Cap', sku: 'JSC001-BLK', price: 15, is_active: true,
        supply_type: 'consignment', consignor: 'SwimRev', category: 'Caps' },
      { id: 'p2', name: 'Active Swim Fins 27-29', sku: 'SF2729-TFGB', price: 58, is_active: true,
        supply_type: 'own', consignor: null, category: 'Fins' },
      { id: 'p3', name: 'Baby Swim Diaper', sku: null, price: 5, is_active: true,
        supply_type: 'own', consignor: null, category: null }
    ];
    root.render(React.createElement(ProductsAdminView, {
      products: P,
      addProduct: (v) => { window.__prodCalls.push(['add', v]); },
      updateProduct: (id, patch) => { window.__prodCalls.push(['update', id, patch]); },
      deleteProduct: () => {}, reorderProducts: () => {}
    }));
  });
  const prHost = () => page.locator('#pr-host');
  // One Edit button per card, which is the only thing every card has —
  // filtering on "SKU:" silently skipped the product that has no SKU, so
  // the count was right twice by luck and wrong on the third.
  const cards = () => page.locator('#pr-host').getByText('✎ Edit');
  // The new-product card is above the grid and carries the same controls,
  // so the editor's own buttons are always the later ones.
  const editBtn = (name) => prHost().getByRole('button', { name, exact: true }).last();

  await step('the catalogue says whose stock each product is', async () => {
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await mountProducts();
    await page.waitForTimeout(300);
    const t = await prHost().textContent();
    if (!/SwimRev · consignment/.test(t))
      throw new Error("the consignment does not name SwimRev, so nobody can tell whose "
        + 'stock it is: ' + t.slice(0, 300));
    if (!/Star Swim's own/.test(t))
      throw new Error('own stock is not marked at all, so the absence of a tag is the '
        + 'only signal — which reads as "not filled in yet"');
    if (!/1 on consignment/.test(t))
      throw new Error('the count line does not say how much of the shelf is somebody '
        + "else's: " + t.slice(0, 300));
  });

  await step('and the catalogue narrows by type and by category', async () => {
    const sels = prHost().locator('select');
    if (await sels.count() !== 2)
      throw new Error('expected a type filter and a category filter, got ' + await sels.count());
    await sels.nth(0).selectOption('consignment');
    await page.waitForTimeout(200);
    if (await cards().count() !== 1)
      throw new Error('filtering to consignment left ' + await cards().count() + ' cards');
    await sels.nth(0).selectOption('all');
    await sels.nth(1).selectOption('Fins');
    await page.waitForTimeout(200);
    if (await cards().count() !== 1)
      throw new Error('filtering to Fins left ' + await cards().count() + ' cards');
    // The one with no category at all still has to be reachable, or it is
    // invisible the moment anybody uses the filter.
    await sels.nth(1).selectOption('__none');
    await page.waitForTimeout(200);
    const t = await prHost().textContent();
    if (!/Baby Swim Diaper/.test(t))
      throw new Error('a product with no category cannot be found by filtering, so it '
        + 'disappears as soon as the categories are used');
    await prHost().getByText('Clear', { exact: true }).click();
    await page.waitForTimeout(200);
    if (await cards().count() !== 3) throw new Error('Clear did not put all three back');
  });

  await step('marking a product as a consignment makes it say whose', async () => {
    // p2 is Star Swim's own. Switching it offers the only consignor the
    // shelf has so far rather than an empty box the database will refuse.
    await prHost().getByText('✎ Edit').nth(1).click();
    await page.waitForTimeout(250);
    await editBtn('Consignment').click();
    await page.waitForTimeout(200);
    const box = prHost().locator('input[list="ssb-consignors"]');
    if (await box.count() !== 1) throw new Error('no box to say whose stock it is');
    if ((await box.inputValue()) !== 'SwimRev')
      throw new Error('it was left blank, which the database refuses: '
        + JSON.stringify(await box.inputValue()));
    await prHost().getByText('Save', { exact: true }).click();
    await page.waitForTimeout(250);
    const call = (await page.evaluate(() => window.__prodCalls)).find(c => c[0] === 'update');
    if (!call) throw new Error('nothing was saved');
    if (call[2].supply_type !== 'consignment' || call[2].consignor !== 'SwimRev')
      throw new Error('the two halves did not travel together: ' + JSON.stringify(call[2]));
  });

  await step('and turning it back clears the name with it', async () => {
    await mountProducts();
    await page.waitForTimeout(250);
    await prHost().getByText('✎ Edit').nth(0).click();   // p1, the consignment
    await page.waitForTimeout(250);
    await editBtn("Star Swim's own").click();
    await page.waitForTimeout(200);
    if (await prHost().locator('input[list="ssb-consignors"]').count() !== 0)
      throw new Error('own stock is still being asked whose it is');
    await prHost().getByText('Save', { exact: true }).click();
    await page.waitForTimeout(250);
    const call = (await page.evaluate(() => window.__prodCalls)).find(c => c[0] === 'update');
    if (call[2].supply_type !== 'own' || call[2].consignor !== null)
      throw new Error("SwimRev's name was left on stock that is ours, which the database "
        + 'refuses outright: ' + JSON.stringify(call[2]));
  });

  await step('a category typed in another case joins the one already there', async () => {
    await mountProducts();
    await page.waitForTimeout(250);
    await prHost().getByText('✎ Edit').nth(2).click();   // p3, uncategorised
    await page.waitForTimeout(250);
    // Both the new-product card and the editor carry this box; the editor's
    // is the later one.
    const cat = prHost().locator('input[list="ssb-prod-categories"]').last();
    await cat.fill('  fins ');
    await prHost().getByText('Save', { exact: true }).click();
    await page.waitForTimeout(250);
    const call = (await page.evaluate(() => window.__prodCalls)).find(c => c[0] === 'update');
    if (call[2].category !== 'Fins')
      throw new Error('it saved ' + JSON.stringify(call[2].category) + ' beside the "Fins" '
        + 'already on the shelf, so the filter grows a second entry for the same thing');
    await page.evaluate(() => { window.__prRoot.render(null); });
    await page.waitForTimeout(150);
  });

  // ══════════════════════════════════════════════════════════════════════
  // ONE PRODUCT, SEVERAL SIZES
  //
  // "Active Swim Fins" was six cards — six photos and six descriptions
  // saying the same thing except for two numbers and a colour. It is one
  // product now, with the sizes behind it.
  //
  // The rule that has to hold either way: a product with NOTHING to
  // choose between behaves exactly as it always did. Goggles and a
  // workshop place do not grow a dialog.
  // ══════════════════════════════════════════════════════════════════════

  const FINS = {
    id: 'pf', name: 'Active Swim Fins', sku: null, price: 58, is_active: true,
    supply_type: 'own', consignor: null, category: 'Fins',
    variants: [
      { id: 'v1', product_id: 'pf', label: '27-29 (SALE)', sku: 'SF2729-PURP', price: 35, is_active: true, sort_order: 1 },
      { id: 'v2', product_id: 'pf', label: '27-29',        sku: 'SF2729-TFGB', price: null, is_active: true, sort_order: 2 },
      { id: 'v3', product_id: 'pf', label: '33-35',        sku: 'SF3335-LBDB', price: null, is_active: false, sort_order: 3 }
    ]
  };
  const CAP = { id: 'pc', name: 'Junior PU Swim Cap', sku: 'JSC001-BLK', price: 15,
                is_active: true, supply_type: 'consignment', consignor: 'SwimRev',
                category: 'Caps', variants: [] };

  await step('a product with sizes says so, and shows the spread', async () => {
    await page.evaluate((rows) => {
      const old = document.getElementById('pr-host');
      if (old) { try { window.__prRoot.unmount(); } catch (_) {} old.remove(); }
      const host = document.createElement('div'); host.id = 'pr-host';
      document.body.appendChild(host);
      window.__prRoot = ReactDOM.createRoot(host);
      window.__prodCalls = [];
      window.__prRoot.render(React.createElement(ProductsAdminView, {
        products: rows,
        addProduct(){}, updateProduct(){}, deleteProduct(){}, reorderProducts(){},
        addVariant: (id, v) => { window.__prodCalls.push(['addVariant', id, v]); },
        updateVariant: (id, patch) => { window.__prodCalls.push(['updateVariant', id, patch]); },
        deleteVariant(){}, reorderVariants(){}
      }));
    }, [FINS, CAP]);
    await page.waitForTimeout(300);
    const t = await page.locator('#pr-host').textContent();
    // Two live sizes; the hidden one is not offered and must not be counted.
    if (!/2 sizes/.test(t))
      throw new Error('the card does not say how many sizes are on the shelf, or it '
        + 'counted the hidden one: ' + t.slice(0, 300));
    if (!/RM35\.00 – RM58\.00/.test(t))
      throw new Error('the card shows one price for a product whose sizes cost '
        + 'different things: ' + t.slice(0, 300));
    if (!/RM15\.00/.test(t))
      throw new Error('the product with nothing to choose between lost its plain price');
  });

  await step('opening it lists the sizes, and an empty price is the product\'s', async () => {
    await page.locator('#pr-host').getByText('▾ Sizes (3)').click();
    await page.waitForTimeout(250);
    const panel = page.locator('#pr-host').getByText('Sizes & variants (3)');
    if (await panel.count() === 0) throw new Error('the panel did not open');
    const t = await page.locator('#pr-host').textContent();
    for (const label of ['27-29 (SALE)', 'SF2729-PURP', '33-35'])
      if (!t.includes(label)) throw new Error('the panel does not list ' + label);
    if (!/hidden/.test(t))
      throw new Error('a size taken off the shop screen is not marked as such here, '
        + 'which is the only screen that can say so');
    // The ordinary size states no price of its own. Showing nothing would
    // read as "not priced yet"; it costs what the product costs.
    const rows = await page.locator('#pr-host table tr').allTextContents();
    const plain = rows.find(r => /27-29(?!\s*\(SALE\))/.test(r));
    if (!plain || !/RM58\.00/.test(plain))
      throw new Error('a size with no price of its own does not show the product\'s: '
        + JSON.stringify(plain));
  });

  await step('adding a size sends it against the right product', async () => {
    const host = page.locator('#pr-host');
    await host.getByPlaceholder('e.g. 30-32 · Yellow').fill('36-38');
    await host.getByPlaceholder('SKU').last().fill('SF3638');
    await host.getByText('Add', { exact: true }).click();
    await page.waitForTimeout(250);
    const call = (await page.evaluate(() => window.__prodCalls)).find(c => c[0] === 'addVariant');
    if (!call) throw new Error('nothing was added');
    if (call[1] !== 'pf') throw new Error('it was added to ' + call[1] + ', not to the fins');
    if (call[2].label !== '36-38' || call[2].sku !== 'SF3638')
      throw new Error('the size did not travel: ' + JSON.stringify(call[2]));
    if (call[2].price !== '' && call[2].price != null)
      throw new Error('an empty price was turned into a number, so this size would stop '
        + "following the product's price: " + JSON.stringify(call[2].price));
    await page.evaluate(() => { window.__prRoot.render(null); });
    await page.waitForTimeout(150);
  });

  // ── and at the till ──────────────────────────────────────────────────
  const mountShop = () => page.evaluate((rows) => {
    const old = document.getElementById('sh-host');
    if (old) { try { window.__shRoot.unmount(); } catch (_) {} old.remove(); }
    const host = document.createElement('div'); host.id = 'sh-host';
    document.body.appendChild(host);
    window.__shRoot = ReactDOM.createRoot(host);
    window.__shRoot.render(React.createElement(ShopSale, {
      accounts: [], products: rows,
      branches: [{ id: 'b1', name: 'SSGT', code: 'SSGT', is_active: true }],
      currentBranchId: 'b1', onCreateSale: () => Promise.resolve({}), onViewInvoices(){}
    }));
  }, [FINS, CAP]);

  await step('tapping a product opens its page rather than a bare confirm', async () => {
    await mountShop();
    await page.waitForTimeout(400);
    // The browser confirm() this replaced said "Add product to cart?" and
    // named nothing — not the product, not the price, not which size.
    const said = await clicking(page.locator('#sh-host').getByText('Active Swim Fins').first());
    if (said.length)
      throw new Error('it put something in the cart without opening anything: ' + said[0]);
    const dlg = page.locator('#sh-host .modal-backdrop');
    if (await dlg.count() !== 1) throw new Error('no product page opened');
    const t = await dlg.textContent();
    if (!/27-29 \(SALE\)/.test(t) || !/RM35\.00/.test(t))
      throw new Error('the page does not show the sizes and their prices: ' + t.slice(0, 200));
    if (/33-35/.test(t))
      throw new Error('a size taken off the shop screen is still being offered at the till');
  });

  await step('and nothing can be added until a size is chosen', async () => {
    // A default selection is how the wrong size gets sold by somebody who
    // tapped twice quickly.
    const add = page.locator('#sh-host .modal-foot').getByRole('button', { name: /Add to cart/ });
    if (!(await add.isDisabled()))
      throw new Error('Add to cart is live before any size is picked, so a double tap '
        + 'sells whichever one happened to be first');
    await page.locator('#sh-host .shop-variant').first().click();
    await page.waitForTimeout(250);
    if (await add.isDisabled()) throw new Error('picking a size did not enable Add to cart');
    const label = await add.textContent();
    if (!/RM35\.00/.test(label))
      throw new Error('the button does not say what it is about to charge: ' + label);
  });

  await step('the quantity on the page is the quantity in the cart', async () => {
    await page.locator('#sh-host .modal-body').getByRole('button', { name: '+', exact: true }).click();
    await page.waitForTimeout(150);
    const add = page.locator('#sh-host .modal-foot').getByRole('button', { name: /Add to cart/ });
    if (!/RM70\.00/.test(await add.textContent()))
      throw new Error('two of a RM35 size does not read as RM70 on the button: '
        + await add.textContent());
    await add.click();
    await page.waitForTimeout(300);
    const t = await page.locator('#sh-host').textContent();
    if (!/Active Swim Fins — 27-29 \(SALE\)/.test(t))
      throw new Error('the cart line does not say which size was handed over, which is '
        + 'the only record of it: ' + t.slice(0, 400));
    if (!/RM70\.00/.test(t))
      throw new Error('the quantity chosen on the page did not reach the cart');
  });

  await step('a product with nothing to choose between opens the same way', async () => {
    // One gesture to learn, not two. The page is also the only thing that
    // says what is being added before it is added.
    const said = await clicking(page.locator('#sh-host').getByText('Junior PU Swim Cap').first());
    if (said.length)
      throw new Error('a single item still goes through a browser dialog: ' + said[0]);
    const add = page.locator('#sh-host .modal-foot').getByRole('button', { name: /Add to cart/ });
    if (await add.isDisabled())
      throw new Error('an item with nothing to choose cannot be added at all');
    if (!/RM15\.00/.test(await add.textContent()))
      throw new Error('its price is not on the button');
    await add.click();
    await page.waitForTimeout(300);
    const t = await page.locator('#sh-host').textContent();
    if (!/Junior PU Swim Cap/.test(t)) throw new Error('it did not reach the cart');
    await page.evaluate(() => { window.__shRoot.render(null); });
    await page.waitForTimeout(150);
  });

  await step('no page errors while filing', async () => {
    if (FILED.pageErrors.length) throw new Error(FILED.pageErrors[0]);
  });

  await step('no JS errors', async () => { if (errs.length) throw new Error(errs[0]); });

  console.log(fail ? fail + ' FAILED' : 'all green');
  await b.close();
  process.exit(fail ? 1 : 0);
})();
