#!/usr/bin/env node
'use strict';

/**
 * Generates the PWA icons without any image dependency.
 *
 *   node scripts/make-pwa-icons.js
 *
 * Writes into pwa/public:
 *   icon-192.png, icon-512.png          (rounded, transparent corners)
 *   icon-maskable-512.png               (full bleed, mark inside the safe zone)
 *   icon.svg                            (same artwork as vectors)
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'pwa', 'public');

/* ---------- PNG writer ---------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------- shape tests (unit coordinates, 0..1) ---------- */

function inRoundedSquare(u, v, radius) {
  const x = Math.min(u, 1 - u);
  const y = Math.min(v, 1 - v);
  if (x >= radius || y >= radius) return true;
  const dx = radius - x;
  const dy = radius - y;
  return dx * dx + dy * dy <= radius * radius;
}

function inRing(u, v, r, thickness) {
  const dx = u - 0.5;
  const dy = v - 0.5;
  const d = Math.sqrt(dx * dx + dy * dy);
  return Math.abs(d - r) <= thickness / 2;
}

function inArrow(u, v) {
  // shaft
  if (v >= 0.487 && v <= 0.513 && u >= 0.25 && u <= 0.67) return true;
  // head: triangle pointing right, kept inside the ring (0.20 .. 0.80)
  if (u >= 0.60 && u <= 0.73) {
    const half = 0.088 * ((0.73 - u) / 0.13);
    return Math.abs(v - 0.5) <= half;
  }
  return false;
}

/* ---------- rendering ---------- */

const BG_TOP = [14, 21, 32];
const BG_BOTTOM = [6, 9, 14];
const RING = [34, 211, 238];
const ARROW = [240, 171, 252];

function render(size, { maskable }) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 3; // 3x3 supersampling
  const radius = maskable ? 0.0 : 0.22;
  const scale = maskable ? 0.78 : 1.0;
  const offset = (1 - scale) / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bgHits = 0;
      let ringHits = 0;
      let arrowHits = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u0 = (x + (sx + 0.5) / ss) / size;
          const v0 = (y + (sy + 0.5) / ss) / size;

          if (!maskable && !inRoundedSquare(u0, v0, radius)) continue;
          bgHits++;

          const u = (u0 - offset) / scale;
          const v = (v0 - offset) / scale;

          if (inRing(u, v, 0.30, 0.052)) ringHits++;
          else if (inArrow(u, v)) arrowHits++;
        }
      }

      const total = ss * ss;
      const idx = (y * size + x) * 4;

      if (bgHits === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        continue;
      }

      const t = y / (size - 1);
      let r = BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t;
      let g = BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t;
      let b = BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t;

      if (ringHits > 0) {
        const a = ringHits / total;
        r = r * (1 - a) + RING[0] * a;
        g = g * (1 - a) + RING[1] * a;
        b = b * (1 - a) + RING[2] * a;
      }

      if (arrowHits > 0) {
        const a = arrowHits / total;
        r = r * (1 - a) + ARROW[0] * a;
        g = g * (1 - a) + ARROW[1] * a;
        b = b * (1 - a) + ARROW[2] * a;
      }

      rgba[idx] = Math.round(r);
      rgba[idx + 1] = Math.round(g);
      rgba[idx + 2] = Math.round(b);
      rgba[idx + 3] = Math.round((bgHits / total) * 255);
    }
  }

  return encodePng(size, size, rgba);
}

/* ---------- svg twin ---------- */

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="Gemini Bridge">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0e1520"/>
      <stop offset="1" stop-color="#06090e"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="512" height="512" rx="112" fill="url(#bg)"/>
  <circle cx="256" cy="256" r="154" fill="none" stroke="#22d3ee" stroke-width="26"/>
  <path d="M128 256h215" stroke="#f0abfc" stroke-width="14" stroke-linecap="round"/>
  <path d="M310 211l66 45-66 45z" fill="#f0abfc"/>
</svg>
`;

/* ---------- main ---------- */

fs.mkdirSync(OUT_DIR, { recursive: true });

const jobs = [
  ['icon-192.png', 192, { maskable: false }],
  ['icon-512.png', 512, { maskable: false }],
  ['icon-maskable-512.png', 512, { maskable: true }]
];

for (const [name, size, opts] of jobs) {
  const png = render(size, opts);
  fs.writeFileSync(path.join(OUT_DIR, name), png);
  console.log(`wrote ${name} (${size}x${size}, ${png.length} bytes)`);
}

fs.writeFileSync(path.join(OUT_DIR, 'icon.svg'), SVG, 'utf8');
console.log('wrote icon.svg');
