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
const config = require("../config.cjs");
const webdav = require("../webdav.cjs");

let timer = null;
let lastHourlyAt = 0;
let lastDailyDate = "";

function stateFile() {
  const store = require("./store.cjs");
  return path.join(store.proxyDir(), "poolsync-sched.json");
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    lastHourlyAt = Number(s.lastHourlyAt) || 0;
    lastDailyDate = typeof s.lastDailyDate === "string" ? s.lastDailyDate : "";
  } catch {

  }
}

function saveState() {
  try {
    fs.writeFileSync(stateFile(), JSON.stringify({ lastHourlyAt, lastDailyDate }, null, 2), "utf8");
  } catch {

  }
}


function schedCfg() {
  const p = (config.loadConfig().proxy || {}).poolsyncSchedule || {};
  const dailyTime = typeof p.dailyTime === "string" && /^\d{1,2}:\d{2}$/.test(p.dailyTime.trim())
    ? p.dailyTime.trim()
    : "04:00";
  return {
    hourly: p.hourly === true,
    interval: Math.min(12, Math.max(1, Math.floor(Number(p.hourlyInterval) || 6))),
    daily: p.daily === true,
    dailyTime,
  };
}

function tick() {
  try {
    if (webdav.syncBusyTag()) return;
    const c = schedCfg();
    if (!c.hourly && !c.daily) return;
    const poolsync = require("./poolsync.cjs");
    if (!poolsync.configured()) return;

    const now = Date.now();
    if (now < lastHourlyAt) lastHourlyAt = now;
    const d = new Date(now);
    const today = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    const [h, m] = c.dailyTime.split(":").map(Number);

    const dailyDue = c.daily && today !== lastDailyDate && d.getHours() * 60 + d.getMinutes() >= h * 60 + m;
    const hourlyDue = c.hourly && now - lastHourlyAt >= c.interval * 60 * 60 * 1000;
    if (!dailyDue && !hourlyDue) return;

    lastHourlyAt = now;
    const prevDailyDate = lastDailyDate;
    if (dailyDue) lastDailyDate = today;
    saveState();


    const hourlyDueWas = hourlyDue;
    const dailyDueWas = dailyDue;

    const rollback = () => {
      lastHourlyAt = hourlyDueWas ? now - c.interval * 60 * 60 * 1000 + 60 * 1000 : lastHourlyAt;
      if (dailyDueWas) lastDailyDate = prevDailyDate;
      saveState();
    };
    poolsync.run({}).then((r) => {
      if (r && r.ok !== false) return;
      rollback();
    }).catch(rollback);
  } catch {

  }
}

function start() {
  if (timer) return;
  loadState();
  timer = setInterval(tick, 60 * 1000);
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { start, stop };
