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

const REFRESH_FALLBACK_CODE = 400002;


function stripBearer(v) {
  const s = String(v || "").trim();
  return s.replace(/^Bearer\s+/i, "").trim();
}

async function refreshToken(env) {
  const { cfg, headers, httpJson } = env;
  const rt = stripBearer(env.refreshToken);
  if (!rt) return { ok: false, message: "无 refreshToken，请重新导入或登录" };
  const base = String(cfg.userapiBase || "").replace(/\/+$/, "");
  const body = { refresh_token: rt, source_id: "autoclaw" };
  if (env.deviceId) body.device_id = env.deviceId;

  const call = async (path) =>
    httpJson(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) }).catch((e) => {
      throw new Error(`AutoClaw 刷新接口请求失败：${String((e && e.message) || e).slice(0, 120)}`);
    });

  let r = await call(cfg.refreshPath || "/userapi/v1/refresh");

  if (r.data && Number(r.data.code) === REFRESH_FALLBACK_CODE) {
    r = await call(cfg.refreshFallbackPath || "/userapi/v1/agent-refresh");
  }
  if (r.status === 401) return { ok: false, authError: true, message: "登录态已过期，请重新导入或登录" };
  const data = r.data;
  if (!r.ok || !data || typeof data !== "object") {
    return { ok: false, message: `AutoClaw 刷新接口失败（HTTP ${r.status}）` };
  }

  const hasCode = data.code !== undefined && data.code !== null;
  const code = Number(data.code);
  if (hasCode && (code === 401 || code === 410000)) return { ok: false, authError: true, message: "登录态已过期，请重新导入或登录" };
  if (hasCode && code !== 0) {
    const msg = String(data.msg || data.message || "服务器未返回新 token");
    return { ok: false, message: `AutoClaw token 刷新失败 code=${code} msg=${msg}` };
  }
  const d = data.data && typeof data.data === "object" ? data.data : {};
  const token = stripBearer(d.access_token);
  if (!token) return { ok: false, message: "AutoClaw token 刷新失败：服务器未返回新 token" };

  const nextRt = stripBearer(d.refresh_token) || rt;

  let expiresAt = 0;
  let userId = "";
  try {
    const { jwtDecode } = require("../util.cjs");
    const payload = jwtDecode(token);
    if (payload && payload.exp) expiresAt = Number(payload.exp) * 1000;
    const uid = payload && (payload.uid || (payload.payload && payload.payload.user_id));
    if (uid) userId = String(uid);
  } catch {   }
  return { ok: true, token, refreshToken: nextRt, expiresAt, userId, noPersist: true };
}

module.exports = { refreshToken, stripBearer, REFRESH_FALLBACK_CODE };
