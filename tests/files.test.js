// ─────────────────────────────────────────────────────────────────────────
// What has to be on disk for the deploy to be the deploy.
//
//   node tests/files.test.js        (no browser, no mock, no server)
//
// These are facts about the repository, not about any code path, and each
// one is here because getting it wrong fails somewhere far from the edit.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

let fail = 0;
const step = (n, f) => {
  try { f(); console.log('PASS  ' + n); }
  catch (e) { console.log('FAIL  ' + n + ' -> ' + String(e.message).split('\n')[0]); fail++; }
};

// ── The attendance PWA ──────────────────────────────────────────────────
// Its service worker pre-caches a fixed list with caches.addAll, and
// addAll rejects as a whole if any single entry 404s. One missing file
// there does not degrade the app, it stops the worker installing, and the
// app stops being installable with no error anybody sees.
step('every file the attendance shell pre-caches exists', () => {
  const sw = read('attendance/sw.js');
  const block = sw.match(/var SHELL = \[([\s\S]*?)\];/);
  if (!block) throw new Error('could not find SHELL in attendance/sw.js');
  const items = block[1].match(/'([^']+)'/g).map(s => s.slice(1, -1));
  if (items.length < 5) throw new Error('only found ' + items.length + ' shell entries');
  const missing = items
    .filter(x => x !== './')                 // the directory itself
    .map(x => 'attendance/' + x.replace(/^\.\//, ''))
    .filter(p => !exists(p));
  if (missing.length) throw new Error('missing: ' + missing.join(', '));
});

// attendance/config.js is a byte-for-byte copy of the root one. It has to
// be: the directory is served both as its own origin and as a path, and
// './config.js' has to resolve either way. A copy that is allowed to
// drift is how the admin app and the intake form ended up showing two
// different sets of terms, so this asserts they are the same file rather
// than hoping.
step('the attendance config is the same config as the root', () => {
  const a = read('config.js').trim();
  const b = read('attendance/config.js').trim();
  if (a !== b) throw new Error('attendance/config.js has drifted from config.js');
});

// BUILD names the cache and is checked by the database through
// require_client_build. If the two disagree, a phone can be running one
// build while caching under another's name.
step('BUILD matches between the attendance app and its worker', () => {
  const app = read('attendance/app.js').match(/BUILD\s*=\s*(\d+)/);
  const sw = read('attendance/sw.js').match(/BUILD\s*=\s*(\d+)/);
  if (!app || !sw) throw new Error('could not read BUILD from both files');
  if (app[1] !== sw[1]) throw new Error('app.js says ' + app[1] + ', sw.js says ' + sw[1]);
});

// ── The parent app ──────────────────────────────────────────────────────
// Added the day it became installable. Everything here is the same trap
// the attendance app walked into: a shell that pre-caches a file it does
// not have, and a manifest whose paths are right from one URL and wrong
// from the other.
step('every file the parent shell pre-caches exists', () => {
  const sw = read('parent/sw.js');
  const block = sw.match(/var SHELL = \[([\s\S]*?)\];/);
  if (!block) throw new Error('could not find SHELL in parent/sw.js');
  const items = block[1].match(/'([^']+)'/g).map(s => s.slice(1, -1));
  const missing = items
    .filter(x => x !== './')
    .map(x => 'parent/' + x.replace(/^\.\//, ''))
    .filter(p => !exists(p));
  if (missing.length) throw new Error('missing: ' + missing.join(', '));
});

// The attendance manifest declares start_url, scope and icons as "/",
// which is right while it owns a hostname and wrong from the path form:
// installing from mystarswim.com/attendance would install the public
// WEBSITE under the Attendance name. The parent app is served from two
// places from day one, so its paths are relative and must stay that way.
step('the parent manifest works from both the hostname and the path', () => {
  const m = JSON.parse(read('parent/manifest.json'));
  for (const k of ['start_url', 'scope']) {
    if (!String(m[k] || '').startsWith('.'))
      throw new Error(k + ' is "' + m[k] + '" — absolute, so it means the site root '
        + 'when installed from mystarswim.com/parent');
  }
  for (const ic of m.icons || []) {
    if (!String(ic.src).startsWith('.'))
      throw new Error('icon ' + ic.src + ' is absolute');
    if (!exists('parent/' + ic.src.replace(/^\.\//, '')))
      throw new Error('icon ' + ic.src + ' does not exist');
  }
});

step('BUILD matches between the parent app and its worker', () => {
  const app = read('parent/app.js').match(/BUILD\s*=\s*(\d+)/);
  const sw = read('parent/sw.js').match(/BUILD\s*=\s*(\d+)/);
  if (!app || !sw) throw new Error('could not read BUILD from both files');
  if (app[1] !== sw[1]) throw new Error('app.js says ' + app[1] + ', sw.js says ' + sw[1]);
});

// ── The deploy ──────────────────────────────────────────────────────────
// attendance.mystarswim.com is served by this site's /attendance folder,
// through a rewrite. Netlify prefers a matching static file over a
// redirect rule unless the rule is forced, and "/" matches the public
// website's index.html — so without the !, a coach opening the attendance
// hostname is shown the home page instead.
// Both app hostnames, held to the same two rules: a rewrite and not a
// redirect, because a 301 sends an installed PWA outside its own scope;
// and forced, because /index.html exists at the publish root and an
// unforced rule loses to it, serving the public website instead.
for (const [host, path] of [['attendance', 'attendance'], ['app', 'parent']]) {
  step(`${host}.mystarswim.com is rewritten, forced, and not redirected`, () => {
    if (!exists('_redirects')) throw new Error('no _redirects at the publish root');
    const lines = read('_redirects').split('\n')
      .map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    const rule = lines.find(l => l.startsWith('https://' + host + '.mystarswim.com'));
    if (!rule) throw new Error('nothing routes ' + host + '.mystarswim.com');
    if (!new RegExp('/' + path + '/:splat').test(rule))
      throw new Error('does not carry the path: ' + rule);
    if (/\b30[12]\b/.test(rule))
      throw new Error('a redirect, not a rewrite — this breaks installed PWAs: ' + rule);
    if (!/\b200!/.test(rule))
      throw new Error('not forced, so index.html wins and the website is served: ' + rule);
  });
}

// ── No second copies ────────────────────────────────────────────────────
// Netlify deploys every file in the functions directory as its own
// endpoint. A duplicate is a second live endpoint nothing calls, which
// will be found later and believed.
step('there is one scan function, not two', () => {
  const dir = path.join(ROOT, 'netlify', 'functions');
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
  const seen = new Map();
  for (const f of files) {
    const body = fs.readFileSync(path.join(dir, f), 'utf8');
    if (seen.has(body)) throw new Error(f + ' is byte-identical to ' + seen.get(body));
    seen.set(body, f);
  }
});

// ── The ledger ──────────────────────────────────────────────────────────
// A source-level check, which is crude, and here because the thing it
// guards is not reachable from the UI any more — the Void button refuses
// a paid invoice, and that refusal is covered in the admin suite. This
// covers the floor beneath it: if somebody removes the guard later, the
// function behind it must still not erase receipts.
step('voiding an invoice does not delete its payments', () => {
  const src = read('app.js');
  const i = src.indexOf('async function voidInvoice(');
  if (i < 0) throw new Error('voidInvoice is gone');
  const body = src.slice(i, src.indexOf('\n  }', i));
  if (/deleteRows\(\s*['"]payments['"]/.test(body))
    throw new Error('voidInvoice deletes payments — a receipt is a document the parent holds');
  if (!/kind:\s*['"]reversal['"]/.test(body))
    throw new Error('voidInvoice no longer writes a reversing entry');
});

// The one place that may remove payments is the explicit, settings-gated
// delete, which says so and asks first. Anywhere else is a bug.
step('payments are deleted in one place only, and it is the gated one', () => {
  const src = read('app.js');
  const hits = [...src.matchAll(/deleteRows\(\s*['"]payments['"]/g)].map(m => {
    const before = src.slice(0, m.index);
    const fn = [...before.matchAll(/(?:async )?function (\w+)\(/g)].pop();
    return fn ? fn[1] : '(top level)';
  });
  const unexpected = hits.filter(f => f !== 'deleteInvoice');
  if (unexpected.length)
    throw new Error('payments deleted in: ' + unexpected.join(', '));
});

// ── The company's registration number ───────────────────────────────────
// SSM reissued every company a 12-digit number in 2019, and LHDN
// e-invoicing works off that one. A document going out with only
// 1602674-U on it is a document with the number most registries cannot
// find — which is exactly how the Twilio verification failed twice.
step('every printed document carries the current SSM number', () => {
  for (const f of ['app.js', 'app.compiled.js', 'welcome.html', 'guide.html',
                   'staff-guide.html', 'coach-guide.html']) {
    const src = read(f);
    // The old number is fine beside the new one — that is the convention.
    // What must not appear is the old number on its own.
    const bare = (src.match(/1602674-U/g) || []).length
               - (src.match(/202501001260 \(1602674-U\)/g) || []).length;
    if (bare > 0) throw new Error(f + ' prints the pre-2019 number alone, ' +
      bare + ' time' + (bare === 1 ? '' : 's'));
  }
  if (!read('app.js').includes('202501001260'))
    throw new Error('app.js never prints the current registration number');
});

// ── The MAS badge artwork ───────────────────────────────────────────────
// supabase_grading_mas_badges.sql points every level at one of these,
// and the apps draw them with no tile behind. A roundel saved without
// transparency is a circle on a white square on a tinted card, which is
// the thing it was redrawn to stop being -- and nothing about the file
// name says which it is.
step('every roundel is on disk, transparent, and web-sized', () => {
  const want = ['mas-1-starfish', 'mas-2-sea-turtle', 'mas-3-guppy', 'mas-4-octopus',
                'mas-5-frog', 'mas-6-swordfish', 'mas-7-dolphin', 'mas-badges-mark',
                'ss-a-water-discovery', 'ss-b-water-explorer', 'ss-1-water-acclimation',
                'ss-2-water-movement', 'ss-3-water-stamina', 'ss-4-stroke-introduction',
                'ss-5-stroke-development', 'ss-6-stroke-mechanics', 'star-swim-mark',
                'ms-self-rescue', 'ms-novice-swimmer', 'ms-competent-swimmer'];
  for (const n of want) {
    const rel = 'badges/' + n + '.png';
    if (!exists(rel)) throw new Error('missing: ' + rel);
    const buf = fs.readFileSync(path.join(ROOT, rel));
    if (buf.slice(1, 4).toString() !== 'PNG') throw new Error(rel + ' is not a PNG');
    // IHDR: width, height, bit depth, then the colour type at byte 25.
    // 4 and 6 carry an alpha channel; 3 is a palette, transparent only
    // if a tRNS chunk says which entries are.
    const type = buf[25];
    const alpha = type === 4 || type === 6
               || (type === 3 && buf.includes(Buffer.from('tRNS')));
    if (!alpha) throw new Error(rel + ' has no transparency — it will draw as a square');
    // A 3334px original dropped in here is 175 KB down a phone line, for
    // a picture drawn at 40.
    if (buf.length > 60 * 1024)
      throw new Error(rel + ' is ' + Math.round(buf.length / 1024) + ' KB — resize it');
  }
});

// A roundel must BE the circle, not a circle sitting somewhere inside a
// square. Both sets shipped cut to the artboard they were drawn on
// rather than to their own outline -- the MAS ones 11px off centre, the
// passport ones inset by 3 on every side and cut 37px too tall, because
// the sticker sheet they came off is not level. It reads as a badge
// that has been cropped, and nothing in the file name says so.
step('every roundel is the circle, centred, filling its frame', () => {
  const magick = (args) => require('child_process')
    .execFileSync('convert', args, { encoding: 'utf8' }).trim();
  // ms-* are the milestone awards: a ring buoy, a shield and a star.
  // They are not roundels and must not be measured as if they were.
  for (const f of fs.readdirSync(path.join(ROOT, 'badges'))
                    .filter(f => !/-mark\.png$/.test(f) && !/^ms-/.test(f))) {
    const rel = path.join(ROOT, 'badges', f);
    // The opaque part of the image, measured. Must fill the canvas
    // corner to corner: anything less is margin, and margin off-centre
    // is the fault this catches.
    const box = magick([rel, '-alpha', 'extract', '-fuzz', '50%', '-trim',
                        '-format', '%w %h %X %Y', 'info:']);
    const [w, h, x, y] = box.split(/\s+/).map(v => parseInt(v, 10));
    const size = parseInt(magick([rel, '-format', '%w', 'info:']), 10);
    if (Math.abs(w - size) > 1 || Math.abs(h - size) > 1)
      throw new Error(f + ': the circle is ' + w + 'x' + h + ' inside a ' + size
        + 'px frame — it was cut to its artboard, not to its outline');
    if (Math.abs(x) > 1 || Math.abs(y) > 1)
      throw new Error(f + ': the circle sits at +' + x + '+' + y + ', not centred');
  }
});

// And the migrations point at exactly these, by the path the apps use.
for (const [file, n] of [['supabase_grading_mas_badges.sql', 8],
                         ['supabase_swim_passport_syllabus.sql', 9],
                         ['supabase_grading_awards.sql', 11]]) {
  step(file + ' and the artwork agree on the paths', () => {
    const sql = read(file);
    // The confirm blocks' `like '/badges/%'` is not one of them.
    const paths = [...new Set([...sql.matchAll(/'(\/badges\/[^']+\.png)'/g)].map(m => m[1]))];
    if (paths.length !== n)
      throw new Error('expected ' + n + ' artwork paths, found ' + paths.length
                      + ': ' + paths.join(' '));
    for (const p of paths)
      if (!exists(p.replace(/^\//, '')))
        throw new Error(p + ' is in the migration and not in the repository');
  });
}

// The stickers came off a KuRenang passport. Removing that mark was the
// job, and "it looked right in the montage" is not a check that survives
// somebody re-cutting the artwork later.
step('no sticker still carries the old academy mark', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'badges'))) {
    const buf = fs.readFileSync(path.join(ROOT, 'badges', f));
    if (/kurenang/i.test(buf.toString('latin1')))
      throw new Error(f + ' still names the previous academy');
  }
  // And the SQL that installs them credits us, not them.
  const sql = read('supabase_swim_passport_syllabus.sql');
  if (/kurenang/i.test(sql.replace(/^--.*$/gm, '')))
    throw new Error('the migration still names the previous academy outside its comments');
});

// ── A SCREEN THAT READS A TABLE A MIGRATION HAS RETIRED ──────────────────
// ProgrammeTermsPanel outlived programme_terms by several migrations.
// supabase_training_months.sql dropped that table on purpose -- a
// swimmer's term is however many months they have bought, counted from
// when THEY started, so two families who joined in different months are
// not forced onto one centre-wide cycle -- and the panel stayed in the
// admin bundle, reading it.
//
// Nothing caught it. The panel only renders for a training programme with
// a term longer than a month, which is a corner of one screen; the SQL
// suite proves the drop works and knows nothing about the apps; and the
// migration check reported the missing table as work OUTSTANDING, which
// is how a retired file came to be run again.
//
// A table is retired here if the last thing any migration does to it is
// DROP it. Drop-then-create inside one file is the ordinary idempotent
// pattern and is not that -- the leave tables do it -- so the two are
// told apart by the order the migration check itself keeps.
step('no app reads a table a migration has retired', () => {
  const chk = read('supabase_migration_check.sql');
  const ord = new Map();
  for (const m of chk.matchAll(/\(\s*(\d+),\s*'(supabase_[a-z0-9_]+\.sql)'/g))
    ord.set(m[2], Number(m[1]));
  if (ord.size < 90)
    throw new Error('only ' + ord.size + ' files were read out of the migration '
      + 'check, so the ordering this depends on is not being found');

  const files = fs.readdirSync(ROOT).filter(f => /^supabase_.*\.sql$/.test(f));
  const creates = new Map(), drops = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const f of files) {
    const t = read(f);
    for (const m of t.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi))
      add(creates, m[1].toLowerCase(), f);
    for (const m of t.matchAll(/drop\s+table\s+(?:if\s+exists\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi))
      add(drops, m[1].toLowerCase(), f);
  }

  const at = (f) => (ord.has(f) ? ord.get(f) : -1);
  const retired = [];
  for (const [tbl, dfs] of drops) {
    if (tbl.startsWith('_')) continue;              // a scratch table inside one file
    const lastDrop = Math.max(...dfs.map(at));
    const cfs = creates.get(tbl) || [];
    const lastCreate = cfs.length ? Math.max(...cfs.map(at)) : -1;
    if (lastDrop > lastCreate) retired.push({ tbl, by: dfs.find(f => at(f) === lastDrop) });
  }
  if (!retired.length)
    throw new Error('no retired table was found at all, so this is matching '
      + 'nothing and a pass means nothing');

  const offenders = [];
  for (const app of ['app.js', 'parent/app.js', 'attendance/app.js']) {
    const src = read(app);
    for (const r of retired) {
      // Quoted or in a path: how a table name appears in a PostgREST call.
      if (new RegExp('[\'"`/]' + r.tbl + '[\'"`?&]').test(src))
        offenders.push(app + ' reads ' + r.tbl + ', retired by ' + r.by);
    }
  }
  if (offenders.length)
    throw new Error(offenders.join('; ') + '. The screen will fail on a '
      + 'database where every migration has been run, and the migration check '
      + 'will read the missing table as work outstanding — which is how a '
      + 'retired file gets run again.');
});

// ── The company's legal name ────────────────────────────────────────────
// SSM holds STAR SWIM SDN. BHD., with the full stops, and LHDN
// e-invoicing matches an invoice against SSM. "Star Swim Sdn Bhd" is the
// form an exact-match lookup fails on, and it has failed: a Twilio
// profile was rejected twice, once for the registration number and once
// for the name.
//
// The rule the repository now follows, and this enforces:
//
//   a document that states who the company is  ->  STAR SWIM SDN. BHD.
//   prose, chrome, page titles, marketing       ->  Star Swim
//
// The second form is the trading name and is never wrong. What must not
// appear anywhere is the entity suffix without its stops.
step('nothing anywhere spells the legal name without its full stops', () => {
  const skip = new Set(['node_modules', '.git', 'tests']);
  // Files that WRITE the wrong spelling in order to get rid of it. Named
  // one at a time with the reason, deliberately -- telling a correction
  // from a mistake automatically does not work, because a replace() has
  // the wrong form as its needle and that reads exactly like typing it.
  // What this guard is for is the NEXT file somebody writes, and that
  // one will not be on this list.
  const CORRECTS_IT = {
    'CLAUDE.md': 'it quotes the wrong form in order to forbid it',
    'supabase_terms_legal_name.sql':
      'its whole job is rewriting those spellings in the signed document'
  };
  const offenders = [];
  (function walk(dir, rel) {
    for (const name of fs.readdirSync(dir)) {
      if (skip.has(name)) continue;
      const full = path.join(dir, name);
      const here = rel ? rel + '/' + name : name;
      if (fs.statSync(full).isDirectory()) { walk(full, here); continue; }
      if (!/\.(js|ts|html|sql|md|json)$/.test(name)) continue;
      if (CORRECTS_IT[here]) continue;
      const src = fs.readFileSync(full, 'utf8');
      const n = (src.match(/S[dD][nN]\.? B[hH][dD]\b(?!\.)/g) || []).length
              + (src.match(/Sdn Bhd/g) || []).length;
      if (n) offenders.push(here + ' (' + n + ')');
    }
  })(ROOT, '');
  if (offenders.length)
    throw new Error(offenders.join(', ') + ' spell the entity suffix without '
      + 'its full stops. SSM holds STAR SWIM SDN. BHD. and an exact-match '
      + 'registry lookup fails without them. In prose, use the trading name '
      + '"Star Swim" instead — that is never wrong.');
});

// ── Every view the app can be on belongs to a side ───────────────────────
// app.js keeps a guard against the "half-breed" state: one side's nav
// with the other side's content. It works by snapping `view` back to the
// side's home whenever the two disagree, and it decides that from two
// sets of view names.
//
// A VIEW IN NEITHER SET CANNOT BE SNAPPED BACK. Every system view's
// content branch also requires side==='system', so a view the guard does
// not know about, reached while the sides disagree, matches no branch at
// all: the header renders, the nav renders, and the content area is
// empty. No exception is thrown, nothing appears in the console, and the
// error boundary never fires, because nothing went wrong -- there was
// simply nothing to draw.
//
// It had already happened. 'swimmers' and 'certificates' became views of
// their own and never reached the set, while 'students' stayed behind
// from when Swimmers was called that. scheduleViews is now derived from
// SCHED_MODULES so the nav and the guard cannot disagree; this checks the
// whole of it, including the system side, which is still written out.
step('every view in app.js belongs to one of the two sides', () => {
  const src = read('app.js');

  const sys = src.match(/const systemViews = new Set\(\[([^\]]*)\]\)/);
  if (!sys) throw new Error('the systemViews set is not where this test expects it');
  const systemViews = sys[1].match(/'([^']+)'/g).map(s => s.replace(/'/g, ''));

  // scheduleViews is derived from SCHED_MODULES plus a short literal tail.
  const mods = src.match(/const SCHED_MODULES = \[([\s\S]*?)\n  \];/);
  if (!mods) throw new Error('SCHED_MODULES is not where this test expects it');
  const moduleKeys = (mods[1].match(/key:'([^']+)'/g) || [])
    .map(s => s.replace(/key:'|'/g, ''));
  if (moduleKeys.length < 5)
    throw new Error('read only ' + moduleKeys.length + ' module keys, so this test '
      + 'is not reading what it thinks it is');
  const tail = src.match(/SCHED_MODULES\.map\(m => m\.key\)\.concat\(\[([^\]]*)\]\)/);
  if (!tail)
    throw new Error('scheduleViews is no longer derived from SCHED_MODULES, so the '
      + 'nav and this guard can drift apart again');
  const scheduleViews = moduleKeys
    .concat(tail[1].match(/'([^']+)'/g).map(s => s.replace(/'/g, '')));

  const known = new Set(scheduleViews.concat(systemViews));
  const used = [...new Set((src.match(/view==='[a-zA-Z]+'/g) || [])
    .map(s => s.replace(/view==='|'/g, '')))];
  if (used.length < 10)
    throw new Error('found only ' + used.length + ' views, so the scan is wrong');

  const orphans = used.filter(v => !known.has(v));
  if (orphans.length)
    throw new Error(orphans.join(', ') + ' belong to neither side. Reached while '
      + 'side and view disagree, each renders a blank page with nothing in the '
      + 'console to say why.');
});

// ── The DuitNow code is the one picture whose CONTENT is the point ──────
//
// Everything else in ikan/ can be recropped, recoloured or re-exported
// and the worst case is that it looks wrong. This one pays money. A
// resize that blurs a module, a logo dropped in the middle, a "helpful"
// palette reduction -- any of those can leave a file that still looks
// exactly like a QR code and no longer reaches Star Swim's account, and
// nothing on the page would say so.
//
// So the test does not compare bytes, which would fail on any harmless
// re-export. It decodes the picture the way a banking app would and
// checks the payload that comes out: the merchant, the currency, the
// country, and the EMVCo checksum that proves the rest is intact.
//
// The fingerprint below is of the payload read out of the file Anthony
// uploaded on 26 December 2026. If Maybank ever issues a new code this
// will fail, which is correct -- a new account is exactly the thing
// somebody must look at rather than wave through.
step('the DuitNow code still carries the payload Maybank issued', () => {
  const { PNG } = require('pngjs');
  const jsQR = require('jsqr');
  const crypto = require('crypto');

  const file = path.join(ROOT, 'ikan', 'duitnow-qr.png');
  if (!fs.existsSync(file))
    throw new Error('ikan/duitnow-qr.png is gone — the Pay card points at it');
  const png = PNG.sync.read(fs.readFileSync(file));
  const found = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  if (!found)
    throw new Error('nothing decodes from ikan/duitnow-qr.png. It may still look '
      + 'like a QR code; no banking app will read it');

  const data = found.data;
  // ONE place holds this, shared with scripts/make-ikan-duitnow-card.js,
  // so a new code is changed once and deliberately rather than drifting
  // between a script and a test until they disagree.
  const EXPECT = require(path.join(ROOT, 'scripts', 'duitnow-payload.json'));
  const got = crypto.createHash('sha256').update(data, 'utf8').digest('hex');

  // CRC-16/CCITT-FALSE over everything but the last four characters, which
  // are the checksum itself. This is EMVCo's own rule.
  let crc = 0xFFFF;
  const body = data.slice(0, -4);
  for (let i = 0; i < body.length; i++) {
    crc ^= body.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++)
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  const want = crc.toString(16).toUpperCase().padStart(4, '0');
  if (want !== data.slice(-4))
    throw new Error('the EMVCo checksum does not recompute (' + want + ' vs '
      + data.slice(-4) + ') — the payload is damaged');

  if (!/5909STAR SWIM/.test(data))
    throw new Error('the code no longer names STAR SWIM as the merchant');
  if (!/5303458/.test(data))
    throw new Error('the currency is no longer 458 (Malaysian ringgit)');
  if (!/5802MY/.test(data))
    throw new Error('the country is no longer MY');

  if (got !== EXPECT.sha256)
    throw new Error('the code decodes, and the checksum is sound, but it is NOT '
      + 'the one Maybank issued for this account. Somebody has replaced it. '
      + 'Run: node scripts/decode-qr.js ikan/duitnow-qr.png — and do not update '
      + 'this fingerprint until you know who issued the new one');
});

// The Pay card points at an absolute URL on purpose. ikan.mystarswim.com
// rewrites /* to /ikan/*, so a path beginning /ikan/ would become
// /ikan/ikan/ on the subdomain -- the exact 404 the Register button hit.
step('the themed card and the plain code are both on disk', () => {
  for (const f of ['ikan/duitnow-qr.png', 'ikan/duitnow-card.png', 'ikan/duitnow-card.webp'])
    if (!exists(f)) throw new Error(f + ' is missing');
});

// ── The screen's gate and the database's gate are one list ─────────────
//
// attendance_is_admin() in the database accepts sysadmin, center_owner,
// administrator, admin and hr_admin. The roster's Amend was wired to
// canUseSettings, which is sysadmin and centre owner only, so the HR
// administrator -- the person who actually does the month-end check --
// was offered nothing while the database would have taken her edit.
//
// This is asserted on the SOURCE rather than by driving the screen,
// because the component takes canAmend as a prop: a test that renders
// the roster can only check what it was handed, and the fault was in
// what the app hands it. A behavioural test passed the whole time the
// bug was live, which is why this one reads the wiring.
step('the roster offers Amend to every role the database accepts', () => {
  const src = read('app.js');
  const m = src.match(/canAmend=\{([a-zA-Z]+)\(/);
  if (!m)
    throw new Error('the roster is no longer handed a canAmend prop, so either the '
      + 'correction is gone or it is gated on something this check cannot see');
  if (m[1] === 'canUseSettings')
    throw new Error('Amend is gated on canUseSettings, which is sysadmin and centre '
      + 'owner only. attendance_is_admin() also accepts administrator, admin and '
      + 'hr_admin, so the HR administrator sees nothing while the database would '
      + 'accept her edit');
  if (m[1] !== 'canUseAdminSystem')
    throw new Error('Amend is gated on ' + m[1] + '(), which is not the function '
      + 'that mirrors attendance_is_admin(). If that is deliberate, the two lists '
      + 'have to be compared by hand from now on');
  // And that function must still mean what it meant.
  const fn = src.match(/function canUseAdminSystem\(role\)\{[\s\S]{0,220}?\n\}/);
  if (!fn || !/administrator/.test(fn[0]))
    throw new Error('canUseAdminSystem no longer includes administrator, so the '
      + 'HR administrator has lost the screen again');
});

// ── The 50 is one lap, because it is swum in the 50 m pool ─────────────
// This went out. The website, the infopack, the A4 poster and a Facebook
// card all said the 50 m was "two laps", because the copy had been
// written as though the meet ran on one 25 m pool. It does not. For a
// novice meet the turn is the frightening part of a 50, so inventing one
// is not a wording slip — it is the thing a parent decides on.
//
// Checked here rather than by eye because the same sentence is repeated
// in six files and a database seed, and the last time one of them drifted
// nobody noticed until the images had been posted.
step('nothing describes the 50 m as more than one lap', () => {
  const FACES = ['ikan/index.html', 'print/ikan-social.html', 'print/ikan-poster-a4.html',
                 'print/ikan-infopack.html', 'social/facebook-launch.md',
                 'supabase_ikan_schema.sql', 'supabase_ikan_event_blurbs.sql'];
  const bad = [];
  for (const f of FACES) {
    const src = read(f);
    // The blurb file names the wrong shapes on purpose, inside the query
    // that reports them, so only prose counts there.
    const prose = f === 'supabase_ikan_event_blurbs.sql'
      ? src.split('-- ─── Confirm')[0] : src;
    for (const m of prose.match(/\btwo\s+(laps?|lengths?)\b/gi) || [])
      bad.push(f + ' says "' + m + '"');
  }
  if (bad.length) throw new Error(bad.join('; '));
});

step('and every one of them says which pool the 50 is swum in', () => {
  // A bare "one lap" is not the correction: on a 25 m pool one lap is 25 m.
  // Naming the pool is what makes the sentence true on its own.
  const bad = [];
  for (const f of ['ikan/index.html', 'print/ikan-social.html', 'print/ikan-poster-a4.html',
                   'print/ikan-infopack.html', 'social/facebook-launch.md',
                   'supabase_ikan_schema.sql', 'supabase_ikan_event_blurbs.sql'])
    if (!/50 m pool/.test(read(f))) bad.push(f);
  if (bad.length)
    throw new Error(bad.join(', ') + ' describe the 50 without naming the pool it is '
      + 'swum in, so "one lap" reads as 25 m to anyone who assumes one pool');
});

// ── A consignment says whose, or the database refuses the save ─────────
// products carries a check constraint with two halves: supply_type
// 'consignment' must name a consignor, and 'own' must name none. The
// screen has to send a matched pair or PostgREST refuses the whole PATCH
// and the edit silently does nothing. One helper builds both halves, and
// a test that called that helper would pass just as happily with the save
// path wired past it — so this reads the wiring.
step('the product editor cannot send half of a consignment', () => {
  // Scoped to ProductsAdminView: saveEdit is a name three screens use, and
  // the first one in the file belongs to Branches.
  const whole = read('app.js');
  const view = whole.slice(whole.indexOf('function ProductsAdminView('));
  const src = view.slice(0, view.indexOf('\nfunction ', 1));
  if (!src || src.length < 500) throw new Error('ProductsAdminView is gone');

  const fn = src.match(/function supplyFields\(v\)\{[\s\S]{0,420}?\n  \}/);
  if (!fn) throw new Error('supplyFields is gone, or no longer declared where this can find it');
  if (!/consignor:\s*null/.test(fn[0]))
    throw new Error('switching a product back to own stock no longer clears the '
      + "consignor, so the row keeps a supplier's name and the database refuses it");
  if (!/\|\|\s*'SwimRev'/.test(fn[0]))
    throw new Error('a consignment with the name left blank is sent blank, which the '
      + 'database refuses — there is no fallback consignor');

  for (const call of ['saveEdit', 'addNew']) {
    const i = src.indexOf('async function ' + call + '(){');
    if (i < 0) throw new Error(call + ' is gone');
    // Up to the NEXT declaration, so a check that belongs to addNew cannot
    // stand in for one missing from saveEdit. Both are a single long line
    // today; the slice survives either shape.
    const after = src.slice(i + 10);
    const nextDecl = after.search(/\n  (?:async )?function /);
    const body = nextDecl > 0 ? src.slice(i, i + 10 + nextDecl) : src.slice(i, i + 900);
    if (!/\.\.\.supplyFields\(/.test(body))
      throw new Error(call + ' builds the supply columns itself instead of going through '
        + 'supplyFields(), so the two halves can drift apart');
    if (!/normaliseTo\(categories,/.test(body))
      throw new Error(call + ' saves the category as typed, so "fins" and "Fins" become '
        + 'two categories on the filter');
  }
});

// ── An archived branch has to reach past the selector ──────────────────
// Archiving CENTRO used to take the tag out of the picker at the top and
// change nothing else: its pools went on feeding the weekly grid, its
// programmes went on filling the type chips, its packages went on
// appearing at enrolment. The office read that as the archive not having
// worked, which is fair.
//
// The fix is derived, not cascaded — no row is written when a branch is
// archived — so there is nothing in the database to assert it by. The
// three lists either go through liveInBranch or they do not, and a test
// that called liveInBranch itself would pass just as happily with every
// one of them reverted.
step('every branch-scoped list goes quiet when its branch is archived', () => {
  const src = read('app.js');
  for (const fn of ['activePools', 'activeLessonTypes', 'activePackages']) {
    const m = src.match(new RegExp('function ' + fn + '\\(\\)\\{[\\s\\S]{0,420}?\\n  \\}'));
    if (!m) throw new Error(fn + ' is gone, or no longer declared where this can find it');
    if (!/liveInBranch\(/.test(m[0]))
      throw new Error(fn + '() filters on is_active alone again, so everything tagged to '
        + 'an archived branch is still live everywhere outside the branch selector — '
        + 'which is the state the office reported as the archive not working');
  }
  // And the thing they all lean on still has to mean what it means: a row
  // with no tag, and a row whose branch was DELETED (which unlinks rather
  // than hides), are both live.
  const h = src.match(/function branchIsLive\(branchId, branches\)\{[\s\S]{0,420}?\n\}/);
  if (!h) throw new Error('branchIsLive is gone');
  if (!/if\(!branchId\) return true/.test(h[0]) || !/if\(!b\) return true/.test(h[0]))
    throw new Error('branchIsLive no longer treats an untagged row, or one whose branch '
      + 'was deleted, as live — deleting a branch would silently take its pools down');
});

// ── Hiding a venue asks before it acts ─────────────────────────────────
step('hiding a pool opens the dialog instead of writing straight away', () => {
  const src = read('app.js');
  const m = src.match(/onClick=\{\(\)=>\{ if\(r\.is_active\) (setRetiringPool)\(r\); else toggleOption\('pools',r\); \}\}/);
  if (!m)
    throw new Error("the pools list's Hide button no longer opens the dialog, so the two "
      + 'questions it asks — what happens to the weeks that already happened, and what '
      + 'happens to the branch tag — are back to having no answer');
});

// ── The website cannot be fixed from the app ───────────────────────────
// public_schedule_preview is read with the anon key by the marketing
// site. There is no scheduler in the way of it, so closing a pool in the
// admin app did nothing at all to what the homepage advertised.
step('the public schedule the repo last defined skips a closed venue', () => {
  const src = read('supabase_venue_retirement.sql');
  for (const guard of ['coalesce(p.is_active, true)', 'coalesce(b.is_active, true)'])
    if (!src.includes(guard))
      throw new Error('the view no longer checks ' + guard + ', so the homepage goes on '
        + "advertising this week's classes at a venue that has closed");
  // The column the Hide dialog writes, and the order the two have to be
  // done in, are both the hand-off. Saying it in the file is what makes
  // the hand-off repeatable by somebody who is not in this conversation.
  if (!/add column if not exists hide_history/.test(src))
    throw new Error('hide_history is not added, so the Hide dialog cannot save its answer');
  if (!/BEFORE THE SCHEDULER BUILD/.test(src))
    throw new Error('the file no longer says it has to run before the build that calls it');
});

console.log(fail ? fail + ' FAILED' : 'all green');
process.exit(fail ? 1 : 0);
