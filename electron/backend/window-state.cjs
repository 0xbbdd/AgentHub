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


const MIN_VISIBLE = 80;

const MIN_W = 920;
const MIN_H = 640;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

function statePath(dataDir) {
  return path.join(dataDir, "window-state.json");
}


function load(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(statePath(dataDir), "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return raw;
  } catch {
    return {};
  }
}


function save(dataDir, state) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const p = statePath(dataDir);
    const tmp = `${p}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmp, p);
    return true;
  } catch {
    return false;
  }
}


function pickState(input) {
  const it = input || {};
  const out = {};
  const b = it.bounds;
  if (b && typeof b === "object") {
    const w = Math.round(Number(b.width));
    const h = Math.round(Number(b.height));
    if (isNum(w) && isNum(h)) {
      out.bounds = { width: w, height: h };
      if (isNum(b.x) && isNum(b.y)) {
        out.bounds.x = Math.round(b.x);
        out.bounds.y = Math.round(b.y);
      }
    }
  }
  if (it.maximized === true) out.maximized = true;
  return out;
}

function clampBounds(bounds, displays, fallback) {
  const fb = fallback || { width: 1280, height: 820 };
  const list = (Array.isArray(displays) ? displays : []).filter(
    (d) => d && d.workArea && isNum(d.workArea.width) && isNum(d.workArea.height) && d.workArea.width > 0 && d.workArea.height > 0
  );
  if (!list.length) {
    return { width: fb.width, height: fb.height, adjusted: true, reason: "no-display" };
  }
  const primary = list[0];
  const b = bounds || {};

  const wantW = isNum(b.width) ? Math.round(b.width) : fb.width;
  const wantH = isNum(b.height) ? Math.round(b.height) : fb.height;
  const width = Math.max(MIN_W, Math.min(wantW, primary.workArea.width));
  const height = Math.max(MIN_H, Math.min(wantH, primary.workArea.height));
  const sizeChanged = width !== wantW || height !== wantH;


  if (!isNum(b.x) || !isNum(b.y)) {
    return { width, height, adjusted: true, reason: "no-position" };
  }
  const x = Math.round(b.x);
  const y = Math.round(b.y);


  const visibleOn = list.some((d) => {
    const wa = d.workArea;
    const ix = Math.min(x + width, wa.x + wa.width) - Math.max(x, wa.x);
    const iy = Math.min(y + height, wa.y + wa.height) - Math.max(y, wa.y);
    return ix >= MIN_VISIBLE && iy >= MIN_VISIBLE;
  });
  if (visibleOn) return { x, y, width, height, adjusted: sizeChanged, reason: sizeChanged ? "size-clamped" : "ok" };


  const wa = primary.workArea;
  return {
    x: Math.max(wa.x, Math.min(x, wa.x + wa.width - width)),
    y: Math.max(wa.y, Math.min(y, wa.y + wa.height - height)),
    width,
    height,
    adjusted: true,
    reason: "offscreen",
  };
}

module.exports = { MIN_VISIBLE, MIN_W, MIN_H, statePath, load, save, pickState, clampBounds };
