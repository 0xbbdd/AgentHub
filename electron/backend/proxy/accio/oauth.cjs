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

const crypto = require("node:crypto");
const auth = require("./auth.cjs");
const endpoints = require("./endpoints.cjs");


const PENDING_TTL_MS = 6 * 60 * 1000;


const pending = new Map();

function sweep() {
  const now = Date.now();
  for (const [state, p] of pending) if (now - p.createdAt > PENDING_TTL_MS) pending.delete(state);
}


function randomSecret() {
  return crypto.randomBytes(32).toString("base64url");
}


function buildAuthorizeUrl(channel, state, challenge, returnUrl) {
  const region = endpoints.regionOf(channel);
  const q = new URLSearchParams({
    return_url: returnUrl,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    client_id: endpoints.CLIENT_ID,
  });
  return `${region.loginBase}/login?${q.toString()}`;
}


function beginLogin(channel, returnUrl) {
  const verifier = randomSecret();
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const state = crypto.randomBytes(16).toString("hex");
  sweep();
  pending.set(state, { channel, verifier, redirectUri: returnUrl, createdAt: Date.now() });
  return { authUrl: buildAuthorizeUrl(channel, state, challenge, returnUrl), state };
}


function takePending(state) {
  sweep();
  const entry = pending.get(String(state || ""));
  if (!entry) return null;
  pending.delete(String(state));
  return entry;
}

function dropPending(state) {
  pending.delete(String(state || ""));
}


async function exchangeCode(channel, code, verifier, redirectUri) {
  const body = { code, codeVerifier: verifier, clientId: endpoints.CLIENT_ID, redirectUri };
  const response = await auth.postJson(channel, endpoints.OAUTH_TOKEN_PATH, body);
  if (!response.ok) {
    throw Object.assign(new Error(`Accio 授权码换令牌失败（HTTP ${response.status}）`), { status: response.status });
  }
  const data = auth.unwrapData(response.data);
  const accessToken = String((data && (data.accessToken || data.access_token || data.token)) || "").trim();
  if (!accessToken) {
    throw Object.assign(new Error("Accio 换码响应缺少 accessToken"), { status: 502 });
  }
  const refreshToken = String((data && (data.refreshToken || data.refresh_token)) || "").trim();
  const expiresAt = Number(data && (data.expiresAt || data.expires_at)) || 0;
  return { accessToken, refreshToken, expiresAt };
}


function parseCallback(query) {
  const error = String((query && query.error) || "").trim();
  if (error) throw Object.assign(new Error(`授权被拒绝（${error}）`), { status: 400 });
  const code = String((query && query.code) || "").trim();
  const state = String((query && query.state) || "").trim();
  if (!code) throw Object.assign(new Error("回调没有携带授权码"), { status: 400 });
  if (!state) throw Object.assign(new Error("回调没有携带 state，无法确认这次登录归属"), { status: 400 });
  if (code.length > 8192 || state.length > 512) {
    throw Object.assign(new Error("回调参数超长，已拒绝"), { status: 400 });
  }
  return { code, state };
}

module.exports = { beginLogin, takePending, exchangeCode, parseCallback, buildAuthorizeUrl };
