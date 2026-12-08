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

async function refreshToken(p) {
  const { cfg, refreshToken, httpJson } = p;
  if (!refreshToken) return { ok: false, message: "无 refreshToken，请重新登录或导入登录态" };
  const base = String(cfg.apiBase || "https://api.cline.bot/api/v1").replace(/\/+$/, "");

  const headers = headersMod.buildUpstreamHeaders(cfg, { "content-type": "application/json", accept: "application/json" });
  const r = await httpJson(`${base}${cfg.refreshPath || "/auth/refresh"}`, {
    method: "POST",
    headers,

    body: JSON.stringify({ refreshToken, grantType: "refresh_token" }),
  }).catch((e) => ({ status: 0, ok: false, data: null, text: String((e && e.message) || e) }));
  const d = r.data;
  if (r.status === 401 || r.status === 403) {
    return { ok: false, authError: true, message: "Cline 登录态已失效（refreshToken 被拒绝），请重新登录" };
  }
  if (!r.ok || !d) {
    return { ok: false, message: `Cline 续期失败（HTTP ${r.status}）：${upstreamErrorMessage(d, String(r.text || "").slice(0, 120))}` };
  }
  const data = d.data || d;
  const accessToken = String(data.accessToken || "").trim();
  if (!accessToken) return { ok: false, message: "Cline 续期响应缺少 accessToken，旧凭证未被覆盖" };
  return {
    ok: true,

    token: credentials.ensureTokenPrefix(accessToken),

    refreshToken: String(data.refreshToken || "").trim() || refreshToken,
    expiresAt: credentials.parseExpiresAt(data.expiresAt),
  };
}

module.exports = { refreshToken, upstreamErrorMessage };
