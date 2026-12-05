'use strict';
// Builds src/ui/phone/globe-earth.png, the phone app's light globe texture (Phase 5): a 1024x512 equirectangular grey map, one byte a pixel,
// sea level at 128 (above: land height, below: ocean depth; lakes are shallow water). Made from jarvis-desktop's own generated
// wallpaper/earth-maps.js (Terrarium elevation + Natural Earth), so nothing is downloaded here.
//   node scripts/make-phone-globe.js <path to jarvis-desktop/wallpaper/earth-maps.js>
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const W = 1024, H = 512, SEA = 128, LAKE = 124;

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a png');
  let pos = 8, width = 0, height = 0, ch = 0;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), d = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = d.readUInt32BE(0); height = d.readUInt32BE(4);
      ch = { 0: 1, 2: 3, 6: 4 }[d[9]];
      if (d[8] !== 8 || !ch || d[12]) throw new Error('unsupported png');
    } else if (type === 'IDAT') idat.push(d);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = width * ch, out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], row = y * stride, src = y * (stride + 1) + 1;
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? out[row + i - ch] : 0, b = y ? out[row - stride + i] : 0, c = y && i >= ch ? out[row - stride + i - ch] : 0;
      let v = raw[src + i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[row + i] = v & 255;
    }
  }
  return { width, height, ch, data: out };
}

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodeGrey(w, h, px) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 1;   // Sub filter: neighbouring heights are close, so it packs well
    for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = (px[y * w + x] - (x ? px[y * w + x - 1] : 0)) & 255;
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function build(src) {
  const js = fs.readFileSync(src, 'utf8');
  const m = /rgb:'data:image\/png;base64,([A-Za-z0-9+/=]+)'/.exec(js);
  if (!m) throw new Error('no earth map in ' + src);
  const img = decodePng(Buffer.from(m[1], 'base64'));
  const sx = img.width / W, sy = img.height / H, out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sum = 0, n = 0, lake = 0;
    for (let j = Math.floor(y * sy); j < Math.floor((y + 1) * sy); j++) for (let i = Math.floor(x * sx); i < Math.floor((x + 1) * sx); i++) {
      const k = (j * img.width + i) * img.ch;
      sum += img.data[k]; n++;
      if (img.ch >= 3 && img.data[k + 1] === 255) lake++;
    }
    const v = Math.round(sum / n);
    out[y * W + x] = lake * 2 > n && v >= SEA ? LAKE : v;
  }
  return encodeGrey(W, H, out);
}

if (require.main === module) {
  const src = process.argv[2];
  if (!src) { console.error('usage: node scripts/make-phone-globe.js <jarvis-desktop/wallpaper/earth-maps.js>'); process.exit(1); }
  const png = build(path.resolve(src));
  const dest = path.join(__dirname, '..', 'src', 'ui', 'phone', 'globe-earth.png');
  fs.writeFileSync(dest, png);
  console.log(`globe-earth.png: ${W}x${H}, ${(png.length / 1024).toFixed(0)} KB`);
}

module.exports = { build, decodePng, encodeGrey, W, H, SEA, LAKE };
