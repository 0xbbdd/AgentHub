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
const sync = require("./sync.cjs");
const db = require("./db.cjs");


const LOCAL_INTERVAL_MS = 30 * 60 * 1000;

let timer = null;
let lastLocalAt = 0;
let lastRemoteAt = 0;
let lastDailyAt = "";
let paused = false;


function rememberLast(kind, value) {
  try {
    db.setMeta(`sched_last_${kind}`, String(value));
  } catch {

  }
}

function setPaused(v) {
  paused = !!v;
}

function isPaused() {
  return paused;
}


function dailyDue(cfg, now) {
  if (!cfg.schedule.daily || !cfg.schedule.dailyTime) return false;
  const [h, m] = cfg.schedule.dailyTime.split(":").map((x) => parseInt(x, 10));
  if (Number.isNaN(h) || Number.isNaN(m)) return false;
  const d = new Date(now);
  const today = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  return today !== lastDailyAt && d.getHours() * 60 + d.getMinutes() >= h * 60 + m;
}


function guardClock(now) {
  if (now < lastLocalAt) lastLocalAt = now;
  if (now < lastRemoteAt) lastRemoteAt = now;
}

function getConfig() {

  const config = require("./sync-config.cjs");
  return config.loadConfig();
}

function tick() {
  try {
    if (paused) return;

    if (sync.isBusy()) return;
    const cfg = getConfig();
    if (!cfg.schedule) return;

    if (!cfg.schedule.hourly && !cfg.schedule.daily) return;

    const now = Date.now();
    guardClock(now);


    if (dailyDue(cfg, now)) {
      const d = new Date(now);
      const today = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      lastLocalAt = now;
      lastRemoteAt = now;
      lastDailyAt = today;
      rememberLast("local", now);
      rememberLast("hourly", now);
      rememberLast("daily", today);
      sync.run(cfg).catch(() => {});
      return;
    }

    const interval = Math.max(1, cfg.schedule.hourlyInterval || 1);
    const localDue = now - lastLocalAt >= LOCAL_INTERVAL_MS;

    const remoteReady = !!cfg.schedule.hourly && !!(cfg.webdav && cfg.webdav.endpoint);
    const remoteDue = remoteReady && now - lastRemoteAt >= interval * 60 * 60 * 1000;

    if (!localDue && !remoteDue) return;
    if (localDue) {
      lastLocalAt = now;
      rememberLast("local", now);
    }
    if (remoteDue) {
      lastRemoteAt = now;
      rememberLast("hourly", now);
    }

    (async () => {
      if (localDue) await sync.runLocal(cfg).catch(() => {});
      if (remoteDue) await sync.runRemote(cfg).catch(() => {});
    })();
  } catch {

  }
}

function start() {
  if (timer) return;

  try {
    const l = Number(db.getMeta("sched_last_local"));
    if (Number.isFinite(l) && l > 0) lastLocalAt = l;
    const r = Number(db.getMeta("sched_last_hourly"));
    if (Number.isFinite(r) && r > 0) lastRemoteAt = r;
    const d = db.getMeta("sched_last_daily");
    if (d) lastDailyAt = d;
  } catch {

  }
  timer = setInterval(tick, 60 * 1000);
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { start, stop, setPaused, isPaused };