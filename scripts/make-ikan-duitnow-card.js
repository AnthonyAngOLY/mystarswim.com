#!/usr/bin/env node
// print/ikan-duitnow-card.html -> ikan/duitnow-card.png + .webp
//
//   node scripts/make-ikan-duitnow-card.js
//
// Two things this refuses to do, each because it has already gone wrong
// once in some form:
//
//  1. Write a card whose layout has collapsed. The panel is taller than
//     the space left over, so without flex-shrink:0 on the two bands the
//     header gets squeezed until its own title sits behind the panel --
//     and overflow:hidden means that reads as a design choice rather
//     than a bug. Every block is measured before anything is written.
//
//  2. Write a card whose QR is not the one Maybank issued. The code is
//     read back out of the FINISHED picture and checked twice: against
//     the source file, which catches a render that mangled it, and
//     against the fingerprint in scripts/duitnow-payload.json, which
//     catches a source file somebody replaced. The first check alone is
//     not enough -- it passes happily on a card that is a faithful
//     rendering of the wrong account, which is the only failure here
//     that costs money.
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const jsQR = require('jsqr');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const SRC  = path.join(ROOT, 'print', 'ikan-duitnow-card.html');
const CODE = path.join(ROOT, 'ikan', 'duitnow-qr.png');
const OUT  = path.join(ROOT, 'ikan', 'duitnow-card.png');
const WEBP = path.join(ROOT, 'ikan', 'duitnow-card.webp');

const payloadOf = (file) => {
  const png = PNG.sync.read(fs.readFileSync(file));
  const r = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  return r ? r.data : null;
};

(async () => {
  const want = payloadOf(CODE);
  if (!want) { console.error('ikan/duitnow-qr.png does not decode. Nothing written.'); process.exit(1); }

  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1080, height: 1560 }, deviceScaleFactor: 2 });
  await p.goto('file://' + SRC);
  await p.waitForTimeout(600);

  const bad = await p.evaluate(() => {
    const out = [];
    const r = s => { const e = document.querySelector(s); return e && e.getBoundingClientRect(); };
    const title = r('h1'), panel = r('.panel'), foot = r('.foot'), card = r('.card');
    if (!title || !panel || !foot || !card) return ['the card is missing one of h1/.panel/.foot/.card'];
    if (panel.top < title.bottom)
      out.push('the panel overlaps the title by ' + Math.round(title.bottom - panel.top) + 'px');
    if (panel.bottom > foot.top)
      out.push('the panel runs into the footer by ' + Math.round(panel.bottom - foot.top) + 'px');
    if (foot.bottom > card.bottom + 0.5)
      out.push('the footer is off the card by ' + Math.round(foot.bottom - card.bottom) + 'px');
    for (const sel of ['h1', '.series', '.acct', '.nm'])
      if ((r(sel) || { height: 0 }).height < 5) out.push(sel + ' has collapsed to nothing');
    if (document.body.scrollHeight > document.body.clientHeight + 1)
      out.push('the card scrolls by ' + (document.body.scrollHeight - document.body.clientHeight) + 'px');
    return out;
  });
  if (bad.length) {
    console.error('Layout: ' + bad.join('; ') + '. Nothing written.');
    await b.close(); process.exit(1);
  }

  const tmp = OUT + '.tmp.png';
  await p.screenshot({ path: tmp });
  await b.close();

  const got = payloadOf(tmp);
  if (got !== want) {
    fs.unlinkSync(tmp);
    console.error('The QR on the finished card does not read back as the one in '
      + 'ikan/duitnow-qr.png. Nothing written.');
    process.exit(1);
  }

  const EXPECT = require('./duitnow-payload.json');
  const sha256 = crypto.createHash('sha256').update(got, 'utf8').digest('hex');
  if (sha256 !== EXPECT.sha256) {
    fs.unlinkSync(tmp);
    console.error('The code in ikan/duitnow-qr.png is NOT the one ' + EXPECT.issuedBy
      + ' issued for ' + EXPECT.merchant + '. Somebody has replaced it, and a card '
      + 'built from it would take money to the wrong account. Nothing written.\n'
      + 'Check it with: node scripts/decode-qr.js ikan/duitnow-qr.png');
    process.exit(1);
  }

  fs.renameSync(tmp, OUT);
  try { execFileSync('convert', [OUT, '-strip', OUT]); } catch (e) {}
  try { execFileSync('convert', [OUT, '-quality', '92', '-define', 'webp:method=6', WEBP]); } catch (e) {}

  console.log('ikan/duitnow-card.png written — '
    + Math.round(fs.statSync(OUT).size / 1024) + ' KB, payload ' + sha256.slice(0, 12) + '…');
})();
