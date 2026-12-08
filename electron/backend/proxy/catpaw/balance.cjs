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
const CatPawError = require("./errors.cjs");
const { resolveCredentials } = require("./credentials.cjs");

const BALANCE_URL = "https://catx.nocode.cn/api/gateway/credit/balance";
const REQUEST_TIMEOUT_MS = 15000;

const AUTH_HEADER = "X-Auth-Token";

function numberOrNull(value) {
  if (value === undefined || value === null) return null;
  const number = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(number) ? number : null;
}

function balanceUrl() {
  const raw = String(process.env.CATPAW_BALANCE_URL || "").trim();
  return raw || BALANCE_URL;
}


function subscriptionOf(userPlan) {
  if (!userPlan || typeof userPlan !== "object") return null;
  const name = [userPlan.planName, userPlan.planId].find((value) => typeof value === "string" && value) || "";
  return {
    name,
    expireAt: userPlan.expireTime === undefined ? null : userPlan.expireTime,

    autoRenew: userPlan.autoRenew === undefined ? null : userPlan.autoRenew,
    pro: userPlan.pro === undefined ? null : userPlan.pro,
  };
}


async function queryCredits(account, secrets) {
  let credentials;
  try {
    credentials = resolveCredentials(account, secrets);
  } catch (e) {
    return { unavailable: true, message: String((e && e.message) || e) };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(balanceUrl(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        [AUTH_HEADER]: credentials.token,
        "gray-set": "new-agent-sdk",
      },
      signal: controller.signal,
    });
  } catch (e) {
    if (e && e.name === "AbortError") throw new CatPawError(504, "CatPaw 积分查询超时");
    throw new CatPawError(502, `CatPaw 积分查询请求失败: ${String((e && e.message) || e)}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text().catch(() => "");
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  const code = payload && Number.isFinite(Number(payload.code)) ? Number(payload.code) : null;

  if (response.status === 401 || code === 4010 || code === 4011) {
    return { authError: true, message: "CatPaw 登录凭证已失效，请在客户端重新登录后重新导入登录态" };
  }
  if (response.status < 200 || response.status >= 300) {
    throw new CatPawError(502, `CatPaw 积分查询返回 HTTP ${response.status}`);
  }
  const data = payload && payload.data && typeof payload.data === "object" ? payload.data : null;
  if (code !== 0 || !data) {
    const message = String((payload && payload.message) || "").trim()
      || `CatPaw 积分查询返回异常${code !== null ? ` code=${code}` : ""}`;
    throw new CatPawError(502, message);
  }
  const available = numberOrNull(data.availableCredits);
  if (available === null) {


    return { unavailable: true, message: "CatPaw 积分接口未返回可用积分" };
  }
  const userPlan = data.userPlan && typeof data.userPlan === "object" ? data.userPlan : null;
  const expireAt = userPlan && userPlan.expireTime ? Date.parse(userPlan.expireTime) : NaN;
  return {

    credits: available,
    expiresAt: Number.isFinite(expireAt) ? expireAt : 0,
    raw: { balance: data, subscription: subscriptionOf(userPlan) },
  };
}

module.exports = { queryCredits, balanceUrl };
