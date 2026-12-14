// ─────────────────────────────────────────────────────────────────────────
// The onboarding kit: the QR, the landing page, and the two manuals.
//
//   node tests/guides.test.js        (browser + tests/guidesmock.js)
//
// Printed material fails differently from code. A QR that encodes the
// wrong string looks exactly like one that does not, and the failure is
// found by a parent at the counter whose phone went somewhere else. A
// manual that names a screen which has since been renamed is worse than
// no manual, because staff read it aloud to customers.
//
// So two kinds of assertion here. The ones that decode and measure —
// does the committed QR really resolve to a page that exists, does
// anything overflow a phone, does the print view keep the card. And the
// ones that tie prose back to the code it describes: the six tabs the
// manual names are read out of parent/index.html, and the sign-in URL is
// checked against _redirects. Those are the lines that rot in silence.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const fs   = require('fs');
const path = require('path');
const B    = require('./browser');

const ROOT = path.resolve(__dirname, '..');
const BASE = 'http://127.0.0.1:' + (process.env.PORT || 8908);
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const URL_GET = 'https://www.mystarswim.com/get';

let fail = 0;
const step = (n, f) => Promise.resolve().then(f)
  .then(() => console.log('PASS  ' + n))
  .catch(e => { console.log('FAIL  ' + n + ' -> ' + String(e.message).split('\n')[0]); fail++; });
const ok = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => { if (a !== b) throw new Error(m + ' — got ' + a + ', wanted ' + b); };

(async () => {

  // ── The QR, decoded ──────────────────────────────────────────────────
  await step('the committed QR decodes to the printed URL', () => {
    const jsQR = require('jsqr');
    const { PNG } = require('pngjs');
    const img = PNG.sync.read(fs.readFileSync(path.join(ROOT, 'qr-app.png')));
    const got = jsQR(new Uint8ClampedArray(img.data), img.width, img.height);
    ok(got, 'the committed qr-app.png does not decode at all');
    eq(got.data, URL_GET, 'the QR points somewhere else');
  });

  await step('that URL is the one the staff guide prints beside it', () => {
    const g = read('staff-guide.html');
    ok(g.includes('mystarswim.com/get'), 'the staff guide does not show the short URL');
    ok(g.includes('qr-app.png'), 'the staff guide does not show the QR');
  });

  await step('/get is actually served, and as a rewrite not a redirect', () => {
    const r = read('_redirects');
    const line = r.split('\n').filter(l => /^\/get\s/.test(l))[0];
    ok(line, 'nothing in _redirects answers /get');
    ok(/\/welcome\.html/.test(line), '/get does not reach welcome.html');
    ok(/\s200\b/.test(line), '/get is not a 200 rewrite — the printed address would change in the bar');
  });

  // ── A manual nobody can reach is not a manual ────────────────────────
  //
  // guide.html had no address of its own and nothing a parent ever saw
  // linked to it. It was reachable from the marketing site, the staff
  // guide and the admin app -- everyone except the person it was written
  // for. A parent setting up from the printed QR lands on welcome.html,
  // gets in, and never finds it.
  await step('/guide is served, and as a rewrite not a redirect', () => {
    const r = read('_redirects');
    const line = r.split('\n').filter(l => /^\/guide\s/.test(l))[0];
    ok(line, 'nothing in _redirects answers /guide');
    ok(/\/guide\.html/.test(line), '/guide does not reach guide.html');
    ok(/\s200\b/.test(line),
      '/guide is not a 200 rewrite -- the short address would vanish from the bar');
  });

  await step('the page a parent lands on points at the manual', () => {
    const w = read('welcome.html');
    ok(/mystarswim\.com\/guide/.test(w),
      'welcome.html never mentions the guide, so a parent who sets up from the '
      + 'printed QR has no way to find out what the app does');
    ok(/href="[^"]*\/guide"/.test(w),
      'the guide is named on welcome.html but not linked, so it has to be typed');
  });

  // ── The account number ───────────────────────────────────────────────
  //
  // It is what the office asks for on the phone and what the
  // registration form asks for when a second child is added. It is now
  // the first card on the parent app's Home screen -- and for a while it
  // was taught nowhere at all, while the office's own screen showed a
  // different code that looked like one and could not be used as one.
  await step('the guides teach the account number, and its real shape', () => {
    for (const f of ['welcome.html', 'guide.html', 'staff-guide.html']) {
      const g = read(f);
      ok(/account number/i.test(g), f + ' never mentions the account number');
      ok(/TAN-7391/.test(g),
        f + ' does not show what one looks like, which is the whole of what '
        + 'makes it recognisable on a receipt');
    }
  });

  // THE SHAPE IT PROMISES IS THE SHAPE THE DATABASE ENFORCES. The column
  // is checked against ^[A-Z]{2,4}-[0-9]{4}$, so an example with the
  // wrong number of letters or digits teaches a parent to look for
  // something they will never see.
  await step('the example account number is one the database would accept', () => {
    const migration = read('supabase_account_numbers.sql');
    const m = migration.match(/\^\[A-Z\]\{(\d),(\d)\}-\[0-9\]\{(\d)\}\$/);
    ok(m, 'the account_no constraint is no longer where this test can read it');
    const re = new RegExp('^[A-Z]{' + m[1] + ',' + m[2] + '}-[0-9]{' + m[3] + '}$');
    ok(re.test('TAN-7391'),
      'every guide prints TAN-7391 as the example, and the database would now '
      + 'refuse it: the constraint is ' + m[0]);
  });

  // The office was reading out the wrong thing for a while, so the staff
  // guide has to say which is which.
  await step('the staff guide warns off the code that was not one', () => {
    const g = read('staff-guide.html');
    ok(/AC-something|AC·|AC-/.test(g),
      'the staff guide does not mention the AC code at all, so somebody who '
      + 'learnt it will go on reading it out');
    ok(/country code|\+/.test(g),
      'the staff guide does not tell staff what to do with a number from abroad');
  });

  // ── The manual against the app it describes ──────────────────────────
  await step('the six tabs the manual names are the six the app has', () => {
    const shell = read('parent/index.html');
    const tabs = [...shell.matchAll(/<button data-v="[a-z]+"[^>]*><b>([^<]+)<\/b>([A-Za-z]+)/g)]
      .map(m => ({ icon: m[1], name: m[2] }));
    eq(tabs.length, 6, 'the parent app no longer has six tabs');

    const guide = read('guide.html');
    for (const t of tabs) {
      ok(guide.includes(t.name), 'the manual never mentions the "' + t.name + '" tab');
      ok(guide.includes(t.icon), 'the manual does not show the ' + t.name + ' icon (' + t.icon + ')');
    }
  });

  await step('the staff guide names a dispute screen that exists', () => {
    // It tells staff to look under Parents → Sent → Disputed. If that tab
    // is renamed, the guide sends them somewhere that is not there.
    const app = read('app.js');
    ok(/\['sent','📨 Sent'\]/.test(app), 'the Parents module no longer has a Sent tab');
    ok(/Disputed \(/.test(app), 'the Sent tab no longer has a Disputed segment');
    ok(read('staff-guide.html').includes('Sent'), 'the staff guide no longer points at it');
  });

  await step('the manual promises the button the parent app actually has', () => {
    ok(read('parent/app.js').includes('data-flag'),
       'the parent app has no dispute button');
    ok(read('guide.html').includes('This isn’t right'),
       'the manual does not mention it');
  });

  // ── The guides describe the sign-in that exists ──────────────────────
  // The parent app grew a password, a screen of its own for asking for a
  // code, and a way to sign out. Prose describing a behaviour drifts from
  // the behaviour unless something checks it: seventeen mentions of
  // WhatsApp survived in these files for weeks after the system stopped
  // sending on it.
  await step('no guide still says there is no password', () => {
    for (const f of ['welcome.html', 'guide.html', 'staff-guide.html']) {
      const t = read(f);
      if (/no password (to remember|needed)/i.test(t))
        throw new Error(f + ' still tells parents there is no password');
    }
  });

  await step('the guides name the button the app actually has', () => {
    // The sign-in screen's code button, by its exact label.
    const app = read('parent/index.html');
    const m = app.match(/id="toCode"[^>]*>([^<]+)</);
    if (!m) throw new Error('the app has no code button to describe');
    const label = m[1].trim();
    for (const f of ['welcome.html', 'staff-guide.html']) {
      if (!read(f).includes(label))
        throw new Error(f + ' does not name the button parents must tap: ' + JSON.stringify(label));
    }
  });

  await step('they tell parents the length the app enforces', () => {
    const js = read('parent/app.js');
    const m = js.match(/pw\.length\s*<\s*(\d+)/);
    if (!m) throw new Error('the app enforces no minimum length');
    const n = m[1];
    // "characters" is required, not just the digit: a bare \b8\b matched
    // the 12 inside the example number "+60 12-345 6789", so the check
    // passed with the app set to 12 and the page still saying 8.
    if (!new RegExp('\\b' + n + '\\s*characters').test(read('welcome.html')))
      throw new Error('the setup page does not say ' + n + ' characters, which the app requires');
  });

  await step('the staff guide does not promise a reset nobody can do', () => {
    const t = read('staff-guide.html');
    if (!/cannot reset a password|nobody can see or set/i.test(t))
      throw new Error('it never tells staff they cannot reset a password');
    if (/we can reset|office can reset|ask the office to reset/i.test(t))
      throw new Error('it promises a reset that does not exist');
  });

  await step('no guide promises a channel the system does not send on', () => {
    // The guides said the code arrives on WhatsApp. It does not: WhatsApp
    // needs an approved Meta business sender, which takes weeks, so
    // parent-signin falls back to SMS and SMS is what every parent will
    // actually receive. Prose that describes a different system from the
    // one running is worse than no prose — staff read it to customers.
    //
    // If WhatsApp is ever approved, this assertion is what reminds whoever
    // flips the channel that three pages describe the old one.
    for (const f of ['welcome.html', 'guide.html']) {
      const text = read(f);
      ok(!/arrives? (on|by) <b>WhatsApp/i.test(text),
         f + ' still says the code arrives on WhatsApp');
      ok(!/code on WhatsApp/i.test(text),
         f + ' still promises a WhatsApp code');
    }
    const staff = read('staff-guide.html');
    ok(!/code on WhatsApp/i.test(staff),
       'staff-guide.html still promises a WhatsApp code');
    ok(!/arrives on WhatsApp/i.test(staff),
       'staff-guide.html still says the code arrives on WhatsApp');
    // The one legitimate mention: staff send the invite over WhatsApp.
    ok(/For WhatsApp, or anywhere else/.test(staff),
       'the staff guide lost the note about sending the invite by WhatsApp');
  });

  await step('the coach guide names the buttons the coach app has', () => {
    const app = read('attendance/app.js');
    // The register's two buttons, read out of the app rather than
    // remembered. A coach reading "tap Present" for a button that says
    // "Here" is a coach who thinks the app is broken.
    const marks = [...app.matchAll(/data-mk="(\w+)"[\s\S]{0,160}?>([A-Za-z]+)<\/button>/g)]
      .map(m => m[2]);
    eq(marks.length, 2, 'the register no longer has exactly two mark buttons');
    const coach = read('coach-guide.html');
    for (const label of marks) {
      ok(new RegExp('>' + label + '<').test(coach),
         'the coach guide never shows the "' + label + '" button');
    }
  });

  await step('the coach guide is right that parents see notes at once', () => {
    // The guide tells coaches, in a red box, that a note reaches the
    // parent immediately. That claim has to keep matching the app's own
    // wording, or we are telling staff something about the system that
    // stopped being true.
    ok(/They see it straight away/.test(read('attendance/app.js')),
       'the note pad no longer promises parents see notes straight away');
    ok(/reads it\. Straight away\.|straight away/i.test(read('coach-guide.html')),
       'the coach guide no longer warns that parents read notes immediately');
  });

  // ── The syllabus, which both manuals were silent about ────────────────
  // It was built, shipped, and named nowhere a coach or a parent reads.
  // A coach reading the manual would have learnt that checking in,
  // the register and progress notes were "the whole app".
  await step('the coach manual tells coaches the syllabus is theirs to mark', () => {
    const g = read('coach-guide.html');
    ok(/syllabus/i.test(g), 'the coach manual never mentions the syllabus');
    ok(/\bstage\b/i.test(g), 'it never uses the word the passport and the app use');
    // Both ways in, because the app offers both and the chip alone is a
    // small target on a wet phone.
    ok(/tap the chip/i.test(g) && /name/i.test(g),
       'it does not say how to open it');
    ok(/saves immediately|save button/i.test(g),
       'it does not say a tick needs no Save, which is what makes somebody '
       + 'tick four things and then go looking for a button');
  });

  // The manual says both; the app has to offer both.
  await step('both ways of opening it are really in the coach app', () => {
    const app = read('attendance/app.js');
    ok(/data-grade=/.test(app), 'the badge no longer carries the handle the manual promises');
    ok(/\.stu\[data-grow\]/.test(app),
       'the row is no longer clickable, and the manual tells coaches to tap the name');
    ok(!/id="gradeSave"|gradeSave/.test(app),
       'the pad has grown a Save button and the manual says there is none');
  });

  await step('the parent manual explains the syllabus, and where to find it', () => {
    const g = read('guide.html');
    ok(/<h2>The syllabus<\/h2>/.test(g), 'the parent manual has no syllabus section');
    // It is the one part of the app that is not a bottom tab, which is
    // exactly why a manual has to say so.
    ok(/tap (a|your) swimmer\u2019s name/i.test(g),
       'it does not tell a parent how to reach it \u2014 it is not a bottom tab, '
       + 'so nobody finds it by looking');
    ok(/Starting out/.test(g),
       'it does not explain the words the app actually prints for a swimmer '
       + 'with no stage yet');
  });

  // A swimmer who changes syllabus keeps everything. The manual promises
  // it in as many words, so the app has to still do it.
  await step('the promise that nothing is lost on a change of syllabus holds', () => {
    const g = read('guide.html');
    ok(/Nothing is ever lost|Nothing is deleted/i.test(g),
       'the parent manual no longer makes the promise');
    const app = read('parent/app.js');
    ok(/previousHtml|prevsyl/.test(app),
       'the parent app no longer draws the previous syllabus, and the manual '
       + 'tells families it is kept');
    ok(/\bprevious\b/.test(app),
       'nothing in the parent app reads the previous-syllabus answer');
  });

  // It is called Syllabus to everyone outside this repository. The word
  // "grading" may appear only in quotation marks, explaining what a
  // parent means when they say it.
  await step('no manual uses \u201cgrading\u201d as a label', () => {
    for (const f of ['guide.html', 'coach-guide.html', 'staff-guide.html']) {
      const t = read(f);
      let m, re = /grading/gi;
      while ((m = re.exec(t))) {
        const before = t.slice(Math.max(0, m.index - 8), m.index);
        const after = t.slice(m.index + m[0].length, m.index + m[0].length + 8);
        const quoted = /(&ldquo;|\u201c|")\s*$/.test(before)
                    && /^\s*(&rdquo;|\u201d|")/.test(after);
        ok(quoted, f + ' uses the word "grading" unquoted at character ' + m.index
          + '. Parents, coaches and the office see Syllabus; the word was ours. '
          + 'It may appear only in quotation marks, saying what somebody else means by it.');
      }
    }
  });

  // welcome.html joined this list the day it was found printing the name
  // without them, on a page that also carries the registration number --
  // which is the exact pairing an exact-match lookup is run against.
  await step('every manual prints the legal name with its full stops', () => {
    for (const f of ['guide.html', 'coach-guide.html', 'staff-guide.html', 'welcome.html']) {
      const t = read(f);
      ok(/STAR SWIM SDN\. BHD\./.test(t),
         f + ' does not print the legal name as the certificate prints it');
      ok(!/Sdn Bhd\b/.test(t),
         f + ' still prints it without the full stops, which is the form an '
         + 'exact-match registry lookup fails on');
      ok(/202501001260/.test(t), f + ' does not carry the 12-digit SSM number');
    }
  });

  // supabase_parent_archived_message.sql changed what an archived family
  // reads, and the staff guide taught the opposite in two places: that
  // archived and unknown "are answered in the same words", and that the
  // password refusal covers all three cases on purpose. A guide that
  // argues against what the database does is worse than no guide, because
  // the office reads it out over the phone.
  await step('the guides teach the archived message, not the rule it replaced', () => {
    const staff = read('staff-guide.html');
    ok(/That account is closed at the moment/.test(staff),
       'the staff guide does not name the message an archived family now reads');
    ok(/012 253 9655/.test(staff),
       'the staff guide does not carry the number that message sends them to');
    ok(!/answered in the same words/.test(staff),
       'the staff guide still says an archived family reads as an unknown number');
    ok(!/the same for all three/.test(staff),
       'the staff guide still teaches that the password refusal hides an '
       + 'archived family, which it no longer does');
    // The office has to know where to go, or being told is worse than not:
    // a family rings, and nobody knows it is two clicks in Accounts.
    ok(/Restore/.test(staff), 'the staff guide does not say how to un-archive');

    // And the parents' own page, which is where most of them will meet it.
    const welcome = read('welcome.html');
    ok(/That account is closed at the moment/.test(welcome),
       'the get-the-app page does not mention the message 69 families will see');
    ok(/012 253 9655/.test(welcome),
       'it does not give them the number to ring');
  });

  await step('the staff guide points at both manuals', () => {
    const staff = read('staff-guide.html');
    ok(staff.includes('/guide.html'), 'no link to the parent manual');
    ok(staff.includes('/coach-guide.html'), 'no link to the coach guide');
  });

  await step('every way in actually leads somewhere', () => {
    // Three doors, and until now the site had none of them. A parent
    // looking for a login was landing on the staff scheduler.
    const home = read('index.html');
    ok(/href="\.\/get"/.test(home), 'the homepage does not link the parent app');

    // Eight flat links became five top-level items. The regrouping is only
    // worth having if nothing fell out of it, so every destination the nav
    // used to offer must still be reachable from inside it.
    const nav = home.slice(home.indexOf('<nav class="hd-nav"'),
                           home.indexOf('</nav>', home.indexOf('<nav class="hd-nav"')));
    for (const href of ['#programmes', './schedule.html', '#pricing', '#pathways',
                        '#why', '#how', '#faq', '#contact', './get']) {
      ok(nav.includes('href="' + href + '"'),
         'the nav lost ' + href + ' in the regrouping');
    }
    const topLevel = (nav.match(/class="hd-link"/g) || []).length
                   + (nav.match(/class="hd-link hd-top"/g) || []).length * 0;
    ok(topLevel <= 5, 'the nav is back up to ' + topLevel + ' top-level items');
    // The staff door belongs in the footer, not the header: on a page where
    // almost every visitor is a parent, a second sign-in up top competes
    // with the one they came for.
    ok(!/<nav class="hd-nav"[\s\S]*?app\.html[\s\S]*?<\/nav>/.test(home),
       'a staff link is back in the header nav');
    ok(/id="loginLinkFt"[^>]*href="\.\/app\.html"/.test(home),
       'the footer no longer carries the staff sign-in');

    // The intake form creates the account, so the family can sign in the
    // moment they finish. The screen has to say so or the moment is lost.
    ok(/mystarswim\.com\/get/.test(read('intake.js')),
       'the registration success screen does not point at the app');
    ok(/mystarswim\.com\/get/.test(read('intake.compiled.js')),
       'intake.compiled.js was not rebuilt after that change');
  });

  await step('the manual and the setup page do not repeat each other', () => {
    const guide = read('guide.html');
    ok(!/<h2>Getting in<\/h2>/.test(guide),
       'guide.html still carries its own sign-in walkthrough');
    ok(!/Putting it on your home screen/.test(guide),
       'guide.html still carries its own install instructions');
    ok(/mystarswim\.com\/get/.test(guide),
       'guide.html does not send an unregistered reader to the setup page');
    // The illustration moved rather than being deleted.
    ok(/class="trio"/.test(read('welcome.html')),
       'the sign-in illustration did not land on the setup page');
  });

  // ── A forgotten password stopped being an errand ──────────────────────
  // It used to be: ring the office, somebody with the Centre Owner seat
  // opens Users & Logins, types a new password and READS IT DOWN THE
  // PHONE. Office hours only, and the coach who is locked out is at the
  // poolside at 7am with a class in the water. Both manuals have to
  // carry the new answer, or the old one keeps being given.
  await step('the coach manual says how to get back in without the office', () => {
    const g = read('coach-guide.html');
    // The LABEL ON THE LINK, read out of the app rather than remembered.
    // A manual that says "tap Reset password" for a link that says
    // "Forgotten your password?" is a manual that sends somebody hunting.
    const label = (read('attendance/index.html')
      .match(/id="forgotLink"[^>]*>([^<]+)</) || [])[1];
    ok(label, 'the sign-in screen has no forgotten-password link at all');
    ok(g.includes(label),
       'the coach manual never shows the "' + label + '" link the app has');
    ok(/staff ID/i.test(g), 'it does not say what to type');
    ok(/code/i.test(g) && /text/i.test(g),
       'it does not say a code arrives by text');
    // THE CODE IS NOT A WAY IN. If the manual leaves that out, a coach
    // reasonably concludes their phone is a key to the register, which
    // is exactly what it is not.
    ok(/not a way in|only gets you as far as/i.test(g),
       'the manual does not say the code only gets you as far as choosing a '
       + 'password, so it reads as a second way to sign in');
    // And what to do when nothing arrives, which is the state somebody
    // is actually in when they go looking for this page.
    ok(/no mobile|no number/i.test(g),
       'it never says that a missing mobile number is why no code came');
    ok(/012 253 9655/.test(g), 'it does not give the office number as the way out');
  });

  await step('the staff guide gives the office the answer to give', () => {
    const g = read('staff-guide.html');
    ok(/Forgotten your password\?/.test(g),
       'the staff guide does not name the link to point a coach at');
    ok(/no mobile number/i.test(g) && /Crew/.test(g),
       'it does not say where to add the missing number that caused the call');
  });

  // ── Rendered ─────────────────────────────────────────────────────────
  const browser = await B.launch({ args: ['--headless', '--no-sandbox'] });

  for (const [page, width] of [['welcome', 390], ['guide', 390], ['staff-guide', 390],
                               ['coach-guide', 390]]) {
    await step('nothing on ' + page + ' overflows a phone', async () => {
      const p = await browser.newPage();
      const errs = [];
      p.on('pageerror', e => errs.push(e.message));
      await p.setViewportSize({ width, height: 844 });
      await p.goto(BASE + '/' + page + '.html', { waitUntil: 'networkidle' });
      const over = await p.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await p.close();
      ok(!errs.length, 'script error: ' + errs[0]);
      ok(over <= 0, 'it scrolls sideways by ' + over + 'px');
    });
  }

  // ── THE FLYER IS ONE PAGE OF A4, OR IT IS NOT A FLYER ─────────────────
  // Two things made it silently spill onto a second sheet while it was
  // being written, and neither is visible on screen:
  //
  //   A responsive breakpoint that was not scoped to `screen`. A4 at
  //   96dpi is 703px wide, under the 820px phone breakpoint, so every
  //   grid stacked during print and the flyer became two pages of one
  //   column.
  //
  //   min-height:273mm, which gives the sheet its shape on screen and
  //   then adds a floor to content that already fills the page.
  //
  // The failure is a second sheet that is nearly empty, found by whoever
  // is standing at the printer with a ream of paper.
  await step('the parent flyer prints on exactly one A4 page', async () => {
    const p = await browser.newPage();
    await p.goto(BASE + '/parent-flyer.html', { waitUntil: 'networkidle' });
    const pdf = await p.pdf({ format: 'A4', printBackground: true });
    await p.close();
    // Counting /Type /Page without matching /Type /Pages, which is the
    // one page-tree node and would always add one.
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s])/g) || []).length;
    eq(pages, 1, 'the flyer prints on ' + pages + ' A4 pages');
  });

  // ── FULL BLEED IS A PROMISE ABOUT WHERE THE WORDS ARE ────────────────
  // The hero runs off the top and both sides on purpose, so there is no
  // white border. That only works because colour is the only thing out
  // there: an office laser cannot print the outer 4-5mm of a sheet and
  // silently clips it, and a commercial printer trims to the line.
  //
  // So the rule is: background may touch the edge, A WORD MAY NOT. The
  // moment somebody moves the footer or the brand row outward, the flyer
  // starts coming out of the office machine with a line missing — and
  // nothing on screen shows it, because on screen there is no trim.
  await step('no text on the flyer sits in the bleed', async () => {
    const p = await browser.newPage();
    await p.setViewportSize({ width: 794, height: 1400 });
    await p.goto(BASE + '/parent-flyer.html', { waitUntil: 'networkidle' });
    await p.emulateMedia({ media: 'print' });
    await p.waitForTimeout(300);
    const r = await p.evaluate(() => {
      const mm = x => x / 96 * 25.4;
      const sh = document.querySelector('.sheet').getBoundingClientRect();
      let worst = { d: 999, what: '(nothing measured)' }, seen = 0;
      // EVERY TEXT NODE, measured with a Range.
      //
      // This walked leaf ELEMENTS first and had a hole big enough to
      // drive the footer through: the company block is a <b> and three
      // bare text nodes, so the <b> was measured and the three lines
      // under it -- the address and the phone number, the lowest text on
      // the sheet -- were not, because their parent has a child element
      // and was skipped. Pushing the foot into the bleed did not fail
      // this. A Range has no such blind spot: it measures the text.
      const w = document.createTreeWalker(document.querySelector('.sheet'),
                                          NodeFilter.SHOW_TEXT);
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        if (!(t.nodeValue || '').trim()) continue;
        const rg = document.createRange();
        rg.selectNodeContents(t);
        const b = rg.getBoundingClientRect();
        if (!b.width || !b.height) continue;
        seen++;
        const d = mm(Math.min(b.left - sh.left, sh.right - b.right,
                              b.top - sh.top, sh.bottom - b.bottom));
        if (d < worst.d) worst = { d: +d.toFixed(1), what: t.nodeValue.trim().slice(0, 44) };
      }
      return { worst, seen, height: +mm(sh.height).toFixed(1) };
    });
    await p.close();
    // A pass means nothing if the walk found nothing.
    // The flyer holds 29 runs of text. A floor of 20 says the walk
    // found the page rather than an empty selector, without pinning the
    // number so that adding a line breaks the test.
    ok(r.seen >= 20, 'only ' + r.seen + ' pieces of text were measured, so this is '
       + 'not looking at the flyer and a pass here means nothing');
    // 10mm, not 14: the design uses 14 and this is the line past which
    // an office laser would actually start eating words.
    ok(r.worst.d >= 10,
       'text sits ' + r.worst.d + 'mm from the trim edge, inside the bleed, so a '
       + 'printer that cannot reach the edge will clip it: "' + r.worst.what + '"');
    // And it still has to fit, with room for another machine's fonts to
    // measure a millimetre wider.
    ok(r.height <= 293,
       'the sheet is ' + r.height + 'mm tall against A4\'s 297mm — too close to '
       + 'the edge to survive different font metrics without spilling');
  });

  await step('and it carries the QR, the address and the company name', async () => {
    const f = read('parent-flyer.html');
    // FULL BLEED IS DECLARED, not implied. Put a page margin back and
    // the hero stops reaching the paper edge — which is the whole look,
    // and is invisible to a test that measures text against the sheet
    // rather than against the paper.
    ok(/@page\s*\{[^}]*margin\s*:\s*0\b/.test(f),
       'the print rules no longer set @page margin:0, so the flyer prints '
       + 'inside a white border instead of bleeding off the edge');
    ok(f.includes('qr-app.png'),
       'the flyer has no QR, so a parent has to type the address from a poster');
    ok(f.includes('mystarswim.com/get'),
       'the printed address is missing, so the QR is the only way in');
    // The LEGAL name, with the full stops, because this is a customer
    // document. And the OPERATING address, not the registered one: a
    // parent reading this is being told where to come and swim.
    ok(f.includes('STAR SWIM SDN. BHD.'),
       'the flyer does not carry the legal name with its full stops');
    ok(f.includes('Jalan Sultan Abdul Jalil'),
       'the flyer gives the registered address or none at all; a customer '
       + 'document takes the operating address, which is where they come to swim');
    ok(!/Intan Business Centre/i.test(f),
       'the flyer prints the REGISTERED address. That one is for registries, '
       + 'LHDN and banks — nobody swims there.');
    // join-character.png has Nike swooshes on the shoes, plainly visible
    // at print size. Fine on a screen nobody studies; not fine on a
    // commercial printed flyer. See BRAND.md.
    ok(!f.includes('join-character.png'),
       'the flyer uses join-character.png, which has a third-party logo on '
       + 'the shoes and must not go to a printer');
  });

  await step('/get reaches the landing page, not a 404', async () => {
    const p = await browser.newPage();
    const res = await p.goto(BASE + '/get', { waitUntil: 'networkidle' });
    const h1 = await p.locator('h1').first().innerText();
    await p.close();
    eq(res.status(), 200, '/get did not resolve');
    ok(/phone/i.test(h1), '/get landed somewhere unexpected: "' + h1 + '"');
  });

  await step('the landing page offers both iPhone and Android, whichever it guessed', async () => {
    const p = await browser.newPage();
    await p.goto(BASE + '/welcome.html', { waitUntil: 'networkidle' });
    const before = await p.evaluate(() => ({
      ios: !document.getElementById('ios').hidden,
      and: !document.getElementById('and').hidden
    }));
    ok(before.ios !== before.and, 'both platforms are showing at once, or neither is');
    await p.click('#bIos');
    const afterIos = await p.evaluate(() => !document.getElementById('ios').hidden);
    await p.click('#bAnd');
    const afterAnd = await p.evaluate(() => !document.getElementById('and').hidden);
    await p.close();
    ok(afterIos, 'tapping iPhone does not show the iPhone steps');
    ok(afterAnd, 'tapping Android does not show the Android steps');
  });

  await step('Copy puts the message on the clipboard, not its own label', async () => {
    const p = await browser.newPage();
    await p.goto(BASE + '/staff-guide.html', { waitUntil: 'networkidle' });
    const txt = await p.evaluate(() => {
      const box = document.getElementById('msg1');
      return Array.prototype.filter.call(box.childNodes, n => n.nodeType === 3)
        .map(n => n.nodeValue).join('').trim();
    });
    await p.close();
    ok(!/(^|\s)Copy(\s|$)/.test(txt), 'the word "Copy" is in the copied message');
    ok(txt.startsWith('Hi {name}'), 'the message does not start where it should: ' + txt.slice(0,30));
    ok(txt.includes(URL_GET), 'the copied message does not contain the sign-up link');
  });

  await step('printing keeps the card and opens every answer', async () => {
    const p = await browser.newPage();
    await p.goto(BASE + '/staff-guide.html', { waitUntil: 'networkidle' });
    await p.emulateMedia({ media: 'print' });
    const out = await p.evaluate(() => ({
      card: getComputedStyle(document.querySelector('.qrcard')).display !== 'none',
      copy: getComputedStyle(document.querySelector('.copy')).display,
      // Collapsed <details> would otherwise print as six headings and no
      // answers — the half a person at the counter actually needs.
      answers: Array.from(document.querySelectorAll('.qa .body'))
        .every(e => getComputedStyle(e).display !== 'none')
    }));
    await p.close();
    ok(out.card, 'the QR card is hidden when printing');
    eq(out.copy, 'none', 'the Copy button prints');
    ok(out.answers, 'collapsed answers do not print');
  });

  await browser.close();
  console.log(fail ? fail + ' failed' : 'all green');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
