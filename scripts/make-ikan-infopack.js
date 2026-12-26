// ─────────────────────────────────────────────────────────────────────────
// print/ikan-infopack.html -> print/Ikan-Do-It-Infopack.pdf
//
//   node scripts/make-ikan-infopack.js
//
// WHY A SCRIPT AND NOT "PRINT TO PDF"
// Because the file that reaches a school has to be the file in the
// repository. Printed by hand from a browser it picks up that browser's
// margins, that machine's fonts and whatever zoom was left on -- and the
// version anybody can check stops being the version anybody has.
//
// IT REFUSES TO WRITE A SECOND PAGE. The pack is forwarded through
// WhatsApp groups and read as a thumbnail. Page two is a page nobody
// swipes to, so a layout that spills is a fault, not a long document --
// and the only moment it is catchable is here.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const path = require('path');
const fs = require('fs');

(async () => {
  const { chromium } = require('playwright');
  const SRC = 'file://' + path.resolve(__dirname, '..', 'print', 'ikan-infopack.html');
  const OUT = path.resolve(__dirname, '..', 'print', 'Ikan-Do-It-Infopack.pdf');

  const b = await chromium.launch();
  // A4 AT 96dpi, AND PRINT MEDIA. Measuring a print layout in a
  // 1280x720 screen viewport measures a different layout: @page rules do
  // not apply, @media print is off, and anything positioned against the
  // viewport lands somewhere it will not land on paper.
  const p = await b.newPage({ viewport: { width: 794, height: 1123 } });
  await p.emulateMedia({ media: 'print' });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto(SRC, { waitUntil: 'networkidle' });

  // Every picture actually arrived. A missing badge is an empty box, and
  // an empty box in a PDF is not reported by anything.
  const missing = await p.evaluate(() => [...document.images]
    .filter(i => !i.complete || i.naturalWidth === 0)
    .map(i => i.getAttribute('src')));
  if (missing.length) {
    console.error('These images did not load: ' + missing.join(', ') + '. Nothing written.');
    process.exit(1);
  }

  // NOTHING MAY HIDE BEHIND THE FOOTER. The footer is positioned over
  // the page and the body clips what overflows, so a layout that spills
  // does not make a second page -- it silently loses the bottom of the
  // last thing on it. The page count said 1 and the four steps were cut
  // in half. An invisible fault in a file that goes to schools.
  const clipped = await p.evaluate(() => {
    const foot = document.querySelector('.foot').getBoundingClientRect();
    const out = [];
    document.querySelectorAll('.body > *, .steps .st, .notes p, .qr').forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.bottom > foot.top + 0.5)
        out.push((el.className || el.tagName) + ' overruns by '
                 + Math.round(r.bottom - foot.top) + 'px');
    });
    if (document.body.scrollHeight > document.body.clientHeight + 1)
      out.push('the page scrolls by '
               + (document.body.scrollHeight - document.body.clientHeight) + 'px');
    return out;
  });
  if (clipped.length) {
    console.error('Content is cut off: ' + clipped.join('; ') + '. Nothing written.');
    process.exit(1);
  }

  const buf = await p.pdf({ format: 'A4', printBackground: true,
                            margin: { top: 0, right: 0, bottom: 0, left: 0 } });
  await b.close();

  // Count the pages in what was produced, not in what was intended.
  const pages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  if (pages !== 1) {
    console.error('The layout came to ' + pages + ' pages. It must be one. Nothing written.');
    process.exit(1);
  }
  if (errs.length) {
    console.error('JavaScript errors while rendering: ' + errs.join('; '));
    process.exit(1);
  }

  fs.writeFileSync(OUT, buf);
  console.log('print/Ikan-Do-It-Infopack.pdf written — 1 page, '
    + Math.round(buf.length / 1024) + ' KB.');
})().catch(e => { console.error(e); process.exit(1); });
