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

const client = require("./client.cjs");

const RECORDS_PATH = "/api/v2/points/records?pageNo=1&pageSize=1&direction=debit&granularity=chat";


function pickNumber(data, key) {
  const value = data && data[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

async function queryBalance(env, fetchImpl) {
  const session = String((env && env.session) || "").trim();
  if (!session) return { authError: true, message: "Loomy 账号缺少 session" };
  let payload;
  try {
    payload = await client.tokenRequest("GET", RECORDS_PATH, session, null, "积分查询", fetchImpl);
  } catch (e) {
    if (e && e.status === 401) return { authError: true, message: e.message };
    return { error: String((e && e.message) || e) };
  }
  const code = client.businessCode(payload);
  if (client.isAuthErrorCode(code)) return { authError: true, message: "Loomy 登录态已失效，无法查询积分（请重新登录）" };
  if (code !== client.SUCCESS_CODE) {
    const msg = client.upstreamMessage(payload);
    return { error: msg ? `积分查询失败：${msg}` : `积分查询失败（上游 code=${code}）` };
  }

  const outer = (payload && payload.data) || {};
  const data = outer && typeof outer.data === "object" && outer.data ? outer.data : outer;
  const permanent = pickNumber(data, "balance") ?? 0;
  const daily = pickNumber(data, "dailyBalance") ?? 0;
  const dailyRemaining = pickNumber(data, "dailyRemainingPoints");
  const dailyLimit = pickNumber(data, "dailyLimitPoints");

  const wallets = [
    { type: "permanent_points", displayName: "永久积分", balance: permanent },
    { type: "daily_points", displayName: "每日赠送积分", balance: daily },
  ];

  if (dailyRemaining != null && dailyLimit != null) {
    wallets[1].remaining = dailyRemaining;
    wallets[1].limit = dailyLimit;
  }

  const creditItems = [
    { name: "永久积分", remain: permanent },
    { name: "每日赠送积分", remain: daily, daily: true },
  ];
  return {
    credits: permanent + daily,
    available: permanent + daily,
    unit: "积分",
    wallets,
    creditItems,
    raw: payload,
  };
}

module.exports = { queryBalance };
