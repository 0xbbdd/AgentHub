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
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function rmTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    return true;
  } catch {
    return false;
  }
}

function sweepStale(prefix, except) {
  let entries;
  try {
    entries = fs.readdirSync(os.tmpdir(), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith(prefix)) continue;
    const dir = path.join(os.tmpdir(), e.name);
    if (dir === except) continue;
    if (rmTempDir(dir)) pendingExitCleanup.delete(dir);
  }
}

const pendingExitCleanup = new Set();
let exitHookRegistered = false;

function registerExitCleanup(dir) {
  pendingExitCleanup.add(dir);
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("exit", () => {
    for (const d of pendingExitCleanup) rmTempDir(d);
    pendingExitCleanup.clear();
  });
}

function openReadOnly(file, tmpPrefix) {
  try {
    return new DatabaseSync(file, { readOnly: true });
  } catch {
    const tmp = path.join(os.tmpdir(), `${tmpPrefix}${process.pid}-${Date.now()}`);
    fs.mkdirSync(tmp, { recursive: true });


    sweepStale(tmpPrefix, tmp);

    registerExitCleanup(tmp);
    try {
      const base = path.basename(file);
      for (const ext of ["", "-wal", "-shm"]) {
        const src = file + ext;
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, base + ext));
      }

      return new DatabaseSync(path.join(tmp, base), { readOnly: true });
    } catch (e) {

      rmTempDir(tmp);
      pendingExitCleanup.delete(tmp);
      throw e;
    }
  }
}

module.exports = { rmTempDir, sweepStale, openReadOnly };