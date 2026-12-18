// Generates public/icon-192.png and public/icon-512.png (MediIQ app icon)
// with a tiny built-in PNG encoder — no image dependencies needed.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const crcTable = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(size, pixel) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  let o = 0;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixel(x / size, y / size);
      raw[o++] = r; raw[o++] = g; raw[o++] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const inRounded = (x, y, x0, y0, x1, y1, r) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r || (x >= x0 + r && x <= x1 - r) || (y >= y0 + r && y <= y1 - r);
};
const distSeg = (x, y, x1, y1, x2, y2) => {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
};
const pulse = [[0.35,0.5],[0.44,0.5],[0.478,0.42],[0.532,0.576],[0.566,0.5],[0.65,0.5]];
function pixel(x, y) {
  // teal gradient background
  let r = Math.round(13 - 5 * y), g = Math.round(148 - 43 * y), b = Math.round(136 - 16 * y);
  if (inRounded(x, y, 0.227, 0.227, 0.773, 0.773, 0.146)) { r = 255; g = 255; b = 255; }
  const cross = inRounded(x, y, 0.398, 0.29, 0.602, 0.71, 0.044) || inRounded(x, y, 0.29, 0.398, 0.71, 0.602, 0.044);
  if (cross) { r = 13; g = 148; b = 136; }
  for (let i = 0; i < pulse.length - 1; i++) {
    if (distSeg(x, y, ...pulse[i], ...pulse[i + 1]) < 0.017) { r = 255; g = 255; b = 255; }
  }
  return [r, g, b];
}
for (const size of [192, 512]) {
  writeFileSync(new URL(`../public/icon-${size}.png`, import.meta.url), encodePng(size, pixel));
  console.log(`generated icon-${size}.png`);
}
