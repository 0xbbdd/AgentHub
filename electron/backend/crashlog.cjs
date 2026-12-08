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
const { roamingAppData } = require("./platform-paths.cjs");
const { redact } = require("./platform/log-redact.cjs");
const MAX_BYTES = 1024 * 1024;

function logDir() {

  if (process.env.AGENTHUB_CRASHLOG_DIR) return process.env.AGENTHUB_CRASHLOG_DIR;
  let dir = "";
  try {
    const electron = require("electron");
    const app = electron && (electron.app || (electron.default && electron.default.app));
    if (app && typeof app.getPath === "function") dir = app.getPath("userData");
  } catch {   }
  if (!dir) dir = path.join(roamingAppData(), "AgentHub");
  return path.join(dir, "logs");
}

function write(kind, detail) {
  try {
    const dir = logDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "crash.log");
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_BYTES) {


        const keep = MAX_BYTES >> 1;
        const fd = fs.openSync(file, "r");
        try {
          const buf = Buffer.allocUnsafe(keep);
          const read = fs.readSync(fd, buf, 0, keep, st.size - keep);
          const tail = buf.subarray(0, read);
          const nl = tail.indexOf(10);
          fs.writeFileSync(file, nl >= 0 ? tail.subarray(nl + 1) : tail);
        } finally {
          try { fs.closeSync(fd); } catch {   }
        }
      }
    } catch {   }


    let raw = "";
    if (detail != null) {
      if (typeof detail === "string") raw = detail;
      else { try { raw = JSON.stringify(detail); } catch { raw = String(detail); } }
    }
    const text = redact(raw.replace(/\s+/g, " ").trim()).slice(0, 3000);
    fs.appendFileSync(file, `[${new Date().toISOString()}] [pid=${process.pid}] ${kind}${text ? " " + text : ""}\n`);
  } catch {   }
}

module.exports = { write };
