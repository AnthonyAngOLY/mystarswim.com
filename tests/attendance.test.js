// ─────────────────────────────────────────────────────────────────────────
// The attendance PWA — the Week screen, and who else is on.
//
//   node tests/attendancemock.js &    (or let run.sh do it)
//   node tests/attendance.test.js
//
// WHY
// attendance/app.js had no suite of any kind: files.test.js checks that
// its BUILD matches the worker's and that the shell pre-caches files that
// exist, which says nothing about what any screen draws. This covers the
// one thing an instructor now relies on — who they are working with
// tomorrow — and the rule around it, which is that a roster nobody has
// published answers with nothing.
//
// Four ways this can go quietly wrong, each with an assertion below:
//
//   The screen asks for the whole week instead of tomorrow onward, and
//   names appear under days already worked.
//   The list is keyed by date rather than by shift, so the people at the
//   morning pool turn up again under the afternoon one at a different
//   pool.
//   A session with nobody else on it draws nothing, which is exactly what
//   a feature that failed to load looks like.
//   An unpublished week reads as "no sessions", which to a worker means a
//   week off rather than a roster still being written.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const { launch } = require('./browser');

const BASE = process.env.BASE || 'http://127.0.0.1:8907';

(async () => {
  const b = await launch();
  const page = await (await b.newContext({
    viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true
  })).newPage();
  // A fix the fence will refuse, so that the refusal and the way past it
  // can be driven. The mock answers 403 to a tap with no reason whatever
  // the coordinates are; this is here so the app gets a position at all.
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 4.5975, longitude: 101.0901 });
  const errs = [];
  let fail = 0;
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));

  const step = async (n, f) => {
    try { await f(); console.log('PASS  ' + n); }
    catch (e) { console.log('FAIL  ' + n + ' -> ' + String(e.message).split('\n')[0]); fail++; }
  };

  const dates = await (await page.request.get(BASE + '/__dates')).json();
  const calls = () => page.request.get(BASE + '/__calls').then(r => r.json());

  await page.goto(BASE + '/attendance/', { waitUntil: 'networkidle' });
  // config.js plants the session, so the first load lands on the login
  // screen and the second is signed in.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(900);

  await step('it opens signed in, on Today', async () => {
    if (await page.locator('#loginScreen').isVisible())
      throw new Error('still on the login screen');
    if (!(await page.locator('#viewToday').isVisible()))
      throw new Error('Today is not the screen it opens on');
  });

  const openWeek = async () => {
    await page.locator('#mainNav button[data-view="Week"]').click();
    await page.waitForTimeout(700);
  };
  const nextWeek = async () => {
    await page.locator('#wkmNext').click();
    await page.waitForTimeout(700);
  };

  await step('the Week screen draws this week', async () => {
    await openWeek();
    if (!(await page.locator('#viewWeek').isVisible())) throw new Error('Week did not open');
    const n = await page.locator('#weekList .wkday').count();
    if (n !== 7) throw new Error('expected 7 days, drew ' + n);
  });

  // ── Tomorrow onward, and not a day before it ──────────────────────────
  await step('it asks about tomorrow onward, never the days already worked', async () => {
    const plus = (iso, n) => {
      const d = new Date(iso + 'T12:00:00Z');
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const tomorrow = plus(dates.today, 1);
    const lastDayOfWeek = plus(dates.thisMon, 6);
    const a = (await calls()).get_my_roster_buddies;

    // ON THE LAST DAY OF THE WEEK there is no tomorrow inside the week
    // on screen, so asking nothing is the rule being obeyed, not broken.
    // Asserted that way round rather than skipped: this step failed for
    // one day in seven -- in Kuala Lumpur, from midnight on Sunday --
    // and a test that is wrong about the code once a week is a test
    // somebody eventually deletes.
    if (dates.today >= lastDayOfWeek) {
      if (a && a.p_from <= dates.today)
        throw new Error('nothing in this week is still ahead, and it asked about '
          + a.p_from + ' anyway');
      return;
    }
    if (!a) throw new Error('the Week screen never asked who else is on');
    if (a.p_from < tomorrow)
      throw new Error('asked from ' + a.p_from + ', which is ' + dates.today + ' or earlier');
  });

  await step('today and yesterday carry no "also here" line', async () => {
    const html = await page.locator('#weekList').innerHTML();
    if (/Should Not Appear/.test(html))
      throw new Error("today's session lists who else is on; that belongs on Today");
    if (/Also Not This One/.test(html))
      throw new Error('a day already worked lists who else was on');
  });

  // ── Next week: every day is in the future ─────────────────────────────
  await step('next week names who else is on, with their hours', async () => {
    await nextWeek();
    const html = await page.locator('#weekList').innerHTML();
    if (!/Siti Rahman/.test(html)) throw new Error('the colleague on the same shift is not named');
    if (!/Ahmad Faiz/.test(html))  throw new Error('the second colleague is not named');
    if (!/9:00 AM/.test(html))     throw new Error("the colleague's start time is not shown");
    if (!/1:00 PM/.test(html))     throw new Error("the colleague's end time is not shown");
  });

  await step('the names sit under the session they belong to, not the day', async () => {
    // Two sessions that Monday, at two different pools. Siti and Ahmad are
    // on the morning one only.
    const rows = page.locator('#weekList .wkday').nth(0).locator('.wkrow');
    const am = await rows.nth(0).innerHTML();
    const pm = await rows.nth(1).innerHTML();
    if (!/Siti Rahman/.test(am)) throw new Error('the morning session does not name its colleague');
    if (/Siti Rahman/.test(pm))
      throw new Error('the afternoon session at another pool inherited the morning list');
  });

  await step('a session with nobody else on it says so, rather than nothing', async () => {
    const pm = await page.locator('#weekList .wkday').nth(0).locator('.wkrow').nth(1).innerHTML();
    if (!/On your own/.test(pm))
      throw new Error('a lone session draws nothing, which is what a broken feature looks like');
  });

  // ── A roster nobody published ─────────────────────────────────────────
  await step('an unpublished week says so, rather than reading as a week off', async () => {
    await nextWeek();                       // the week after next: not published
    const t = await page.locator('#weekList').innerText();
    if (/No sessions this week/.test(t))
      throw new Error('an unpublished roster reads as "no sessions", which means a week off');
    if (!/not been published/i.test(t))
      throw new Error('it does not say the roster is unpublished: ' + JSON.stringify(t.slice(0, 120)));
  });

  await step('and it does not ask who is on in a week nobody has published', async () => {
    // Not an access rule — the function refuses anyway. It is that the
    // screen should not be drawing names it is about to be told it cannot
    // have.
    const html = await page.locator('#weekList').innerHTML();
    if (/Also here/.test(html)) throw new Error('it drew colleagues for an unpublished week');
  });

  // ── Before the SQL has been run ───────────────────────────────────────
  // The site deploys from main the moment the merge lands; the SQL is run
  // by hand afterwards. For those minutes the phone is calling a function
  // the database does not have. A week screen that breaks there is a week
  // screen that breaks for every instructor at once.
  await step('a database without the new function still draws the week', async () => {
    await page.request.get(BASE + '/__drop?fn=get_my_roster_buddies');
    errs.length = 0;
    // Back to this week and forward one, so this lands on next week --
    // the published one with sessions on it -- rather than wherever the
    // previous step left the screen.
    await page.locator('#wkmToday').click();
    await page.waitForTimeout(600);
    await nextWeek();
    const t = await page.locator('#weekList').innerText();
    if (/not been published/i.test(t) || !/\d/.test(t))
      throw new Error('the week came back empty when only the colleague list was missing');
    const html = await page.locator('#weekList').innerHTML();
    if (/Also here/.test(html)) throw new Error('it drew colleagues it could not have had');
    if (errs.length) throw new Error('it threw: ' + errs[0]);
  });

  await step('and the rest of the week still reads normally', async () => {
    const html = await page.locator('#weekList').innerHTML();
    if (!/Main Pool/.test(html)) throw new Error('the sessions themselves are gone too');
    if (!/On your own/.test(html))
      throw new Error('no answer at all is given, so a worker cannot tell the screen loaded');
    await page.request.get(BASE + '/__drop?reset=1');
  });

  // ── Ticking the syllabus from the poolside ────────────────────────────
  // The badge sits beside the swimmer's name on the class list, which is
  // where a coach is already looking when they have just watched the
  // child do the thing.
  const openClasses = async () => {
    await page.locator('#mainNav button[data-view="Classes"]').click();
    await page.waitForTimeout(900);
  };

  await step('a graded swimmer carries a level, an ungraded one carries none', async () => {
    await openClasses();
    const badges = await page.locator('#clsBody .lvlbtn').count();
    if (badges === 0) throw new Error('no level is shown beside any swimmer');
    if (badges !== 1)
      throw new Error('a swimmer on an ungraded lesson type was given a badge too: ' + badges);
    const t = await page.locator('#clsBody .lvlbtn').first().innerText();
    // The passport's own label, not the rung number: this swimmer holds
    // a sticker that says A.
    if (!/^A/.test(t)) throw new Error('the badge does not show the stage: ' + JSON.stringify(t));
    if (/L1/.test(t)) throw new Error('it printed the rung number over the badge label: ' + t);
    if (!/3/.test(t)) throw new Error('the badge does not show how many levels there are');
  });

  // A database with no grading module and a grading module that is
  // broken look identical to this screen unless it is told to tell them
  // apart. One is a shrug; the other cost a day of looking.
  await step('a syllabus module that is not installed changes nothing', async () => {
    await page.request.get(BASE + '/__drop?fn=my_roster_grading');
    await openClasses();
    if (await page.locator('#clsBody .lvlbtn').count() !== 0)
      throw new Error('badges drawn from a function that is not there');
    if (await page.locator('#clsBody .note.warn').count() !== 0)
      throw new Error('a database without the grading module is not a fault, '
        + 'and must not put a warning on a coach\u2019s class list');
    if (!await page.locator('#clsBody .stu').count())
      throw new Error('the class list itself did not survive');
    await page.request.get(BASE + '/__drop?reset=1');
  });

  await step('but a syllabus module that raises says so, and attendance still works', async () => {
    await page.request.get(BASE + '/__break?fn=my_roster_grading');
    try {
    await openClasses();
    const warn = page.locator('#clsBody .note.warn');
    if (await warn.count() !== 1)
      throw new Error('the badges failed and the class list said nothing — '
        + 'this is the whole fault, repeated');
    const t = await warn.innerText();
    if (!/badges/i.test(t))
      throw new Error('it does not say what is not working: ' + JSON.stringify(t));
    if (!/session_date/.test(t))
      throw new Error('it does not pass on the database\u2019s own words, which are '
        + 'the only thing that makes this findable: ' + JSON.stringify(t));
    // The coach can still do the job they opened the app for.
    if (!await page.locator('#clsBody .stu').count())
      throw new Error('a failed badge took the class list with it');
    if (!await page.locator('#clsBody .mk').count())
      throw new Error('attendance can no longer be marked');
    } finally {
      // Put it back whatever happened above. The first run of this left
      // the RPC broken for every test after it, and ten of them failed
      // for a reason none of them named.
      await page.request.get(BASE + '/__break?reset=1');
    }
    await openClasses();
    if (await page.locator('#clsBody .note.warn').count() !== 0)
      throw new Error('the warning outlived the fault');
  });

  await step('tapping it opens every level, not just the next one', async () => {
    await page.locator('#clsBody .lvlbtn').first().click();
    await page.waitForTimeout(700);
    const n = await page.locator('#gradePad .gms').count();
    if (n !== 3) throw new Error('expected all 3 levels, drew ' + n);
  });

  // It used to be appended to the class card, so it landed below every
  // name in the class: a coach tapping the second of five swimmers had
  // to scroll past the other four to find the pad they had just opened.
  await step('the pad opens directly under the name it belongs to', async () => {
    const where = await page.evaluate(() => {
      const pad = document.getElementById('gradePad');
      const prev = pad && pad.previousElementSibling;
      return {
        prevIsRow: !!(prev && prev.classList.contains('stu')),
        prevName: prev ? (prev.querySelector('.stu-nm') || {}).textContent : null,
        // Anything still between the pad and the end of the card means
        // the names below it were NOT pushed down.
        rowsAfter: pad ? pad.parentNode.querySelectorAll('.stu').length : 0
      };
    });
    if (!where.prevIsRow)
      throw new Error('the pad is not a sibling of the swimmer row — it is back '
        + 'at the bottom of the card');
    if (!/Mira Kwan/.test(where.prevName || ''))
      throw new Error('it opened under the wrong name: ' + JSON.stringify(where.prevName));
    if (where.rowsAfter < 2)
      throw new Error('the pad is not inside the list of names at all');
  });

  await step('the row it belongs to is marked while it is open', async () => {
    const n = await page.locator('#clsBody .stu.is-open').count();
    if (n !== 1) throw new Error('expected exactly one marked row, found ' + n);
  });

  // Eight stages of nine tasks is seventy-two rows. Folded, a stage is
  // its name and its bar.
  await step('one stage is unfolded, the rest are folded', async () => {
    const open = await page.locator('#gradePad .gms.is-open').count();
    if (open !== 1) throw new Error('expected 1 unfolded stage, found ' + open);
    const lists = await page.locator('#gradePad .gtasks').count();
    if (lists !== 1) throw new Error('task lists drawn for ' + lists + ' stages');
    // And it is the stage the swimmer is working on, not simply the first.
    if (!(await page.locator('#gradePad .gms').first()
            .evaluate(el => el.classList.contains('is-open'))))
      throw new Error('it did not open on the lowest unfinished stage');
  });

  await step('unfolding another stage folds the one that was open', async () => {
    await page.locator('#gradePad .gms').nth(1).locator('.gms-head').click();
    await page.waitForTimeout(250);
    if (await page.locator('#gradePad .gms.is-open').count() !== 1)
      throw new Error('two stages are open at once, which is the whole problem');
    if (!(await page.locator('#gradePad .gms').nth(1)
            .evaluate(el => el.classList.contains('is-open'))))
      throw new Error('the stage that was tapped did not open');
    // Back to where the other steps expect it.
    await page.locator('#gradePad .gms').first().locator('.gms-head').click();
    await page.waitForTimeout(250);
  });

  // However many stages are unfolded, the pad cannot push the rest of
  // the class off the screen: past its height it scrolls inside itself.
  await step('the pad is bounded, so the names below stay reachable', async () => {
    const box = await page.locator('#gradePad').evaluate(el => ({
      h: el.getBoundingClientRect().height, vh: window.innerHeight,
      scrolls: getComputedStyle(el).overflowY
    }));
    if (box.h > box.vh * 0.72)
      throw new Error('the pad is ' + Math.round(box.h) + 'px of a ' + box.vh
        + 'px screen');
    if (!/auto|scroll/.test(box.scrolls))
      throw new Error('nothing bounds it: overflow-y is ' + box.scrolls);
  });

  await step('tapping the name opens the same pad, and again closes it', async () => {
    await page.locator('#gradePad #gradeClose').click();
    await page.waitForTimeout(200);
    if (await page.locator('#gradePad').count())
      throw new Error('Close left it open');
    await page.locator('#clsBody .stu-nm').first().click();
    await page.waitForTimeout(700);
    if (!(await page.locator('#gradePad .gms').count()))
      throw new Error('tapping the name did nothing — the badge is a small target '
        + 'on a wet phone and the name is what a coach is looking at');
    await page.locator('#clsBody .stu-nm').first().click();
    await page.waitForTimeout(250);
    if (await page.locator('#gradePad').count())
      throw new Error('tapping the name again did not close it');
    if (await page.locator('#clsBody .stu.is-open').count())
      throw new Error('the row is still marked as open');
    // Re-open for the steps that follow.
    await page.locator('#clsBody .lvlbtn').first().click();
    await page.waitForTimeout(700);
  });

  await step('a row with no syllabus is not made to look tappable', async () => {
    const rows = await page.locator('#clsBody .stu').evaluateAll(els => els.map(e => ({
      nm: (e.querySelector('.stu-nm') || {}).textContent || '',
      tappable: e.hasAttribute('data-grow')
    })));
    const ungraded = rows.filter(r => /Ungraded Child/.test(r.nm))[0];
    if (!ungraded) throw new Error('the ungraded swimmer is not on the list');
    if (ungraded.tappable)
      throw new Error('a row that would open an empty pad invites the tap anyway');
  });

  // A coach hands the certificate over at the poolside. If the sentence
  // about what a level here is NOT lives only in a SQL comment, the
  // person saying it out loud has never read it.
  await step('the pad names the band the swimmer is in', async () => {
    const t = await page.locator('#gradePad').innerText();
    if (!/Swim Starters/.test(t))
      throw new Error('the pad does not name the band: ' + JSON.stringify(t.slice(0, 160)));
    if (!/0 of 2/.test(t))
      throw new Error('the pad counts across the ladder, not within the band: '
        + JSON.stringify(t.slice(0, 160)));
    // And the stage is still there: the band must not cost the one fact
    // the pad was opened to establish.
    if (!/no stage yet/.test(t))
      throw new Error('the band line swallowed the stage: ' + JSON.stringify(t.slice(0, 160)));
  });

  await step('the pad says which syllabus this ladder is', async () => {
    const t = await page.locator('#gradePad .gsyl').innerText();
    if (!/Malaysia Aquatics/.test(t) || !/BADGES/.test(t) || !/v1\.0/.test(t))
      throw new Error('no credit line in the pad: ' + JSON.stringify(t));
    if (await page.locator('#gradePad .gsylnote').count())
      throw new Error('the paragraph is open before anybody asked for it');
    await page.locator('#gradePad .gsyl').click();
    await page.waitForTimeout(250);
    if (!/separate assessment/i.test(await page.locator('#gradePad .gsylnote').innerText()))
      throw new Error('the note does not say a MAS award is separate');
    await page.locator('#gradePad .gsyl').click();
    await page.waitForTimeout(250);
    if (await page.locator('#gradePad .gsylnote').count())
      throw new Error('it will not fold away again');
  });

  await step('a level with a roundel shows it, round, in place of the pill', async () => {
    const lvl = page.locator('#gradePad .gms').first().locator('.gms-lvl');
    if (!(await lvl.evaluate(el => el.classList.contains('has-img'))))
      throw new Error('the level with artwork still draws the L1 pill');
    const bg = await lvl.evaluate(el => getComputedStyle(el).backgroundColor);
    if (!/rgba\(0, 0, 0, 0\)|transparent/.test(bg))
      throw new Error('a transparent roundel sits on a filled pill: ' + bg);
    if (!(await lvl.locator('img').evaluate(el => el.naturalWidth) > 0))
      throw new Error('the roundel did not load — the path is wrong');
    // The one without artwork keeps its pill, so the fallback is alive.
    const plain = page.locator('#gradePad .gms').nth(1).locator('.gms-lvl');
    if (await plain.evaluate(el => el.classList.contains('has-img')))
      throw new Error('a level with no artwork was given the image treatment');
    if ((await plain.innerText()).trim() !== 'B')
      throw new Error('the lettered pill stopped saying which rung it is');
  });

  await step('the pad names each rung the way its badge does', async () => {
    const pills = await page.locator('#gradePad .gms .gms-lvl')
      .evaluateAll(els => els.map(e => (e.getAttribute('title') || e.textContent).trim()));
    if (pills.length !== 3) throw new Error('expected 3 rungs, read ' + pills.length);
    // Rung 1 carries artwork, so its label lives in the title; rungs 2
    // and 3 are lettered pills. Either way the badge's own name wins.
    if (!/Stage A/.test(pills[0])) throw new Error('rung 1 is not Stage A: ' + pills[0]);
    if (pills[1] !== 'B') throw new Error('rung 2 pill is not B: ' + JSON.stringify(pills[1]));
    if (pills[2] !== '1') throw new Error('rung 3 pill is not 1: ' + JSON.stringify(pills[2]));
  });

  // Eight rungs in one grey is a ladder a coach has to read to tell
  // apart. The colours are what distinguishes them on the printed
  // passport, and the pill is where that belongs on the screen.
  await step('a stage pill is filled with that stage\u2019s own colour', async () => {
    const pills = await page.locator('#gradePad .gms').evaluateAll(els => els.map(e => {
      const p = e.querySelector('.gms-lvl');
      return { c: e.style.getPropertyValue('--c').trim(),
               ink: e.style.getPropertyValue('--ct').trim(),
               bg: getComputedStyle(p).backgroundColor,
               fg: getComputedStyle(p).color };
    }));
    // Tortoise is #159C8B in the ladder the mock serves.
    if (pills[1].c !== '#159C8B')
      throw new Error('the stage colour is not on the row: ' + JSON.stringify(pills[1].c));
    if (pills[1].bg !== 'rgb(21, 156, 139)')
      throw new Error('the pill is not filled with it: ' + pills[1].bg);
    // Crab carries no colour of its own, so the syllabus colour stands
    // in -- #0A435E -- rather than the pill dropping back to grey.
    if (pills[2].bg !== 'rgb(10, 67, 94)')
      throw new Error('a stage with no colour of its own did not fall back to the '
        + 'syllabus colour: ' + pills[2].bg);
    if (pills[0].bg === pills[1].bg)
      throw new Error('two stages drew the same colour, which is the thing this fixes');
  });

  // The ink is chosen from the colour, not fixed. #159C8B takes black at
  // 6.2:1 and would have been 3.4:1 in white -- below AA -- and the
  // desktop panel wrote white whatever the colour was.
  await step('the letter on the pill is readable on whatever colour that is', async () => {
    const got = await page.locator('#gradePad .gms').evaluateAll(els => els.map(e => ({
      c: e.style.getPropertyValue('--c').trim(),
      ink: e.style.getPropertyValue('--ct').trim(),
      fg: getComputedStyle(e.querySelector('.gms-lvl')).color
    })));
    const want = { '#F0713C': '#0F172A', '#159C8B': '#0F172A', '#0A435E': '#FFFFFF' };
    got.forEach(p => {
      if (want[p.c] === undefined)
        throw new Error('a stage colour the test does not know about: ' + JSON.stringify(p.c));
      if (p.ink !== want[p.c])
        throw new Error(p.c + ' asked for ' + JSON.stringify(p.ink)
          + ' when the readable choice is ' + want[p.c]);
    });
    if (got[2].fg !== 'rgb(255, 255, 255)')
      throw new Error('the darkest stage did not end up with white text: ' + got[2].fg);
    if (got[1].fg === 'rgb(255, 255, 255)')
      throw new Error('a mid-tone stage still drew white text, which is the '
        + 'unreadable case: ' + got[1].fg);
  });

  // A broken-image glyph with "Stage" beside it is what a missing icons
  // bucket looked like on a coach's phone, and it read as a bug in the
  // syllabus rather than a file that would not load.
  await step('a roundel that will not load falls back to its pill', async () => {
    const lvl = page.locator('#gradePad .gms').first().locator('.gms-lvl');
    await lvl.locator('img').dispatchEvent('error');
    await page.waitForTimeout(120);
    const after = await lvl.evaluate(el => ({
      cls: el.className, txt: el.textContent.trim(),
      imgs: el.querySelectorAll('img').length, title: el.getAttribute('title')
    }));
    if (after.imgs) throw new Error('the broken image is still in the page');
    if (/has-img/.test(after.cls))
      throw new Error('it still styles itself as a roundel: ' + after.cls);
    if (after.txt !== 'A')
      throw new Error('the fallback pill does not say which stage: ' + JSON.stringify(after.txt));
    if (after.title)
      throw new Error('the title is now a second copy of the text, read out twice '
        + 'by a screen reader: ' + JSON.stringify(after.title));
  });

  await step('each level has a bar that is its own tasks done over total', async () => {
    const t = await page.locator('#gradePad').innerText();
    if (!/0\/2/.test(t)) throw new Error('Guppy does not read 0/2: ' + JSON.stringify(t));
    if (!/0\/1/.test(t)) throw new Error('Tortoise does not read 0/1');
    // A level with no tasks must read 0/0 and an empty bar, not a full one.
    if (!/0\/0/.test(t)) throw new Error('a level with no tasks does not read 0/0');
    const w = await page.locator('#gradePad .gms').nth(2).locator('.gbar i')
      .evaluate(el => el.getBoundingClientRect().width);
    if (w > 1) throw new Error('a level with no tasks draws a full bar: ' + w + 'px');
  });

  await step('ticking a task fills the bar by one task', async () => {
    const bar = page.locator('#gradePad .gms').first().locator('.gbar i');
    const track = page.locator('#gradePad .gms').first().locator('.gbar');
    const before = await bar.evaluate(el => el.getBoundingClientRect().width);
    await page.locator('#gradePad .gms').first().locator('.gtask').first().click();
    await page.waitForTimeout(800);
    const after = await bar.evaluate(el => el.getBoundingClientRect().width);
    const full = await track.evaluate(el => el.getBoundingClientRect().width);
    if (!(after > before)) throw new Error('the bar did not move: ' + before + ' -> ' + after);
    // One of two tasks: half, not full and not a fixed step.
    if (Math.abs(after - full / 2) > full * 0.12)
      throw new Error('1 of 2 did not draw as half: ' + Math.round(after) + ' of ' + Math.round(full));
    const t = await page.locator('#gradePad').innerText();
    if (!/1\/2/.test(t)) throw new Error('the count does not read 1/2');
  });

  await step('completing a level says so out loud', async () => {
    let said = '';
    page.once('dialog', d => { said = d.message(); d.accept(); });
    await page.locator('#gradePad .gms').first().locator('.gtask').nth(1).click();
    await page.waitForTimeout(900);
    if (!said) throw new Error('a child finished a level and nothing said so');
    if (!/Guppy/.test(said)) throw new Error('it does not name the level: ' + JSON.stringify(said));
  });

  await step('and the badge beside the name moves with it', async () => {
    const t = await page.locator('#gradePad').innerText();
    if (!/2\/2/.test(t)) throw new Error('Guppy does not read 2/2 after both ticks');
    // The band leads, then the stage, then the count within the band.
    if (!/Swim Starters . Stage A . 1 of 2/.test(t))
      throw new Error('the header does not show band, stage and band count: '
        + JSON.stringify(t.slice(0, 140)));
  });

  await step('a level with no certificate offers no button', async () => {
    // Guppy was completed above and carries no certificate. It is the
    // unfolded stage at this point, so the absence means something.
    if (!(await page.locator('#gradePad .gms').first()
            .evaluate(el => el.classList.contains('is-open'))))
      throw new Error('Guppy is folded, so an absent button proves nothing');
    const n = await page.locator('#gradePad .gms').first().locator('.gcert:not(.gaward)').count();
    if (n) throw new Error('it offers a certificate on a level that has none');
  });

  await step('an unearned certificate level offers no button either', async () => {
    // Unfolded first: a folded stage draws no buttons at all, so
    // checking a folded one proves nothing about the rule.
    await page.locator('#gradePad .gms').nth(1).locator('.gms-head').click();
    await page.waitForTimeout(250);
    if (!(await page.locator('#gradePad .gms').nth(1).locator('.gtask').count()))
      throw new Error('the stage did not unfold, so this proves nothing');
    const n = await page.locator('#gradePad .gms').nth(1).locator('.gcert:not(.gaward)').count();
    if (n) throw new Error('it offers a certificate before the level is earned');
  });

  await step('earning a certificate level offers it, and tapping records it', async () => {
    let said = '';
    page.once('dialog', d => { said = d.message(); d.accept(); });
    await page.locator('#gradePad .gms').nth(1).locator('.gtask').first().click();
    await page.waitForTimeout(900);
    void said;
    const btn = page.locator('#gradePad .gms').nth(1).locator('.gcert:not(.gaward)');
    if (!(await btn.count())) throw new Error('an earned certificate level offers nothing');
    // "To issue", not "waiting". One word for this across the poolside,
    // the office screen and the family's phone -- a coach reading
    // "waiting" and an office list headed "To issue" are two people
    // talking about the same piece of paper in two vocabularies.
    if (!/to issue/i.test(await btn.innerText()))
      throw new Error('it does not say one is to be issued: '
        + JSON.stringify(await btn.innerText()));
    // The pad now ISSUES: one tap allocates a serial and puts the row on
    // the register, rather than flipping a flag the register knows
    // nothing about. It says so, because the coach has just locked the
    // level and ought to know.
    let told = '';
    page.once('dialog', d => { told = d.message(); d.accept(); });
    await btn.click();
    await page.waitForTimeout(900);
    const after = await page.locator('#gradePad .gms').nth(1).locator('.gcert:not(.gaward)').innerText();
    if (!/issued/i.test(after))
      throw new Error('tapping it did not record the hand-over: ' + JSON.stringify(after));
    if (!/SSP\d{4}/.test(after))
      throw new Error('the button does not carry the serial, so a coach reading it '
        + 'cannot tell the office which sheet went out: ' + JSON.stringify(after));
    if (!/locked/i.test(told))
      throw new Error('a coach was not told that issuing locks the level: '
        + JSON.stringify(told));
  });

  // THE LOCK, from the pad. The refusal lives in the database; what is
  // checked here is that the pad shows it rather than swallowing it and
  // leaving the tick looking as though it came off.
  await step('and the level will not give its ticks back afterwards', async () => {
    const task = page.locator('#gradePad .gms').nth(1).locator('.gtask').first();
    const was = await task.getAttribute('data-on');
    let said = '';
    page.once('dialog', d => { said = d.message(); d.accept(); });
    await task.click();
    await page.waitForTimeout(900);
    if (!/certificate/i.test(said))
      throw new Error('a coach un-ticked a certified level and was told nothing: '
        + JSON.stringify(said));
    if (!/SSP\d{4}/.test(said))
      throw new Error('the refusal does not name the certificate, so nobody can act on '
        + 'it: ' + JSON.stringify(said));
    if (await page.locator('#gradePad .gms').nth(1).locator('.gtask').first()
          .getAttribute('data-on') !== was)
      throw new Error('it refused and the tick came off anyway');
    // And the stage says so without anybody having to try.
    if (!await page.locator('#gradePad .gms').nth(1).locator('.gms-lock').count())
      throw new Error('nothing marks the stage as locked, so the only way to find out '
        + 'is to attempt something that is refused');
  });

  // Three stages carry a second, named certificate. They are two
  // separate pieces of paper and the office needs to know which of them
  // actually reached the family, so they are two separate buttons.
  await step('a milestone award is handed over on its own', async () => {
    const row = page.locator('#gradePad .gms').nth(1);
    const cert = row.locator('.gcert:not(.gaward)');
    const award = row.locator('.gcert.gaward');
    if (await award.count() !== 1)
      throw new Error('no award button on the stage that carries one');
    if (await cert.count() !== 1)
      throw new Error('the award button replaced the certificate button');
    if (!/Self Rescue/.test(await award.innerText()))
      throw new Error('the award is not named on its button');
    if (!(await award.locator('img').evaluate(el => el.naturalWidth) > 0))
      throw new Error('the award badge did not load');

    // Whatever the certificate's state is by now, the award must not
    // change it: an earlier step already handed that one over.
    const before = await cert.innerText();
    page.once('dialog', d => d.accept());
    await award.click();
    await page.waitForTimeout(900);
    const after = page.locator('#gradePad .gms').nth(1);
    if (!/Self Rescue issued/.test(await after.locator('.gcert.gaward').innerText()))
      throw new Error('handing the award over was not recorded');
    if (await after.locator('.gcert:not(.gaward)').innerText() !== before)
      throw new Error('handing the award over also changed the stage certificate');
  });

  await step('a swimmer this coach is not rostered to is refused', async () => {
    const r = await page.evaluate(async () => {
      const res = await fetch('/rest/v1/rpc/coach_student_grading', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_student: 'stu-2' })
      });
      return res.json();
    });
    if (r.ok !== false) throw new Error('it answered for a swimmer not in their water');
    if (!/not rostered/i.test(r.error || '')) throw new Error('it did not say why: ' + JSON.stringify(r));
  });


  // ── The clip beside a criterion ───────────────────────────────────────
  // "Front glide 3 metres" is one line of text, and two coaches reading
  // it mark two different things. A short clip settles it, and it has to
  // be reachable from where the coach is standing.
  await step('a task with a video offers it, and one without does not', async () => {
    // Earlier steps left stage 2 unfolded. The clips in the fixture are
    // on stage 1's tasks, and a folded stage draws no tasks at all.
    if (!(await page.locator('#gradePad .gms').first()
            .evaluate(el => el.classList.contains('is-open')))) {
      await page.locator('#gradePad .gms').first().locator('.gms-head').click();
      await page.waitForTimeout(250);
    }
    const row = page.locator('#gradePad .gms').first().locator('.gtask-row');
    if (await row.count() !== 2)
      throw new Error('expected two task rows, found ' + await row.count());
    const first = row.nth(0).locator('.gvid');
    if (await first.count() !== 1) throw new Error('the task with a clip offers no link');
    if (await first.getAttribute('href') !== 'https://videos.example.org/submerge')
      throw new Error('the link does not point at the clip: '
        + await first.getAttribute('href'));
    if (await first.getAttribute('target') !== '_blank')
      throw new Error('it opens in place, which loses a half-marked register');
    if (!/noopener/.test(await first.getAttribute('rel') || ''))
      throw new Error('a new tab without noopener hands the opener to that page');
  });

  await step('an address with no scheme is dropped, not linked', async () => {
    // Linked as written it becomes a page inside this app, and whoever
    // taps it lands on a 404 — a broken reference that looks like a
    // working one.
    const second = page.locator('#gradePad .gms').first().locator('.gtask-row').nth(1);
    if (await second.locator('.gvid').count() !== 0)
      throw new Error('"videos.example.org/bubbles" was turned into a link');
    const html = await second.innerHTML();
    if (/videos\.example\.org/.test(html))
      throw new Error('the bad address is still in the markup');
  });

  await step('the clip is its own target, not part of the tick', async () => {
    // Nested inside the tick button, a tap near the right-hand edge
    // opens a video when the coach meant to mark — and on a wet phone
    // that is not a rare miss.
    const nested = await page.locator('#gradePad .gtask .gvid').count();
    if (nested) throw new Error('the link is inside the tick button');
    const box = await page.evaluate(() => {
      const r = document.querySelector('#gradePad .gtask-row');
      const b = r.querySelector('.gtask').getBoundingClientRect();
      const v = r.querySelector('.gvid').getBoundingClientRect();
      return { overlap: b.right > v.left + 1, vw: v.width, vh: v.height };
    });
    if (box.overlap) throw new Error('the tick button runs under the link');
    if (box.vw < 24 || box.vh < 24)
      throw new Error('the link is ' + Math.round(box.vw) + '×' + Math.round(box.vh)
        + 'px — too small to hit with a wet thumb');
  });

  // ── Forgotten password ────────────────────────────────────────────────
  // LAST IN THE FILE ON PURPOSE: it signs out, and everything above it
  // runs signed in. It also has to run against the LOGIN screen, which is
  // the one place in this app a locked-out coach can reach.
  //
  // The errand it replaces: ring the office, somebody with the Centre
  // Owner seat types a new password and READS IT DOWN THE PHONE, in
  // office hours, while a class is in the water.
  const reset = (qs) => page.request.get(BASE + '/__reset' + (qs || '')).then(r => r.json());

  await step('the sign-in screen offers a way out of a forgotten password', async () => {
    // Through the app's own Sign out, not by clearing storage: the mock's
    // config.js re-plants a session on every load, so a reload would put
    // one straight back and this would be testing nothing.
    await page.evaluate(() => { document.getElementById('signOutBtn').click(); });
    await page.waitForTimeout(600);
    if (!(await page.locator('#loginScreen').isVisible()))
      throw new Error('Sign out did not land on the login screen');
    // Both links are INSIDE the screen, under the button, where somebody
    // who has just been told their password is wrong is already looking.
    if (!(await page.locator('#forgotLink').isVisible()))
      throw new Error('there is no forgotten-password link on the sign-in screen');
    const guide = await page.locator('#guideLink').getAttribute('href');
    if (!/^https:\/\/.+coach-guide/.test(String(guide)))
      throw new Error('the sign-in screen does not link the guide: ' + guide);
  });

  await step('it carries over the staff ID already typed', async () => {
    // Somebody who has just failed a sign-in has their ID in front of
    // them and should not have to find it again.
    await page.fill('#staffId', 'SS-012');
    await page.click('#forgotLink');
    await page.waitForTimeout(300);
    if (!(await page.locator('#resetScreen').isVisible()))
      throw new Error('the forgotten-password screen did not open');
    if (await page.locator('#loginScreen').isVisible())
      throw new Error('the sign-in screen is still showing behind it');
    if ((await page.inputValue('#resetId')) !== 'SS-012')
      throw new Error('the staff ID was not carried over: '
        + (await page.inputValue('#resetId')));
  });

  await step('a refusal is shown in the database\'s own words', async () => {
    // THE REFUSALS ARE THE HALF SOMEBODY LOCKED OUT ACTUALLY MEETS, and
    // the sentence comes from the gate -- "we have no mobile on your
    // record" is a different errand from "wait a minute", and the app
    // must not flatten them into "that did not work".
    await reset('?clear=1&refuse=request&status=200&error='
      + encodeURIComponent('We have no mobile number on your record, so we cannot '
                           + 'send you a code. Ring the office on 012 253 9655.'));
    await page.click('#resetAskBtn');
    await page.waitForTimeout(500);
    const err = await page.locator('#resetAskError').innerText();
    if (!/no mobile number/i.test(err))
      throw new Error('the gate\'s reason was replaced with something generic: ' + err);
    // And it stays on step one, because there is no code to type.
    if (await page.locator('#resetDoForm').isVisible())
      throw new Error('a refused request still moved on to the code screen');
  });

  await step('a code is asked for, and the screen says which phone to look at', async () => {
    await reset('?clear=1&cooldown=2');
    await page.click('#resetAskBtn');
    await page.waitForTimeout(500);
    const sent = await reset();
    if (!sent.length || sent[0].action !== 'request')
      throw new Error('nothing was asked for: ' + JSON.stringify(sent));
    if (sent[0].staff_id !== 'SS-012')
      throw new Error('the wrong staff ID was sent: ' + JSON.stringify(sent[0]));
    const note = await page.locator('#resetSentNote').innerText();
    if (!/477/.test(note))
      throw new Error('it does not say which phone the code went to: ' + note);
    // THE MASK, NOT THE NUMBER. Anyone can type a colleague's staff ID,
    // so a screen that prints the whole number is a staff directory with
    // no sign-in on it.
    if (/\d{6,}/.test(note))
      throw new Error('the screen printed enough of the number to be the number: ' + note);
  });

  await step('the resend button is held for as long as the database will refuse it', async () => {
    const label = await page.locator('#resetAgain').innerText();
    if (!/\(\d+s\)/.test(label))
      throw new Error('Send another code is not counting down, so it offers '
        + 'something the gate will refuse: ' + label);
    if (!(await page.locator('#resetAgain').isDisabled()))
      throw new Error('it is offered straight away');
    await page.waitForTimeout(2600);
    if (await page.locator('#resetAgain').isDisabled())
      throw new Error('it never came back, so a code that did not arrive strands them');
  });

  await step('a mistyped second password never costs a code', async () => {
    // Codes are capped per number per day. Spending one on a typo the
    // browser can see is spending a real person's way back in.
    await reset('?clear=1');
    await page.fill('#resetCode', '123456');
    await page.fill('#resetPw', 'swimswim1');
    await page.fill('#resetPw2', 'swimswim2');
    await page.click('#resetDoBtn');
    await page.waitForTimeout(400);
    if (!/do not match/i.test(await page.locator('#resetDoError').innerText()))
      throw new Error('it did not catch two different passwords');
    if ((await reset()).length)
      throw new Error('a typo the browser could see was sent to the server anyway');
    await page.fill('#resetPw2', 'short');
    await page.fill('#resetPw', 'short');
    await page.click('#resetDoBtn');
    await page.waitForTimeout(400);
    if (!/8 characters/i.test(await page.locator('#resetDoError').innerText()))
      throw new Error('it did not catch a password under the floor');
    if ((await reset()).length)
      throw new Error('a password under the floor was sent to the server anyway');
  });

  await step('a wrong code is said to be wrong, and nothing is signed in', async () => {
    await page.fill('#resetCode', '000000');
    await page.fill('#resetPw', 'swimswim1');
    await page.fill('#resetPw2', 'swimswim1');
    await page.click('#resetDoBtn');
    await page.waitForTimeout(600);
    if (!/not right|expired/i.test(await page.locator('#resetDoError').innerText()))
      throw new Error('a wrong code was not reported');
    if (!(await page.locator('#resetScreen').isVisible()))
      throw new Error('a wrong code left the reset screen');
  });

  await step('the right code sets the password and signs them straight in', async () => {
    // STRAIGHT IN, not back to the sign-in form. Somebody at a poolside
    // with a class in the water has typed enough. The app re-uses the
    // password they just chose, through the ordinary front door -- the
    // code itself is never a session.
    await reset('?clear=1');
    await page.fill('#resetCode', '123456');
    await page.fill('#resetPw', 'swimswim1');
    await page.fill('#resetPw2', 'swimswim1');
    await page.click('#resetDoBtn');
    await page.waitForTimeout(1200);
    const sent = await reset();
    const confirm = sent.find(x => x.action === 'confirm');
    if (!confirm) throw new Error('nothing was confirmed: ' + JSON.stringify(sent));
    if (confirm.new_password !== 'swimswim1' || confirm.staff_id !== 'SS-012')
      throw new Error('the wrong thing was confirmed: ' + JSON.stringify(confirm));
    if (await page.locator('#resetScreen').isVisible())
      throw new Error('it stayed on the reset screen after succeeding');
    if (await page.locator('#loginScreen').isVisible())
      throw new Error('it sent them back to the sign-in form after they had already '
        + 'typed a password');
  });

  // ── Settling an alert from the phone ──────────────────────────────────
  // The HR Alerts list was read-only: it showed what the system had
  // noticed and offered no way to do anything about it, so the person
  // most likely to be holding a phone -- somebody at the pool, standing
  // next to whoever the alert is about -- had to find a laptop.
  //
  // Three people see this screen differently and all three are tested,
  // because the interesting one is the middle: an HR user who may OPEN
  // the screen but whom alerts_admin_all will refuse. Offering them a
  // button that 403s is worse than offering nothing.
  const whoami = (q) => page.request.get(BASE + '/__whoami' + (q || '')).then(r => r.json());
  const wrote  = (q) => page.request.get(BASE + '/__wrote'  + (q || '')).then(r => r.json());
  const asUser = async (q) => {
    await whoami(q);
    await page.goto(BASE + '/attendance/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
  };
  // #hrToggle TOGGLES, so calling this twice without checking took the
  // second call back to the "Me" side, where the Alerts tab is hidden --
  // and the step then timed out on a button that was never going to
  // appear, which reads as a broken screen rather than a broken test.
  const openAlerts = async () => {
    // Close anything a previous step left open. A failed assertion throws
    // before its own cleanup, and the sheet's backdrop then swallows
    // every click after it -- which turns one fault into four and hides
    // which was the real one.
    if (await page.locator('.sheet').count()) {
      await page.evaluate(() => {
        document.querySelectorAll('.sheet, .sheet-back').forEach(e => e.remove());
      });
    }
    if (!(await page.locator('#hrNav').isVisible())) {
      await page.locator('#hrToggle').click();
      await page.waitForTimeout(400);
    }
    await page.locator('#hrNav button[data-view="Alerts"]').click();
    await page.waitForTimeout(900);
  };

  await step('an HR user who is not an admin is offered nothing to press', async () => {
    await wrote('?clear=1');
    await asUser('?is_hr=1&is_admin=0&db_admin=0');
    await openAlerts();
    const cards = await page.locator('#hrAlertList .al-card').count();
    if (cards < 2) throw new Error('the alerts did not even list: ' + cards);
    const open = await page.locator('#hrAlertList .al-card[data-review]').count();
    if (open !== 0)
      throw new Error('it offered ' + open + ' alert(s) to settle to somebody the '
        + 'database will refuse -- the press would come back 403 and read as a '
        + 'broken app rather than as a permission');
  });

  await step('an admin is offered every open alert', async () => {
    await asUser('?is_hr=1&is_admin=1&db_admin=1');
    await openAlerts();
    const open = await page.locator('#hrAlertList .al-card[data-review]').count();
    if (open !== 2) throw new Error('expected both open alerts to be reviewable, saw ' + open);
  });

  await step('a missed check-out still will not settle without a time', async () => {
    await page.locator('#hrAlertList .al-card[data-review]').first().click();
    await page.waitForTimeout(400);
    if (!(await page.locator('#alTime').isVisible()))
      throw new Error('a missed punch did not ask for a time');
    // THE TIME is still required -- without it there is nothing to write.
    // The NOTE is not, any more, on Anthony's instruction, and the next
    // step is the one that proves it.
    await page.fill('#alTime', '');
    await page.fill('#alNote', '');
    await page.click('#alSave');
    await page.waitForTimeout(400);
    const w = await wrote();
    if (w.punches.length || w.alerts.length)
      throw new Error('it wrote a punch with no time at all: ' + JSON.stringify(w));
    if (!/enter the time/i.test(await page.locator('#alErr').textContent()))
      throw new Error('it refused silently, which reads as a dead button');
  });

  await step('but a blank note is a decision, not an error', async () => {
    // The gate used to be here, in the client AND in the database, as
    // punches_admin_needs_remark. Both are gone:
    // supabase_attendance_review_accountability.sql records who settled it
    // instead, which is what the note was really doing.
    await page.fill('#alTime', '12:35');
    await page.fill('#alNote', '');
    await page.click('#alSave');
    await page.waitForTimeout(1200);
    const w = await wrote();
    if (!w.punches.length)
      throw new Error('a blank note still blocks a hand-entered time: '
        + (await page.locator('#alErr').textContent()));
    if (w.punches[0].remark)
      throw new Error('it invented a note nobody typed: ' + w.punches[0].remark);
    await wrote('?clear=1');
  });

  await step('and with a note, it writes the punch, the alert and the session', async () => {
    await openAlerts();
    await page.locator('#hrAlertList .al-card[data-review]')
              .filter({ hasText: 'No check-out' }).first().click();
    await page.waitForTimeout(400);
    await page.fill('#alTime', '12:35');
    await page.fill('#alNote', 'Finished the lane swim and forgot to tap.');
    await page.click('#alSave');
    await page.waitForTimeout(1200);

    const w = await wrote();
    if (w.punches.length !== 1)
      throw new Error('expected one punch, saw ' + w.punches.length);
    const pch = w.punches[0];
    if (pch.type !== 'out' || pch.source !== 'admin' || pch.accepted !== true)
      throw new Error('the punch is the wrong shape: ' + JSON.stringify(pch));
    if (!/T04:35:00/.test(pch.punched_at))
      throw new Error('12:35 in Ipoh is 04:35 UTC; it stored ' + pch.punched_at);
    if (!pch.remark)
      throw new Error('the reason did not travel with the punch it explains');

    if (w.alerts.length !== 1) throw new Error('expected one alert update');
    const al = w.alerts[0].body;
    if (al.status !== 'resolved' || al.resolution_action !== 'time_entered')
      throw new Error('the alert was not settled as a time entry: ' + JSON.stringify(al));
    if (!al.resolved_at) throw new Error('nothing recorded WHEN it was settled');

    if (!w.shifts.length) throw new Error('the session kept none of the decision');

    // And the sheet is gone, with the list redrawn from the server.
    if (await page.locator('.sheet').count())
      throw new Error('the sheet stayed open after succeeding');
  });

  await step('every kind opens the same way: pay treatment first, no deduction', async () => {
    // Anthony's rule, and it replaced three different layouts: an absence
    // opened on pay treatment, a missed check-out on a checkbox and a
    // time, a late check-in on pay treatment again -- so the control you
    // reach for first moved under you depending on what went wrong.
    await wrote('?clear=1');
    await openAlerts();
    for (const kind of ['No check-out', 'Absent']) {
      await openAlerts();
      await page.locator('#hrAlertList .al-card[data-review]')
                .filter({ hasText: kind }).first().click();
      await page.waitForTimeout(400);
      if (await page.locator('#alPay').inputValue() !== 'none')
        throw new Error(kind + ' did not open at "No deduction"');
      // Pay treatment is FIRST: nothing else the sheet offers may come
      // before it. Read off the DOM rather than trusted from the source,
      // so a field added above it later fails here.
      const order = await page.evaluate(() =>
        // A label carries for="x" and its own input carries id="x", so
        // each field shows up twice; keep the first of each.
        [...new Set([...document.querySelectorAll('.sheet label, .sheet select, .sheet input')]
          .map(e => e.id || (e.getAttribute('for') || '')).filter(Boolean))]);
      const iPay = order.indexOf('alPay');
      if (iPay < 0) throw new Error(kind + ': no pay treatment field at all');
      // The leave and roster routes sit above it and are HIDDEN until one
      // is chosen. They are not fields of the settle flow -- they are a
      // choice about which flow you are in -- so what this guards is that
      // no field of the settle flow creeps above pay treatment.
      const SETTLE = ['alPay','alAbsent','alTime','alNote'];
      const before = order.slice(0, iPay).filter(id => SETTLE.indexOf(id) >= 0);
      if (before.length)
        throw new Error(kind + ' puts ' + before.join(', ') + ' above pay treatment');
      // And the note is last, after their reason.
      const settleOrder = order.filter(id => SETTLE.indexOf(id) >= 0);
      if (settleOrder[settleOrder.length - 1] !== 'alNote')
        throw new Error(kind + ' does not end on your note: ' + order.join(' > '));
      await page.click('#alCancel');
      await page.waitForTimeout(250);
    }
  });

  await step('an absence settles with whatever the admin decided, note or no note', async () => {
    await wrote('?clear=1');
    await openAlerts();
    const absent = page.locator('#hrAlertList .al-card[data-review]')
                       .filter({ hasText: 'Absent' }).first();
    await absent.click();
    await page.waitForTimeout(400);
    await page.selectOption('#alPay', 'none');
    await page.fill('#alNote', 'Told us the night before; cover arranged.');
    await page.click('#alSave');
    await page.waitForTimeout(1200);
    const w = await wrote();
    if (w.punches.length) throw new Error('an absence invented a punch');
    const al = (w.alerts[0] || {}).body || {};
    if (al.resolution_action !== 'reviewed' || al.pay_treatment !== 'none' || !al.remark)
      throw new Error('the decision did not reach the alert: ' + JSON.stringify(al));
    const sh = (w.shifts[0] || {}).body || {};
    if (sh.pay_treatment !== 'none')
      throw new Error('the session did not keep the pay decision: ' + JSON.stringify(sh));
    // is_unpaid_leave means "this day was approved unpaid leave", decided
    // in Leave before the day. Whoever clears an alert afterwards does not
    // get to set it, on either screen.
    if ('is_unpaid_leave' in sh)
      throw new Error('clearing an alert set is_unpaid_leave, which is the Leave '
        + "module's to decide, in advance");
  });

  await step('the card names where the session was and what kind it was', async () => {
    // No clear here: ?clear=1 puts every alert back to open, and the step
    // after this one needs the absence just settled to still be settled.
    await openAlerts();
    const t = await page.locator('#hrAlertList').textContent();
    // The category is the one that was missing. It is what tells a
    // Regular session from a Part-time or MSN one, and it decides what an
    // absence is worth -- so reading it should not mean opening the card.
    if (!/Main Pool/.test(t))
      throw new Error('the card does not say where the session was: ' + t.slice(0, 200));
    if (!/Teaching/.test(t))
      throw new Error('the card does not say what kind of session it was, which is '
        + 'what decides what an absence costs: ' + t.slice(0, 200));
  });

  await step('a settled alert shows what was decided, not just that it closed', async () => {
    await page.locator('#alertSeg button[data-seg="resolved"]').click();
    await page.waitForTimeout(900);
    const t = await page.locator('#hrAlertList').textContent();
    if (!/Settled/.test(t)) throw new Error('the settled list does not say so: ' + t.slice(0, 160));
    // Named, not generic: the fixture now carries settled alerts of its
    // own, so "does the word 'No deduction' appear anywhere" would pass
    // without the flow under test having done anything at all.
    if (!/Told us the night before/.test(t))
      throw new Error('the absence this test settled is not in the settled list with '
        + 'the note that was typed into it: ' + t.slice(0, 300));
  });

  // ── What the coach sees once somebody has reviewed it ────────────────
  // Before this, a coach who explained something and had it accepted saw
  // nothing change: the card kept the amber it was raised with, and "with
  // your admin now" was the last word they ever got. The three states
  // Anthony asked for, in the colour of the card and in a sentence on it.
  await step('the coach sees what was decided, in the colour of the session', async () => {
    await whoami('?is_hr=0&is_admin=0&db_admin=0');
    await page.goto(BASE + '/attendance/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.locator('#mainNav button[data-view="History"]').click();
    await page.waitForTimeout(1200);

    const r = await page.evaluate(() => {
      const out = {};
      for (const c of document.querySelectorAll('#historyList .card')) {
        const t = c.textContent;
        out[/* keyed by the state it is drawing */
          c.classList.contains('o-docked')   ? 'docked'
        : c.classList.contains('o-accepted') ? 'accepted'
        : c.classList.contains('o-waiting')  ? 'waiting' : 'plain'] =
          (out.__seen = true, t.replace(/\s+/g, ' ').slice(0, 160));
      }
      return out;
    });

    if (!r.accepted)
      throw new Error('a session reviewed with no deduction is not drawn green: '
        + JSON.stringify(Object.keys(r)));
    if (!/no deduction/i.test(r.accepted))
      throw new Error('the accepted card says nothing in words, so the colour is the '
        + 'only carrier -- which is no use in sunlight: ' + r.accepted);
    if (!r.docked)
      throw new Error('a session reviewed WITH a deduction is not drawn red: '
        + JSON.stringify(Object.keys(r)));
    if (!/deduction/i.test(r.docked))
      throw new Error('the docked card does not say so: ' + r.docked);
    // AMBER IS NOT A HISTORY COLOUR ANY MORE. A session nobody has settled
    // is not history; it is pinned to Today under "Still open", and that is
    // where the amber lives. History carrying one too is the duplication
    // this change exists to remove.
    if (r.waiting)
      throw new Error('an unsettled session is still listed in History: ' + r.waiting);
    await page.locator('#mainNav button[data-view="Today"]').click();
    await page.waitForTimeout(900);
    const amber = await page.evaluate(() =>
      document.querySelectorAll('#openEarlierList .card.o-waiting').length);
    if (!amber)
      throw new Error('a session still waiting on the admin is drawn amber nowhere '
        + '-- not in History, and not on Today either');
  });

  await step('a settled alert no longer offers a reason box that cannot work', async () => {
    // set_my_alert_reason refuses once status is not open. Offering the
    // box anyway is a Send button whose only possible outcome is an error.
    const r = await page.evaluate(() => {
      const bad = [];
      for (const c of document.querySelectorAll('#historyList .card')) {
        if ((c.classList.contains('o-accepted') || c.classList.contains('o-docked'))
            && c.querySelector('.explain')) bad.push(c.textContent.slice(0, 80));
      }
      return bad;
    });
    if (r.length)
      throw new Error('a settled session still shows a reason box: ' + JSON.stringify(r));
  });

  await step('a still-open alert can still be explained days later', async () => {
    // There is no deadline on a FIRST reason -- only on changing one once
    // sent. A coach must be able to answer yesterday's alert today, which
    // is the whole reason History carries the box at all.
    const r = await page.evaluate(() => {
      for (const c of document.querySelectorAll('#openEarlierList .card')) {
        if (c.classList.contains('o-waiting'))
          return { box: !!c.querySelector('.explain'),
                   send: !!c.querySelector('[data-send]') };
      }
      return null;
    });
    if (!r) throw new Error('no waiting session under "Still open" to check');
    if (!r.box || !r.send)
      throw new Error('an open alert on an earlier day offers no way to explain it: '
        + JSON.stringify(r));
  });

  // A DAY IS NOT 1440 MINUTES ON A PHONE. The window went from 2 minutes to
  // a day, and every place that said "minutes" or counted in mm:ss was
  // written when two minutes was the whole of it. "You can change this for
  // 1440 minutes" and a countdown reading 1439:58 are both technically
  // true and neither is readable.
  await step('the reason window is offered in days, not 1440 minutes', async () => {
    const hints = await page.evaluate(() =>
      Array.prototype.map.call(document.querySelectorAll('.explain .hint'),
                               el => el.textContent));
    const joined = hints.join(' | ');
    if (!joined) throw new Error('no reason box on screen to read');
    if (/1440/.test(joined))
      throw new Error('the window is quoted in raw minutes: ' + joined);
    if (!/\bday\b/.test(joined))
      throw new Error('the window never says how long it actually is: ' + joined);
  });

  await step('a countdown with hours left is not drawn as mm:ss', async () => {
    const texts = await page.evaluate(() =>
      Array.prototype.map.call(document.querySelectorAll('[data-countdown]'),
                               el => el.textContent.trim()));
    // Only a countdown with real time left is interesting; a settled or
    // expired alert draws none at all, which is correct.
    for (const t of texts) {
      const mm = /^(\d+):(\d\d)$/.exec(t);
      if (mm && Number(mm[1]) > 120)
        throw new Error('a countdown reads "' + t + '", which is minutes past the '
          + 'point anybody reads them as time');
    }
  });

  // ── Where an unsettled session lives, and why a box is shut ──────────
  //
  // Anthony's rule: a reviewed session is history; one nobody has looked at
  // yet stays in front of the coach with a pill saying so. The banner this
  // replaces pointed at History, which is a tab nobody opens on the way
  // into a lesson.
  await step('an earlier session nobody has settled stays on Today', async () => {
    // The review steps above settle alerts, and these steps are about what
    // an UNSETTLED one does. Put the fixture back first, or this reads the
    // leftovers of somebody else's test.
    await wrote('?clear=1');
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    await page.locator('#mainNav button[data-view="Today"]').click();
    await page.waitForTimeout(900);
    const r = await page.evaluate(() => {
      const wrap = document.getElementById('openEarlier');
      if (!wrap || wrap.classList.contains('hidden')) return null;
      return Array.prototype.map.call(
        document.querySelectorAll('#openEarlierList .card'),
        c => ({ pills: Array.prototype.map.call(c.querySelectorAll('.pill'),
                                                p => p.textContent.trim()),
                box: !!c.querySelector('.explain') }));
    });
    if (!r || !r.length)
      throw new Error('nothing is pinned to Today, so an unsettled session is '
        + 'only reachable from a tab nobody opens');
    if (!r.some(c => c.box))
      throw new Error('a pinned session offers no way to answer it');
  });

  await step('and carries a pill saying which side it waits on', async () => {
    const pills = await page.evaluate(() =>
      Array.prototype.map.call(
        document.querySelectorAll('#openEarlierList .pill'), p => p.textContent.trim()));
    const joined = pills.join(' | ');
    if (!/Needs a reason|With your admin/.test(joined))
      throw new Error('no pill tells the coach whether anything is required of '
        + 'them: ' + joined);
  });

  await step('History holds what is finished, and says where the rest went', async () => {
    await page.locator('#mainNav button[data-view="History"]').click();
    await page.waitForTimeout(1200);
    const r = await page.evaluate(() => ({
      waiting: document.querySelectorAll('#historyList .card.o-waiting').length,
      note: (document.querySelector('#historyList .note.info') || {}).textContent || ''
    }));
    if (r.waiting)
      throw new Error(r.waiting + ' unsettled session(s) are still listed in History '
        + 'as well as on Today, so answering one screen leaves the other looking '
        + 'unanswered');
    if (!/Still open/.test(r.note))
      throw new Error('History drops them without saying where they went: ' + r.note);
  });

  // THE TWO LOCKS ARE NOT THE SAME LOCK, and "with your admin now" was
  // told to both. One of them is a clock the coach could have beaten.
  await step('a box shut by the clock says so, in the window it was shut by', async () => {
    await page.locator('#mainNav button[data-view="Today"]').click();
    await page.waitForTimeout(900);
    const hints = await page.evaluate(() =>
      Array.prototype.map.call(
        document.querySelectorAll('#openEarlierList .explain.locked .hint'),
        el => el.textContent.trim()));
    if (!hints.length)
      throw new Error('no expired reason box on screen to read');
    const joined = hints.join(' | ');
    if (!/\bday\b|\bhour|\bminutes\b/.test(joined))
      throw new Error('a locked box does not name the window that shut it: ' + joined);
    if (/reviewed/i.test(joined))
      throw new Error('a box shut by the clock claims an admin reviewed it, which '
        + 'nobody has: ' + joined);
  });

  await step('an unanswered alert urges rather than merely offers', async () => {
    const urge = await page.evaluate(() => {
      const el = document.querySelector('.explain.needed .urge');
      return el ? el.textContent.trim() : '';
    });
    if (!urge)
      throw new Error('an unanswered alert gives no reason to answer it');
    if (!/admin/i.test(urge))
      throw new Error('the urging does not say what happens if they say nothing: '
        + urge);
  });

  // ── The two routes, on the phone ──────────────────────────────────────
  //
  // These went into the portal first and stopped there, so an admin
  // clearing alerts on a phone at the poolside -- which is where they are
  // actually cleared -- still had only "no deduction" and a note. A last
  // minute MC recorded that way is not on anybody's leave record, and a
  // session rostered to the wrong end time still credits the wrong hours.
  const rpcSent = (q) => page.request.get(BASE + '/__rpcsent' + (q || ''))
                              .then(r => r.json());

  await step('the phone offers to mark an absence as leave', async () => {
    await rpcSent('?clear=1');
    await asUser('?is_hr=1&is_admin=1&db_admin=1');
    await openAlerts();
    // The absence, not the missed punch: that is the one an MC explains.
    const cards = page.locator('#hrAlertList .al-card[data-review]');
    const n = await cards.count();
    let opened = false;
    for (let i = 0; i < n; i++) {
      const t = await cards.nth(i).textContent();
      if (/absent/i.test(t)) { await cards.nth(i).click(); opened = true; break; }
    }
    if (!opened) throw new Error('no absence alert on the HR list to review');
    await page.waitForTimeout(400);
    if (!(await page.locator('#alToLeave').isVisible()))
      throw new Error('the review sheet offers no way to record this as leave');
    await page.click('#alToLeave');
    await page.waitForTimeout(500);
    // MC, not the first type in the list: an absence somebody rang in
    // about is almost always medical.
    const kind = await page.locator('#alLeaveType').inputValue();
    if (kind !== 'lt-mc')
      throw new Error('the kind of leave defaulted to ' + kind);
    if (!(await page.locator('#alPay').isVisible()) === false)
      throw new Error('the pay decision is still on screen in the leave route');
  });

  await step('and sends the session, not a pay treatment', async () => {
    await page.click('#alSave');
    await page.waitForTimeout(600);
    const sent = (await rpcSent()).mark_sessions_as_leave;
    if (!sent) throw new Error('nothing was sent to mark_sessions_as_leave');
    if (!Array.isArray(sent.p_shift_ids) || !sent.p_shift_ids.length)
      throw new Error('no sessions in the call: ' + JSON.stringify(sent));
    if (sent.p_leave_type_id !== 'lt-mc')
      throw new Error('the wrong kind of leave: ' + JSON.stringify(sent));
  });

  await step('the phone offers to correct a roster, and insists on a reason', async () => {
    await rpcSent('?clear=1');
    await asUser('?is_hr=1&is_admin=1&db_admin=1');
    await openAlerts();
    await page.locator('#hrAlertList .al-card[data-review]').first().click();
    await page.waitForTimeout(400);
    if (!(await page.locator('#alToRoster').isVisible()))
      throw new Error('the review sheet offers no way to correct the roster');
    await page.click('#alToRoster');
    await page.waitForTimeout(400);
    // A PUBLISHED ROSTER THAT CHANGES WITH NO REASON RECORDED is worse
    // than the wrong times were. The database refuses it; so must this,
    // or the office meets a raw exception instead of a sentence.
    await page.click('#alSave');
    await page.waitForTimeout(400);
    if ((await rpcSent()).correct_shift_times)
      throw new Error('a correction with no reason was sent');
    if (!/say why/i.test(await page.locator('#alErr').textContent()))
      throw new Error('it refused silently, which reads as a dead button');

    await page.fill('#alEnd', '17:00');
    await page.fill('#alWhy', 'Rostered to 15:00 in error; the class runs to 17:00');
    await page.click('#alSave');
    await page.waitForTimeout(600);
    const sent = (await rpcSent()).correct_shift_times;
    if (!sent) throw new Error('nothing was sent to correct_shift_times');
    if (sent.p_end !== '17:00')
      throw new Error('the corrected end time did not reach the call: '
        + JSON.stringify(sent));
    if (!/class runs to 17:00/.test(sent.p_reason || ''))
      throw new Error('the reason did not reach the call');
  });

  // AND THE COACH IS TOLD WHAT ACTUALLY HAPPENED. An absence turned into
  // MC settles with no deduction, so it used to come back to them as
  // "Reviewed - no deduction" -- true, and silent about the thing that
  // happened to their day.
  await step('a day recorded as leave does not read as "no deduction"', async () => {
    await asUser('?is_hr=0&is_admin=0&db_admin=0');
    await page.goto(BASE + '/attendance/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    await page.locator('#mainNav button[data-view="History"]').click();
    await page.waitForTimeout(1200);
    const r = await page.evaluate(() => {
      for (const c of document.querySelectorAll('#historyList .card')) {
        const o = c.querySelector('.outcome');
        if (o && /leave/i.test(o.textContent)) {
          return { cls: c.className, line: o.textContent.trim() };
        }
      }
      return null;
    });
    if (!r) throw new Error('a session recorded as leave shows no outcome at all');
    if (/no deduction/i.test(r.line))
      throw new Error('it still reads as a pay decision, which is true and tells the '
        + 'coach nothing about what happened to their day: ' + r.line);
    // AND IT NAMES THE LEAVE. "Recorded as leave" is better than a pay
    // decision and still makes the coach go and look up which kind.
    if (!/recorded as medical leave/i.test(r.line))
      throw new Error('it does not name the leave the day became: ' + r.line);
    if (!/o-leave/.test(r.cls))
      throw new Error('it is drawn in the colour of a pay decision: ' + r.cls);
  });

  // THE PILL IS THE ONLY PART OF A CARD ANYBODY READS AT A GLANCE, and
  // on an absence the office had already turned into medical leave it
  // still said "Absent", with the leave buried in a sentence underneath.
  await step('a settled absence wears the leave on its pill, not "Absent"', async () => {
    await asUser('?is_hr=1&is_admin=1&db_admin=1');
    await openAlerts();
    await page.locator('button[data-seg="resolved"]').first().click();
    await page.waitForTimeout(900);
    const r = await page.evaluate(() => {
      for (const c of document.querySelectorAll('#hrAlertList .al-card')) {
        if (/Medical leave/i.test(c.textContent)) {
          const p = c.querySelector('.pill');
          return { pill: p ? p.textContent.trim() : '', cls: p ? p.className : '' };
        }
      }
      return null;
    });
    if (!r) throw new Error('no settled-as-leave alert on the HR list to read');
    if (/absent/i.test(r.pill))
      throw new Error('the pill still says what first went wrong, not what the '
        + 'session became: ' + r.pill);
    if (!/medical leave/i.test(r.pill))
      throw new Error('the pill does not name the leave: ' + r.pill);
    if (!/p-leave/.test(r.cls))
      throw new Error('it is still drawn in the colour of something that went '
        + 'wrong: ' + r.cls);
  });

  // ── A DATABASE THAT HAS NOT RUN THE MIGRATION YET ─────────────────────
  //
  // The bundle reaches a phone before anybody runs the SQL. That window
  // is real and it is ours to survive. PostgREST rejects the WHOLE
  // request when it cannot resolve leave_types(label), and both reads
  // here used to answer a failed request with an empty array -- so a
  // coach saw no alerts, and an admin saw "nothing needs attention" with
  // fifty-five of them open. Silent, and the worst shape a failure can
  // take on this screen.
  const noEmbed = (on) => page.request.get(BASE + '/__noembed?on=' + (on ? '1' : '0'))
                              .then(r => r.json());

  // NOT asUser(): it waits for networkidle, and with the embed refused
  // every alerts read is two requests, which keeps the page just busy
  // enough that networkidle never arrives. That is a property of the
  // test's navigation, not of the app -- so navigate the way a phone
  // does and wait for the screen instead.
  const goMobile = async (q) => {
    await whoami(q);
    await page.goto(BASE + '/attendance/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1600);
  };

  await step('an admin still sees every alert before the migration is run', async () => {
    await noEmbed(true);
    await goMobile('?is_hr=1&is_admin=1&db_admin=1');
    await openAlerts();
    await page.waitForTimeout(900);
    const n = await page.locator('#hrAlertList .al-card').count();
    if (!n)
      throw new Error('the list is empty because one column is missing, which reads '
        + 'as "nothing needs attention" with everything still open');
    // And the pill falls back to what it said last week rather than blank.
    const pill = await page.locator('#hrAlertList .al-card .pill').first().textContent();
    if (!String(pill || '').trim())
      throw new Error('the pill went blank rather than falling back to the alert type');
  });

  await step('and a coach still sees their own', async () => {
    await goMobile('?is_hr=0&is_admin=0&db_admin=0');
    const boxes = await page.locator('.explain').count();
    if (!boxes)
      throw new Error('a coach is offered no way to explain anything, because one '
        + 'column the pill wanted is not there yet');
    await noEmbed(false);
  });

  // ── Checking in from outside the fence ────────────────────────────────
  // A coach standing at the right poolside whose class is rostered at the
  // wrong pool, or whose phone will not get a fix through a roof, is the
  // case this exists for. The fence refuses them; the refusal has to carry
  // a way forward, and the way forward has to be the FUNCTION'S reasons
  // rather than a list the app keeps.
  await step('a refused check-in offers the reasons the function named', async () => {
    await goMobile('?is_hr=0&is_admin=0&db_admin=0');
    const btn = page.locator('#todayList [data-punch][data-type="in"]').first();
    if (!await btn.count())
      throw new Error('there is no check-in button on today, so nothing can be refused');
    await btn.click();
    await page.waitForTimeout(1400);
    const txt = await page.locator('#punchMsg').textContent();
    if (!/Move closer/.test(txt || ''))
      throw new Error('the refusal itself did not reach the screen: ' + txt);
    const offered = await page.locator('#punchMsg [data-ovr]').count();
    if (offered !== 2)
      throw new Error('the refusal offered ' + offered + ' ways forward, not the two '
        + 'the function named — a coach who cannot move closer is stuck');
    // The labels are the MOCK'S, which do not appear anywhere in app.js.
    // An app rendering its own list of reasons fails here, and that is the
    // point of the assertion: the phone and the fence cannot be allowed to
    // disagree about which reasons exist.
    if (!/MOCKLABEL/.test(txt || ''))
      throw new Error('the reasons on screen are the app\'s own, not the ones the '
        + 'function sent — the two can now drift apart');
  });

  await step('picking one sends that reason and the tap goes through', async () => {
    const first = page.locator('#punchMsg [data-ovr]').first();
    const reason = await first.getAttribute('data-ovr');
    await first.click();
    await page.waitForTimeout(1600);
    const sent = await (await fetch(BASE + '/__wrote')).json().catch(() => null);
    const last = sent && sent.punches && sent.punches[sent.punches.length - 1];
    if (!last) throw new Error('no punch reached the function at all');
    if (last.override_reason !== reason)
      throw new Error('the reason sent was ' + JSON.stringify(last.override_reason)
        + ', not the ' + JSON.stringify(reason) + ' the coach picked');
    if (last.lat == null || last.lng == null)
      throw new Error('the override was sent with no coordinates, so there is nothing '
        + 'for the office to check it against');
    const txt = await page.locator('#punchMsg').textContent();
    if (!/Checked in/.test(txt || ''))
      throw new Error('the tap was accepted but the screen does not say so: ' + txt);
    if (!/settle/.test(txt || ''))
      throw new Error('the coach is not told the office has been asked to settle it, so '
        + 'an override reads exactly like an ordinary check-in');
  });

  await step('no JS errors', async () => { if (errs.length) throw new Error(errs[0]); });

  console.log(fail ? fail + ' FAILED' : 'all green');
  await b.close();
  process.exit(fail ? 1 : 0);
})();
