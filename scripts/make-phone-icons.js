#!/usr/bin/env node
'use strict';
// Draws the phone app's PNG icons (src/ui/phone/icons/*.png) with node only: the same orb as icons/icon.svg, rasterised by hand
// (4x4 supersampling) and written with zlib. Android needs PNGs to install a web app; no image package is needed for this.
//   node scripts/make-phone-icons.js
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT = path.join(__dirname, '..', 'src', 'ui', 'phone', 'icons');
const CYAN = [63, 215, 255], GOLD = [255, 181, 71], CORE = [232, 252, 255];

function crc32(buf) {
  let c, crc = ~0;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
// one sample in the 512-unit design space (u, v); returns [r, g, b, a] in 0..255 / 0..1
function sample(u, v, { rounded, scale }) {
  // shrink the orb for the maskable icon (safe zone is the inner 80%)
  const cx = 256, cy = 256;
  const x = cx + (u - cx) / scale, y = cy + (v - cy) / scale;
  // background: rounded square or full bleed
  if (rounded) {
    const r = 112, dx = Math.max(Math.abs(u - 256) - (256 - r), 0), dy = Math.max(Math.abs(v - 256) - (256 - r), 0);
    if (dx * dx + dy * dy > r * r) return [0, 0, 0, 0];
  }
  const dBg = Math.min(1, Math.hypot(u - 256, v - 205) / 384);
  let col = mix([6, 43, 66], [2, 9, 16], dBg);
  const d = Math.hypot(x - cx, y - cy);
  const ang = Math.atan2(y - cy, x - cx);   // -pi..pi, 0 = right, -pi/2 = up
  const ring = (radius, w, color, alpha) => { if (Math.abs(d - radius) <= w / 2) col = mix(col, color, alpha); };
  ring(168, 6, CYAN, 0.35);
  if (Math.abs(d - 126) <= 3) { const seg = ((ang + Math.PI) * 126) % 32; if (seg < 18) col = mix(col, CYAN, 0.6); }
  // arc from straight up clockwise to the right: angles -pi/2..0
  if (Math.abs(d - 152) <= 7 && ang >= -Math.PI / 2 && ang <= 0) col = mix(col, CYAN, 1);
  // gold arc from straight down clockwise to the left: pi/2..pi
  if (Math.abs(d - 96) <= 5 && ang >= Math.PI / 2 && ang <= Math.PI) col = mix(col, GOLD, 0.85);
  // glow and core
  const glow = Math.max(0, 1 - d / 150);
  col = mix(col, CYAN, 0.25 * glow * glow);
  if (d <= 70) { const t = d / 70; col = t < 0.45 ? mix(CORE, CYAN, t / 0.45) : mix(col, CYAN, 1 - (t - 0.45) / 0.55); }
  return [...col, 1];
}

function render(size, opts) {
  const out = Buffer.alloc(size * size * 4);
  const S = 4, k = 512 / size;
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const [cr, cg, cb, ca] = sample((px + (sx + 0.5) / S) * k, (py + (sy + 0.5) / S) * k, opts);
      r += cr * ca; g += cg * ca; b += cb * ca; a += ca;
    }
    const i = (py * size + px) * 4;
    out[i] = a ? Math.round(r / a) : 0; out[i + 1] = a ? Math.round(g / a) : 0; out[i + 2] = a ? Math.round(b / a) : 0; out[i + 3] = Math.round((a / (S * S)) * 255);
  }
  return png(size, out);
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'icon-192.png'), render(192, { rounded: true, scale: 1 }));
fs.writeFileSync(path.join(OUT, 'icon-512.png'), render(512, { rounded: true, scale: 1 }));
fs.writeFileSync(path.join(OUT, 'maskable-512.png'), render(512, { rounded: false, scale: 1.25 }));
console.log(`icons written to ${OUT}`);
