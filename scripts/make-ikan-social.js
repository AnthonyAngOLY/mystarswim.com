#!/usr/bin/env node
// print/ikan-social.html -> social/*.png (+ .jpg for the WhatsApp ones)
//
//   node scripts/make-ikan-social.js
//
// One card per canvas, each shot at the exact pixel size the platform
// wants. Nothing is written unless every card measures clean, because
// the failure here is silent: a card whose text has overflowed its box
// still exports as a perfectly good-looking picture with a sentence
// missing off the bottom, and nobody finds out until it is in a group
// chat with two hundred people in it.
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const SRC  = path.join(ROOT, 'print', 'ikan-social.html');
const OUT  = path.join(ROOT, 'social');

// name, id, what it is for, and whether WhatsApp also wants a JPEG.
const CARDS = [
  ['facebook-cover',        'cover',   '1640x856 · Facebook Page cover',            false],
  ['facebook-event-cover',  'event',   '1920x1005 · Facebook Event cover',          false],
  ['facebook-launch',       'launch',  '1080x1080 · the launch post',               false],
  ['facebook-events',       'events',  '1080x1080 · the three events',              false],
  ['facebook-how-to-enter', 'howto',   '1080x1080 · how to enter, with the QR',     false],
  ['facebook-closing',      'closing', '1080x1080 · entries close 23 Jan',          false],
  ['story',                 'story',   '1080x1920 · Story, Reel cover, WA Status',  true ],
  ['whatsapp-flyer',        'wa',      '1080x1350 · the everything flyer',          true ],
  ['whatsapp-mini',         'mini',    '800x800 · small and readable as a thumb',   true ]
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1920, height: 1920 } });
  await p.goto('file://' + SRC);
  // The mascot, the three badges and the QR all have to be decoded before
  // anything is measured, or a card is shot with holes where they go.
  await p.evaluate(() => Promise.all([...document.images]
    .filter(i => !i.complete).map(i => new Promise(r => { i.onload = i.onerror = r; }))));
  await p.waitForTimeout(400);

  const problems = await p.evaluate((ids) => {
    const out = [];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (!el) { out.push(id + ' is not in the template'); continue; }
      // Anything taller or wider than its canvas is being clipped, and
      // overflow:hidden means the export will not show it.
      if (el.scrollHeight > el.clientHeight + 1)
        out.push(id + ' overflows its canvas by ' + (el.scrollHeight - el.clientHeight) + 'px');
      if (el.scrollWidth > el.clientWidth + 1)
        out.push(id + ' is ' + (el.scrollWidth - el.clientWidth) + 'px too wide');
      const box = el.getBoundingClientRect();
      for (const kid of el.querySelectorAll('h1,h2,.tag,.when,.url,.cta,.ev,.st,.bottom,.facts,.note,.big')) {
        const r = kid.getBoundingClientRect();
        if (r.height < 4) { out.push(id + ' · ' + (kid.className || kid.tagName) + ' collapsed'); continue; }
        if (r.bottom > box.bottom + 0.5 || r.top < box.top - 0.5)
          out.push(id + ' · ' + (kid.className || kid.tagName) + ' is outside the canvas');
      }
      for (const img of el.querySelectorAll('img'))
        if (!img.naturalWidth) out.push(id + ' · an image did not load: ' + img.getAttribute('src'));

      // UNDERFILL. The clipping check above catches a card with too much
      // on it. Nothing caught the opposite, and the opposite is what
      // actually happened: three cards exported with a third of the
      // canvas empty, which reads as a template that failed to load
      // rather than as design. Only the cards that stack from the top
      // are measured -- a centred card is meant to have air around it.
      if (el.classList.contains('fill')) {
        const cs = getComputedStyle(el);
        const inner = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
        // Heights and the flex gap only. NOT margins: `margin-top:auto`
        // is what pushes a footer to the bottom, Chrome reports its USED
        // value in pixels, and counting that made the empty space read
        // as content. The first version of this check passed on all
        // three broken cards for exactly that reason.
        const kids = [...el.children].filter(k => !k.classList.contains('conf'));
        const gap = parseFloat(cs.rowGap) || 0;
        let used = (kids.length - 1) * gap;
        for (const kid of kids) used += kid.getBoundingClientRect().height;
        const pct = Math.round(used / inner * 100);
        if (pct < 82)
          out.push(id + ' fills only ' + pct + '% of its canvas — '
            + Math.round(inner - used) + 'px of it is empty');
      }
    }
    return out;
  }, CARDS.map(c => c[1]));

  if (problems.length) {
    console.error('Nothing written. ' + problems.join('; '));
    await b.close(); process.exit(1);
  }

  const made = [];
  for (const [name, id, what, wantJpg] of CARDS) {
    const file = path.join(OUT, name + '.png');
    await p.locator('#' + id).screenshot({ path: file });
    try { execFileSync('convert', [file, '-strip', file]); } catch (e) {}
    let line = name + '.png  ' + what + '  (' + Math.round(fs.statSync(file).size / 1024) + ' KB)';
    if (wantJpg) {
      const jpg = path.join(OUT, name + '.jpg');
      try {
        execFileSync('convert', [file, '-quality', '86', '-strip', jpg]);
        line += '  + .jpg ' + Math.round(fs.statSync(jpg).size / 1024) + ' KB';
      } catch (e) {}
    }
    made.push(line);
  }
  await b.close();
  console.log(made.join('\n'));
})();
