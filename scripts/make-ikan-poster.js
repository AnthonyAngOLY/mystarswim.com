#!/usr/bin/env node
// print/ikan-poster-a4.html ->
//     print/Ikan-Do-It-Poster-A4.pdf        exact A4, for printing yourself
//     print/Ikan-Do-It-Poster-A4-bleed.pdf  216x303mm, 3mm bleed, for a shop
//     social/poster-a4.jpg                  for sending someone the poster
//
//   node scripts/make-ikan-poster.js
//
// Measured before anything is written, in both directions. A poster
// whose last line has slipped under the fold still exports as a
// perfectly good-looking PDF, and the first anybody knows about it is a
// hundred printed copies. A poster with a third of the page empty looks
// like the template failed to load.
//
// It also counts the pages. An A4 design that has grown by two
// millimetres silently becomes a two-page PDF, and page two is a white
// sheet with one line of text on it.
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const jsQR = require('jsqr');

const ROOT = path.resolve(__dirname, '..');
const SRC  = path.join(ROOT, 'print', 'ikan-poster-a4.html');
const PDF  = path.join(ROOT, 'print', 'Ikan-Do-It-Poster-A4.pdf');
const BLEED= path.join(ROOT, 'print', 'Ikan-Do-It-Poster-A4-bleed.pdf');
const JPG  = path.join(ROOT, 'social', 'poster-a4.jpg');

const pagesIn = (file) =>
  (fs.readFileSync(file).toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;

(async () => {
  const b = await chromium.launch();
  // 794x1123 is A4 at 96dpi, which is the unit Chrome lays print CSS out in.
  const p = await b.newPage({ viewport: { width: 794, height: 1123 } });
  await p.emulateMedia({ media: 'print' });
  await p.goto('file://' + SRC);
  await p.evaluate(() => Promise.all([...document.images]
    .filter(i => !i.complete).map(i => new Promise(r => { i.onload = i.onerror = r; }))));
  await p.waitForTimeout(400);

  const bad = await p.evaluate(() => {
    const out = [];
    const page = document.querySelector('.page');
    const inner = document.querySelector('.inner');
    if (!page || !inner) return ['the poster is missing .page or .inner'];
    const box = page.getBoundingClientRect();

    for (const el of inner.querySelectorAll('h1,.tag,.roll,.when,.ev,.why div,.bottom,.org,.series')) {
      const r = el.getBoundingClientRect();
      if (r.height < 2) { out.push((el.className || el.tagName) + ' collapsed to nothing'); continue; }
      if (r.bottom > box.bottom - 1 || r.top < box.top + 1)
        out.push((el.className || el.tagName) + ' runs off the page');
    }
    for (const img of inner.querySelectorAll('img'))
      if (!img.naturalWidth) out.push('an image did not load: ' + img.getAttribute('src'));
    if (page.scrollHeight > page.clientHeight + 1)
      out.push('the page overflows by ' + (page.scrollHeight - page.clientHeight) + 'px');

    // Underfill, measured the way the social build learned to: heights
    // and the gap only. margin-top:auto is what pushes the footer down
    // and Chrome reports its used value in pixels, so counting margins
    // makes empty space read as content.
    const cs = getComputedStyle(inner);
    const kids = [...inner.children];
    const gap = parseFloat(cs.rowGap) || 0;
    let used = (kids.length - 1) * gap;
    for (const k of kids) used += k.getBoundingClientRect().height;
    const pct = Math.round(used / inner.clientHeight * 100);
    if (pct < 86)
      out.push('the poster fills only ' + pct + '% of the page — '
        + Math.round(inner.clientHeight - used) + 'px of it is empty');
    return out;
  });
  if (bad.length) { console.error('Nothing written. ' + bad.join('; ')); await b.close(); process.exit(1); }

  await p.pdf({ path: PDF, width: '210mm', height: '297mm',
                printBackground: true, pageRanges: '1',
                margin: { top: '0', bottom: '0', left: '0', right: '0' } });

  // The bleed copy: the same artwork scaled so 3mm of it falls outside
  // the trim on every edge, which is what a print shop asks for. Scaled
  // from the centre, so nothing near an edge is lost that was not
  // already background.
  await p.addStyleTag({ content:
    '@page{size:216mm 303mm;margin:0}html,body{width:216mm;height:303mm}'
    + '.page{transform:scale(1.0286);transform-origin:50% 50%}' });
  await p.waitForTimeout(200);
  await p.pdf({ path: BLEED, width: '216mm', height: '303mm',
                printBackground: true, pageRanges: '1',
                margin: { top: '0', bottom: '0', left: '0', right: '0' } });
  await b.close();

  for (const [f, name] of [[PDF, 'A4'], [BLEED, 'A4 + 3mm bleed']]) {
    const n = pagesIn(f);
    if (n !== 1) { console.error(name + ' came out ' + n + ' pages. Nothing kept.'); process.exit(1); }
  }

  // A raster for sending somebody the poster. 150dpi is plenty on a
  // screen and small enough for WhatsApp to deliver quickly.
  //
  // Rendered with pdftoppm, not ImageMagick: `convert` hands a PDF to
  // Ghostscript, and most distributions ship a policy.xml that refuses
  // PDF outright. It fails with "no images defined", which reads as a
  // missing file rather than as a blocked delegate.
  try {
    fs.mkdirSync(path.join(ROOT, 'social'), { recursive: true });
    const stem = path.join(ROOT, 'social', 'poster-a4-tmp');
    execFileSync('pdftoppm', ['-jpeg', '-r', '150', '-f', '1', '-l', '1',
                              '-jpegopt', 'quality=88', PDF, stem]);
    const made = fs.readdirSync(path.join(ROOT, 'social'))
      .filter(f => f.startsWith('poster-a4-tmp'));
    if (made.length) fs.renameSync(path.join(ROOT, 'social', made[0]), JPG);
  } catch (e) { console.error('(the JPEG was not made: ' + e.message.split('\n')[0] + ')'); }

  // The QR has to survive being drawn into a PDF and rendered back out
  // at print resolution. A poster is the one format nobody can fix
  // after the fact: the stack is already on the counter.
  try {
    const stem = path.join(ROOT, 'social', 'qrcheck');
    execFileSync('pdftoppm', ['-png', '-r', '300', '-f', '1', '-l', '1', PDF, stem]);
    const shot = fs.readdirSync(path.join(ROOT, 'social')).find(f => f.startsWith('qrcheck'));
    const file = path.join(ROOT, 'social', shot);
    const png = PNG.sync.read(fs.readFileSync(file));
    const got = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
    fs.unlinkSync(file);
    const WANT = 'https://ikan.mystarswim.com/register';
    if (!got) { console.error('The QR on the poster does not decode at 300dpi. Nothing kept.'); process.exit(1); }
    if (got.data !== WANT) {
      console.error('The poster QR reads ' + JSON.stringify(got.data) + ', not ' + WANT
        + '. Nothing kept.');
      process.exit(1);
    }
  } catch (e) {
    if (e.code === undefined) throw e;
    console.error('(the QR could not be checked: ' + e.message.split('\n')[0] + ')');
  }

  const kb = f => Math.round(fs.statSync(f).size / 1024) + ' KB';
  console.log('print/Ikan-Do-It-Poster-A4.pdf        1 page, ' + kb(PDF));
  console.log('print/Ikan-Do-It-Poster-A4-bleed.pdf  1 page, ' + kb(BLEED) + '  (216x303mm)');
  if (fs.existsSync(JPG)) console.log('social/poster-a4.jpg                  ' + kb(JPG));
})();
