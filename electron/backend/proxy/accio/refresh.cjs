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

const auth = require("./auth.cjs");
const endpoints = require("./endpoints.cjs");

const DEFAULT_TTL_MS = 60 * 60 * 1000;


const flights = new Map();

async function refreshToken(channel, secrets) {
  const accessToken = String((secrets && secrets.token) || "").trim();
  const refreshToken = String((secrets && secrets.refreshToken) || "").trim();
  if (!accessToken || !refreshToken) {
    return { ok: false, message: "Accio 账号缺少 accessToken / refreshToken，无法续期，请重新登录或粘贴完整凭证" };
  }
  const key = `${channel}:${accessToken.slice(0, 16)}:${refreshToken.slice(0, 16)}`;
  if (flights.has(key)) return flights.get(key);

  const promise = (async () => {
    const body = { accessToken, refreshToken };
    let response;
    try {
      response = await auth.postJson(channel, endpoints.REFRESH_TOKEN_PATH, body);
    } catch (e) {
      return { ok: false, message: `Accio 续期请求失败：${(e && e.message) || e}`, status: (e && e.status) || 502 };
    }
    if (!response.ok) {
      return { ok: false, message: `Accio 续期被拒（HTTP ${response.status}）`, status: response.status };
    }
    const data = auth.unwrapData(response.data);
    const token = String((data && (data.accessToken || data.access_token || data.token)) || "").trim();
    if (!token) {
      return { ok: false, message: "Accio 续期响应缺少 accessToken，旧凭证未被覆盖" };
    }
    const nextRefresh = String((data && (data.refreshToken || data.refresh_token)) || "").trim() || refreshToken;
    const expiresAt = Number(data && (data.expiresAt || data.expires_at)) || Date.now() + DEFAULT_TTL_MS;
    return { ok: true, token, refreshToken: nextRefresh, expiresAt };
  })();

  flights.set(key, promise);
  try {
    return await promise;
  } finally {
    flights.delete(key);
  }
}

module.exports = { refreshToken };
