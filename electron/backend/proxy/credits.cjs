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
const store = require("./store.cjs");
const pool = require("./pool.cjs");
const adapters = require("./adapters.cjs");
const util = require("./util.cjs");
const events = require("./events.cjs");

const wakeGuard = require("../wakeGuard.cjs");

let timer = null;
let refreshing = false;

function creditsCapable(channel) {
  const ad = adapters.get(channel);
  return !!(ad && typeof ad.queryCredits === "function");
}

function noCreditsMessage(channel) {
  return store.isBuiltinChannel(channel) ? "该渠道不提供额度查询（官方无对外余额接口）" : "该渠道为 API Key 直连，无余额概念";
}

async function ensureFreshSecrets(acc, secrets) {
  const adapter = adapters.get(acc && acc.channel);
  if (!adapter || !secrets || !secrets.token || !secrets.refreshToken) return secrets;
  const windowSec = Number(adapter.refreshWindowSec) > 0 ? Number(adapter.refreshWindowSec) : 86400;
  const dec = util.jwtDecode(secrets.token);
  if (!(dec.exp && dec.exp * 1000 < Date.now() + windowSec * 1000)) return secrets;
  const rr = await adapters.refreshTokenLocked(acc.channel, acc, secrets).catch(() => ({ ok: false }));
  if (!rr.ok) return secrets;
  if (!rr.noPersist) store.updateAccount(acc.id, { token: rr.token, refreshToken: rr.refreshToken });
  return { ...secrets, token: rr.token, refreshToken: rr.refreshToken };
}


async function refreshAccount(id) {
  const rawAcc = store.getAccount(id);
  if (!rawAcc) throw new Error("账号不存在");
  const acc = store.accountView(rawAcc);
  const adapter = adapters.get(acc.channel);
  if (!adapter) throw new Error(`未知渠道 ${acc.channel}`);
  if (!creditsCapable(acc.channel)) throw new Error(noCreditsMessage(acc.channel));
  let secrets = store.accountSecrets(rawAcc);
  if (!secrets.token) throw new Error("该账号没有凭据");


  secrets = await ensureFreshSecrets(acc, secrets);
  let r = await adapter.queryCredits(acc, secrets).catch((e) => ({ error: String((e && e.message) || e) }));
  if (r.unavailable) {

    const cur = store.getAccount(acc.id) || acc;
    if (cur.status === "relogin") {
      store.updateAccount(acc.id, { status: "online", coolUntil: 0, coolReason: "" });
    }
    return {
      id: acc.id,
      credits: cur.credits,
      expiresAt: cur.expires_at || 0,
      ok: true,
      unavailable: true,
      message: r.message || "积分服务未对该账号开放",
    };
  }
  if (r.authError) {

    const rr = await adapters.refreshTokenLocked(acc.channel, acc, secrets).catch(() => ({ ok: false }));
    if (rr.ok) {
      if (!rr.noPersist) store.updateAccount(acc.id, { token: rr.token, refreshToken: rr.refreshToken });
      secrets = { ...secrets, token: rr.token, refreshToken: rr.refreshToken };
      r = await adapter.queryCredits(acc, secrets).catch((e) => ({ error: String((e && e.message) || e) }));
    }
    if (r.authError) {
      pool.coolAccount(acc.id, "relogin");
      store.noteError(acc.id, String(r.message || "凭证失效，请重新登录该账号"));
      throw new Error("凭证失效，请重新登录该账号");
    }
  }
  if (r.error) {
    store.noteError(acc.id, r.error);
    throw new Error(r.error);
  }

  let credits = typeof r.credits === "number" ? r.credits : (typeof r.available === "number" ? r.available : undefined);

  const hasExpiry = r.expiresAt !== undefined && r.expiresAt !== null;
  let expiresAt = hasExpiry ? (Number(r.expiresAt) || 0) : 0;

  let fromPackages = false;
  if (Array.isArray(r.packages)) {
    store.setCreditPackages(acc.id, acc.channel, r.packages);
    const derived = pool.deriveAccountCredits(r.packages);
    if (derived) {
      credits = derived.credits;
      expiresAt = derived.expiresAt;
      fromPackages = true;
    }
  }

  const cur = store.getAccount(acc.id) || acc;

  const revive =
    cur.status === "relogin" || (cur.status === "exhausted" && (credits > 0 || credits === -1 || (expiresAt || 0) > Date.now()));
  store.updateAccount(acc.id, {
    credits,
    creditsAt: Date.now(),
    expiresAt: fromPackages ? expiresAt : hasExpiry ? expiresAt : cur.expires_at,
    ...(revive ? { status: "online", coolUntil: 0, coolReason: "" } : {}),
  });
  store.snapshotCredits(acc.channel, acc.id, credits, expiresAt || 0);
  return { id: acc.id, credits, expiresAt: expiresAt || 0 };
}

async function refreshBatch(ids) {
  const results = [];
  for (let i = 0; i < ids.length; i += 2) {
    const batch = await Promise.allSettled(ids.slice(i, i + 2).map((id) => refreshAccount(id)));

    for (const b of batch) {
      results.push(b.status === "fulfilled" ? { ok: true, ...b.value } : { ok: false, message: String((b.reason && b.reason.message) || b.reason) });
    }
  }
  return results;
}


async function refreshChannel(channel) {
  if (refreshing) return { ok: false, message: "刷新进行中" };

  if (!adapters.channelOn(channel)) return { ok: false, message: "该渠道已关闭" };
  if (!creditsCapable(channel)) return { ok: false, message: noCreditsMessage(channel) };
  refreshing = true;
  try {
    const ids = store
      .listAccounts(channel)
      .filter((a) => a.status !== "disabled" && a.hasToken)
      .map((a) => a.id);
    const results = await refreshBatch(ids);
    events.emit({ type: "credits" });
    const failed = results.filter((x) => !x.ok);
    return { ok: true, total: results.length, failed: failed.length, results };
  } finally {
    refreshing = false;
  }
}


async function refreshAll() {
  if (refreshing) return { ok: false, message: "刷新进行中" };
  refreshing = true;
  try {
    const byChannel = new Map();
    for (const acc of store.listAccounts()) {
      if (acc.status === "disabled" || !acc.hasToken) continue;
      if (!creditsCapable(acc.channel)) continue;

      if (!adapters.channelOn(acc.channel)) continue;
      if (!byChannel.has(acc.channel)) byChannel.set(acc.channel, []);
      byChannel.get(acc.channel).push(acc.id);
    }
    const results = [];
    for (const ids of byChannel.values()) {
      results.push(...await refreshBatch(ids));
    }
    events.emit({ type: "credits" });
    const failed = results.filter((r) => !r.ok);
    return { ok: true, total: results.length, failed: failed.length, results };
  } finally {
    refreshing = false;
  }
}


function startScheduler(getIntervalMin) {
  stopScheduler();
  const intervalMs = () => Math.max(1, getIntervalMin() || 30) * 60000;
  const scheduleNext = () => {
    timer = setTimeout(tick, intervalMs());
  };
  const tick = () => {

    wakeGuard.noteTick("credits-refresh", intervalMs());
    if (!wakeGuard.periodicAllowed()) {
      scheduleNext();
      return;
    }
    refreshAll().catch(() => {});
    scheduleNext();
  };
  scheduleNext();
}

function stopScheduler() {
  if (timer) clearTimeout(timer);
  timer = null;
}

module.exports = { refreshAccount, refreshChannel, refreshAll, startScheduler, stopScheduler, isRefreshing: () => refreshing, ensureFreshSecrets };
