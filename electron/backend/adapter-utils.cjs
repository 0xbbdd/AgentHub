// 用量适配器共用基础工具：消除各适配器间重复的 homeDir / num / toMs / localDateStr
"use strict";
const { homeDir } = require("./platform/paths.cjs");

/** 非负有限数字，非法或 <= 0 返回 0 */
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 非负整数（向下取整），非法或 <= 0 返回 0 */
function intNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 时间戳兼容读取：epoch 秒（<1e12）/ epoch 毫秒 / ISO 字符串；非法返回 null */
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

/** 本地时区 YYYY-MM-DD */
function localDateStr(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

module.exports = { homeDir, num, intNum, toMs, localDateStr };
