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
const remotesync = require("./remotesync.cjs");

let timer = null;
let paused = false;

function setPaused(v) {
  paused = !!v;
}

function isPaused() {
  return paused;
}


function shouldRun(cfg, rstate) {
  const s = cfg.schedule;
  if (!s) return false;
  const now = Date.now();
  let hit = false;


  if (s.hourly) {
    const last = rstate.sched.lastHourlyAt || 0;
    if (now < last) rstate.sched.lastHourlyAt = now;
    else if (now - last >= 60 * 60 * 1000) {
      rstate.sched.lastHourlyAt = now;
      hit = true;
    }
  }

  if (s.daily && s.dailyTime) {
    const [h, m] = String(s.dailyTime).split(":").map((x) => parseInt(x, 10));
    if (!Number.isNaN(h) && !Number.isNaN(m)) {
      const d = new Date(now);
      const today = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      if (rstate.sched.lastDailyDate !== today && d.getHours() * 60 + d.getMinutes() >= h * 60 + m) {
        rstate.sched.lastDailyDate = today;
        hit = true;
      }
    }
  }
  return hit;
}

function tick() {
  try {
    if (paused) return;

    if (remotesync.isRunning()) return;
    const config = require("./config.cjs");
    const cfg = config.skillsSyncConfig();
    if (!remotesync.configured(cfg)) return;
    const rstate = remotesync.loadRemoteState();
    if (shouldRun(cfg, rstate)) {
      remotesync.saveRemoteState(rstate);
      remotesync.run(cfg).catch(() => {});
    }
  } catch {

  }
}

function start() {
  if (timer) return;

  timer = setTimeout(() => {
    tick();
    timer = setInterval(tick, 60 * 1000);
  }, 90 * 1000);
}

function stop() {
  if (timer) {
    clearInterval(timer);
    clearTimeout(timer);
    timer = null;
  }
}

module.exports = { start, stop, setPaused, isPaused, shouldRun };
