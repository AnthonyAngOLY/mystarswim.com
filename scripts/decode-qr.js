#!/usr/bin/env node
// Read a QR back out of a PNG and say what it holds.
//
// This exists because the DuitNow code is the one piece of artwork in
// this repository whose CONTENT matters more than its appearance. A
// crop, a resize, a recolour or a logo dropped in the middle can leave
// a picture that still looks like a QR and no longer pays Star Swim --
// and nothing about the image would tell you. So: decode the finished
// file and compare what comes out against what went in.
//
//   node scripts/decode-qr.js ikan/duitnow-qr.png
//
// It also parses the EMVCo payload and recomputes the checksum, which
// is what proves the payload is intact rather than merely readable.
const fs = require('fs');
const { PNG } = require('pngjs');
const jsQR = require('jsqr');

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/decode-qr.js <file.png>'); process.exit(2); }
const png = PNG.sync.read(fs.readFileSync(file));
const found = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
if (!found) { console.error('No QR could be read from ' + file); process.exit(1); }

const data = found.data;
console.log('file    ' + file + '  (' + png.width + 'x' + png.height + ')');
console.log('chars   ' + data.length);
console.log('sha256  ' + require('crypto').createHash('sha256').update(data, 'utf8').digest('hex'));

if (!/^000201|^0002/.test(data)) { console.log('data    ' + data); process.exit(0); }

const NAMES = { '00': 'Payload Format Indicator', '01': 'Point of Initiation',
  '52': 'Merchant Category Code', '53': 'Transaction Currency', '54': 'Transaction Amount',
  '58': 'Country Code', '59': 'Merchant Name', '60': 'Merchant City', '61': 'Postal Code',
  '62': 'Additional Data', '63': 'CRC' };
function tlv(s) {
  const out = []; let i = 0;
  while (i + 4 <= s.length) {
    const tag = s.slice(i, i + 2), len = parseInt(s.slice(i + 2, i + 4), 10);
    if (!Number.isFinite(len)) break;
    out.push({ tag, val: s.slice(i + 4, i + 4 + len) });
    i += 4 + len;
  }
  return out;
}
function crc16(str) {                       // CRC-16/CCITT-FALSE
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++)
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
console.log('');
for (const f of tlv(data)) {
  const label = NAMES[f.tag] || (f.tag >= '26' && f.tag <= '51' ? 'Merchant Account Info' : 'tag ' + f.tag);
  console.log('  ' + f.tag + '  ' + label.padEnd(24) + ' ' + JSON.stringify(f.val));
  if ((f.tag >= '26' && f.tag <= '51') || f.tag === '62')
    for (const g of tlv(f.val))
      console.log('      ' + g.tag + ' ' + ' '.repeat(25) + ' ' + JSON.stringify(g.val));
}
const ok = crc16(data.slice(0, -4)) === data.slice(-4);
console.log('\nchecksum ' + (ok ? 'VALID' : 'MISMATCH — the payload is damaged'));
process.exit(ok ? 0 : 1);
