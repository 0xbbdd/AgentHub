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
const os = require("node:os");
const path = require("node:path");


const AUTH_KEYS = ["access_token", "refresh_token", "office_identity"];

function authFile() {
  return path.join(os.homedir(), ".box-agent", "config", "auth.json");
}


function readAuth() {
  try {
    const parsed = JSON.parse(fs.readFileSync(authFile(), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}


function readTokens() {
  const j = readAuth();
  if (!j) return null;
  return {
    accessToken: String(j.access_token || "").trim(),
    refreshToken: String(j.refresh_token || "").trim(),
    officeIdentity: String(j.office_identity || "").trim(),
  };
}

function tokenUid(token) {
  try {
    const p = String(token || "").trim().split(".");
    if (p.length < 2) return "";
    const payload = JSON.parse(Buffer.from(p[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return String((payload && (payload.sub || payload.uid || payload.id || payload.iss)) || "");
  } catch {
    return "";
  }
}

function ownedTokens(accountUid, secretsRefresh) {
  const t = readTokens();
  if (!t) return null;
  const fileUid = tokenUid(t.accessToken);
  if (fileUid && accountUid && String(fileUid) === String(accountUid)) return t;
  if (t.refreshToken && secretsRefresh && t.refreshToken === secretsRefresh) return t;
  return null;
}

function writeTokens({ accessToken, refreshToken, officeIdentity } = {}) {
  const file = authFile();
  const cur = readAuth();
  if (!cur) return { ok: false, message: "本地登录文件不存在或不可解析" };
  const next = { ...cur };
  if (accessToken) next.access_token = String(accessToken);
  if (refreshToken) next.refresh_token = String(refreshToken);
  if (officeIdentity) next.office_identity = String(officeIdentity);


  const tmp = `${file}.agenthub-${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {   }
    return { ok: false, message: `写入登录文件失败：${(e && e.message) || e}` };
  }
  try {
    const back = JSON.parse(fs.readFileSync(file, "utf8"));
    if (accessToken && String(back.access_token || "") !== String(accessToken)) {
      return { ok: false, message: "回读校验失败：access_token 未落位" };
    }
  } catch (e) {
    return { ok: false, message: `回读解析失败：${(e && e.message) || e}` };
  }
  return { ok: true, file };
}

module.exports = { authFile, readAuth, readTokens, tokenUid, ownedTokens, writeTokens, AUTH_KEYS };
