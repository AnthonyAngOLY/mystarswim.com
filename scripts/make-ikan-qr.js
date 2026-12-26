// ─────────────────────────────────────────────────────────────────────────
// The QR code that gets a parent to the Ikan Do It! entry form.
//
//   node scripts/make-ikan-qr.js
//
// Writes ikan/qr-register.png and .svg, encoding
// https://ikan.mystarswim.com/register and nothing else.
//
// SAME TWO RULES AS scripts/make-qr.js, for the same reasons.
//
// GENERATED AND COMMITTED, never drawn at view time. This one goes into
// a PDF that gets forwarded through WhatsApp groups and printed by
// schools. A QR rendered by a script is a QR that is blank when the
// script fails, and nobody is watching a console when a parent points a
// camera at a sheet of paper on a noticeboard.
//
// AND IT DECODES ITS OWN OUTPUT BEFORE WRITING. A wrong QR looks exactly
// like a right one. There is no proofreading it. The failure is found by
// a parent whose phone went somewhere else, if they bother to tell us.
// So this encodes, renders to pixels, decodes those pixels back, and
// writes nothing unless what returns is the string that went in.
//
// /register rather than /app.html: it is short enough to read aloud, it
// survives being retyped, and _redirects answers it on the subdomain and
// on the main site both.
// ─────────────────────────────────────────────────────────────────────────
'use strict';

const fs   = require('fs');
const path = require('path');

const URL_ = 'https://ikan.mystarswim.com/register';
const ROOT = path.resolve(__dirname, '..');

async function main() {
  let QR, jsQR, PNG;
  try {
    QR   = require('qrcode');
    jsQR = require('jsqr');
    PNG  = require('pngjs').PNG;
  } catch (e) {
    console.error('Missing a dependency. Run: npm install');
    process.exit(1);
  }

  const opts = { errorCorrectionLevel: 'H', margin: 2 };

  const png = await QR.toBuffer(URL_, { ...opts, type: 'png', width: 900 });
  const img = PNG.sync.read(png);
  const got = jsQR(new Uint8ClampedArray(img.data), img.width, img.height);

  if (!got) {
    console.error('Generated a symbol that does not decode at all. Nothing written.');
    process.exit(1);
  }
  if (got.data !== URL_) {
    console.error('Decoded to ' + JSON.stringify(got.data) +
                  ', wanted ' + JSON.stringify(URL_) + '. Nothing written.');
    process.exit(1);
  }

  const svg = await QR.toString(URL_, { ...opts, type: 'svg' });
  fs.writeFileSync(path.join(ROOT, 'ikan', 'qr-register.svg'), svg);
  fs.writeFileSync(path.join(ROOT, 'ikan', 'qr-register.png'), png);

  console.log('ikan/qr-register.svg and .png written.');
  console.log('Encodes: ' + URL_);
  console.log('Verified by decoding the rendered pixels back to that string.');
}

main().catch(e => { console.error(e); process.exit(1); });
