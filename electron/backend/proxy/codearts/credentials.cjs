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

const oauth = require("./oauth.cjs");


const REFRESH_MARGIN_MS = 15 * 60 * 1000;

function unpack(secrets) {
  const raw = String((secrets && secrets.token) || "");
  if (!raw.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && parsed.accessKeyId ? parsed : null;
  } catch {
    return null;
  }
}


function credentialFrom(account, secrets) {
  const s = secrets || {};
  const packed = unpack(secrets);
  const meta = (account && account.meta) || {};
  const ctx = (packed && packed.oauthContext) || meta.oauthContext || s.oauthContext || null;
  return {
    access_key_id: String((packed && packed.accessKeyId) || s.accessKeyId || s.access_key_id || "").trim(),
    secret_access_key: String((packed && packed.secretAccessKey) || s.secretAccessKey || s.secret_access_key || "").trim(),
    security_token: String((packed && packed.securityToken) || s.securityToken || s.security_token || "").trim(),
    domain_id: String(meta.domainId || meta.domain_id || s.domainId || "").trim(),
    user_id: String(meta.userId || meta.user_id || s.userId || "").trim(),
    user_name: String(meta.userName || meta.user_name || s.userName || "").trim(),
    refresh_token: String((packed && packed.refreshToken) || s.refreshToken || s.refresh_token || "").trim(),
    expires_at: Number((packed && packed.expiresAt) || s.expiresAt || s.expires_at || meta.expiresAt || 0) || 0,
    login_type: String(meta.loginType || meta.login_type || "WEB"),
    oauth_context: ctx,
  };
}

function parseExpiryMs(v) {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : 0;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
    const p = Date.parse(v);
    return Number.isFinite(p) && p > 0 ? p : 0;
  }
  return 0;
}

function toStoreFields(credential) {
  const expiresMs = parseExpiryMs(credential.expires_at);
  return {
    token: JSON.stringify({
      accessKeyId: credential.access_key_id,
      secretAccessKey: credential.secret_access_key,
      securityToken: credential.security_token,
      refreshToken: credential.refresh_token,
      expiresAt: expiresMs,
      oauthContext: credential.oauth_context || null,
    }),
    refreshToken: credential.refresh_token,
    expiresAt: expiresMs,
  };
}

function valid(credential) {
  return !!(credential && credential.access_key_id && credential.secret_access_key && credential.security_token);
}


function expiring(credential) {
  if (!credential || !credential.expires_at) return true;
  return credential.expires_at - Date.now() <= REFRESH_MARGIN_MS;
}


const flights = new Map();


function inheritIdentity(fresh, existing) {
  const fromJwt = oauth.identityFromRefreshToken(fresh.refresh_token);
  return {
    ...fresh,
    expires_at: parseExpiryMs(fresh.expires_at),
    domain_id: fresh.domain_id || (fromJwt && fromJwt.domain_id) || existing.domain_id || "",
    user_id: fresh.user_id || (fromJwt && fromJwt.user_id) || existing.user_id || "",
    user_name: fresh.user_name || (fromJwt && fromJwt.user_name) || existing.user_name || "",
    login_type: existing.login_type || "WEB",
    oauth_context: existing.oauth_context,
  };
}

async function ensureFresh(account, secrets, force) {
  const existing = credentialFrom(account, secrets);
  if (!force && !expiring(existing)) {
    return { ok: true, credential: existing };
  }
  if (!existing.refresh_token || !existing.oauth_context) {
    return { ok: false, message: "CodeArts 凭据缺少 refresh token / OAuth 上下文，无法续期，请重新登录" };
  }
  const key = existing.refresh_token.slice(0, 24);
  if (flights.has(key)) return flights.get(key);

  const promise = (async () => {
    try {
      const fresh = await oauth.refreshCredential(existing);
      const merged = inheritIdentity(fresh, existing);

      merged.domain_id = existing.domain_id || merged.domain_id;
      merged.user_id = existing.user_id || merged.user_id;
      return { ok: true, credential: merged, refreshed: true, fields: toStoreFields(merged) };
    } catch (e) {
      return { ok: false, message: String((e && e.message) || e), status: (e && e.status) || 502 };
    }
  })();

  flights.set(key, promise);
  try {
    return await promise;
  } finally {
    flights.delete(key);
  }
}

module.exports = { credentialFrom, toStoreFields, valid, expiring, ensureFresh, REFRESH_MARGIN_MS };
