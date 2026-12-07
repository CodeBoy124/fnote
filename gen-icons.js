// One-off generator for fnote's PWA icons: rounded accent square with a
// hand-drawn "f" stroke. Run with: node gen-icons.js
const zlib = require('zlib');
const fs = require('fs');

const BG = [74, 111, 165];   // #4a6fa5 (accent)
const INK = [255, 255, 255];

// --- minimal PNG encoder (8-bit RGBA) --------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- drawing helpers --------------------------------------------------------
function distToSegmentSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  const ex = x1 + t * dx - px, ey = y1 + t * dy - py;
  return ex * ex + ey * ey;
}

function makeIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const half = size / 2;
  const radius = size * 0.2;          // rounded-corner radius
  const strokeW = size * 0.09;        // pen stroke width

  // "f": vertical stroke with a hook, plus a crossbar (fits the maskable
  // safe zone: everything within the central 80%).
  const segs = [
    [0.56 * size, 0.20 * size, 0.44 * size, 0.20 * size], // top hook
    [0.44 * size, 0.20 * size, 0.44 * size, 0.78 * size], // vertical
    [0.28 * size, 0.52 * size, 0.68 * size, 0.52 * size], // crossbar
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      // Rounded square: inside if within the rounded-rect.
      const cx = Math.max(Math.abs(x - half + 0.5) - (half - radius), 0);
      const cy = Math.max(Math.abs(y - half + 0.5) - (half - radius), 0);
      const inside = cx * cx + cy * cy <= radius * radius;
      if (!inside) continue;

      let color = BG;
      for (const [x1, y1, x2, y2] of segs) {
        if (distToSegmentSq(x + 0.5, y + 0.5, x1, y1, x2, y2) <= (strokeW / 2) ** 2) {
          color = INK;
          break;
        }
      }
      rgba[i] = color[0];
      rgba[i + 1] = color[1];
      rgba[i + 2] = color[2];
      rgba[i + 3] = 255;
    }
  }
  return encodePng(size, rgba);
}

fs.writeFileSync('icon-192.png', makeIcon(192));
fs.writeFileSync('icon-512.png', makeIcon(512));
console.log('icons written');
