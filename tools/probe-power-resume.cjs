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
const { app, powerMonitor } = require("electron");


app.setName("AgentHubPowerProbe");
app.setPath("userData", path.join(os.tmpdir(), "power-probe-ud"));

const OUT = path.join(os.tmpdir(), "power-resume-probe.jsonl");


function emit(kind, detail) {
  const rec = {
    t: new Date().toISOString(),
    tMs: Date.now(),
    uptimeMs: Math.round(process.uptime() * 1000),
    kind,
    detail: String(detail == null ? "" : detail).slice(0, 300),
  };
  try {
    fs.appendFileSync(OUT, JSON.stringify(rec) + "\n", "utf8");
    return true;
  } catch {
    return false;
  }
}

function describe(e) {
  if (!e) return "unknown";
  const msg = String((e && e.message) || e);
  const st = e && e.stack ? String(e.stack).split("\n").slice(0, 3).join(" | ") : "";
  return st ? `${msg} :: ${st}` : msg;
}


process.on("uncaughtException", (e) => { emit("probe-uncaught", describe(e)); });
process.on("unhandledRejection", (r) => { emit("probe-unhandled", describe(r)); });
process.on("exit", (code) => { emit("probe-exit", `code=${code} uptime=${Math.round(process.uptime())}s`); });

app.whenReady().then(() => {

  const events = ["suspend", "resume", "lock-screen", "unlock-screen", "on-ac", "on-battery", "shutdown", "user-did-become-active", "user-did-resign-active"];
  const registered = [];
  for (const ev of events) {
    try {
      powerMonitor.on(ev, () => emit("event:" + ev));
      registered.push(ev);
    } catch {   }
  }
  emit("probe-start", `electron=${process.versions.electron} node=${process.versions.node} registered=${registered.join(",")}`);


  let expect = Date.now() + 20000;
  setInterval(() => {
    const now = Date.now();
    const jump = now - expect;
    if (jump > 60000) emit("heartbeat-gap", `墙钟跳跃 ${Math.round(jump / 1000)}s（定时器排 20s）→ 机器确实睡过`);
    else emit("heartbeat", `跳变 ${jump}ms`);
    expect = now + 20000;
  }, 20000);


  setTimeout(() => {
    emit("probe-timeout", "12 小时到，探针退出");
    app.exit(0);
  }, 12 * 3600 * 1000);
}).catch((e) => { emit("probe-error", describe(e)); try { app.exit(1); } catch { process.exit(1); } });