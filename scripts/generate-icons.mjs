// Generates the PWA icons into web/public/icons using only built-in modules.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web/public/icons');
const BG = [0x0e, 0x14, 0x11];
const BALL = [0x4a, 0xde, 0x80];
const SEAM = [0x0e, 0x14, 0x11];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, radiusRatio) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const c = size / 2;
  const r = size * radiusRatio;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - c;
      const dy = y + 0.5 - c;
      const d = Math.hypot(dx, dy);
      let col = BG;
      if (d <= r) {
        col = BALL;
        // a curved seam: thin band along a shifted circle
        const seam = Math.abs(Math.hypot(dx + r * 1.1, dy) - r * 1.1);
        if (seam < size * 0.012) col = SEAM;
      }
      const i = y * (size * 3 + 1) + 1 + x * 3;
      raw[i] = col[0];
      raw[i + 1] = col[1];
      raw[i + 2] = col[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, 'icon-192.png'), png(192, 0.38));
writeFileSync(path.join(out, 'icon-512.png'), png(512, 0.38));
// Maskable: content stays inside the central 80% safe zone.
writeFileSync(path.join(out, 'icon-maskable-512.png'), png(512, 0.3));
console.log('icons written to', out);
