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

const FIRST_LOGIN_PATH = "/api/v1/points/first-login";

async function checkin(env, fetchImpl) {
  const session = String((env && env.session) || "").trim();
  if (!session) return { ok: false, authError: true, message: "Loomy 账号缺少 session" };
  let payload;
  try {
    payload = await client.tokenRequest("POST", FIRST_LOGIN_PATH, session, {}, "每日积分刷新", fetchImpl);
  } catch (e) {
    if (e && e.status === 401) return { ok: false, authError: true, message: "Loomy 登录态已失效，无法刷新每日积分（请重新登录）" };
    return { ok: false, message: String((e && e.message) || e) };
  }
  const code = client.businessCode(payload);
  if (client.isAuthErrorCode(code)) {
    return { ok: false, authError: true, message: "Loomy 登录态已失效，无法刷新每日积分（请重新登录）" };
  }
  if (code !== client.SUCCESS_CODE) {
    const msg = client.upstreamMessage(payload);
    return { ok: false, message: msg ? `每日积分刷新失败：${msg}` : `每日积分刷新失败（上游 code=${code}）` };
  }

  const data = (payload && payload.data) || {};
  const inner = data && typeof data.data === "object" && data.data ? data.data : data;
  const daily = typeof inner.dailyBalance === "number" ? inner.dailyBalance : null;
  const message = daily != null ? `每日赠送积分已刷新（当前 ${daily}）` : "每日赠送积分已刷新";
  return { ok: true, already: false, message, credit: daily != null ? daily : undefined };
}

module.exports = { checkin };
