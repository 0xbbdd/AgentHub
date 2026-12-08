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
const crypto = require("node:crypto");


const DEFAULT_WAIT_MS = 45000;

const MAX_ENTRIES = 2000;


const table = new Map();


const NOOP_SLOT = Object.freeze({ key: "", waitedMs: 0, queued: false, release() {} });

function bodyKey(body) {
  try {
    return crypto.createHash("sha256").update(JSON.stringify(body === undefined ? null : body)).digest("hex");
  } catch {
    return "";
  }
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function acquire(key, opts) {
  if (!key) return NOOP_SLOT;
  const options = opts || {};
  const waitMs = Number(options.waitMs) > 0 ? Math.min(Number(options.waitMs), 300000) : DEFAULT_WAIT_MS;


  const prev = table.get(key);
  let waitedMs = 0;
  if (prev) {
    const inflightMs = Math.max(0, Date.now() - prev.startedAt);
    const began = Date.now();

    await Promise.race([prev.done, sleep(waitMs)]);
    waitedMs = Date.now() - began;
    if (typeof options.onWait === "function") {
      try {
        options.onWait({ waitedMs, inflightMs });
      } catch {

      }
    }
  }

  if (table.size >= MAX_ENTRIES) return { key, waitedMs, queued: false, release() {} };
  if (table.has(key)) return { key, waitedMs, queued: false, release() {} };

  let resolveDone = null;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const entry = { done, resolve: resolveDone, startedAt: Date.now() };
  table.set(key, entry);

  let released = false;
  return {
    key,
    waitedMs,
    queued: true,

    release() {
      if (released) return;
      released = true;
      if (table.get(key) === entry) table.delete(key);
      entry.resolve();
    },
  };
}


function size() {
  return table.size;
}


function clear() {
  for (const [, entry] of table) {
    try {
      entry.resolve();
    } catch {

    }
  }
  table.clear();
}

module.exports = { bodyKey, acquire, size, clear, DEFAULT_WAIT_MS, MAX_ENTRIES };
