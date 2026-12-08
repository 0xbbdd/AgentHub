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
const config = require("./config.cjs");
const adapter = require("./adapter.cjs");
const syncer = require("./syncer.cjs");
const remotesync = require("./remotesync.cjs");

const DEFAULT_INTERVAL_SECONDS = 15;


function intervalSeconds() {
  try {
    const v = Number(config.loadConfig().watch?.intervalSeconds);
    if (Number.isFinite(v) && v >= 5 && v <= 600) return Math.round(v);
  } catch {   }
  return DEFAULT_INTERVAL_SECONDS;
}

let timer = null;
let baseline = "";
let pending = "";
let lastScanAt = 0;
let busy = false;
let onEvent = null;

function fingerprint(cfg) {
  const parts = [];
  for (const t of adapter.resolveScanTargets(cfg)) {
    const list = [];
    let entries;
    try {
      entries = fs.readdirSync(t.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      let st;
      try {
        st = fs.lstatSync(path.join(t.dir, e.name));
      } catch {
        continue;
      }
      const kind = st.isSymbolicLink() ? "l" : st.isDirectory() ? "d" : st.isFile() ? "f" : "?";


      let extra = "";
      if (kind === "d") {
        try {
          const sm = fs.statSync(path.join(t.dir, e.name, "SKILL.md"));
          extra = `${Math.round(sm.mtimeMs)}:${sm.size}`;
        } catch {   }
      }
      list.push(`${e.name}\u0000${kind}\u0000${st.mtimeMs}\u0000${extra}`);
    }
    list.sort();
    parts.push(`${t.id}\u0001${list.join("\n")}`);
  }
  return parts.join("\v");
}

function status() {
  return { intervalSeconds: intervalSeconds(), lastScanAt };
}

function handle(cfg, fp) {
  if (remotesync.isRunning()) return;
  const plan = syncer.planSync(cfg);
  const hard = plan.actions.some((a) => a.type === "error")
    || plan.conflicts.some((c) => c.kind === "content" || c.kind === "diff-link");
  if (hard) {
    baseline = fp;
    if (onEvent) onEvent({ kind: "conflict", count: plan.conflicts.length });
    return;
  }
  if (!plan.actions.some((a) => a.type === "import" || a.type === "mount")) {
    baseline = fp;
    return;
  }
  busy = true;
  try {

    const r = syncer.executeSync(cfg, plan);
    baseline = fp;
    if (onEvent && r.summary && (r.summary.imported || r.summary.mounted || r.summary.merged)) {
      onEvent({ kind: "synced", summary: r.summary });
    }
  } finally {
    busy = false;
  }
}

function tick() {
  lastScanAt = Date.now();
  try {
    if (busy) return;
    const cfg = config.loadConfig();
    if (!(cfg.watch && cfg.watch.enabled)) {
      baseline = "";
      pending = "";
      return;
    }
    const fp = fingerprint(cfg);
    if (!baseline) {
      baseline = fp;
      return;
    }
    if (fp === baseline) {
      pending = "";
      return;
    }
    if (fp === pending) {
      handle(cfg, fp);
      return;
    }
    pending = fp;
  } catch {

  }
}

function start() {
  if (timer) return;

  const loop = () => {
    tick();
    timer = setTimeout(loop, intervalSeconds() * 1000);
  };
  timer = setTimeout(loop, intervalSeconds() * 1000);
}

function stop() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

module.exports = { start, stop, tick, fingerprint, handle, status, setOnEvent: (fn) => { onEvent = fn; } };