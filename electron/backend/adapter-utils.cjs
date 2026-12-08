
"use strict";
const { homeDir } = require("./platform/paths.cjs");


function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}


function intNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}


function toMs(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") {
    if (!Number.isFinite(v) || v <= 0) return null;
    return v < 1e12 ? Math.floor(v * 1000) : Math.floor(v);
  }
  const s = String(v).trim();
  if (!s) return null;
  const n = Number(s);
  if (Number.isFinite(n) && n > 0) {
    return n < 1e12 ? Math.floor(n * 1000) : Math.floor(n);
  }
  const iso = Date.parse(s);
  return Number.isFinite(iso) && iso > 0 ? iso : null;
}


function localDateStr(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

module.exports = { homeDir, num, intNum, toMs, localDateStr };
