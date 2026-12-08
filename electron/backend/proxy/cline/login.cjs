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
const credentials = require("./credentials.cjs");
const headersMod = require("./headers.cjs");


async function postForm(cfg, path, body, httpJson) {
  const base = String(cfg.workosBase || "https://api.workos.com").replace(/\/+$/, "");
  const r = await httpJson(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(body).toString(),
  }).catch((e) => ({ status: 0, ok: false, data: null, text: String((e && e.message) || e) }));
  return r;
}

async function startDeviceAuth(cfg, httpJson) {
  const path = cfg.workosDevicePath || "/user_management/authorize/device";
  const r = await postForm(cfg, path, { client_id: cfg.workosClientId || "" }, httpJson);
  const d = r.data;
  if (!r.ok || !d) {
    const detail = (d && (d.error_description || d.error)) || `HTTP ${r.status}`;
    return { ok: false, message: `设备授权请求失败：${detail}` };
  }
  const deviceCode = String(d.device_code || "").trim();
  const userCode = String(d.user_code || "").trim();
  if (!deviceCode || !userCode) return { ok: false, message: "设备授权响应缺少 device_code / user_code" };
  const interval = Math.max(1, Number(d.interval) || 5);
  return {
    ok: true,
    deviceCode,
    userCode,
    verificationUri: String(d.verification_uri || "").trim() || cfg.deviceVerifyFallback || "https://authkit.cline.bot/device",
    verificationUriComplete: String(d.verification_uri_complete || "").trim(),
    intervalMs: interval * 1000,


    expiresIn: Math.max(1, Number(d.expires_in) || 300),
  };
}


function classifyPollResult(status, data) {
  const errCode = String((data && data.error) || "").trim().toLowerCase();
  if (status >= 200 && status < 300) {
    const accessToken = String((data && data.access_token) || "").trim();
    const refreshToken = String((data && data.refresh_token) || "").trim();
    if (accessToken && refreshToken) return { kind: "confirmed", accessToken, refreshToken };
    return { kind: "failed", message: "设备授权响应缺少令牌（access_token / refresh_token）" };
  }
  if (errCode === "authorization_pending") return { kind: "pending" };
  if (errCode === "slow_down") return { kind: "slowDown" };
  if (errCode === "expired_token") return { kind: "failed", message: "授权码已过期，请重新发起登录" };
  if (errCode === "access_denied") return { kind: "failed", message: "登录被拒绝（用户在授权页取消了）" };
  return { kind: "failed", message: `登录轮询失败（HTTP ${status}）${errCode ? `：${errCode}` : ""}` };
}

async function pollDeviceToken(cfg, deviceCode, httpJson) {
  const path = cfg.workosTokenPath || "/user_management/authenticate";
  const r = await postForm(cfg, path, {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: deviceCode,
    client_id: cfg.workosClientId || "",
  }, httpJson);
  return classifyPollResult(r.status, r.data);
}


function upstreamErrorMessage(data, fallback) {
  if (data && data.error) {
    if (typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (typeof data.error === "object") {
      const msg = String(data.error.message || "").trim();
      if (msg) return msg;
    }
  }
  return fallback || "上游错误";
}

async function registerSession(cfg, workosAccessToken, workosRefreshToken, httpJson) {
  const base = String(cfg.apiBase || "https://api.cline.bot/api/v1").replace(/\/+$/, "");

  const headers = headersMod.buildUpstreamHeaders(cfg, { "content-type": "application/json", accept: "application/json" });
  const r = await httpJson(`${base}${cfg.registerPath || "/auth/register"}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ accessToken: workosAccessToken, refreshToken: workosRefreshToken }),
  }).catch((e) => ({ status: 0, ok: false, data: null, text: String((e && e.message) || e) }));
  const d = r.data;
  if (!r.ok || !d) {
    return { ok: false, message: `令牌登记失败（HTTP ${r.status}）：${upstreamErrorMessage(d, String(r.text || "").slice(0, 120))}` };
  }
  const data = d.data || d;
  const accessToken = String(data.accessToken || "").trim();
  if (!accessToken) return { ok: false, message: "令牌登记响应缺少 accessToken" };
  return {
    ok: true,
    accessToken: credentials.ensureTokenPrefix(accessToken),
    refreshToken: String(data.refreshToken || "").trim() || workosRefreshToken,
  };
}

module.exports = { startDeviceAuth, pollDeviceToken, registerSession, classifyPollResult, upstreamErrorMessage };
