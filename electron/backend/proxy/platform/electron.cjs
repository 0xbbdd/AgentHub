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


const emitListeners = new Set();
function onEmit(fn) {
  emitListeners.add(fn);
  return () => emitListeners.delete(fn);
}

module.exports = {

  emit(payload) {
    try {
      const { BrowserWindow } = require("electron");
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send("app:event", { event: "proxy", ...payload });
      }
    } catch {   }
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


  solveCaptcha(cfg, opts) {
    return require("../zcodeCapture.cjs").solveCaptcha(cfg, opts);
  },

  version() {
    try { return require("electron").app.getVersion(); } catch { return ""; }
  },

  log(level, msg, meta) {
    const text = meta === undefined ? String(msg) : `${msg} ${JSON.stringify(meta)}`;
    let line = text;
    try { line = require("../redact.cjs").redact(text); } catch {   }
    (console[level] || console.log)(line);
  },

  openExternal(url) {
    return require("electron").shell.openExternal(String(url)).catch(() => {});
  },

  openPath(p) {
    return require("electron").shell.openPath(String(p)).catch(() => {});
  },
};
