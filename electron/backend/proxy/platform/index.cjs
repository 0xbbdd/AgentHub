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

const isElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

const impl = isElectron ? require("./electron.cjs") : require("./node.cjs");

const REQUIRED_PLATFORM_METHODS = ["emit", "onEmit", "getDataDir", "solveCaptcha", "version", "log", "openExternal", "openPath"];
for (const m of REQUIRED_PLATFORM_METHODS) {
  if (typeof impl[m] !== "function") {
    throw new Error(`平台实现（${isElectron ? "electron" : "node"}）缺少必需方法 ${m}()`);
  }
}

module.exports = {
  isElectron,
  form: () => (isElectron ? "electron" : "node"),
  emit: impl.emit,
  onEmit: impl.onEmit,
  getDataDir: impl.getDataDir,
  solveCaptcha: impl.solveCaptcha,
  version: impl.version,
  log: impl.log,
  openExternal: impl.openExternal,
  openPath: impl.openPath,
};
