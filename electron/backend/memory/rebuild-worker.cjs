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
const os = require("node:os");
const { sleepSync } = require("./store.cjs");

const WORKER_BOOT = `
const { parentPort, workerData } = require("node:worker_threads");
const path = require("node:path");
try {
  const { MemoryService } = require(workerData.entryPath);
  const dir = path.dirname(workerData.entryPath);
  const { MemoryIndex } = require(path.join(dir, "indexer.cjs"));
  const { MemorySearch } = require(path.join(dir, "search.cjs"));
  const { MemoryConfig } = require(path.join(dir, "config.cjs"));
  const cfg = new MemoryConfig(workerData.root);
  const svc = new MemoryService(workerData.root, cfg, { deviceId: workerData.deviceId || "rebuild-worker" });
  // 索引指向旁路库：旁路库是主库的文件副本，自带既有行与 meta，rebuildIndex 的 legacy 继承照常生效
  svc.index = new MemoryIndex(workerData.sidecar);
  svc.index.open();
  svc.search = new MemorySearch(svc.index, workerData.root);
  const t0 = Date.now();
  const r = svc.rebuildIndex((p) => {
    // 进度回传：主进程据此刷新进度条（不阻塞，纯消息）
    try { parentPort.postMessage({ type: "progress", done: p.done, total: p.total }); } catch {}
  });
  svc.index.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  svc.index.db.close();
  parentPort.postMessage({ type: "done", ok: true, tookMs: Date.now() - t0, files: r.files, failed: r.failed });
} catch (e) {
  parentPort.postMessage({ type: "done", ok: false, error: String((e && e.message) || e) });
}
`;


function prepareWorkerDir(servicePath) {
  const srcDir = path.dirname(servicePath);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-memory-rebuild-"));
  try {
    for (const f of fs.readdirSync(srcDir)) {
      if (!f.endsWith(".cjs")) continue;
      fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(srcDir, f)));
    }
  } catch (e) {
    cleanupWorkerDir(dir);
    throw e;
  }
  return dir;
}

function cleanupWorkerDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {   }
}


function rebuildInWorker({ servicePath, root, sidecar, deviceId, onProgress, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let worker;
    let timer = null;
    let settled = false;
    let workerDir = null;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { if (worker) worker.terminate(); } catch {}
      if (workerDir) cleanupWorkerDir(workerDir);
      err ? reject(err) : resolve(val);
    };
    try {
      workerDir = prepareWorkerDir(servicePath);
      const { Worker } = require("node:worker_threads");
      worker = new Worker(WORKER_BOOT, {
        eval: true,
        workerData: { entryPath: path.join(workerDir, "service.cjs"), root, sidecar, deviceId },
      });
    } catch (e) {
      done(new Error(`重建工作线程启动失败：${String((e && e.message) || e)}`));
      return;
    }

    const limit = Number(timeoutMs || 0) > 0 ? Number(timeoutMs) : 30 * 60 * 1000;
    timer = setTimeout(() => done(new Error(`重建工作线程超时（${Math.round(limit / 60000)} 分钟）已中止`)), limit);
    worker.on("message", (m) => {
      if (!m) return;
      if (m.type === "progress") { if (typeof onProgress === "function") onProgress(m); return; }
      if (m.type === "done") {
        if (m.ok) done(null, { files: m.files, failed: m.failed || [], tookMs: m.tookMs });
        else done(new Error(m.error || "重建工作线程失败"));
      }
    });
    worker.on("error", (e) => done(new Error(`重建工作线程出错：${String((e && e.message) || e)}`)));

    worker.on("exit", (code) => { if (!settled) done(new Error(`重建工作线程提前退出（code ${code}，未返回结果）`)); });
  });
}


function snapshotDb(mainDbFile, sidecarFile) {
  fs.mkdirSync(path.dirname(sidecarFile), { recursive: true });

  for (const suffix of ["", "-wal", "-shm"]) {
    try { fs.rmSync(sidecarFile + suffix, { force: true }); } catch {}
  }
  fs.copyFileSync(mainDbFile, sidecarFile);
}

function checkpointWithRetry(db, attempts = 3) {
  for (let i = 0; i < attempts; i++) {
    let busy = 1;
    try {
      const row = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
      busy = row ? Number(row.busy == null ? 0 : row.busy) : 1;
    } catch { busy = 1; }
    if (!busy) return true;
    if (i < attempts - 1) sleepSync(250);
  }
  return false;
}

module.exports = { rebuildInWorker, snapshotDb, checkpointWithRetry, cleanupWorkerDir };
