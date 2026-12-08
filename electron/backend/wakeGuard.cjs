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


const QUIET_MS = 15000;

const CHECKIN_MIN_AWAKE_MS = 30000;

const JUMP_MIN_MS = 90000;

const JUMP_SLACK_MS = 60000;


const STARTED_AT = Date.now();


let lastResumeAt = 0;

let lastSuspendAt = 0;
let started = false;

let logFn = null;

const lastTickAt = new Map();


function noteResume(at) {
  lastResumeAt = Number(at) || Date.now();
}


function noteSuspend(at) {
  lastSuspendAt = Number(at) || Date.now();
}

function noteTick(key, expectedMs, now) {
  const t = Number(now) || Date.now();
  const k = String(key || "default");
  const last = lastTickAt.get(k) || 0;
  lastTickAt.set(k, t);
  if (!last) return { jump: false, gapMs: 0 };
  const gapMs = t - last;
  const expected = Math.max(1000, Number(expectedMs) || 0);

  const threshold = Math.max(JUMP_MIN_MS, expected + JUMP_SLACK_MS);
  if (gapMs > threshold) {
    lastResumeAt = t;
    if (logFn) {
      try {
        logFn(
          "power-resume-inferred",
          `未收到 resume 事件，但「${k}」的 tick 间隔 ${Math.round(gapMs / 1000)}s ≫ 预期 ${Math.round(expected / 1000)}s（阈值 ${Math.round(threshold / 1000)}s）→ 推定刚唤醒，本轮跳过`
        );
      } catch {   }
    }
    return { jump: true, gapMs };
  }
  return { jump: false, gapMs };
}


function resetTicks() {
  lastTickAt.clear();
}


function awakeSince() {
  return lastResumeAt || STARTED_AT;
}


function awakeMs(now) {
  return (Number(now) || Date.now()) - awakeSince();
}


function inQuietWindow(now) {
  if (!lastResumeAt) return false;
  return (Number(now) || Date.now()) - lastResumeAt < QUIET_MS;
}

function checkinAllowed(now) {
  if (inQuietWindow(now)) return false;
  return awakeMs(now) >= CHECKIN_MIN_AWAKE_MS;
}


function periodicAllowed(now) {
  return !inQuietWindow(now);
}

let powerMonitorRef = null;
let boundListeners = [];

function start(opts) {
  if (started) return { ok: true, message: "已在监听" };
  const pm = opts && opts.powerMonitor;
  if (!pm || typeof pm.on !== "function") return { ok: false, message: "powerMonitor 不可用（非 Electron 环境？）" };
  logFn = typeof (opts && opts.log) === "function" ? opts.log : null;
  const note = (kind, detail) => {
    if (logFn) {
      try { logFn(kind, detail); } catch {   }
    }
  };
  const onResume = () => {
    noteResume();
    note("power-resume", `唤醒：静默窗 ${QUIET_MS}ms，签到门槛 ${CHECKIN_MIN_AWAKE_MS}ms`);
  };
  const onSuspend = () => {
    noteSuspend();
    note("power-suspend", "进入休眠/待机");
  };
  const onUnlock = () => note("power-unlock", "解锁屏幕");
  try {

    pm.on("resume", onResume);
    pm.on("suspend", onSuspend);
    boundListeners = [["resume", onResume], ["suspend", onSuspend]];

    try {
      pm.on("unlock-screen", onUnlock);
      boundListeners.push(["unlock-screen", onUnlock]);
    } catch {   }
    powerMonitorRef = pm;
    started = true;
    return { ok: true };
  } catch (e) {
    return { ok: false, message: `监听注册失败：${(e && e.message) || e}` };
  }
}

function stop() {
  if (powerMonitorRef && typeof powerMonitorRef.removeListener === "function") {
    for (const [ev, fn] of boundListeners) {
      try { powerMonitorRef.removeListener(ev, fn); } catch {   }
    }
  }
  boundListeners = [];
  powerMonitorRef = null;
  started = false;
  logFn = null;
}

module.exports = {
  QUIET_MS,
  CHECKIN_MIN_AWAKE_MS,
  JUMP_MIN_MS,
  JUMP_SLACK_MS,
  start,
  stop,
  noteResume,
  noteSuspend,
  noteTick,
  resetTicks,
  awakeMs,
  awakeSince,
  inQuietWindow,
  checkinAllowed,
  periodicAllowed,

  __state: () => ({ lastResumeAt, lastSuspendAt, started, startedAt: STARTED_AT, ticks: lastTickAt.size }),
};
