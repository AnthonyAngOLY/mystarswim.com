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
    for (const typed of ['60125243477=123456', 'call me', '']) {
      await p.fill('#phone', typed);
      await p.click('#sendBtn');
      await p.waitForTimeout(250);
      said.push((await p.locator('#phoneMsg').textContent()).trim());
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

    await p.route('**/supabase.co/**', r => json(r, {}));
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
    await p.route('**/rpc/ikan_my_status', r => json(r, {
      account_no: 1, reference: 'IK2701-0001',
      due_cents: 12000, paid_cents: 0, locked: false,
      submitted_at: '2026-12-26T02:00:00Z',
      payments: [], unread: 0, pay_to: payTo,
      entries_close: '2027-01-23', entry_fee_cents: 12000
    }));

    await p.goto('file://' + path.resolve(__dirname, '..', 'ikan', 'app.html'),
                 { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(400);
    await p.fill('#phone', '0125243477');
    await p.click('#sendBtn');
    await p.waitForTimeout(300);
    await p.fill('#code', '123456');
    await p.click('#verifyBtn');
    await p.waitForTimeout(700);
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

  await step('no JS errors', async () => { if (errs.length) throw new Error(errs[0]); });

  console.log(fail ? fail + ' FAILED' : 'all green');
  await b.close();
  process.exit(fail ? 1 : 0);
})();
