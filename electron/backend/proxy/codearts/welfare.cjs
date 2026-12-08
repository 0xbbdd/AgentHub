/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-21
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */

"use strict";

const models = require("./models.cjs");

const LEDGER_VERSION = 2;
const MAX_ATTEMPTS_PER_DAY = 6;
const MIN_INTERVAL_MS = 10 * 60 * 1000;

function todayKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}


function readLedger(account) {
  const meta = (account && account.meta) || {};
  const ledger = meta.welfareLedger;
  if (!ledger || typeof ledger !== "object") return { version: LEDGER_VERSION, day: "", attempts: 0, lastAttemptAt: 0, idempotencyKeys: [] };
  return ledger;
}

function writeLedger(store, account, ledger) {
  try {
    const meta = { ...((account && account.meta) || {}), welfareLedger: ledger };
    store.updateAccount(account.id, { meta });
  } catch {   }
}


function claimableOf(items) {
  return (Array.isArray(items) ? items : []).filter((it) => it && it.status !== "CONFIRMED" && it.auto_claimable !== false && it.type);
}

async function previewWelfare(base, credential, account) {
  const delivery = await models.signedJson(credential, base, "GET", "/api/v1/welfare/delivery");
  if (!delivery.ok) return { ok: false, message: `福利列表读取失败（HTTP ${delivery.status}）` };
  const items = (delivery.data && delivery.data.list) || [];
  const claimable = claimableOf(items);
  const ledger = readLedger(account);
  const names = claimable.map((it) => String(it.type || it.name || "福利"));
  return {
    ok: true,
    total: items.length,
    claimable: names,
    attemptsToday: ledger.day === todayKey() ? ledger.attempts : 0,
    message: names.length ? `可领取 ${names.length} 项：${names.join("、")}` : "今天没有可领取的福利（或已全部确认）",
  };
}


async function claimWelfare(base, credential, store, account) {
  const now = Date.now();
  const ledger = readLedger(account);
  if (ledger.version !== LEDGER_VERSION) {
    return { ok: false, message: "福利台账版本不认识（!= 2），拒绝发送写请求（请重新登录刷新台账）" };
  }
  if (ledger.day === todayKey() && ledger.attempts >= MAX_ATTEMPTS_PER_DAY) {
    return { ok: false, already: true, message: `今天已领过（${MAX_ATTEMPTS_PER_DAY} 次限流满）` };
  }
  if (ledger.lastAttemptAt && now - ledger.lastAttemptAt < MIN_INTERVAL_MS) {
    const waitMin = Math.ceil((MIN_INTERVAL_MS - (now - ledger.lastAttemptAt)) / 60000);
    return { ok: false, message: `领取间隔太短，请 ${waitMin} 分钟后再试` };
  }


  const idempotencyKey = `${todayKey()}-${Math.random().toString(36).slice(2, 10)}`;
  ledger.idempotencyKeys = [...(ledger.idempotencyKeys || []).slice(-20), idempotencyKey];
  ledger.attempts = (ledger.day === todayKey() ? ledger.attempts : 0) + 1;
  ledger.day = todayKey();
  ledger.lastAttemptAt = now;
  writeLedger(store, account, ledger);


  const delivery = await models.signedJson(credential, base, "GET", "/api/v1/welfare/delivery");
  if (!delivery.ok) return { ok: false, message: `福利列表读取失败（HTTP ${delivery.status}）` };
  const items = (delivery.data && delivery.data.list) || [];

  const claimable = claimableOf(items);
  if (!claimable.length) return { ok: true, already: true, message: "今天没有可领取的福利（或已全部确认）" };

  let claimed = 0;
  const details = [];
  for (const item of claimable) {

    const claim = await models.signedJson(credential, base, "POST", "/api/v1/welfare/claim", {
      type: item.type, idempotency_key: idempotencyKey,
    });
    if (!claim.ok) continue;

    const confirm = await models.signedJson(credential, base, "POST", "/api/v1/welfare/confirm", {
      type: item.type, idempotency_key: idempotencyKey,
    });
    if (!confirm.ok) continue;
    details.push(String(item.type || item.name || "福利"));
    claimed += 1;
  }


  const verify = await models.signedJson(credential, base, "GET", "/api/v1/welfare/delivery");
  const verified = verify.ok && verify.data && Array.isArray(verify.data.list)
    ? verify.data.list.filter((it) => it && it.status === "CONFIRMED").length : 0;

  if (!claimed) return { ok: false, message: "没有领取成功任何一项福利" };
  return {
    ok: true,
    already: false,
    message: `已领取 ${claimed} 项（${details.join("、")}），回读确认 ${verified} 项已确认`,
    credit: claimed,
  };
}

module.exports = { claimWelfare, previewWelfare, todayKey, LEDGER_VERSION, MAX_ATTEMPTS_PER_DAY, MIN_INTERVAL_MS };
