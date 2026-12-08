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
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");


const TOKEN_PREFIX = "workos:";


function ensureTokenPrefix(token) {
  const t = String(token || "").trim();
  if (!t) return "";
  return t.startsWith(TOKEN_PREFIX) ? t : `${TOKEN_PREFIX}${t}`;
}


function jwtClaims(token) {
  const raw = String(token || "").trim().replace(/^workos:/, "");
  const payload = raw.split(".")[1];
  if (!payload) return null;
  try {

    const b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(b64, "base64").toString("utf8");
    const claims = JSON.parse(json);
    return claims && typeof claims === "object" ? claims : null;
  } catch {
    return null;
  }
}


function expiresAtFromJwt(token) {
  const claims = jwtClaims(token);
  const exp = Number(claims && claims.exp);
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0;
}


function accountIdFromJwt(token) {
  const claims = jwtClaims(token) || {};
  for (const key of ["external_id", "clineUserId", "sub"]) {
    const v = String(claims[key] || "").trim();
    if (v) return v;
  }
  return "";
}


function identityFromJwt(token) {
  const claims = jwtClaims(token) || {};
  const text = (key) => String(claims[key] || "").trim();
  const email = text("email");
  const external = text("external_id");
  const account = accountIdFromJwt(token);

  const last = text("lastName");
  const first = text("firstName");
  let person = "";
  if (last && first) person = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(last + first) ? `${last}${first}` : `${first} ${last}`;
  else person = last || first;
  return email || person || account;
}

function parseExpiresAt(value) {
  if (value == null) return 0;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  const t = String(value).trim();
  if (!t) return 0;
  if (/^\d+$/.test(t)) {
    const ms = Number(t);
    return ms > 0 ? ms : 0;
  }
  const parsed = Date.parse(t);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}


function desktopProvidersPath() {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  if (!home) return null;
  return path.join(home, ".cline", "data", "settings", "providers.json");
}

function readDesktopProviders() {
  const file = desktopProvidersPath();
  if (!file) return { ok: false, silent: false, reason: "无法确定用户主目录" };
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { ok: false, silent: true, reason: "absent" };
  }
  let root;
  try {
    root = JSON.parse(text);
  } catch (e) {
    return { ok: false, silent: false, reason: `登录态文件不是合法 JSON：${e.message}` };
  }
  const auth = root && root.providers && root.providers.cline && root.providers.cline.settings && root.providers.cline.settings.auth;
  if (!auth || typeof auth !== "object") return { ok: false, silent: true, reason: "登录态文件里没有 cline 凭证（请先在 Cline 客户端登录）" };
  const token = String(auth.accessToken || "").trim();
  if (!token) return { ok: false, silent: true, reason: "cline 凭证缺少 accessToken" };
  return {
    ok: true,
    auth: {
      accessToken: ensureTokenPrefix(token),
      refreshToken: String(auth.refreshToken || "").trim(),
      expiresAt: parseExpiresAt(auth.expiresAt),
      accountId: String(auth.accountId || "").trim(),
      email: String((auth.metadata && auth.metadata.userInfo && auth.metadata.userInfo.email) || "").trim(),
      name: String((auth.metadata && auth.metadata.userInfo && auth.metadata.userInfo.name) || "").trim(),
    },
  };
}

module.exports = {
  TOKEN_PREFIX,
  ensureTokenPrefix,
  jwtClaims,
  expiresAtFromJwt,
  accountIdFromJwt,
  identityFromJwt,
  parseExpiresAt,
  desktopProvidersPath,
  readDesktopProviders,
};
