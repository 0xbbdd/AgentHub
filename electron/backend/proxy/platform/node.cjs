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

let redact = (s) => String(s);
try { redact = require("../redact.cjs").redact; } catch {   }

function log(level, msg, meta) {
  const text = meta === undefined ? String(msg) : `${msg} ${JSON.stringify(meta)}`;
  (console[level] || console.log)(redact(text));
}


const REQUEST_LOG_SAMPLE = 0.05;


const emitListeners = new Set();
function onEmit(fn) {
  emitListeners.add(fn);
  return () => emitListeners.delete(fn);
}

module.exports = {
  emit(payload) {
    const t = payload && payload.type;
    if (!t) return;
    if (t !== "request" || Math.random() < REQUEST_LOG_SAMPLE) log("log", `[gateway] ${t}`, payload);
    for (const fn of emitListeners) {
      try {
        fn(payload);
      } catch {

      }
    }
  },

  onEmit,

  getDataDir() {
    return require("../../config.cjs").dataDir();
  },

  solveCaptcha() {
    return Promise.resolve({
      ok: false,
      needCaptcha: true,
      message: "无图形环境无法过人机校验；请在桌面版号池页手动领取（账号经号池同步过来）",
    });
  },

  version() {

    try { return require("../../../../package.json").version || ""; } catch { return ""; }
  },

  log,


  openExternal() { return Promise.resolve(); },
  openPath() { return Promise.resolve(); },
};
