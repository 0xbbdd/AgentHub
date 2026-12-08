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

let expiringSoonDays = 1;
function setExpiringSoonDays(n) {

  const v = typeof n === "number" ? n
    : (typeof n === "string" && n.trim() !== "" ? Number(n) : NaN);
  if (Number.isFinite(v) && v >= 0 && v <= 3650) expiringSoonDays = v;
}
function expiringSoonMs() { return expiringSoonDays * 86400000; }

function deriveAccountCredits(packages, now) {
  if (!Array.isArray(packages) || !packages.length) return null;
  now = now || Date.now();
  const unlimited = packages.some((p) => Number(p.remaining) === -1);
  const valid = packages.filter((p) => !(Number(p.expiresAt) > 0 && Number(p.expiresAt) <= now));
  const credits = unlimited ? -1 : valid.reduce((s, p) => s + Math.max(0, Number(p.remaining) || 0), 0);
  const withRemain = valid.filter((p) => (Number(p.remaining) || 0) > 0 && Number(p.expiresAt) > 0);
  const expiresAt = withRemain.length ? Math.min(...withRemain.map((p) => Number(p.expiresAt))) : 0;
  return { credits, expiresAt };
}

function decoratePackageStates(packages, now) {
  const t = now || Date.now();
  const soonMs = expiringSoonMs();
  return (packages || []).map((p) => ({
    ...p,
    expired: p.expiresAt > 0 && p.expiresAt <= t,
    expiringSoon: p.expiresAt > t && p.expiresAt - t < soonMs,
  }));
}

function effectiveStatus(acc, now) {
  now = now || Date.now();
  const until = acc.coolUntil != null ? acc.coolUntil : acc.cool_until;
  if (acc.status === "cooling" && until && until <= now) return "online";
  if (acc.status === "exhausted" && until && until <= now) return "online";
  return acc.status;
}

const memLastUsed = new Map();

function mapPoolAccount(a, now) {
  const eff = effectiveStatus(a, now);
  const before = a.status;
  if (before !== eff) {

    store.updateAccount(a.id, before === "cooling" ? { status: "online", coolUntil: 0, coolReason: "" } : { status: "online" });
  }
  const latestUsed = Math.max(a.lastUsed || 0, memLastUsed.get(a.id) || 0);
  return { ...a, status: eff, lastUsed: latestUsed };
}

function poolAccounts(channel) {
  const now = Date.now();
  return store.listAccounts(channel).map((a) => mapPoolAccount(a, now));
}


function poolAccountsByChannel() {
  const now = Date.now();
  const map = new Map();
  for (const raw of store.listAccounts()) {
    const acc = mapPoolAccount(raw, now);
    let list = map.get(acc.channel);
    if (!list) {
      list = [];
      map.set(acc.channel, list);
    }
    list.push(acc);
  }
  return map;
}

function zeroBalanceUsable(channel) {
  try {
    const ad = require("./adapters.cjs").get(channel);
    return !!(ad && ad.zeroBalanceUsable);
  } catch { return false; }
}

function pickAccount(channel, strategy, excludeIds, maxInFlight) {
  const now = Date.now();
  const exclude = new Set(excludeIds || []);
  const candidates = [];
  for (const a of poolAccounts(channel)) {
    if (a.status !== "online" || !a.hasToken || exclude.has(a.id)) continue;

    if (a.creditsAt > 0 && a.credits === 0 && !zeroBalanceUsable(channel)) {

      store.updateAccount(a.id, { status: "exhausted", coolUntil: nextDay4AM(), coolReason: "余额不足，已自动切换" });
      continue;
    }
    if (a.expiresAt > 0 && a.expiresAt <= now) {

      store.updateAccount(a.id, { status: "exhausted", coolUntil: nextDay4AM(), coolReason: "余额已到期，已自动切换" });
      continue;
    }
    candidates.push(a);
  }
  if (!candidates.length) return null;

  let pool2 = candidates;
  const limit = Number(maxInFlight) > 0 ? Number(maxInFlight) : 0;
  if (limit) {
    const idle = candidates.filter((a) => (inFlight.get(a.id) || 0) < limit);
    if (idle.length) {
      pool2 = idle;
    } else {
      let min = Infinity;
      pool2 = [];
      for (const a of candidates) {
        const c = inFlight.get(a.id) || 0;
        if (c < min) { min = c; pool2 = [a]; }
        else if (c === min) pool2.push(a);
      }
    }
  }
  switch (strategy) {
    case "credit_first":
      pool2.sort((a, b) => b.credits - a.credits);
      break;
    case "round_robin":
      pool2.sort((a, b) => a.lastUsed - b.lastUsed);
      break;
    case "expire_first":
    default:

      pool2.sort((a, b) => (a.expiresAt || Number.MAX_SAFE_INTEGER) - (b.expiresAt || Number.MAX_SAFE_INTEGER));
      break;
  }
  let picked = pool2[0];

  if (pool2.length > 1 && now - (lastPickAt.get(picked.id) || 0) < 100) {
    const alt = pool2.find((a) => now - (lastPickAt.get(a.id) || 0) >= 100);
    if (alt) picked = alt;
  }
  lastPickAt.set(picked.id, now);
  memLastUsed.set(picked.id, now);
  picked.lastUsed = now;
  return picked;
}


function nextDay4AM() {
  const d = new Date();
  d.setHours(4, 0, 0, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

const modelCool = new Map();

function modelCoolKey(accId, model) {
  return `${accId}∥${model}`.toLowerCase();
}


let modelCoolHydrated = false;
function ensureModelCoolHydrated() {
  if (modelCoolHydrated) return;
  modelCoolHydrated = true;
  try {
    for (const row of store.listModelCooldowns()) {

      modelCool.set(`${row.accId}∥${row.model}`.toLowerCase(), { until: row.until, reason: row.reason || "" });
    }
  } catch {   }
}

function coolAccountModel(accId, model, untilMs, reason, opts) {
  ensureModelCoolHydrated();
  if (modelCool.size > 20000) {
    const now = Date.now();
    for (const [k, v] of modelCool) if (v.until <= now) modelCool.delete(k);
  }
  const key = modelCoolKey(accId, model);
  const lowerModel = String(model).toLowerCase();
  if (opts && opts.backoff) {
    const now = Date.now();
    const cur = modelCool.get(key);
    const hits = cur && cur.until > now ? (cur.hits || 0) + 1 : 0;
    const base = Number(opts.baseMs) > 0 ? Number(opts.baseMs) : untilMs;
    const cap = Number(opts.capMs) > 0 ? Number(opts.capMs) : base * 4;
    const until = now + Math.min(base * Math.pow(2, hits), cap);
    modelCool.set(key, { until, reason: reason || "", hits });
    store.upsertModelCooldown(accId, lowerModel, until, reason);
    return;
  }
  modelCool.set(key, { until: untilMs, reason: reason || "" });
  store.upsertModelCooldown(accId, lowerModel, untilMs, reason);
}


function isModelCooled(accId, model) {
  ensureModelCoolHydrated();
  const hit = modelCool.get(modelCoolKey(accId, model));
  if (!hit) return false;
  if (hit.until <= Date.now()) {
    modelCool.delete(modelCoolKey(accId, model));
    store.deleteModelCooldowns(accId, String(model).toLowerCase());
    return false;
  }
  return true;
}


function coolAccount(id, kind, detail) {
  const now = Date.now();
  switch (kind) {
    case "credit":
      store.updateAccount(id, { status: "exhausted", coolUntil: nextDay4AM(), coolReason: detail || "积分耗尽" });
      break;
    case "rate":
      store.updateAccount(id, { status: "cooling", coolUntil: now + 60000, coolReason: detail || "上游限流" });
      break;
    case "server":
      store.updateAccount(id, { status: "cooling", coolUntil: now + 600000, coolReason: detail || "上游异常" });
      break;
    case "relogin":
      store.updateAccount(id, { status: "relogin", coolUntil: 0, coolReason: detail || "凭证失效，需重新登录" });
      break;
    case "account_blocked":

      store.updateAccount(id, { status: "cooling", coolUntil: now + 2 * 3600000, coolReason: detail || "账号被上游风控拦截" });
      break;
    default:
      store.updateAccount(id, { status: "cooling", coolUntil: now + 60000, coolReason: detail || "" });
  }
}


function coolAccountMs(id, untilMs, detail) {
  store.updateAccount(id, { status: "cooling", coolUntil: Math.max(Number(untilMs) || 0, Date.now() + 1000), coolReason: detail || "" });
}

const inFlight = new Map();
const lastPickAt = new Map();
const softStreaks = new Map();
const sessionDeadFails = new Map();
const serverFails = new Map();

function acquireAccount(id) { inFlight.set(id, (inFlight.get(id) || 0) + 1); }
function releaseAccount(id) {
  const n = (inFlight.get(id) || 1) - 1;
  if (n <= 0) inFlight.delete(id);
  else inFlight.set(id, n);
}
function inFlightCount(id) {
  return inFlight.get(id) || 0;
}


function softBackoffMs(id) {
  const n = softStreaks.get(id) || 0;
  softStreaks.set(id, n + 1);
  return Math.min(60000 * Math.pow(2, Math.min(n, 7)), 2 * 3600000);
}


function noteSessionDead(id) {
  const n = (sessionDeadFails.get(id) || 0) + 1;
  sessionDeadFails.set(id, n);
  return n >= 3;
}

function noteServerError(id) {
  const n = (serverFails.get(id) || 0) + 1;
  serverFails.set(id, n);
  if (n < 3) return 0;
  return Date.now() + Math.min(30 * 60000 * Math.pow(2, Math.min(n - 3, 3)), 6 * 3600000);
}


function noteSuccess(id, model) {
  if (id == null) return;
  softStreaks.delete(id);
  sessionDeadFails.delete(id);
  serverFails.delete(id);
  if (model) {
    modelCool.delete(modelCoolKey(id, model));
    store.deleteModelCooldowns(id, String(model).toLowerCase());
  }
}

function releaseCool(id) {
  ensureModelCoolHydrated();
  const acc = store.getAccount(id);
  if (!acc) return { ok: false, message: "账号不存在" };

  const prefix = `${String(id).toLowerCase()}∥`;
  let releasedModels = 0;
  for (const k of modelCool.keys()) {
    if (k.startsWith(prefix)) {
      modelCool.delete(k);
      releasedModels++;
    }
  }
  store.deleteModelCooldowns(id, null);
  if (acc.status === "cooling") {
    store.updateAccount(id, { status: "online", coolUntil: 0, coolReason: "" });
    return { ok: true, releasedModels };
  }


  if (releasedModels > 0) return { ok: true, releasedModels };
  return { ok: false, message: "该账号不在冷却中" };
}

function accountModelCool(id) {
  ensureModelCoolHydrated();
  const prefix = `${String(id).toLowerCase()}∥`;
  const now = Date.now();
  const out = [];
  for (const [k, v] of modelCool) {
    if (!k.startsWith(prefix)) continue;
    if (v.until <= now) continue;
    out.push({ model: k.slice(prefix.length), until: v.until, reason: v.reason || "" });
  }
  return out;
}


function allModelCooldownsByAccount(now) {
  ensureModelCoolHydrated();
  const t = now || Date.now();
  const byAcc = new Map();
  for (const [k, v] of modelCool) {
    if (v.until <= t) continue;
    const sep = k.indexOf("∥");
    if (sep <= 0) continue;
    const accKey = k.slice(0, sep);
    const model = k.slice(sep + 1);
    let list = byAcc.get(accKey);
    if (!list) {
      list = [];
      byAcc.set(accKey, list);
    }
    list.push({ model, until: v.until, reason: v.reason || "" });
  }
  return byAcc;
}


function summarizeAccounts(channel, accs, now) {
  const list = Array.isArray(accs) ? accs : [];
  const t = now || Date.now();
  const soonMs = expiringSoonMs();
  const online = list.filter((a) => a.status === "online" && a.hasToken);
  const expires = list.map((a) => a.expiresAt).filter((x) => x > 0);
  return {
    channel,

    totalCredits: online.reduce((s, a) => s + (a.credits > 0 ? a.credits : 0), 0),


    unlimited: online.some((a) => a.credits === -1),
    accountCount: list.length,
    onlineCount: online.length,
    earliestExpire: expires.length ? Math.min(...expires) : 0,
    expiringSoon: list.some((a) => a.expiresAt > 0 && a.expiresAt - t < soonMs),
    todayReq: list.reduce((s, a) => s + a.todayReq, 0),
    todayTokens: list.reduce((s, a) => s + a.todayTokens, 0),
    lastCreditsAt: list.reduce((m, a) => Math.max(m, a.creditsAt || 0), 0),
  };
}


function poolSummary(channel) {
  return summarizeAccounts(channel, poolAccounts(channel));
}

module.exports = {
  effectiveStatus, deriveAccountCredits, decoratePackageStates, setExpiringSoonDays, expiringSoonMs, poolAccounts, poolAccountsByChannel, pickAccount, coolAccount, coolAccountMs,
  coolAccountModel, isModelCooled, accountModelCool, allModelCooldownsByAccount, summarizeAccounts, poolSummary, nextDay4AM,
  acquireAccount, releaseAccount, inFlightCount, softBackoffMs, noteSessionDead, noteServerError, noteSuccess,
  releaseCool, zeroBalanceUsable,
};
