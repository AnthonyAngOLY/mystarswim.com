// ─────────────────────────────────────────────────────────────────────────
// The Ikan Do It! page: the three things about it that can break silently.
//
//   node tests/ikan.test.js          (no mock -- it is a static file)
//
// WHY THESE THREE
// This page goes to schools, clubs and associations. It is screenshotted
// and forwarded, and nobody who receives it tells us it looked wrong.
//
//  1. THE BADGES DREW AS UPRIGHT OVALS and it shipped that way.
//     width="377" height="405" on an <img> are presentational hints that
//     set the CSS width AND height properties. The stylesheet set only
//     width, so the attribute's height:405px stayed in force: the badge
//     was painted 178 wide by 405 tall, a circle squeezed into an oval.
//     Nothing errors, nothing warns, and it looks like bad artwork rather
//     than bad CSS -- the first instinct is to blame the file. Measuring
//     the ratio is the only thing that says otherwise.
//
//  2. REGISTER MUST BE IN THE FIRST SCREENFUL. Asked for in those words.
//     One extra line of hero copy pushes it under the fold on a phone and
//     nothing else on the page changes, so there is nothing to notice.
//
//  3. THE FEE DOES NOT SHOUT. Also asked for. It was a 64px number in
//     gold on navy, the loudest thing after the title. A parent deciding
//     whether their child can kick 25 metres should not read a price
//     first. This asserts the size, because "do not highlight it" is a
//     judgement that quietly reverses the next time the block is redrawn.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const { launch, offline } = require('./browser');
const path = require('path');
const fs = require('fs');
const read = (f) => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');

const URL = 'file://' + path.resolve(__dirname, '..', 'ikan', 'index.html');

(async () => {
  const b = await launch();
  let fail = 0;
  const errs = [];
  const step = async (n, f) => {
    try { await f(); console.log('PASS  ' + n); }
    catch (e) { console.log('FAIL  ' + n + ' -> '
      + String(e.message).split('\n').slice(0, 5).join(' | ')); fail++; }
  };

  const open = async (w, h) => {
    const ctx = await b.newContext({ viewport: { width: w, height: h } });
    const p = await ctx.newPage();
    await offline(p);
    p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await p.goto(URL, { waitUntil: 'networkidle' });
    await p.waitForTimeout(300);
    return { ctx, p };
  };

  // ── 1. Nothing is drawn out of shape ───────────────────────────────
  const shape = await (async () => {
    const { ctx, p } = await open(1280, 900);
    const got = await p.evaluate(() => [...document.querySelectorAll('img')].map(i => {
      const r = i.getBoundingClientRect();
      return { src: (i.currentSrc || i.src).split('/').pop(),
               nw: i.naturalWidth, nh: i.naturalHeight,
               aw: i.getAttribute('width'), ah: i.getAttribute('height'),
               w: r.width, h: r.height };
    }));
    await ctx.close();
    return got;
  })();

  await step('every image on the page is drawn at its own shape', async () => {
    if (!shape.length) throw new Error('no images found at all, so this proves nothing');
    const bad = shape.filter(i => {
      if (!i.nw || !i.nh || !i.w || !i.h) return true;
      const want = i.nw / i.nh, got = i.w / i.h;
      // 2% covers sub-pixel rounding and nothing else. The fault this
      // exists for was out by a factor of two.
      return Math.abs(got - want) / want > 0.02;
    });
    if (bad.length) throw new Error(bad.map(i => i.src + ' is drawn '
      + Math.round(i.w) + 'x' + Math.round(i.h) + ' (ratio '
      + (i.w / i.h).toFixed(2) + ') but is really ' + i.nw + 'x' + i.nh
      + ' (ratio ' + (i.nw / i.nh).toFixed(2) + ')').join('; ')
      + ' -- a width in CSS with no height:auto leaves the height="" attribute standing');
  });

  // THE EXACT CHECK, because the ratio check above is a tolerance and a
  // tolerance can be got through by luck. Swapping the mascot for a file
  // of a different size left width="637" height="543" on an image that
  // was really 788x680 -- and the two ratios differ by 1.2%, under the
  // 2% the ratio check allows, so it passed. The attributes have one
  // correct value each and nothing to round, so assert them exactly.
  await step("every image's width and height attributes match the file", async () => {
    const wrong = shape.filter(i => i.aw !== null
      && (Number(i.aw) !== i.nw || Number(i.ah) !== i.nh));
    if (wrong.length)
      throw new Error(wrong.map(i => i.src + ' says width=' + i.aw + ' height=' + i.ah
        + ' but the file is ' + i.nw + 'x' + i.nh).join('; ')
        + ' -- the attributes are what give the browser the aspect ratio before the '
        + 'file arrives, so a stale pair reserves the wrong space and shifts the page');
  });

  await step('the three medals are there to be drawn', async () => {
    const badges = shape.filter(i => /badge-/.test(i.src));
    if (badges.length !== 3)
      throw new Error('found ' + badges.length + ' badge images, expected 3: '
        + JSON.stringify(shape.map(i => i.src)));
  });

  // ── 2. Register, without scrolling ─────────────────────────────────
  for (const [w, h, what] of [[390, 844, 'a phone'], [1280, 900, 'a laptop']]) {
    await step('Register is in the first screenful on ' + what, async () => {
      const { ctx, p } = await open(w, h);
      const seen = await p.evaluate(() => {
        const vh = window.innerHeight;
        return [...document.querySelectorAll('a,button')]
          .filter(e => /register/i.test(e.textContent || ''))
          .map(e => { const r = e.getBoundingClientRect();
                      return { bottom: Math.round(r.bottom),
                               inside: r.top >= 0 && r.bottom <= vh,
                               // The sticky header's button is pinned to the top
                               // of the screen at every scroll position, so it is
                               // ALWAYS inside the first screenful. Counting it
                               // would make this assertion unfailable -- the first
                               // version of this test did, and a sabotage that
                               // pushed the hero 600px down still passed.
                               inHeader: !!e.closest('header'),
                               vis: r.width > 0 && r.height > 0 }; });
      });
      await ctx.close();
      const usable = seen.filter(s => s.vis);
      if (!usable.length) throw new Error('there is no Register control on the page');
      if (!usable.some(s => s.inHeader))
        throw new Error('the sticky header has no Register button, so a reader half way '
          + 'down the page has nothing to press');
      const body = usable.filter(s => !s.inHeader);
      if (!body.length) throw new Error('the only Register control is the one in the header');
      if (!body.some(s => s.inside))
        throw new Error("the page's own Register button needs scrolling to reach. The "
          + 'nearest ends ' + Math.min(...body.map(s => s.bottom)) + 'px down a ' + h
          + 'px screen');
    });
  }

  // ── 2b. ...and so is the other door ────────────────────────────────
  // The second door was a sentence in small type under the button, and
  // it was read straight past: the page looked as though it offered no
  // way back in at all. It has to be a control, it has to be in the
  // header where it survives any scroll position, and it has to go to
  // ./app.html WITHOUT the register hash -- that hash is what opens the
  // first-time screen, and sending somebody who already has a password
  // there is the confusion this is fixing.
  for (const [w, h, what] of [[390, 844, 'a phone'], [1280, 900, 'a laptop']]) {
    await step('Log in is a button, not a sentence, on ' + what, async () => {
      const { ctx, p } = await open(w, h);
      const seen = await p.evaluate(() =>
        [...document.querySelectorAll('a,button')]
          .filter(e => /log ?in/i.test(e.textContent || ''))
          .map(e => { const r = e.getBoundingClientRect();
                      return { href: e.getAttribute('href') || '',
                               btn: e.classList.contains('btn'),
                               inHeader: !!e.closest('header'),
                               vis: r.width > 0 && r.height > 0 }; }));
      await ctx.close();
      const usable = seen.filter(s => s.vis);
      if (!usable.length) throw new Error('there is no Log in control on the page at all');
      const doors = usable.filter(s => /app\.html$/.test(s.href));
      if (!doors.length)
        throw new Error('every Log in control points somewhere else: '
          + JSON.stringify(usable.map(s => s.href)));
      if (!doors.some(s => s.inHeader))
        throw new Error('the sticky header has no Log in button, so somebody coming '
          + 'back has to hunt for the way in');
      if (!doors.every(s => s.btn))
        throw new Error('a Log in door is still plain text rather than a button, which '
          + 'is exactly what was read straight past');
      if (!doors.some(s => !s.inHeader))
        throw new Error('the only Log in door is the one in the header');
    });
  }

  // ── 2c. The door can be shut, and it has to look shut ──────────────
  //
  // 300 IS A SCARCITY LINE, NOT A CAP. Nothing refuses a 301st swimmer;
  // what closes sign-ups is the office's own switch, and this is the
  // only thing on the public page that reads it.
  const publicPage = async (info) => {
    const ctx = await b.newContext({ viewport: { width: 900, height: 900 } });
    const p = await ctx.newPage();
    await offline(p);
    p.on('pageerror', e => errs.push('public: ' + e.message));
    // The catch-all goes on FIRST: Playwright gives the last-registered
    // route priority, so a catch-all added afterwards eats the stub and
    // the page quietly tests nothing.
    await p.route('**/*', r =>
      r.request().url().startsWith('file:') ? r.continue() : r.abort());
    if (info !== null) {
      await p.route('**/rpc/ikan_public_info', r => r.fulfill({ status: 200,
        contentType: 'application/json', body: JSON.stringify(info) }));
    }
    await p.goto(URL, { waitUntil: 'load' });
    await p.waitForTimeout(500);
    return { ctx, p };
  };

  const doors = (p) => p.evaluate(() =>
    [...document.querySelectorAll('a.btn')].map(e => ({
      text: (e.textContent || '').trim(),
      href: e.getAttribute('href') || '',
      grey: getComputedStyle(e).pointerEvents === 'none',
      disabled: e.getAttribute('aria-disabled') === 'true'
    })));

  await step('sign-ups closed: the page says so and Register stops working', async () => {
    const { ctx, p } = await publicPage({ registration_open: false, capacity: 300,
                                          places_left: 0, events: [], age_groups: [] });
    const strip = p.locator('.shut-strip');
    if (!(await strip.isVisible()))
      throw new Error('sign-ups are closed and the page carries no banner saying so');
    const said = (await strip.textContent() || '');
    if (!/300/.test(said) || !/closed|taken/i.test(said))
      throw new Error('the banner does not say the places have gone: ' + said.trim());

    const all = await doors(p);
    const reg = all.filter(d => /register/i.test(d.text));
    if (!reg.length) throw new Error('no Register button found at all');
    for (const d of reg) {
      if (!d.grey)
        throw new Error('a Register button is still clickable with sign-ups closed: '
          + d.text);
      if (!d.disabled)
        throw new Error('a Register button is greyed for the eye but not for anything '
          + 'reading the page aloud: ' + d.text);
    }
    // THE WAY BACK IN MUST STAY OPEN. A family already entered still has
    // a portal, a fee to pay and a slip to upload; greying their door
    // too would read as the whole meet having shut on them.
    const login = all.filter(d => /log in/i.test(d.text));
    if (!login.length) throw new Error('no Log in door on the page');
    if (login.some(d => d.grey))
      throw new Error('Log in was greyed out as well, so a family already entered '
        + 'cannot reach their own portal');
    await ctx.close();
  });

  await step('sign-ups open: nothing is greyed and no banner shows', async () => {
    const { ctx, p } = await publicPage({ registration_open: true, capacity: 300,
                                          places_left: 41, events: [], age_groups: [] });
    if (await p.locator('.shut-strip').isVisible())
      throw new Error('the closed banner shows while entries are open');
    if ((await doors(p)).some(d => d.grey))
      throw new Error('a button is greyed out while entries are open');
    await ctx.close();
  });

  await step('and a page that cannot reach the database stays open', async () => {
    // Telling somebody the meet is full because a fetch timed out is the
    // one wrong answer: they do not come back. The trigger in the
    // database refuses a late entry anyway, and says why.
    const { ctx, p } = await publicPage(null);
    if (await p.locator('.shut-strip').isVisible())
      throw new Error('a failed lookup closed the meet on the page');
    if ((await doors(p)).some(d => d.grey))
      throw new Error('a failed lookup greyed out Register');
    await ctx.close();
  });

  // ── 3. The fee does not shout ──────────────────────────────────────
  // The whole day in one line, in the words a parent needs: when, where,
  // and the last date they can still enter.
  await step('the page says when it is, where it is, and when entries close', async () => {
    const { ctx, p } = await open(1280, 900);
    const txt = await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
    await ctx.close();
    const want = [[/31 Jan(uary)? 2027/i, 'the date of the meet'],
                  [/8[:.]30\s*am/i, 'the time it starts'],
                  [/Pusat Akuatik Tuanku Zara/i, 'the venue'],
                  [/23 Jan(uary)? 2027/i, 'the closing date'],
                  [/300 swimmers/i, 'the cap'],
                  [/\+?60?12[\s-]?366[\s-]?6488/, 'the enquiries number']];
    const missing = want.filter(([re]) => !re.test(txt)).map(([, what]) => what);
    if (missing.length)
      throw new Error('the page does not state ' + missing.join(', ')
        + ' -- every one of these is a question somebody will otherwise ring up to ask');
  });

  await step('the fee is on the page but is not the loudest thing on it', async () => {
    const { ctx, p } = await open(1280, 900);
    const got = await p.evaluate(() => {
      const hits = [];
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walk.nextNode())) {
        if (!/RM\s?120/.test(n.nodeValue || '')) continue;
        const el = n.parentElement;
        hits.push({ px: parseFloat(getComputedStyle(el).fontSize),
                    text: (el.textContent || '').trim().slice(0, 60) });
      }
      return hits;
    });
    await ctx.close();
    if (!got.length)
      throw new Error('the fee is not on the page at all. Quiet is not the same as '
        + 'absent -- a parent must still be able to find what it costs');
    const loud = got.filter(h => h.px > 26);
    if (loud.length)
      throw new Error('the fee is set at ' + loud.map(h => h.px + 'px').join(', ')
        + ', which makes the price the first thing read: ' + JSON.stringify(loud[0].text));
  });

  // ── Shape of the page, and that it fits every screen ───────────────
  await step('the page is no more than three blocks', async () => {
    const { ctx, p } = await open(1280, 900);
    // The hero is a div, not a <section>, so counting only <section> let a
    // fourth block in and still reported three. A reader counts what they
    // scroll past, which is every top-level block under <body>.
    const n = await p.evaluate(() =>
      document.querySelectorAll('body > section, body > .hero').length);
    await ctx.close();
    if (n !== 3) throw new Error(n + ' blocks, not 3. It was cut to three on purpose: '
      + 'the hero, the medals and the entry. A fourth is how a page that fits on one '
      + 'screen becomes one that does not');
  });

  for (const w of [360, 390, 768, 1280]) {
    await step('nothing hangs off the side at ' + w + 'px', async () => {
      const { ctx, p } = await open(w, 900);
      const over = await p.evaluate(() =>
        document.documentElement.scrollWidth - window.innerWidth);
      await ctx.close();
      if (over > 1) throw new Error(over + 'px of sideways scroll');
    });
  }

  // ── The wording Anthony settled ────────────────────────────────────
  await step('nothing numbers the events as stages', async () => {
    const { ctx, p } = await open(1280, 900);
    const txt = await p.evaluate(() => document.body.innerText);
    await ctx.close();
    // The artwork IS the name of each event. "Stage 1" was taken out on
    // his instruction and must not drift back in with the next rewrite.
    const m = txt.match(/stage\s*[123]|[123]-stage|stage one|stage two|stage three/i);
    if (m) throw new Error('the page says ' + JSON.stringify(m[0])
      + '. The badges are the names: a swimmer says "I am doing Ikan Kick!"');
  });

  await step('the medals are named the way the badges name them', async () => {
    const { ctx, p } = await open(1280, 900);
    const txt = await p.evaluate(() => document.body.innerText);
    await ctx.close();
    const missing = ['Ikan Kick!', 'Ikan Swim!', 'Ikan Race!']
      .filter(n => !txt.includes(n));
    // They appear in the artwork too, but artwork is pixels: a page that
    // never writes the names cannot be searched, read aloud, or quoted.
    if (missing.length)
      throw new Error(missing.join(', ') + ' appear nowhere in the page text');
    if (!txt.includes('Ikan Do It!'))
      throw new Error('the meet is "Ikan Do It!" and the page never says so');
  });

  // ── Where the exclamation mark goes ─────────────────────────────────
  //
  // The meet was "Ikan! Swim" and Anthony changed it because of how it
  // SOUNDS: a bang in the middle of a phrase makes the reader stop dead
  // on the first word -- "Ikan!!! Swim" -- and then carry on. It does not
  // roll. So the mark ends the phrase or it is not there: Ikan Do It!,
  // Ikan Kick!, Ikan Swim!, Ikan Race!.
  //
  // Checked line by line rather than over the whole text, so that a line
  // may legitimately END on "Ikan!" with a new sentence beginning on the
  // next. What is banned is "Ikan!" with more words after it ON THE SAME
  // LINE, which is exactly the shape that was rejected.
  await step('the exclamation mark never lands in the middle of a phrase', async () => {
    const { ctx, p } = await open(1280, 900);
    const lines = await p.evaluate(() => document.body.innerText.split('\n'));
    await ctx.close();
    const bad = lines.map(l => l.trim()).filter(l => /Ikan!\s+\S/.test(l));
    if (bad.length)
      throw new Error('the bang is mid-phrase in ' + bad.length + ' place(s), e.g. '
        + JSON.stringify(bad[0]) + '. It ends the phrase or it is not there — '
        + '"Ikan! Swim" is the spelling that was rejected for how it reads aloud');
  });

  // The slot under the title sat empty between 26 December, when "From
  // 'I can't' to Ikan!" came out, and the office's survey. An empty slot
  // is easy not to notice, and a hero that has quietly lost its tagline
  // looks like a page that was never finished.
  await step('the tagline is on the page, and it is the one the office chose', async () => {
    const { ctx, p } = await open(1280, 900);
    const txt = await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
    await ctx.close();
    if (!/Sure Can\./.test(txt))
      throw new Error('the hero has no tagline. It is "Sure Can." — capital C, '
        + 'full stop — and the office picked it over three others by survey');
    if (/I can.t. to Ikan/i.test(txt))
      throw new Error('the old claim is back on the page. It was removed as corny');
  });

  await step('the tagline still rolls', async () => {
    const { ctx, p } = await open(1280, 900);
    const txt = await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
    await ctx.close();
    // The three medals now ARE Kick, Swim and Race, so this line and the
    // badges happen to agree -- but that is a coincidence, not a rule.
    // It is the three words a child says, in the order they say them,
    // and it does not get rewritten to track whatever the medals are
    // called next.
    if (!/I can kick\. I can swim\. I can race\./i.test(txt))
      throw new Error('the tagline has been changed. It reads "I can kick. I can '
        + 'swim. I can race." and it stays that way -- it rolls, which is its '
        + 'only job, and it does not have to match the medals');
  });

  // ══ THE PORTAL ══════════════════════════════════════════════════════
  //
  // app.html is driven with the one call it makes on load stubbed, so
  // these run with no network, no Supabase and no cost -- and so they
  // keep working when the meet is over and the project is archived.
  const PUBLIC_INFO = {
    series_code: 'IK2701', meet_name: 'Ikan Do It!',
    meet_date: '2027-01-31', report_time: '08:30:00',
    venue_name: 'Pusat Akuatik Tuanku Zara', venue_note: 'Indoor pool, Stadium',
    entries_close: '2027-01-23', entry_fee_cents: 12000,
    age_as_of: '2027-01-01', capacity: 300, places_left: 300,
    registration_open: true, contact_phone: '+60123666488',
    events: [
      { id: 'e1', code: 'kick', label: 'Ikan Kick!', distance_m: 25, blurb: 'One lap, kicking.' },
      { id: 'e2', code: 'swim', label: 'Ikan Swim!', distance_m: 25, blurb: 'One lap unassisted.' },
      { id: 'e3', code: 'doit', label: 'Ikan Race!', distance_m: 50, blurb: 'One lap of the 50 m pool, no turn.' }
    ],
    age_groups: [{ label: '6 & under', min_age: 0, max_age: 6 },
                 { label: '7–8', min_age: 7, max_age: 8 },
                 { label: '9–10', min_age: 9, max_age: 10 },
                 { label: '11–12', min_age: 11, max_age: 12 },
                 { label: '13 & over', min_age: 13, max_age: null }]
  };

  const openApp = async (tz) => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, timezoneId: tz });
    const p = await ctx.newPage();
    await offline(p);
    p.on('pageerror', e => errs.push('PAGEERROR(app): ' + e.message));
    await p.route('**/rpc/ikan_public_info', r =>
      r.fulfill({ status: 200, contentType: 'application/json',
                  body: JSON.stringify(PUBLIC_INFO) }));
    await p.route('**/supabase.co/**', r => r.fulfill({ status: 200,
      contentType: 'application/json', body: '{}' }));
    await p.goto('file://' + path.resolve(__dirname, '..', 'ikan', 'app.html'),
                 { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(600);
    return { ctx, p };
  };

  // THE MEET IS ON A SUNDAY. It went live saying Saturday.
  //
  // new Date('2027-01-31T00:00:00') is parsed in the BROWSER'S zone, so
  // in Ipoh it is 2027-01-30T16:00Z, and formatting that back in UTC
  // gives the day before. Anthony saw "Saturday, 30 January 2027" on the
  // header of the live page. A date is the one thing nobody re-reads.
  //
  // Both zones below, on purpose: one ahead of UTC and one behind. A
  // parse that is wrong in only one direction passes a single-zone test.
  for (const [tz, where] of [['Asia/Kuala_Lumpur', 'Ipoh'],
                             ['America/New_York', 'a laptop abroad']]) {
    await step('the portal says the right day in ' + where, async () => {
      const { ctx, p } = await openApp(tz);
      const line = (await p.locator('#meetline').textContent()).trim();
      await ctx.close();
      if (!/Sunday, 31 January 2027/.test(line))
        throw new Error('the header reads ' + JSON.stringify(line)
          + ' — the meet is Sunday 31 January 2027. A date parsed in the '
          + "browser's zone and printed in UTC lands on the day before");
      if (!/Pusat Akuatik Tuanku Zara/.test(line))
        throw new Error('the venue is missing from the header: ' + line);
    });
  }

  await step('the age box counts by year of birth, and says so', async () => {
    const { ctx, p } = await openApp('Asia/Kuala_Lumpur');
    // Straight to the add form, without signing in: the age box is drawn
    // from the date field alone and needs no account.
    const got = await p.evaluate(() => {
      document.getElementById('s-portal').classList.add('on');
      const f = document.getElementById('swDob');
      f.value = '2018-06-01';
      f.dispatchEvent(new Event('input', { bubbles: true }));
      return document.getElementById('ageOut').textContent;
    });
    await ctx.close();
    if (!/Age 9\b/.test(got))
      throw new Error('a child born in June 2018 is shown as ' + JSON.stringify(got)
        + ' — by year of birth they are 9 on 1 January 2027');
    if (!/9–10/.test(got)) throw new Error('the age group is not shown: ' + got);
    if (!/1 January 2027/.test(got) || !/not by birthday/i.test(got))
      throw new Error('the box does not say what the age is reckoned from, which is '
        + 'the whole reason it is there: ' + got);
  });

  // Anthony pasted the whole Supabase test pair, "60125243477=123456",
  // into the number box -- and got back Supabase's own words: "Invalid
  // phone number format (E.164 required)". True, and no use at all to a
  // parent holding a phone.
  await step('a number that is not a number is refused in English', async () => {
    const { ctx, p } = await openApp('Asia/Kuala_Lumpur');
    const said = [];
    // The register door is where a number is typed with no password
    // beside it, so that is where this refusal has to read well.
    await p.click('#toRegBtn');
    await p.waitForTimeout(200);
    for (const typed of ['60125243477=123456', 'call me', '']) {
      await p.fill('#regPhone', typed);
      await p.click('#sendBtn');
      await p.waitForTimeout(250);
      said.push((await p.locator('#regMsg').textContent()).trim());
    }
    await ctx.close();
    said.forEach((m, i) => {
      if (!m) throw new Error('input ' + i + ' was accepted silently');
      if (/E\.?164|null|undefined|\{/.test(m))
        throw new Error('the refusal shows machine wording: ' + JSON.stringify(m));
    });
  });

  // ══ THE PAY CARD ════════════════════════════════════════════════════
  //
  // This is the money path, and until now nothing exercised it. The bank
  // block does NOT live in this repository -- it is one row in the
  // database, so it can be empty, and an empty bank panel that still
  // looks like a bank panel is how a parent transfers to nothing. Both
  // states are checked here: real details, and none.
  //
  // The account number is twelve digits. Typing it into a banking app
  // from memory is the likeliest way a payment goes to the wrong place,
  // and a transfer that has gone is not something the office can pull
  // back. Hence Copy, and hence a test that Copy carries the real value
  // rather than a label.
  // The number below is a STAND-IN, not the account. The real one is in
  // one row of the database and deliberately not in this repository -- a
  // payment instrument in version control is in every clone, every fork
  // and every backup of them, for as long as any of those exist.
  const PAY_TO = {
    bank_name: 'Maybank',
    account_name: 'STAR SWIM SDN. BHD.',
    account_no: '112233445566',
    qr_path: null
  };

  const signedIn = async (payTo) => {
    const ctx = await b.newContext({
      viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Kuala_Lumpur',
      permissions: ['clipboard-read', 'clipboard-write']
    });
    const p = await ctx.newPage();
    await offline(p);
    p.on('pageerror', e => errs.push('PAGEERROR(pay): ' + e.message));
    const json = (r, body) => r.fulfill({ status: 200,
      contentType: 'application/json', body: JSON.stringify(body) });

    // THE CATCH-ALL, AND IT HAS TO MATCH. '**/supabase.co/**' matched
    // nothing: the host is jwrrvbtlsudbyjeorygp.supabase.co, and the
    // leading ** does not cross into the middle of a hostname. So every
    // request this file did not name explicitly went to the REAL Ikan
    // project -- a live database, from a test, silently. The specific
    // routes below hid it, because the flow only noticed when a new step
    // needed an endpoint nobody had listed.
    await p.route('https://*.supabase.co/**', r => json(r, {}));
    // Setting a password. Named rather than left to the catch-all so the
    // test fails loudly if the shape of that call ever changes.
    await p.route('**/auth/v1/user', r => json(r, { id: 'u1', phone: '60125243477' }));
    await p.route('**/rpc/ikan_public_info', r => json(r, PUBLIC_INFO));
    await p.route('**/auth/v1/otp', r => json(r, {}));
    await p.route('**/auth/v1/verify', r =>
      json(r, { access_token: 'tok', refresh_token: 'ref' }));
    await p.route('**/rest/v1/ikan_accounts**', r =>
      json(r, [{ id: 'acc-1', account_no: 1, full_name: 'Anthony',
                 phone: '+60125243477', relationship: 'parent' }]));
    await p.route('**/rest/v1/ikan_swimmers**', r =>
      json(r, [{ id: 'sw-1', swimmer_no: 1, full_name: 'Ashton Ang', sex: 'M',
                 dob: '2014-03-02', age_group: '13 & over',
                 ikan_entries: [{ id: 'en-1', event_id: 'e1', withdrawn_at: null }] }]));
    await p.route('**/rest/v1/ikan_messages**', r => json(r, []));
    await p.route('**/rest/v1/ikan_refunds**', r => json(r, []));
    await p.route('**/rest/v1/ikan_announcements**', r => json(r, []));
    await p.route('**/rest/v1/ikan_program_items**', r => json(r, []));
    await p.route('**/rpc/ikan_my_status', r => json(r, {
      account_no: 1, reference: 'IK2701-0001',
      due_cents: 12000, paid_cents: 0, locked: false,
      submitted_at: '2026-12-26T02:00:00Z',
      payments: [], unread: 0, pay_to: payTo,
      entries_close: '2027-01-23', entry_fee_cents: 12000
    }));

    // In through the register door, which is where a first-timer lands
    // from the public page's Register now button.
    await p.goto('file://' + path.resolve(__dirname, '..', 'ikan', 'app.html') + '#register',
                 { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(400);
    await p.fill('#regPhone', '0125243477');
    await p.click('#sendBtn');
    await p.waitForTimeout(300);
    await p.fill('#code', '123456');
    await p.click('#verifyBtn');
    await p.waitForTimeout(400);
    // A code always ends in choosing a password now. Skipping it in the
    // fixture would be testing a route nobody can take.
    await p.fill('#pw1', 'kolam2027');
    await p.fill('#pw2', 'kolam2027');
    await p.click('#passBtn');
    await p.waitForTimeout(700);
    // The portal is three rooms now and Pay is not the one you land in.
    // Opening it here keeps every assertion below about the bank block
    // rather than about which tab is showing.
    await p.click('#pt-pay');
    await p.waitForTimeout(300);
    return { ctx, p };
  };

  await step('the Pay card shows the bank the database holds, not one in the repo', async () => {
    const { ctx, p } = await signedIn(PAY_TO);
    const shown = await p.evaluate(() => {
      const c = document.getElementById('payCard');
      return { visible: c && c.offsetParent !== null,
               text: document.getElementById('payTo').textContent,
               amount: document.getElementById('payAmount').textContent,
               ref: document.getElementById('payRef').textContent };
    });
    await ctx.close();
    if (!shown.visible)
      throw new Error('the Pay card never appeared for a submitted entry');
    for (const want of ['Maybank', 'STAR SWIM SDN. BHD.', '112233445566'])
      if (!shown.text.includes(want))
        throw new Error('the bank panel does not carry ' + JSON.stringify(want)
          + ' — it reads ' + JSON.stringify(shown.text));
    if (!/RM\s?120/.test(shown.amount))
      throw new Error('the amount reads ' + JSON.stringify(shown.amount));
    if (!shown.ref.includes('IK2701-0001'))
      throw new Error('the reference reads ' + JSON.stringify(shown.ref));
  });

  await step('Copy puts the account number and the reference on the clipboard', async () => {
    const { ctx, p } = await signedIn(PAY_TO);
    const got = [];
    for (const sel of ['#payTo .cp', '#payRef .cp']) {
      await p.click(sel);
      await p.waitForTimeout(200);
      got.push(await p.evaluate(() => navigator.clipboard.readText()));
    }
    const label = await p.locator('#payTo .cp').textContent();
    await ctx.close();
    if (got[0] !== '112233445566')
      throw new Error('Copy next to the account number put '
        + JSON.stringify(got[0]) + ' on the clipboard, not the number. A parent '
        + 'who pastes that into a banking app pays the wrong account');
    if (got[1] !== 'IK2701-0001')
      throw new Error('Copy next to the reference put ' + JSON.stringify(got[1]));
    if (!/Copied/i.test(label))
      throw new Error('the button gives no sign it worked: ' + JSON.stringify(label));
  });

  await step('with no bank details the card says so instead of showing a blank panel', async () => {
    const { ctx, p } = await signedIn({ bank_name: null, account_name: null,
                                        account_no: null, qr_path: null });
    const t = await p.locator('#payTo').textContent();
    const dashes = await p.locator('#payTo .bank').count();
    await ctx.close();
    if (dashes)
      throw new Error('an empty bank panel was drawn anyway — a parent reading '
        + 'em-dashes where an account number goes has nowhere to send money');
    if (!/not set yet/i.test(t))
      throw new Error('the card does not say the details are missing: '
        + JSON.stringify(t));
  });

  // ══════════════════════════════════════════════════════════════════════
  // ONE LOGIN PAGE
  //
  // It was a code every single time, which is an SMS every single time --
  // money, and a wait, for somebody checking what they already entered.
  // Now a code is only the way IN: it ends in choosing a password, and
  // after that it is a number and a password like anything else.
  // ══════════════════════════════════════════════════════════════════════

  const APP = 'file://' + path.resolve(__dirname, '..', 'ikan', 'app.html');

  // A page with nothing but the login screen wired up. `admin` decides
  // what ikan_settings answers, which is the one table that tells an
  // admin from a parent.
  const loginPage = async (o) => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
    const p = await ctx.newPage();
    await offline(p);
    p.on('pageerror', e => errs.push('login: ' + e.message));
    const json = (r, body, status) => r.fulfill({ status: status || 200,
      contentType: 'application/json', body: JSON.stringify(body) });
    await p.route('https://*.supabase.co/**', r => json(r, {}));
    // The real shape, so a room that draws an event's LABEL is tested
    // against a label rather than against the "Event" fallback.
    await p.route('**/rpc/ikan_public_info', r => json(r, Object.assign(
      { entry_fee_cents: 12000, capacity: 300, series_code: 'IK2701',
        meet_date: '2027-01-31', report_time: '08:30:00',
        venue_name: 'Pusat Akuatik Tuanku Zara', entries_close: '2027-01-23',
        events: PUBLIC_INFO.events, age_groups: PUBLIC_INFO.age_groups },
      o.info || {})));
    await p.route('**/auth/v1/otp', r => json(r, {}));
    await p.route('**/auth/v1/verify', r =>
      json(r, { access_token: 'tok', refresh_token: 'ref' }));
    await p.route('**/auth/v1/user', r => json(r, { id: 'u1', phone: '60125243477' }));
    await p.route('**/auth/v1/token**', r => o.goodPassword
      ? json(r, { access_token: 'tok', refresh_token: 'ref' })
      : json(r, { error_description: 'Invalid login credentials' }, 400));
    await p.route('**/rest/v1/ikan_settings**', r => json(r, o.admin ? [{ id: true }] : []));
    await p.route('**/rest/v1/ikan_accounts**', r => json(r,
      [{ id: 'acc-9', account_no: 9, full_name: 'Somebody Else', phone: '+60100000000' }]));
    await p.route('**/rest/v1/ikan_swimmers**', r => json(r, o.swimmers || []));
    await p.route('**/rest/v1/ikan_messages**', r => json(r, []));
    await p.route('**/rest/v1/ikan_announcements**', r => json(r, o.news || []));
    await p.route('**/rest/v1/ikan_program_items**', r => json(r, o.program || []));
    // The office reads these the moment an admin lands on it. Without
    // them the catch-all hands back {}, the desk throws on {}.map, and
    // the page bounces straight back here -- which reads in a test as
    // "the redirect never happened".
    await p.route('**/rest/v1/ikan_events**', r => json(r, []));
    await p.route('**/rest/v1/ikan_age_groups**', r => json(r, []));
    await p.route('**/rest/v1/ikan_payments**', r => json(r, []));
    await p.route('**/rpc/ikan_my_status', r => json(r, Object.assign(
      { account_no: 9, due_cents: 0, paid_cents: 0, payments: [], unread: 0,
        entry_fee_cents: 12000, edits_open: true, refunds: [],
        refund_due_cents: 0, entries_close: '2027-01-23',
        contact_phone: '+60123666488' }, o.status || {})));
    await p.goto(APP + (o.hash || ''), { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(400);
    return p;
  };
  const onScreen = (p) => p.evaluate(() =>
    [...document.querySelectorAll('.scr')].filter(x => x.classList.contains('on')).map(x => x.id));

  await step('two doors: Register now opens the first-time one', async () => {
    // The public page's Register now links ./app.html#register. If that
    // hash stops being read, the button still works and still goes
    // somewhere sensible -- which is exactly why it would not be noticed.
    const plain = await loginPage({ goodPassword: false, admin: false });
    if (!(await onScreen(plain)).includes('s-login'))
      throw new Error('arriving with no hash did not land on Log in: '
        + (await onScreen(plain)).join(','));
    await plain.close();

    const links = read('ikan/index.html').match(/app\.html#register/g) || [];
    if (links.length < 3)
      throw new Error('the public page has ' + links.length + ' Register now buttons '
        + 'pointing at the register door; it had three');

    // A FRESH LOAD, not a hash change on the page already open: moving
    // from app.html to app.html#register is a same-document navigation,
    // so nothing re-runs and the test would be reading the old screen.
    const p = await loginPage({ goodPassword: false, admin: false, hash: '#register' });
    if (!(await onScreen(p)).includes('s-register'))
      throw new Error('#register did not open the first-time screen: '
        + (await onScreen(p)).join(','));
    await p.close();
  });

  await step('the register door asks for no password at all', async () => {
    // Asking somebody to type a password before they have an account is
    // a question with no answer, and the empty box on the old combined
    // screen was read as a required one.
    const p = await loginPage({ goodPassword: false, admin: false, hash: '#register' });
    const boxes = await p.locator('#s-register input[type=password]').count();
    if (boxes) throw new Error('the register screen asks for a password it cannot have');
    await p.close();
  });

  await step('and the number typed comes with you through the other door', async () => {
    // Being sent to the other screen with an empty box reads as having
    // lost what you just typed, and people retype it wrong.
    const p = await loginPage({ goodPassword: false, admin: false });
    await p.fill('#phone', '0125243477');
    await p.click('#toRegBtn');
    await p.waitForTimeout(250);
    if ((await p.locator('#regPhone').inputValue()) !== '0125243477')
      throw new Error('the number was dropped on the way to Register');
    await p.click('#toLogBtn');
    await p.waitForTimeout(250);
    if (!(await onScreen(p)).includes('s-login'))
      throw new Error('the way back to Log in does not work');
    await p.close();
  });

  await step('a number and a password sign in without sending anything', async () => {
    const p = await loginPage({ goodPassword: true, admin: false });
    let sms = 0;
    await p.route('**/auth/v1/otp', r => { sms++; r.fulfill({ status: 200, body: '{}' }); });
    await p.fill('#phone', '0125243477');
    await p.fill('#pass', 'kolam2027');
    await p.click('#inBtn');
    await p.waitForTimeout(600);
    if (sms) throw new Error('it sent an SMS to somebody who gave their password');
    if ((await onScreen(p)).includes('s-code'))
      throw new Error('a correct password still asked for a code');
    await p.close();
  });

  await step('a wrong password says the same thing whoever you are', async () => {
    const p = await loginPage({ goodPassword: false, admin: false });
    await p.fill('#phone', '0125243477');
    await p.fill('#pass', 'wrong');
    await p.click('#inBtn');
    await p.waitForTimeout(500);
    const t = await p.locator('#phoneMsg').textContent();
    // Never "no such number". Whether a number is ours is not something
    // to hand out one guess at a time — the same rule the academy's
    // sign-in follows.
    if (/no such|not found|do not have|unknown/i.test(t))
      throw new Error('the refusal tells a stranger whether the number is ours: ' + t);
    if (!/do not match/i.test(t))
      throw new Error('it does not say the number and password do not match: ' + t);
    await p.close();
  });

  await step('a code always ends in choosing a password', async () => {
    const p = await loginPage({ goodPassword: false, admin: false });
    await p.fill('#phone', '0125243477');
    await p.click('#forgotBtn');
    await p.waitForTimeout(400);
    await p.fill('#code', '123456');
    await p.click('#verifyBtn');
    await p.waitForTimeout(500);
    // Somebody who came here BECAUSE they forgot their password must not
    // be let through still holding the one they could not remember.
    if (!(await onScreen(p)).includes('s-pass'))
      throw new Error('a code let somebody straight in without setting a password: '
        + (await onScreen(p)).join(','));
    await p.close();
  });

  // ── The portal is three rooms, not one scroll ──────────────────────
  //
  // "The details are just below" was not true: the bank details were
  // below the swimmer list AND the add-a-swimmer form. They are a tab
  // away now.
  const MIDWAY = {
    swimmers: [{ id: 's1', swimmer_no: 1, full_name: 'ZZ Loh Jin Tung',
                 dob: '2013-04-02', sex: 'boy',
                 ikan_entries: [{ id: 'x', event_id: 'e1', withdrawn_at: null }] }],
    status: { account_no: 5, reference: 'IK2701-0005', due_cents: 12000,
              paid_cents: 0, locked: false, submitted_at: '2026-12-31T02:00:00Z',
              pay_to: { bank_name: 'Maybank', account_name: 'STAR SWIM SDN. BHD.',
                        account_no: '558172787025' } }
  };

  const portal = async (o) => {
    const p = await loginPage(Object.assign({ goodPassword: true, admin: false }, o));
    await p.fill('#phone', '011 3579 2468');
    await p.fill('#pass', 'Renang2027');
    await p.click('#inBtn');
    await p.waitForTimeout(700);
    return p;
  };
  const ROOMS = ['pane-entry', 'pane-swim', 'pane-pay', 'pane-events',
                 'pane-news', 'pane-msg'];
  const shown = (p) => p.evaluate((ids) =>
    ids.filter(id => !document.getElementById(id).hidden), ROOMS);

  await step('the portal has six rooms and opens exactly one at a time', async () => {
    const p = await portal(MIDWAY);
    if (!(await onScreen(p)).includes('s-portal'))
      throw new Error('never reached the portal: ' + (await onScreen(p)).join(','));
    for (const id of ['pt-entry', 'pt-swim', 'pt-pay', 'pt-events', 'pt-news', 'pt-msg'])
      if (!(await p.locator('#' + id).isVisible()))
        throw new Error('the portal has no ' + id + ' tab');

    // You land on "where you stand", because the first question anybody
    // arriving has is what they still have to do.
    let open = await shown(p);
    if (open.length !== 1 || open[0] !== 'pane-entry')
      throw new Error('landing on the portal shows ' + JSON.stringify(open));

    // Every room opens, and closes the one before it.
    for (const [btn, pane] of [['pt-events', 'pane-events'], ['pt-news', 'pane-news'],
                               ['pt-swim', 'pane-swim'], ['pt-entry', 'pane-entry']]) {
      await p.click('#' + btn);
      await p.waitForTimeout(200);
      const o = await shown(p);
      if (o.length !== 1 || o[0] !== pane)
        throw new Error('tapping ' + btn + ' shows ' + JSON.stringify(o));
    }

    await p.click('#pt-pay');
    await p.waitForTimeout(250);
    open = await shown(p);
    if (open.length !== 1 || open[0] !== 'pane-pay')
      throw new Error('tapping Pay shows ' + JSON.stringify(open));
    // The bank block must actually be IN the Pay room, not merely
    // further down the one scroll it used to share with everything else.
    const where = await p.evaluate(() =>
      document.getElementById('payCard').closest('.pane').id);
    if (where !== 'pane-pay')
      throw new Error('the Pay card sits in ' + where);
    const swimIn = await p.evaluate(() =>
      document.getElementById('addCard').closest('.pane').id);
    if (swimIn !== 'pane-swim')
      throw new Error('the add-a-swimmer form sits in ' + swimIn);

    await p.click('#pt-msg');
    await p.waitForTimeout(250);
    open = await shown(p);
    if (open.length !== 1 || open[0] !== 'pane-msg')
      throw new Error('tapping Messages shows ' + JSON.stringify(open));
    await p.close();
  });

  await step('a withdrawn swimmer is greyed out, not made to vanish', async () => {
    // THE BUG THIS LOCKS DOWN. The portal filtered withdrawn swimmers
    // out of its own query, so a family whose child the office had
    // withdrawn opened it to "Nothing entered yet" -- which reads as the
    // system having lost their child. Anthony hit it himself and took it
    // for a broken link between parent and swimmer.
    const p = await portal({
      swimmers: [
        { id: 's1', swimmer_no: 1, full_name: 'ZZ Loh Jin Tung', dob: '2013-04-02',
          sex: 'boy', withdrawn_at: '2026-12-31T03:22:03Z',
          ikan_entries: [{ id: 'x', event_id: 'e1' }] },
        { id: 's2', swimmer_no: 2, full_name: 'Still Swimming', dob: '2015-04-02',
          sex: 'girl', ikan_entries: [{ id: 'y', event_id: 'e2' }] }
      ],
      status: { account_no: 5, reference: 'IK2701-0005', due_cents: 12000,
                paid_cents: 0, submitted_at: '2026-12-31T02:00:00Z' }
    });
    await p.click('#pt-swim');
    await p.waitForTimeout(250);
    const txt = await p.locator('#swList').textContent() || '';
    if (!/ZZ Loh Jin Tung/.test(txt))
      throw new Error('the withdrawn swimmer vanished from the portal, which reads as '
        + 'the system having lost the child');
    if (!/Withdrawn/i.test(txt))
      throw new Error('the withdrawn swimmer is shown but not marked, so it looks '
        + 'like a live entry: ' + txt.trim());
    const dim = await p.locator('#swList .sw.gone').count();
    if (!dim) throw new Error('nothing is greyed out, so withdrawn reads as entered');

    // BUT IT MUST NOT COUNT. One live swimmer, not two.
    await p.click('#pt-entry');
    await p.waitForTimeout(250);
    // Read the row, not the whole strip: "Swimmers entered" and "1" run
    // together as "entered1" in textContent, where \b cannot match.
    const count = await p.evaluate(() => {
      const row = [...document.querySelectorAll('#entryFacts .f')]
        .find(f => /swimmers entered/i.test(f.querySelector('span').textContent));
      return row ? row.querySelector('b').textContent.trim() : null;
    });
    if (count !== '1')
      throw new Error('one of two swimmers is withdrawn, so the count should be 1, '
        + 'not ' + JSON.stringify(count));
    await p.close();
  });

  await step('a family can withdraw, and can never delete', async () => {
    // Same rule both sides: the record that somebody entered and then
    // did not swim is what a refund hangs off. The database refuses a
    // delete outright; the portal does not even offer one.
    const p = await portal(MIDWAY);
    await p.click('#pt-swim');
    await p.waitForTimeout(250);
    if (!(await p.locator('#swList [data-pull]').count()))
      throw new Error('a family has no way to withdraw a swimmer');
    const words = (await p.locator('#swList').textContent() || '').toLowerCase();
    if (/\bdelete\b|\bremove\b/.test(words))
      throw new Error('the portal offers to delete a swimmer: ' + words.trim());
    await p.close();
  });

  await step('and the refund rule is stated before anybody needs it', async () => {
    // A parent who finds out about the deadline at the moment they are
    // refused is a parent who rings, and rightly.
    const p = await portal(MIDWAY);
    await p.click('#pt-pay');
    await p.waitForTimeout(250);
    const t = await p.locator('#refRule').textContent() || '';
    if (!/23 January 2027/.test(t))
      throw new Error('the refund deadline does not name the closing date: ' + t.trim());
    if (!/no refund/i.test(t))
      throw new Error('it does not say a late withdrawal earns nothing: ' + t.trim());
    await p.close();
  });

  await step('a refund is confirmed by the family and nobody else', async () => {
    const p = await portal(Object.assign({}, MIDWAY, {
      status: Object.assign({}, MIDWAY.status, {
        refunds: [{ id: 'r1', status: 'sent', amount_cents: 12000,
                    reason: 'Withdrew ZZ Loh Jin Tung',
                    requested_at: '2026-12-31T01:00:00Z' }] })
    }));
    await p.click('#pt-pay');
    await p.waitForTimeout(250);
    const t = await p.locator('#refCard').textContent() || '';
    if (!/Refund sent/i.test(t))
      throw new Error('a sent refund is not shown to the family: ' + t.trim());
    if (!(await p.locator('[data-got="r1"]').count()))
      throw new Error('there is no way for the family to say the money landed — which '
        + 'is the one step that closes it');
    await p.close();
  });

  await step('a name cannot be corrected once the office locks entries', async () => {
    // The button goes when the database would refuse it. A button the
    // database is about to refuse is worse than no button, because the
    // refusal arrives after the typing.
    const open = await portal(MIDWAY);
    await open.click('#pt-swim');
    await open.waitForTimeout(250);
    if (!(await open.locator('#swList [data-fix]').count()))
      throw new Error('a family cannot correct a misspelt swimmer while edits are open');
    await open.close();

    const shut = await portal(Object.assign({}, MIDWAY, {
      status: Object.assign({}, MIDWAY.status, { edits_open: false }) }));
    await shut.click('#pt-swim');
    await shut.waitForTimeout(250);
    if (await shut.locator('#swList [data-fix]').count())
      throw new Error('the correct-a-name button is still offered after entries are '
        + 'locked, so a parent types a change the database then refuses');
    // ...but withdrawing is not an edit, and must survive the lock.
    if (!(await shut.locator('#swList [data-pull]').count()))
      throw new Error('locking entries also took away the way out, so a family that '
        + 'cannot come has no way to say so');
    await shut.close();
  });

  await step('the account name can be changed afterwards', async () => {
    // It was write-once: typed on the way in with no way back to it. A
    // parent who put their phone number in that box was stuck with it,
    // and so was the office, short of SQL.
    const p = await portal(MIDWAY);
    if (!(await p.locator('#nameBtn').isVisible()))
      throw new Error('there is no way to change the name on the account');
    await p.click('#nameBtn');
    await p.waitForTimeout(200);
    if (!(await p.locator('#newName').isVisible()))
      throw new Error('the name editor did not open');
    if ((await p.locator('#newName').inputValue()) !== 'Somebody Else')
      throw new Error('the editor did not start from the name already on the account');
    await p.close();
  });

  await step('the Events room shows nothing it has not been given', async () => {
    // THE RULE THIS GUARDS. A dash, a zero, "TBC" or "pending" each read
    // as a number on its way. Before the programme is drawn there is no
    // heat and no lane, and the room says so in a sentence that promises
    // no date -- because nobody has promised one.
    const p = await portal(MIDWAY);
    await p.click('#pt-events');
    await p.waitForTimeout(250);
    const txt = await p.locator('#pane-events').textContent() || '';
    if (!/ZZ Loh Jin Tung/.test(txt))
      throw new Error('the Events room does not name the swimmer: ' + txt.trim());
    if (!/Ikan Kick!/.test(txt))
      throw new Error('it does not say what they are entered in');
    for (const word of ['Heat 0', 'Lane 0', 'TBC', 'To be confirmed', 'Pending', '--:--'])
      if (txt.includes(word))
        throw new Error('the room invents ' + JSON.stringify(word)
          + ' for something the database does not hold');
    if (!/not drawn yet/i.test(txt))
      throw new Error('it does not say the heats are not drawn: ' + txt.trim());
    // And no date is promised for when they will be.
    if (/(week|day|soon|shortly) before/i.test(txt))
      throw new Error('the room promises when heats will appear, which nobody has '
        + 'promised: ' + txt.trim());
    await p.close();
  });

  await step('and shows a heat, a lane and a time once there is one', async () => {
    const p = await portal({
      swimmers: [{ id: 's1', swimmer_no: 1, full_name: 'ZZ Loh Jin Tung',
                   dob: '2013-04-02', sex: 'boy',
                   ikan_entries: [{ id: 'x', event_id: 'e3', withdrawn_at: null,
                                    program_item_id: 'pi-7', heat_no: 3, lane: 4,
                                    result: 'finished', result_ms: 62450,
                                    stroke: 'freestyle' }] }],
      program: [{ id: 'pi-7', order_no: 7, event_id: 'e3', sex: 'mixed' }],
      status: { account_no: 5, reference: 'IK2701-0005', due_cents: 12000,
                paid_cents: 12000, locked: true, submitted_at: '2026-12-31T02:00:00Z' }
    });
    await p.click('#pt-events');
    await p.waitForTimeout(250);
    const txt = await p.locator('#pane-events').textContent() || '';
    for (const want of ['Event 7', 'Heat 3', 'Lane 4', 'freestyle'])
      if (!txt.includes(want))
        throw new Error('the Events room does not show ' + JSON.stringify(want)
          + ': ' + txt.trim());
    // 62450 ms is 1:02.45. A time kept as text could not be sorted;
    // a time printed as 62450 is not a time.
    if (!/1:02\.45/.test(txt))
      throw new Error('the swim time did not come out as 1:02.45: ' + txt.trim());
    if (/not drawn yet/i.test(txt))
      throw new Error('it still says the heats are not drawn while showing one');
    await p.close();
  });

  await step('Notices show what is published, in the weight the office gave it', async () => {
    const p = await portal(Object.assign({}, MIDWAY, { news: [
      { id: 'n1', title: 'Saturday is cancelled', body: 'The pool is shut.',
        kind: 'alert', pinned: true, published_at: '2027-01-10T01:00:00Z' },
      { id: 'n2', title: 'Parking', body: 'Use the side gate.',
        kind: 'highlight', pinned: false, published_at: '2027-01-08T01:00:00Z' },
      { id: 'n3', title: 'Programme out', body: 'Have a look.',
        kind: 'info', pinned: false, published_at: '2027-01-05T01:00:00Z' }
    ] }));
    await p.click('#pt-news');
    await p.waitForTimeout(250);
    const kinds = await p.evaluate(() =>
      [...document.querySelectorAll('#newsList .ann')].map(e => ({
        cls: e.className, title: e.querySelector('h3').textContent.trim(),
        left: getComputedStyle(e).borderLeftColor
      })));
    if (kinds.length !== 3)
      throw new Error('drew ' + kinds.length + ' notices, not three');
    if (!/alert/.test(kinds[0].cls))
      throw new Error('the pinned alert is not first or not an alert: '
        + JSON.stringify(kinds[0]));
    if (!/Pinned/.test(await p.locator('#newsList .ann').first().textContent()))
      throw new Error('the pinned notice does not say it is pinned');
    // The three weights have to be three different colours, or marking
    // one as an alert does nothing a parent can see.
    const seen = new Set(kinds.map(k => k.left));
    if (seen.size !== 3)
      throw new Error('the three kinds draw ' + seen.size + ' distinct colours: '
        + JSON.stringify([...seen]));
    await p.close();
  });

  await step('and an empty notice board says so rather than looking broken', async () => {
    const p = await portal(MIDWAY);
    await p.click('#pt-news');
    await p.waitForTimeout(250);
    const txt = await p.locator('#newsList').textContent() || '';
    if (!txt.trim())
      throw new Error('the Notices room is blank with nothing in it');
    if (!/nothing yet/i.test(txt))
      throw new Error('the empty state does not say there is nothing: ' + txt.trim());
    await p.close();
  });

  await step('My entry says where this family stands in words, not a number', async () => {
    const paid = await portal({
      swimmers: MIDWAY.swimmers,
      status: { account_no: 5, reference: 'IK2701-0005', due_cents: 12000,
                paid_cents: 12000, locked: true, submitted_at: '2026-12-31T02:00:00Z',
                payments: [{ id: 'p1', status: 'confirmed', confirmed_cents: 12000 }] }
    });
    let t = await paid.locator('#pane-entry').textContent() || '';
    if (!/All clear/i.test(t))
      throw new Error('a family that has paid in full is not told so: ' + t.trim());
    if (await paid.locator('#toPayBtn').isVisible())
      throw new Error('a family that owes nothing is offered the Payment tab anyway');
    await paid.close();

    const owing = await portal(MIDWAY);
    t = await owing.locator('#pane-entry').textContent() || '';
    if (!/RM\s?120 to pay/i.test(t))
      throw new Error('a family that owes RM120 is not told the amount: ' + t.trim());
    if (!(await owing.locator('#toPayBtn').isVisible()))
      throw new Error('a family that owes money is not offered the way to pay it');
    await owing.close();

    const waiting = await portal({
      swimmers: MIDWAY.swimmers,
      status: Object.assign({}, MIDWAY.status, {
        payments: [{ id: 'p1', status: 'submitted', declared_cents: 12000 }] })
    });
    t = await waiting.locator('#pane-entry').textContent() || '';
    if (!/With us/i.test(t))
      throw new Error('a family whose slip is being checked is not told: ' + t.trim());
    await waiting.close();
  });

  await step('and the Next step card carries you to the right room', async () => {
    const p = await portal(MIDWAY);
    const btn = p.locator('#nextBtn');
    if (!(await btn.isVisible()))
      throw new Error('the Next step card offers no way through to the money');
    await btn.click();
    await p.waitForTimeout(300);
    const open = await shown(p);
    if (open[0] !== 'pane-pay')
      throw new Error('the Next step button opened ' + JSON.stringify(open));
    // A button offering the room you are standing in is noise.
    if (await btn.isVisible())
      throw new Error('the button still offers to open the tab you are already on');
    await p.close();
  });

  await step('the Next step card rides every room but the one it duplicates', async () => {
    // It is the only thing saying what to do next, so a parent who has
    // wandered onto Messages should not lose it. The exception is My
    // entry, which IS that card at length -- showing both put the same
    // sentence and the same button on screen twice.
    const p = await portal(MIDWAY);
    for (const t of ['pt-pay', 'pt-msg', 'pt-swim', 'pt-events', 'pt-news']) {
      await p.click('#' + t);
      await p.waitForTimeout(200);
      if (!(await p.locator('#nextCard').isVisible()))
        throw new Error('the Next step card disappeared on ' + t);
    }
    await p.click('#pt-entry');
    await p.waitForTimeout(200);
    if (await p.locator('#nextCard').isVisible())
      throw new Error('My entry shows the Next step card as well as its own fuller '
        + 'version, so the same sentence and the same button appear twice');
    await p.close();
  });

  await step('all six rooms are reachable on a phone without scrolling sideways', async () => {
    // A strip that scrolls sideways hides the rooms nobody scrolled to.
    // Two rows of three is the whole point: every room is on screen.
    const p = await portal(MIDWAY);
    const m = await p.evaluate(() => {
      const tabs = [...document.querySelectorAll('.ptab')];
      const rows = new Set(tabs.map(t => Math.round(t.getBoundingClientRect().top)));
      return {
        doc: document.documentElement.scrollWidth, win: window.innerWidth,
        count: tabs.length,
        rows: rows.size,
        clipped: tabs.filter(t => t.scrollWidth > t.clientWidth + 1).map(t => t.textContent.trim()),
        offscreen: tabs.filter(t => {
          const r = t.getBoundingClientRect();
          return r.left < 0 || r.right > window.innerWidth;
        }).map(t => t.textContent.trim())
      };
    });
    if (m.count !== 6) throw new Error('found ' + m.count + ' tabs, not six');
    if (m.doc > m.win)
      throw new Error('the portal scrolls sideways at ' + m.win + 'px: ' + m.doc + 'px wide');
    if (m.rows > 2)
      throw new Error('the tabs take ' + m.rows + ' rows on a phone, which pushes '
        + 'everything else below the fold');
    if (m.offscreen.length)
      throw new Error('a tab hangs off the screen: ' + JSON.stringify(m.offscreen));
    // A label cut off mid-word is a room nobody can identify.
    if (m.clipped.length)
      throw new Error('a tab label is truncated: ' + JSON.stringify(m.clipped));
    await p.close();
  });

  await step('a family already in is told the cap is reached, not shut out', async () => {
    // What has closed is taking NEW entries. The family keeps their
    // swimmers, their reference and the Pay card -- a portal that locked
    // them out of their own entry would have them ringing about it.
    const p = await loginPage({ goodPassword: true, admin: false,
                                info: { registration_open: false, capacity: 300 } });
    await p.fill('#phone', '012 524 3477');
    await p.fill('#pass', 'Renang2027');
    await p.click('#inBtn');
    await p.waitForTimeout(600);
    if (!(await onScreen(p)).includes('s-portal'))
      throw new Error('a family could not reach their portal with sign-ups closed: '
        + (await onScreen(p)).join(','));
    await p.click('#pt-swim');
    await p.waitForTimeout(250);
    const note = p.locator('#shutMsg');
    if (!(await note.isVisible()))
      throw new Error('the add-a-swimmer card says nothing about entries being closed');
    const said = await note.textContent() || '';
    if (!/300/.test(said))
      throw new Error('the prompt does not name the 300 seat cap: ' + said.trim());
    if (await p.locator('#swName').isVisible())
      throw new Error('the add-a-swimmer form is still on screen, so a parent fills it '
        + 'in and is refused by the database afterwards');
    await p.close();
  });

  await step('and with sign-ups open the form is there as usual', async () => {
    const p = await loginPage({ goodPassword: true, admin: false,
                                info: { registration_open: true, capacity: 300 } });
    await p.fill('#phone', '012 524 3477');
    await p.fill('#pass', 'Renang2027');
    await p.click('#inBtn');
    await p.waitForTimeout(600);
    await p.click('#pt-swim');
    await p.waitForTimeout(250);
    if (await p.locator('#shutMsg').isVisible())
      throw new Error('the closed notice shows while entries are open');
    if (!(await p.locator('#swName').isVisible()))
      throw new Error('the add-a-swimmer form is missing while entries are open');
    await p.close();
  });

  await step('the logo at the top of the portal goes back to the meet page', async () => {
    // A logo at the top of a page is read as the way home whether or not
    // anybody made it one. Somebody who opened the portal to look and
    // now wants the meet page taps it, and for a while nothing happened.
    const p = await loginPage({ goodPassword: false, admin: false });
    const brand = p.locator('header a.hd');
    if (await brand.count() !== 1)
      throw new Error('the portal header has no brand link');
    if (!/index\.html$/.test(await brand.getAttribute('href') || ''))
      throw new Error('the portal brand points at '
        + (await brand.getAttribute('href')) + ', not the meet page');
    // The page's own a{} rule paints links blue, which on a blue header
    // is close to invisible. It has to keep the header's white.
    const col = await brand.evaluate(e => getComputedStyle(e).color);
    const white = await p.locator('header').evaluate(e => getComputedStyle(e).color);
    if (col !== white)
      throw new Error('the brand link is ' + col + ' on a header that is ' + white);
    await p.close();
  });

  await step('every password box can be opened and shut again', async () => {
    // Autofill and a phone keyboard's corrections both land in a box
    // nobody can read back, and the only symptom is "that number and
    // password do not match" -- which reads as a forgotten password
    // rather than a mistyped one, so the next thing somebody does is
    // ask for a code they did not need.
    const p = await loginPage({ goodPassword: false, admin: false });
    const eyes = await p.locator('#s-login .pw-eye').count();
    if (eyes !== 1) throw new Error('the login password box has ' + eyes + ' eyes');

    await p.fill('#pass', 'Str0ngOne');
    if (await p.locator('#pass').getAttribute('type') !== 'password')
      throw new Error('the password box does not start hidden');
    await p.click('#s-login .pw-eye');
    if (await p.locator('#pass').getAttribute('type') !== 'text')
      throw new Error('pressing the eye did not reveal the password');
    if (await p.locator('#s-login .pw-eye').getAttribute('aria-pressed') !== 'true')
      throw new Error('the eye does not say it is open, so nothing reading the '
        + 'page aloud can tell');
    // Revealed means revealed: a box that says text but shows dots is
    // worse than no eye at all.
    if (await p.locator('#pass').inputValue() !== 'Str0ngOne')
      throw new Error('the revealed box does not hold what was typed');
    await p.click('#s-login .pw-eye');
    if (await p.locator('#pass').getAttribute('type') !== 'password')
      throw new Error('pressing the eye again did not hide the password');
    await p.close();
  });

  await step('a revealed password does not survive the screen', async () => {
    // Signing in empties the box. If the eye stays open, the next person
    // at this phone gets a login screen set to show whatever they type.
    const p = await loginPage({ goodPassword: true, admin: false });
    await p.fill('#phone', '012 524 3477');
    await p.fill('#pass', 'Str0ngOne');
    await p.click('#s-login .pw-eye');
    await p.click('#inBtn');
    await p.waitForTimeout(400);
    if (await p.locator('#pass').getAttribute('type') !== 'password')
      throw new Error('the login box was left showing its contents after signing in');
    await p.close();
  });

  await step('and that password is checked before it is saved', async () => {
    const p = await loginPage({ goodPassword: false, admin: false });
    await p.fill('#phone', '0125243477');
    await p.click('#forgotBtn'); await p.waitForTimeout(300);
    await p.fill('#code', '123456');
    await p.click('#verifyBtn'); await p.waitForTimeout(400);
    await p.fill('#pw1', 'short'); await p.fill('#pw2', 'short');
    await p.click('#passBtn'); await p.waitForTimeout(300);
    if (!/Eight characters/i.test(await p.locator('#passMsg').textContent()))
      throw new Error('a five-character password was accepted');
    await p.fill('#pw1', 'kolam2027'); await p.fill('#pw2', 'kolam2028');
    await p.click('#passBtn'); await p.waitForTimeout(300);
    if (!/do not match/i.test(await p.locator('#passMsg').textContent()))
      throw new Error('two different passwords were accepted as one');
    await p.close();
  });

  await step('an admin is sent to the office, not shown a family\'s portal', async () => {
    // THE HAZARD THIS IS FOR. An admin passes ikan_is_admin(), and the
    // _admin_all policy lets them read every row — so the portal's
    // "select ikan_accounts limit 1" would hand them the FIRST family on
    // the list and draw it as their own. The route above answers with
    // exactly that: somebody else's account.
    const p = await loginPage({ goodPassword: true, admin: true });
    await p.fill('#phone', '0125243477');
    await p.fill('#pass', 'kolam2027');
    await p.click('#inBtn');
    await p.waitForTimeout(800);
    if (!/office\.html/.test(p.url()))
      throw new Error('an admin was not taken to the office: ' + p.url());
    const body = await p.evaluate(() => document.body.textContent || '');
    if (/Somebody Else/.test(body))
      throw new Error("the admin was shown another family's portal, which is what "
        + 'checking the role before reading the account exists to stop');
    await p.close();
  });

  // ══════════════════════════════════════════════════════════════════════
  // THE OFFICE SCREEN
  //
  // The meet had no organiser screen at all. The role existed from the
  // first migration and nothing rendered it, so "who has entered" could
  // only be answered by reading tables one at a time in the dashboard.
  //
  // Driven against a stubbed Supabase rather than a live one: the Ikan
  // project is a different database with a different key, and what is
  // worth testing here is the page's own arithmetic — which it does
  // itself, because the functions that do it in the database answer only
  // for the caller's own account.
  // ══════════════════════════════════════════════════════════════════════

  const OFFICE = 'file://' + path.resolve(__dirname, '..', 'ikan', 'office.html');

  // Two families. The Wongs have TWO swimmers and have paid; the Tans
  // have one and a slip waiting. That shape is deliberate: the fee is
  // per swimmer but the money is per ACCOUNT, and a one-swimmer fixture
  // cannot tell a right answer from a wrong one.
  const DB = {
    settings: [{ id: true, series_code: 'IK2701', age_as_of: '2027-01-01',
                 entry_fee_cents: 12000, capacity: 300 }],
    events: [{ id: 'e-kick', code: 'kick', label: 'Ikan Kick!', sort_order: 1 },
             { id: 'e-swim', code: 'swim', label: 'Ikan Swim!', sort_order: 2 },
             { id: 'e-doit', code: 'doit', label: 'Ikan Race!', sort_order: 3 }],
    groups: [{ id: 'g-78',  label: '7–8',   min_age: 7,  max_age: 8,  sort_order: 2, is_active: true },
             { id: 'g-910', label: '9–10',  min_age: 9,  max_age: 10, sort_order: 3, is_active: true }],
    swimmers: [
      { id: 's1', account_id: 'a1', swimmer_no: 1, full_name: 'Lim Yu Zhe',
        dob: '2018-04-02', sex: 'boy', club: 'Star Swim', created_at: '2027-01-05T02:00:00Z',
        medical_note: 'Asthma — inhaler in bag', photo_consent: true,
        emergency_name: 'Wong Yee Chein', emergency_phone: '+60173811391',
        account: { id: 'a1', account_no: 42, full_name: 'Wong Yee Chein',
                   phone: '+60173811391', email: 'y@example.com' },
        entries: [{ id: 'x1', event_id: 'e-kick' }, { id: 'x2', event_id: 'e-swim' }] },
      { id: 's2', account_id: 'a1', swimmer_no: 2, full_name: 'Lim Yu Han',
        dob: '2017-09-10', sex: 'girl', club: 'Star Swim', created_at: '2027-01-05T02:05:00Z',
        photo_consent: false, account: { id: 'a1', account_no: 42, full_name: 'Wong Yee Chein',
                   phone: '+60173811391', email: 'y@example.com' },
        entries: [{ id: 'x3', event_id: 'e-doit' }] },
      { id: 's3', account_id: 'a2', swimmer_no: 1, full_name: 'Tan Wei',
        dob: '2018-01-20', sex: 'boy', created_at: '2027-01-06T02:00:00Z',
        photo_consent: true, account: { id: 'a2', account_no: 43, full_name: 'Tan Family',
                   phone: '+60123456789' },
        entries: [{ id: 'x4', event_id: 'e-kick' }] }
    ],
    news: [
      { id: 'n1', title: 'Saturday is cancelled', body: 'The pool is shut.',
        kind: 'alert', pinned: true, published_at: '2027-01-10T01:00:00Z',
        created_at: '2027-01-10T01:00:00Z' },
      { id: 'n3', title: 'Programme', body: 'Still being drawn.',
        kind: 'info', pinned: false, published_at: null,
        created_at: '2027-01-05T01:00:00Z' }
    ],
    payments: [
      { id: 'p1', account_id: 'a1', declared_amount_cents: 24000,
        confirmed_amount_cents: 24000, status: 'confirmed', created_at: '2027-01-05T03:00:00Z',
        account: { id: 'a1', full_name: 'Wong Yee Chein', phone: '+60173811391' } },
      { id: 'p2', account_id: 'a2', declared_amount_cents: 12000, reference: 'IK2701-0043',
        status: 'submitted', created_at: '2027-01-06T03:00:00Z', slip_path: 'a2/slip.jpg',
        account: { id: 'a2', full_name: 'Tan Family', phone: '+60123456789' } }
    ]
  };

  // Stand-in Supabase. `admin` false answers ikan_settings with [] —
  // which is exactly what the real database does for a signed-in person
  // who is not an admin, because that table holds the bank account.
  const openOffice = async (opts) => {
    const p = opts.phone
      ? await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage()
      : await b.newPage();
    await offline(p);
    p.on('pageerror', e => errs.push('office: ' + e.message));
    await p.addInitScript(([db, o]) => {
      window.__patched = [];
      window.__went = null;
      // There is no sign-in form here any more: /app signs people in and
      // sends admins over. A stored session is how they arrive.
      try {
        if (o.session) localStorage.setItem('ikan.session.v1',
          JSON.stringify({ access_token: 'tok', refresh_token: 'ref' }));
        else localStorage.removeItem('ikan.session.v1');
      } catch (e) {}
      window.fetch = (url, init) => {
        const u = String(url);
        const reply = (body, ok) => Promise.resolve({
          ok: ok !== false, status: ok === false ? 400 : 200,
          text: () => Promise.resolve(JSON.stringify(body))
        });
        if (u.indexOf('/auth/v1/user') >= 0) return reply({ id: 'u1', phone: '60125243477' });
        // THESE TWO GO FIRST. The refunds URL embeds
        // account:ikan_accounts and swimmer:ikan_swimmers, so a looser
        // branch below matched it and handed back the swimmer list as
        // though it were refunds -- and the probe read that as the panel
        // working while the table was missing.
        if (u.indexOf('ikan_refunds') >= 0 && init
            && (init.method === 'POST' || init.method === 'PATCH')) {
          window.__patched.push([u + ' ' + init.method, JSON.parse(init.body)]);
          return reply(null);
        }
        if (u.indexOf('ikan_refunds') >= 0)
          return o.noRefundTable
            ? reply({ message: "Could not find the table 'public.ikan_refunds' in the "
                      + 'schema cache' }, false)
            : reply(db.refunds || []);
        if (u.indexOf('ikan_entry_summary') >= 0)
          return o.noRefundTable
            ? reply({ message: 'function public.ikan_entry_summary() does not exist' }, false)
            : reply(db.summary || null);
        if (u.indexOf('ikan_settings') >= 0 && init && init.method === 'PATCH') {
          window.__patched.push([u, JSON.parse(init.body)]);
          return reply(db.settings);
        }
        if (u.indexOf('ikan_settings') >= 0) return reply(o.admin ? db.settings : []);
        if (o.breakReads) return reply({ message: 'Cannot reach Ikan Do It!.' }, false);
        if (u.indexOf('ikan_events') >= 0) return reply(db.events);
        if (u.indexOf('ikan_age_groups') >= 0) return reply(db.groups);
        if (u.indexOf('ikan_swimmers') >= 0 && init && init.method === 'PATCH') {
          window.__patched.push([u, JSON.parse(init.body)]);
          return reply(null);
        }
        if (u.indexOf('ikan_swimmers') >= 0) return reply(o.withdrawnFirst
          ? db.swimmers.map((w, i) => i ? w
              : Object.assign({}, w, { withdrawn_at: '2027-01-07T01:00:00Z' }))
          : db.swimmers);
        if (u.indexOf('ikan_announcements') >= 0 && init
            && (init.method === 'POST' || init.method === 'PATCH')) {
          window.__patched.push([u + ' ' + init.method, JSON.parse(init.body)]);
          return reply(null);
        }
        if (u.indexOf('ikan_announcements') >= 0) return reply(db.news || []);
        if (u.indexOf('ikan_payments') >= 0 && (!init || init.method !== 'PATCH'))
          return reply(db.payments);
        if (u.indexOf('ikan_payments') >= 0) {
          window.__patched.push([u, JSON.parse(init.body)]);
          return reply(null);
        }
        return reply([]);
      };
    }, [DB, opts]);
    // The redirect is left to actually happen: both pages are real files
    // beside each other, so what is asserted is where a browser ends up,
    // not that a function was called.
    await p.goto(OFFICE);
    await p.waitForTimeout(600);
    return p;
  };

  await step('the office with no session sends you to the one login page', async () => {
    const p = await openOffice({ session: false, admin: true });
    if (!/app\.html/.test(p.url()))
      throw new Error('an unsigned-in person was left on the desk: ' + p.url());
    await p.close();
  });

  await step('and a signed-in person who is not an admin is sent back, told why', async () => {
    const p = await openOffice({ session: true, admin: false });
    if (!/app\.html/.test(p.url()))
      throw new Error('somebody who is not an admin stayed on the desk: ' + p.url());
    // The sentence has to land on the page they can do something about,
    // not on the one they were just thrown out of.
    const t = await p.locator('#phoneMsg').textContent();
    if (!/not an office account/i.test(t))
      throw new Error('the login page does not say why they were sent back: '
        + JSON.stringify(t));
    await p.close();
  });

  let OFF = null;
  await step('an office account lands on the desk, with the numbers', async () => {
    OFF = await openOffice({ session: true, admin: true });
    if (!(await OFF.locator('#s-desk').isVisible())) throw new Error('the desk did not open');
    // Read the tiles' own value elements. textContent across the row runs
    // them together — "Swimmers entered" 3 and "2 accounts" read as "32" —
    // so a loose regex over the whole strip proves nothing.
    const vals = await OFF.locator('#tiles .tile .v').allTextContents();
    if (vals[0] !== '3') throw new Error('three swimmers are entered, not ' + vals[0]);
    if (vals[1] !== '297') throw new Error('300 capacity less 3 is 297, not ' + vals[1]);
    if (vals[3] !== '1 / 2') throw new Error('one of two accounts is paid, not ' + vals[3]);
    if (vals[4] !== '1') throw new Error('one slip is waiting, not ' + vals[4]);
    const t = await OFF.locator('#tiles').textContent();
    // RM240 confirmed of RM360 due — two families, three swimmers.
    if (!/RM240\.00/.test(t) || !/RM360\.00/.test(t))
      throw new Error('the money across the top is wrong: ' + t);
    if (!/Slips waiting/.test(t)) throw new Error('nothing says a slip is waiting');
  });

  await step('the list says who entered, what they entered and what they owe', async () => {
    const t = await OFF.locator('#tbl').textContent();
    for (const want of ['IK2701-0042-1', 'Lim Yu Zhe', 'Wong Yee Chein',
                        'Ikan Kick!', 'Ikan Swim!', 'Tan Wei', 'Slip waiting'])
      if (!t.includes(want)) throw new Error('the entry list is missing ' + want);
    if (!/Asthma/.test(t))
      throw new Error('the medical note is not on the row, and it is no use in another table');
  });

  await step('the money is per account, not per swimmer', async () => {
    // Both Wong children must read RM240 of RM240. A fee charged per
    // swimmer and shown per swimmer would read RM120, and a family of
    // two would look half paid for ever.
    const rowFor = async (name) => {
      const r = OFF.locator('#tbl tr').filter({ hasText: name });
      return (await r.first().textContent()) || '';
    };
    const a = await rowFor('Lim Yu Zhe'), b2 = await rowFor('Lim Yu Han');
    for (const [who, text] of [['Lim Yu Zhe', a], ['Lim Yu Han', b2]]) {
      if (!/RM240\.00 of RM240\.00/.test(text))
        throw new Error(who + ' does not read as the account being paid in full: ' + text);
      if (!/Paid/.test(text)) throw new Error(who + ' is not marked paid');
    }
    const tan = await rowFor('Tan Wei');
    if (!/RM0\.00 of RM120\.00/.test(tan))
      throw new Error('the one-swimmer family owes RM120 and has paid nothing: ' + tan);
  });

  await step('filtering by event narrows the list and the count', async () => {
    await OFF.selectOption('#fEvent', 'e-doit');
    await OFF.waitForTimeout(200);
    const t = await OFF.locator('#tbl').textContent();
    if (!/Lim Yu Han/.test(t) || /Tan Wei/.test(t))
      throw new Error('the Race filter did not narrow to the one swimmer in it: ' + t);
    if (!/1 of 3/.test(await OFF.locator('#count').textContent()))
      throw new Error('the count does not follow the filter');
    await OFF.selectOption('#fEvent', 'all');
    await OFF.waitForTimeout(200);
  });

  await step('searching reaches the parent and the reference, not just the swimmer', async () => {
    await OFF.fill('#q', '0043');
    await OFF.waitForTimeout(200);
    if (!/Tan Wei/.test(await OFF.locator('#tbl').textContent()))
      throw new Error('a reference typed off a slip does not find the entry');
    await OFF.fill('#q', 'Wong');
    await OFF.waitForTimeout(200);
    const t = await OFF.locator('#tbl').textContent();
    if (!/Lim Yu Zhe/.test(t) || /Tan Wei/.test(t))
      throw new Error('searching the parent does not find their children: ' + t);
    await OFF.fill('#q', '');
    await OFF.waitForTimeout(200);
  });

  await step('a slip can be confirmed, and the amount is asked for, not assumed', async () => {
    await OFF.click('#t-money');
    await OFF.waitForTimeout(200);
    const t = await OFF.locator('#pay').textContent();
    if (!/Tan Family/.test(t) || !/submitted/.test(t))
      throw new Error('the waiting slip is not listed: ' + t);
    OFF.once('dialog', d => d.accept('120.00'));
    await OFF.locator('#pay').getByText('Confirm', { exact: true }).click();
    await OFF.waitForTimeout(400);
    const sent = await OFF.evaluate(() => window.__patched);
    if (!sent.length) throw new Error('confirming sent nothing to the database');
    const patch = sent[0][1];
    if (patch.status !== 'confirmed') throw new Error('it did not confirm: ' + JSON.stringify(patch));
    if (patch.confirmed_amount_cents !== 12000)
      throw new Error('the amount typed is not what was recorded: ' + JSON.stringify(patch));
    if (!patch.decided_at) throw new Error('nothing recorded when it was decided');
  });

  await step('rejecting one will not go without a reason the family can read', async () => {
    await OFF.evaluate(() => { window.__patched = []; });
    OFF.once('dialog', d => d.accept('   '));
    await OFF.locator('#pay').getByText('Reject', { exact: true }).first().click();
    await OFF.waitForTimeout(300);
    if ((await OFF.evaluate(() => window.__patched)).length)
      throw new Error('a rejection with no reason was sent, and the family is shown it');
    if (!/needs a reason/i.test(await OFF.locator('#payMsg').textContent()))
      throw new Error('it does not say why it refused');
    await OFF.close();
  });

  await step('the desk carries the one switch that closes sign-ups', async () => {
    // 300 is the line on the poster. Nothing refuses a 301st swimmer, so
    // if this switch is not on the desk there is no way to close entries
    // at all.
    const p = await openOffice({ session: true, admin: true });
    if (!(await p.locator('#swCard').isVisible()))
      throw new Error('the desk has no sign-ups switch');
    if (!/open/i.test(await p.locator('#swState').textContent() || ''))
      throw new Error('the switch does not read as open on a meet that is open');
    // The sub-line has to say the number refuses nobody, or whoever is on
    // the desk reads "3 of 300" as a limit the system is enforcing.
    const sub = await p.locator('#swSub').textContent() || '';
    if (!/(nobody is refused|not a cap)/i.test(sub))
      throw new Error('the switch card lets 300 read as a cap: ' + sub.trim());

    p.on('dialog', d => d.accept());
    await p.evaluate(() => { window.confirm = () => true; });
    await p.click('#swBtn');
    await p.waitForTimeout(400);
    const wrote = await p.evaluate(() => window.__patched.filter(
      x => x[0].indexOf('ikan_settings') >= 0));
    if (!wrote.length)
      throw new Error('pressing the switch wrote nothing to ikan_settings');
    if (wrote[0][1].registration_open !== false)
      throw new Error('the switch wrote ' + JSON.stringify(wrote[0][1])
        + ' rather than closing sign-ups');
    if (!/closed/i.test(await p.locator('#swState').textContent() || ''))
      throw new Error('the card still reads as open after being closed');
    await p.close();
  });

  await step('a swimmer can be withdrawn, and put back', async () => {
    // Void, do not delete. The row stays, greys out, keeps its reference
    // and stops counting towards what the family owes -- so a question
    // about that child in March still has an answer.
    const p = await openOffice({ session: true, admin: true });
    await p.evaluate(() => { window.confirm = () => true; });
    const btn = p.locator('#tbl button[data-out]').first();
    if (!(await btn.count()))
      throw new Error('no way to withdraw a swimmer from the entry list');
    await btn.click();
    await p.waitForTimeout(400);
    const wrote = await p.evaluate(() => window.__patched.filter(
      x => x[0].indexOf('ikan_swimmers') >= 0));
    if (!wrote.length) throw new Error('withdrawing wrote nothing');
    if (!wrote[0][1].withdrawn_at)
      throw new Error('withdrawing sent ' + JSON.stringify(wrote[0][1])
        + ' rather than setting withdrawn_at');
    if (/delete/i.test(wrote[0][0]))
      throw new Error('the row was deleted rather than voided');
    await p.close();
  });

  await step('and a withdrawn swimmer is greyed out rather than gone', async () => {
    const p = await openOffice({ session: true, admin: true,
                                 withdrawnFirst: true });
    const first = p.locator('#tbl tbody tr').first();
    if (!/gone/.test(await first.getAttribute('class') || ''))
      throw new Error('a withdrawn swimmer reads the same as everybody else');
    if (!/Lim Yu Zhe/.test(await first.textContent() || ''))
      throw new Error('a withdrawn swimmer vanished from the list instead of greying out');
    const dim = await first.locator('td').first().evaluate(
      e => getComputedStyle(e).opacity);
    if (Number(dim) >= 1)
      throw new Error('the greyed-out row is not actually dimmed (opacity ' + dim + ')');
    await p.close();
  });

  await step('the office can write a notice, and a draft is not published', async () => {
    const p = await openOffice({ session: true, admin: true });
    await p.click('#t-news');
    await p.waitForTimeout(300);
    await p.evaluate(() => { window.confirm = () => true; });

    await p.fill('#nTitle', 'Start time moved to 8:00am');
    await p.fill('#nBody', 'Warm-up opens at 7:15.');
    await p.click('.kind[data-kind="alert"]');
    await p.check('#nPin');
    // The preview is the parent's own stylesheet. If the office cannot
    // see what an alert looks like, "how loud" is a word with no effect.
    const prev = await p.locator('#nPreview .ann').getAttribute('class');
    if (!/alert/.test(prev || ''))
      throw new Error('the preview does not draw the chosen weight: ' + prev);

    await p.click('#nDraft');
    await p.waitForTimeout(400);
    let wrote = await p.evaluate(() => window.__patched.filter(
      x => x[0].indexOf('ikan_announcements') >= 0));
    if (!wrote.length) throw new Error('saving a draft wrote nothing');
    const draft = wrote[wrote.length - 1][1];
    if (draft.published_at !== null)
      throw new Error('"save as a draft" published it: ' + JSON.stringify(draft));
    if (draft.kind !== 'alert' || draft.pinned !== true)
      throw new Error('the weight or the pin was dropped: ' + JSON.stringify(draft));

    await p.fill('#nTitle', 'Parking');
    await p.fill('#nBody', 'Side gate.');
    await p.click('#nPub');
    await p.waitForTimeout(400);
    wrote = await p.evaluate(() => window.__patched.filter(
      x => x[0].indexOf('ikan_announcements') >= 0));
    const pub = wrote[wrote.length - 1][1];
    if (!pub.published_at)
      throw new Error('"write and publish" saved it as a draft: ' + JSON.stringify(pub));
    await p.close();
  });

  await step('and a published notice can be taken down again', async () => {
    const p = await openOffice({ session: true, admin: true });
    await p.click('#t-news');
    await p.waitForTimeout(300);
    await p.evaluate(() => { window.confirm = () => true; });
    // The live one offers "take it down"; the draft offers "publish".
    if (!(await p.locator('#nList button[data-unpub]').count()))
      throw new Error('a published notice cannot be taken down');
    if (!(await p.locator('#nList button[data-pub]').count()))
      throw new Error('a draft offers no way to publish it');
    await p.locator('#nList button[data-unpub]').first().click();
    await p.waitForTimeout(400);
    const wrote = await p.evaluate(() => window.__patched.filter(
      x => x[0].indexOf('ikan_announcements') >= 0 && x[0].indexOf('PATCH') >= 0));
    if (!wrote.length) throw new Error('taking it down wrote nothing');
    if (wrote[0][1].published_at !== null)
      throw new Error('taking it down sent ' + JSON.stringify(wrote[0][1]));
    if (/delete/i.test(wrote[0][0]))
      throw new Error('the notice was deleted rather than unpublished');
    await p.close();
  });

  await step('the office works on a phone, Confirm and all', async () => {
    // SIX COLUMNS DO NOT FIT 358px. The entries table wrapped every name
    // onto three lines and cut the email off mid-word; on the Money tab
    // Confirm and Reject were off to the right inside a box that scrolls
    // sideways, so a slip could not be confirmed from a phone at all --
    // which is the one thing the office does away from a desk.
    const p = await openOffice({ session: true, admin: true, phone: true });

    for (const [tab, what] of [['t-entries', 'Entries'], ['t-money', 'Money'],
                               ['t-news', 'Notices']]) {
      await p.click('#' + tab);
      await p.waitForTimeout(250);
      const m = await p.evaluate(() => {
        const vw = window.innerWidth, out = { over: [], btns: [], doc: 0 };
        out.doc = document.documentElement.scrollWidth;
        document.querySelectorAll('body *').forEach(el => {
          const r = el.getBoundingClientRect();
          if (!r.width && !r.height) return;
          // The header row is parked at -9999px ON PURPOSE: the cards
          // carry their own labels, but anything reading the page aloud
          // still wants the real <th>s. Off-screen by design is not the
          // same fault as off-screen by accident.
          if (el.closest('thead')) return;
          if (r.right > vw + 1 || r.left < -1)
            out.over.push(el.tagName.toLowerCase()
              + (el.id ? '#' + el.id : '') + ' [' + Math.round(r.left)
              + '→' + Math.round(r.right) + ']');
        });
        // Every control has to be reachable by a thumb, not just present
        // in the DOM. A button inside a sideways-scrolling box counts as
        // out of reach: nobody thinks to scroll a table.
        document.querySelectorAll('button').forEach(el => {
          const r = el.getBoundingClientRect();
          if (!r.width && !r.height) return;
          if (r.right > vw + 1 || r.left < -1)
            out.btns.push((el.textContent || '').trim() || el.id);
        });
        return out;
      });
      if (m.doc > 390)
        throw new Error(what + ' scrolls sideways on a phone: ' + m.doc + 'px wide');
      if (m.btns.length)
        throw new Error(what + ' has controls a thumb cannot reach: '
          + JSON.stringify([...new Set(m.btns)]));
      if (m.over.length)
        throw new Error(what + ' hangs off the screen: '
          + JSON.stringify([...new Set(m.over)].slice(0, 6)));
    }

    // AND THE CARDS HAVE TO BE READABLE. Without the header row a bare
    // "RM120.00" says nothing about which number it is, so every cell
    // carries its own heading -- except the one that holds buttons.
    await p.click('#t-entries');
    await p.waitForTimeout(200);
    const bare = await p.evaluate(() =>
      [...document.querySelectorAll('#tbl td')]
        // .acts holds buttons and .peek is the summary line, which says
        // what it is by saying the swimmer's name. Everything else must
        // carry its own heading: a bare "RM120.00" says nothing about
        // which number it is.
        .filter(td => !td.classList.contains('acts')
                   && !td.classList.contains('peek')
                   && !td.hasAttribute('data-l')
                   && (td.textContent || '').trim())
        .map(td => (td.textContent || '').trim().slice(0, 30)));
    if (bare.length)
      throw new Error('a cell has no heading on a phone, so its value stands alone '
        + 'with nothing saying what it is: ' + JSON.stringify(bare));
    await p.close();
  });

  await step('on a phone the entry list is one line a swimmer until tapped', async () => {
    // The full card is right on a desk and three screens of scrolling on
    // a phone. A list you cannot skim is a list nobody reads.
    const p = await openOffice({ session: true, admin: true, phone: true });
    const first = p.locator('#tbl tbody tr').first();
    const peek = first.locator('td.peek');
    if (!(await peek.isVisible()))
      throw new Error('there is no summary line on a phone');
    // The line carries the name and the money, which is what is being
    // looked for; everything else waits.
    const line = await peek.textContent() || '';
    if (!/Lim Yu Zhe/.test(line))
      throw new Error('the summary line does not name the swimmer: ' + line.trim());
    if (await first.locator('td[data-l="Entered by"]').isVisible())
      throw new Error('the row is already open, so nothing was saved by collapsing it');

    const shut = (await first.boundingBox()).height;
    await peek.click();
    await p.waitForTimeout(200);
    if (!(await first.locator('td[data-l="Entered by"]').isVisible()))
      throw new Error('tapping the summary line did not open the row');
    const open = (await first.boundingBox()).height;
    if (open <= shut)
      throw new Error('the row did not grow when opened: ' + shut + ' -> ' + open);

    // And the buttons come with it, not before.
    if (!(await first.locator('button[data-out]').isVisible()))
      throw new Error('Withdraw is not reachable once the row is open');
    await peek.click();
    await p.waitForTimeout(200);
    if (await first.locator('td[data-l="Entered by"]').isVisible())
      throw new Error('tapping again did not close the row');
    await p.close();
  });

  await step('the printed entry list says what it is and what it left out', async () => {
    // A list that silently ignored the filter somebody had just set is
    // one they would act on wrongly.
    const p = await openOffice({ session: true, admin: true });
    const printed = await p.evaluate(() => {
      let html = '';
      const real = window.open;
      window.open = () => ({ document: { write: (h) => { html = h; }, close() {} },
                             focus() {}, print() {} });
      document.getElementById('printBtn').click();
      window.open = real;
      return html;
    });
    if (!printed) throw new Error('nothing was sent to the print window');
    for (const want of ['Lim Yu Zhe', 'Wong Yee Chein', 'IK2701-0042-1', 'entry list'])
      if (!printed.includes(want))
        throw new Error('the printed sheet is missing ' + JSON.stringify(want));
    if (!/the whole list/.test(printed))
      throw new Error('the sheet does not say whether it is filtered');
    // The care line is the reason this gets printed at all.
    if (!/Asthma/.test(printed))
      throw new Error('the medical note is not on the sheet a marshal carries');
    if (!/ICE/.test(printed))
      throw new Error('the emergency contact is not on the sheet');
    // PLAIN TEXT, COLOUR ONLY WHERE IT MEANS SOMETHING. Two colours on
    // the whole sheet: unpaid, and withdrawn.
    const colours = [...new Set((printed.match(/#[0-9A-Fa-f]{3,6}/g) || []))]
      .filter(c => !/^#(fff|ffffff|000|000000)$/i.test(c));
    if (colours.length > 4)
      throw new Error('the sheet uses ' + colours.length + ' colours: '
        + JSON.stringify(colours) + ' — it is meant to be plain text with colour '
        + 'only where it carries meaning');
    await p.close();
  });

  await step('a migration not yet run does not take the whole desk down', async () => {
    // A MERGE PUBLISHES THIS PAGE; THE SQL BEHIND IT IS RUN BY HAND
    // AFTERWARDS, so there is always a window where a new table is not
    // there. On the first live load of the refunds work every panel went
    // dark behind "Nothing here is up to date" because one table 404'd
    // -- the entries, the money and the notices were all fine.
    const p = await openOffice({ session: true, admin: true, noRefundTable: true });
    if (!(await p.locator('#s-desk').isVisible()))
      throw new Error('the desk did not open at all');

    // Everything that does not depend on the missing table still draws.
    const vals = await p.locator('#tiles .tile .v').allTextContents();
    if (!vals.length || vals[0] !== '3')
      throw new Error('the entry tiles are empty: ' + JSON.stringify(vals));
    if (!/Lim Yu Zhe/.test(await p.locator('#tbl').textContent() || ''))
      throw new Error('the entry list is empty while only the refunds table is missing');

    // And the banner does not claim the whole desk is stale.
    const msg = await p.locator('#deskMsg').textContent() || '';
    if (/Nothing here is up to date/i.test(msg))
      throw new Error('one missing table reported the whole desk as stale: ' + msg.trim());

    // The two panels that DO depend on it say what to run.
    await p.click('#t-money');
    await p.waitForTimeout(200);
    const refTxt = await p.locator('#ref').textContent() || '';
    if (!/supabase_ikan_refunds\.sql/.test(refTxt))
      throw new Error('the Refunds panel does not name the file to run -> '
        + JSON.stringify(refTxt.trim().slice(0, 120)));
    await p.click('#t-list');
    await p.waitForTimeout(200);
    if (!/supabase_ikan_refunds\.sql/.test(await p.locator('#sumTiles').textContent() || ''))
      throw new Error('the Start list panel does not name the file to run');
    await p.close();
  });

  await step('a read that falls over does not read as "you are not an admin"', async () => {
    // These are two different failures and they must not share an answer.
    // Bouncing an admin for a dropped connection tells them they are not
    // an admin — a lie they would act on by going to find Anthony about
    // their account.
    const p = await openOffice({ session: true, admin: true, breakReads: true });
    if (/app\.html/.test(p.url()))
      throw new Error('a failed read threw the admin out as though they were not one');
    const t = await p.locator('#deskMsg').textContent();
    if (!/reload/i.test(t))
      throw new Error('it does not say the screen is stale and what to do: '
        + JSON.stringify(t));
    await p.close();
  });

  await step('no JS errors', async () => { if (errs.length) throw new Error(errs[0]); });

  console.log(fail ? fail + ' FAILED' : 'all green');
  await b.close();
  process.exit(fail ? 1 : 0);
})();
