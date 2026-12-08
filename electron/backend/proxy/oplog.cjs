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
const store = require("./store.cjs");
const { redact } = require("./redact.cjs");

function log(level, op, message, extra) {
  try {
    store.insertOpLog({
      level,
      op,
      message: redact(message),
      channel: (extra && extra.channel) || "",
      target: redact((extra && extra.target) || ""),
      detail: redact((extra && extra.detail) || ""),
    });
  } catch {   }
}


function list(filter) {
  try {
    return store.listOpLogs(filter || {});
  } catch {
    return { rows: [], total: 0 };
  }
}


function listOps() {
  try {
    return store.listOpLogOps();
  } catch {
    return [];
  }
}


function exportRows(filter) {
  try {
    return store.exportOpLogRows(filter || {});
  } catch {
    return [];
  }
}

module.exports = { log, list, listOps, exportRows };
