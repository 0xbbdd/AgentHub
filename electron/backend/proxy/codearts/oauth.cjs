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

const dpop = require("./dpop.cjs");
const redact = require("./redact.cjs");

const CLIENT_ID = "vscode-codebot";
const TOKEN_URL = "https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens";
const WEB_LOGIN_BASE = "https://codearts.huaweicloud.com";
const CALLBACK_PATH = "/oauth/callback";

const PKCE_METHOD = "SHA-256";
const REQUEST_TIMEOUT_MS = 30000;

function formEncode(value) {
  return encodeURIComponent(String(value)).replace(/%20/g, "+");
}


async function tokenErrorDetail(resp, secrets) {
  const text = await resp.text().catch(() => "");
  let detail = text.slice(0, 300);
  try {
    const payload = JSON.parse(text);
    detail = String((payload && (payload.error_description || payload.error || payload.message)) || detail);
  } catch {   }
  return redact.redactValues(detail, secrets || [], false);
}


async function parseTokenResponse(resp, context, previousRefreshToken) {
  if (!resp.ok) {
    const detail = await tokenErrorDetail(resp, [previousRefreshToken, context && context.code_verifier].filter(Boolean));
    const status = resp.status >= 400 && resp.status < 500 ? resp.status : 502;
    throw Object.assign(new Error(`CodeArts 令牌请求被拒（HTTP ${resp.status}）：${detail}`), { status });
  }
  let payload;
  try { payload = await resp.json(); } catch { payload = null; }
  const creds = payload && payload.credentials ? payload.credentials : payload;
  if (!creds || !creds.access_key_id || !creds.secret_access_key || !creds.security_token) {
    throw Object.assign(new Error("CodeArts 令牌响应缺少 access_key_id / secret_access_key / security_token"), { status: 502 });
  }
  if (!creds.refresh_token) {
    throw Object.assign(new Error("CodeArts 令牌响应没有 refresh token，该凭据无法续期，拒绝收下（请重新登录）"), { status: 502 });
  }
  return {
    access_key_id: String(creds.access_key_id),
    secret_access_key: String(creds.secret_access_key),
    security_token: String(creds.security_token),
    expires_at: String(creds.expiration || ""),
    refresh_token: String(creds.refresh_token),
  };
}


async function tokenRequest(formFields, context, previousRefreshToken, fetchImpl) {
  if (!context || !context.dpop_key_pair) {
    throw Object.assign(new Error("CodeArts 凭据缺少 OAuth 上下文（DPoP 密钥），请重新登录"), { status: 400 });
  }
  const proof = dpop.proof(context.dpop_key_pair, "POST", TOKEN_URL, Date.now());
  const body = formFields.map(([k, v]) => `${formEncode(k)}=${formEncode(v)}`).join("&");
  const fetchFn = fetchImpl || globalThis.fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  let resp;
  try {
    resp = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", DPoP: proof },
      body,
      signal: ctrl.signal,
    });
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    throw Object.assign(new Error(`CodeArts 令牌请求失败：${(e && e.message) || e}`), { status: timedOut ? 504 : 502 });
  } finally {
    clearTimeout(timer);
  }
  return parseTokenResponse(resp, context, previousRefreshToken);
}


async function exchangeAuthorizationCode(code, redirectUri, context, fetchImpl) {
  const form = [
    ["client_id", CLIENT_ID],
    ["code", String(code || "").trim()],
    ["code_verifier", context.code_verifier],
    ["grant_type", "authorization_code"],
    ["redirect_uri", redirectUri],
  ];
  const cred = await tokenRequest(form, context, "", fetchImpl);
  cred.login_type = "WEB";
  return cred;
}


async function refreshCredential(existing, fetchImpl) {
  const context = existing && existing.oauth_context;
  if (!context) {
    throw Object.assign(new Error("CodeArts 凭据缺少 OAuth 上下文（PKCE/DPoP），请重新登录"), { status: 400 });
  }
  const refreshToken = String(existing.refresh_token || "").trim();
  if (!refreshToken) {
    throw Object.assign(new Error("CodeArts 凭据没有 refresh token，请重新登录"), { status: 400 });
  }
  const form = [
    ["client_id", CLIENT_ID],
    ["code_verifier", context.code_verifier],
    ["grant_type", "refresh_token"],
    ["refresh_token", refreshToken],
  ];
  const fresh = await tokenRequest(form, context, refreshToken, fetchImpl);
  return {
    ...fresh,
    domain_id: fresh.domain_id || existing.domain_id || "",
    user_id: fresh.user_id || existing.user_id || "",
    user_name: fresh.user_name || existing.user_name || "",
    login_type: existing.login_type || "WEB",
  };
}


function buildAuthorizeUrl(port, state, challenge, extraQuery) {
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: `http://127.0.0.1:${port}${CALLBACK_PATH}`,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: PKCE_METHOD,
    state,
  });
  if (extraQuery) for (const [k, v] of Object.entries(extraQuery)) q.append(k, v);
  return `${WEB_LOGIN_BASE}/login?${q.toString()}`;
}


function identityFromRefreshToken(refreshToken) {
  try {
    const parts = String(refreshToken || "").split(".");
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return {
      domain_id: String(payload.domain_id || ""),
      user_id: String(payload.user_id || payload.uid || ""),
      user_name: String(payload.user_name || payload.name || ""),
    };
  } catch {
    return null;
  }
}

module.exports = {
  CLIENT_ID, TOKEN_URL, WEB_LOGIN_BASE, CALLBACK_PATH, PKCE_METHOD,
  exchangeAuthorizationCode, refreshCredential, buildAuthorizeUrl, identityFromRefreshToken,
};
