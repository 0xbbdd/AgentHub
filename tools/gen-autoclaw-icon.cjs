/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-22
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */

"use strict";
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const SIZE = 256;
const TEAL = [36, 158, 186, 255];
const TEAL_DEEP = [24, 122, 148, 255];
const BADGE_BG = [30, 41, 59, 235];
const BADGE_FG = [255, 255, 255, 255];


const GLYPHS = {
  C: ["011", "100", "100", "100", "011"],
  N: ["1001", "1101", "1011", "1001", "1001"],
  I: ["111", "010", "010", "010", "111"],
  T: ["111", "010", "010", "010", "010"],
  L: ["100", "100", "100", "100", "111"],
};

function inCircle(px, py, cx, cy, r) {
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}


function inRoundedRect(px, py, x, y, w, h, r) {
  if (px < x || px > x + w || py < y || py > y + h) return false;
  const cx = Math.max(x + r, Math.min(px, x + w - r));
  const cy = Math.max(y + r, Math.min(py, y + h - r));
  if ((px - cx) ** 2 + (py - cy) ** 2 <= r * r) return true;
  return px >= x + r && px <= x + w - r;
}


function render(badge) {
  const out = Buffer.alloc(SIZE * SIZE * 4, 0);
  const toe = [
    { cx: 84, cy: 86, r: 30 },
    { cx: 128, cy: 66, r: 32 },
    { cx: 172, cy: 86, r: 30 },
  ];
  const palm = { cx: 128, cy: 158, rx: 64, ry: 54 };
  const badgeW = badge ? 14 + String(badge).length * 4 * 4 : 0;
  const badgeH = 5 * 4 + 12;
  const badgeX = SIZE - badgeW - 10;
  const badgeY = SIZE - badgeH - 10;
  const glyphScale = 4;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let acc = [0, 0, 0, 0];
      let samples = 0;
      for (let sy = 0; sy < 3; sy++) {
        for (let sx = 0; sx < 3; sx++) {
          const px = x + (sx + 0.5) / 3;
          const py = y + (sy + 0.5) / 3;
          samples += 1;
          let color = null;
          for (const t of toe) {
            if (inCircle(px, py, t.cx, t.cy, t.r)) color = TEAL;
          }
          if (((px - palm.cx) / palm.rx) ** 2 + ((py - palm.cy) / palm.ry) ** 2 <= 1) color = TEAL;

          for (const t of toe) {
            if (inCircle(px, py, t.cx, t.cy - 2, t.r * 0.55)) color = TEAL_DEEP;
          }
          if (((px - palm.cx) / (palm.rx * 0.6)) ** 2 + (((py - palm.cy) - 8) / (palm.ry * 0.55)) ** 2 <= 1) color = TEAL_DEEP;
          if (badge && inRoundedRect(px, py, badgeX, badgeY, badgeW, badgeH, 8)) color = BADGE_BG;
          if (badge) {

            const gx = Math.floor((px - badgeX - 7) / glyphScale);
            const gy = Math.floor((py - badgeY - 6) / glyphScale);
            if (gy >= 0 && gy < 5) {
              let cursor = 0;
              for (const ch of String(badge)) {
                const rows = GLYPHS[ch];
                if (gx >= cursor && gx < cursor + rows[0].length && rows[gy][gx - cursor] === "1") color = BADGE_FG;
                cursor += rows[0].length + 1;
              }
            }
          }
          if (color) acc = acc.map((v, i) => v + color[i]);
        }
      }
      const offset = (y * SIZE + x) * 4;
      out[offset] = Math.round(acc[0] / samples);
      out[offset + 1] = Math.round(acc[1] / samples);
      out[offset + 2] = Math.round(acc[2] / samples);
      out[offset + 3] = Math.round(acc[3] / samples);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) table[n] = c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const dir = path.join(__dirname, "..", "src", "assets", "channels");
fs.writeFileSync(path.join(dir, "autoclaw.png"), encodePng(render("CN"), SIZE));
fs.writeFileSync(path.join(dir, "autoclaw_intl.png"), encodePng(render("INTL"), SIZE));
console.log("AutoClaw 图标已生成：autoclaw.png / autoclaw_intl.png");
