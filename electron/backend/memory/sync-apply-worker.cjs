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

const WORKER_BOOT = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
let store = null;
try {
  const { MemoryStore } = require(workerData.entry);
  store = new MemoryStore(workerData.rootDir);
} catch (e) {
  parentPort.postMessage({ type: "fatal", error: String((e && e.message) || e) });
  process.exit(1);
}
parentPort.on("message", (msg) => {
  if (!msg || msg.type !== "apply") return;
  const applied = [];
  const failed = [];
  for (const job of msg.jobs) {
    try {
      // src：远端解包树里的文件（take-remote 路径）；
      // content：主线程已经算好的文本（daily 三方自动合并路径——合并结果只有主线程能算）
      const text = typeof job.content === "string" ? job.content : fs.readFileSync(job.src, "utf8");
      store.writeAtomic(job.rel, text, { backup: true });
      applied.push({ rel: job.rel, size: Buffer.byteLength(text, "utf8") });
    } catch (e) {
      failed.push({ rel: job.rel, message: String((e && e.message) || e) });
    }
  }
  parentPort.postMessage({ type: "result", id: msg.id, applied, failed });
});
`;

function prepareWorkerDir(srcDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-sync-apply-"));
  try {
    for (const f of fs.readdirSync(srcDir)) {
      if (!f.endsWith(".cjs")) continue;
      fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(srcDir, f)));
    }
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {   }
    throw e;
  }
  return dir;
}

function openApplySession({ rootDir, timeoutMs }) {
  const { Worker } = require("node:worker_threads");
  let workerDir = null;
  let worker = null;
  try {
    workerDir = prepareWorkerDir(__dirname);
    worker = new Worker(WORKER_BOOT, {
      eval: true,
      workerData: { rootDir, entry: path.join(workerDir, "store.cjs") },
    });
  } catch (e) {
    cleanupWorkerDir(workerDir);
    throw e;
  }
  const waiting = new Map();
  let seq = 0;
  let closed = false;
  const failAll = (err) => {
    for (const [, w] of waiting) { clearTimeout(w.timer); w.reject(err); }
    waiting.clear();
  };
  worker.on("message", (m) => {
    if (!m) return;
    if (m.type === "fatal") { failAll(new Error(`同步落地工作线程初始化失败：${m.error || ""}`)); return; }
    if (m.type !== "result") return;
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    clearTimeout(w.timer);
    w.resolve({ applied: m.applied || [], failed: m.failed || [] });
  });
  worker.on("error", (e) => failAll(new Error(`同步落地工作线程出错：${String((e && e.message) || e)}`)));

  worker.on("exit", (code) => {
    closed = true;
    workerDir = cleanupWorkerDir(workerDir);
    if (code !== 0) failAll(new Error(`同步落地工作线程异常退出（code ${code}）`));
  });

  const limit = Number(timeoutMs || 0) > 0 ? Number(timeoutMs) : 5 * 60 * 1000;
  return {
    applyBatch(jobs) {
      if (closed) return Promise.reject(new Error("落地会话已关闭"));
      const id = ++seq;
      return new Promise((resolve, reject) => {

        const timer = setTimeout(() => {
          waiting.delete(id);
          closed = true;
          try { worker.terminate(); } catch {   }
          workerDir = cleanupWorkerDir(workerDir);
          reject(new Error(`同步落地批次超时（${Math.round(limit / 1000)}s）`));
        }, limit);
        waiting.set(id, { resolve, reject, timer });
        worker.postMessage({ type: "apply", id, jobs });
      });
    },
    close() {
      if (closed) return;
      closed = true;
      failAll(new Error("落地会话已关闭"));
      try { worker.terminate(); } catch {   }


      workerDir = cleanupWorkerDir(workerDir);
    },
  };
}

function cleanupWorkerDir(dir) {
  if (!dir) return null;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {   }
  return null;
}

module.exports = { openApplySession };
