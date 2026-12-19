// 產生 PWA 圖示（不需任何套件）：深色底、紅色圓角方塊、白色播放三角形。
import fs from 'node:fs';
import zlib from 'node:zlib';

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
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x + 0.5, y + 0.5, size);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const BG = [20, 22, 28, 255], RED = [232, 68, 90, 255], WHITE = [255, 255, 255, 255];
function inRoundRect(x, y, x0, y0, x1, y1, r) {
  const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function inTriangle(x, y, s, scale) {
  // 指向右的三角形，置中
  const c = s / 2, h = s * 0.2 * scale;
  const ax = c - h * 0.8, ay = c - h, bx = c - h * 0.8, by = c + h, px = c + h * 1.1, py = c;
  const d = (x1, y1, x2, y2, x3, y3) => (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3);
  const d1 = d(x, y, ax, ay, bx, by), d2 = d(x, y, bx, by, px, py), d3 = d(x, y, px, py, ax, ay);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}
function icon(maskable) {
  return (x, y, s) => {
    const pad = maskable ? s * 0.2 : s * 0.1;
    if (inTriangle(x, y, s, maskable ? 0.8 : 1)) return WHITE;
    if (inRoundRect(x, y, pad, pad, s - pad, s - pad, s * 0.16)) return RED;
    return maskable ? BG : [0, 0, 0, 0];
  };
}
fs.mkdirSync('web/icons', { recursive: true });
fs.writeFileSync('web/icons/icon-192.png', png(192, icon(false)));
fs.writeFileSync('web/icons/icon-512.png', png(512, icon(false)));
fs.writeFileSync('web/icons/icon-maskable-512.png', png(512, icon(true)));
console.log('icons written');
