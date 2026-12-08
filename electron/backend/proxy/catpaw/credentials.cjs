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
const CatPawError = require("./errors.cjs");
const log = require("./log.cjs");


const MAX_AUTH_FILE_SIZE = 64 * 1024;

const MAX_TOKEN_LENGTH = 8192;
const MAX_USER_UID_LENGTH = 256;


function catpawHome() {
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  return path.join(home, ".meituan-catpaw");
}


function desktopAuthFile() {
  return path.join(catpawHome(), "auth.json");
}

function passportTokenOf(cookie) {
  const KEY = "x-passport-token=";
  for (const segment of String(cookie || "").split(";")) {
    const trimmed = segment.trim();
    if (trimmed.slice(0, KEY.length).toLowerCase() === KEY) {
      const value = trimmed.slice(KEY.length).trim();
      if (value) return value;
    }
  }
  return String(cookie || "").trim();
}


function safeField(value, field, maxLength) {
  const trimmed = String(value == null ? "" : value).trim();
  if (!trimmed) throw new Error(`CatPaw 本地登录态缺少 ${field}`);
  if (trimmed.length > maxLength || /[\r\n;]/.test(trimmed)) {
    throw new Error(`CatPaw 本地登录态中的 ${field} 格式无效`);
  }
  return trimmed;
}

function readDesktopLogin() {
  const file = desktopAuthFile();
  let meta;
  try {
    meta = fs.lstatSync(file);
  } catch (e) {
    if (e && e.code === "ENOENT") {
      throw new Error(`未找到 CatPaw 本地登录态（${file}），请先在 CatPaw 桌面端登录`);
    }
    throw new Error(`无法访问 CatPaw 本地登录态（${file}）: ${String((e && e.message) || e)}`);
  }
  if (meta.isSymbolicLink()) throw new Error("CatPaw 本地登录态路径是符号链接，已拒绝读取");
  if (!meta.isFile()) throw new Error("CatPaw 本地登录态路径不是普通文件");
  if (meta.size === 0 || meta.size > MAX_AUTH_FILE_SIZE) throw new Error("CatPaw 本地登录态文件大小异常");
  const modifiedAt = Math.floor(meta.mtimeMs || 0);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error("CatPaw 本地登录态文件无法解析");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("CatPaw 本地登录态根节点不是 JSON 对象");
  }
  const auth = parsed.auth && typeof parsed.auth === "object" ? parsed.auth : {};
  const account = parsed.account && typeof parsed.account === "object" ? parsed.account : {};
  const loginType = String(auth.loginType == null ? "" : auth.loginType).trim().toLowerCase();
  if (loginType && loginType !== "passport") {
    throw new Error(`当前 CatPaw 登录方式 ${loginType} 暂不支持自动直连`);
  }
  const token = safeField(auth.accessToken, "auth.accessToken", MAX_TOKEN_LENGTH);
  const uidRaw = account.uid === null || account.uid === undefined ? "" : String(account.uid);
  const loginRaw = account.loginName === null || account.loginName === undefined ? "" : String(account.loginName);
  const uid = uidRaw.trim() ? safeField(uidRaw, "account.uid", MAX_USER_UID_LENGTH) : "";
  const loginName = loginRaw.trim() ? safeField(loginRaw, "account.loginName", MAX_USER_UID_LENGTH) : "";
  if (!uid && !loginName) throw new Error("CatPaw 本地登录态缺少 account.uid 或 account.loginName");
  return {
    token,
    uid: uid || loginName,
    loginName,
    modifiedAt,
    tokenTail: token.slice(-4),
  };
}


function desktopSummary() {
  const login = readDesktopLogin();
  return {
    uid: login.uid,
    loginName: login.loginName,
    tokenTail: login.tokenTail,
    modifiedAt: login.modifiedAt,
  };
}


function envCredentials() {
  const cookie = String(process.env.CATPAW_COOKIE || "").trim();
  if (!cookie) return null;
  const uid = String(process.env.CATPAW_USER_UID || "").trim();
  return { token: passportTokenOf(cookie), uid };
}

function resolveCredentials(account, secrets) {
  const meta = (secrets && secrets.meta) || (account && account.meta) || {};
  if (meta.desktop) {
    try {
      const login = readDesktopLogin();
      log.verbose(`凭证来源 桌面端实时登录态（账号 ${account.id}，uid ${login.uid || "-"}）`);
      return { token: login.token, uid: login.uid };
    } catch (e) {

      log.verbose(`桌面端登录态不可读（${(e && e.message) || e}），回落账号记录里的凭证`);
    }
  }
  const token = String((secrets && secrets.token) || "").trim();
  if (token) {
    const uid = String((account && account.uid) || meta.uid || "").trim();
    log.verbose(`凭证来源 账号记录（账号 ${(account && account.id) || "-"}，uid ${uid || "-"}）`);
    return { token, uid };
  }
  const env = envCredentials();
  if (env) {
    log.verbose(`凭证来源 环境变量（CATPAW_COOKIE）`);
    return env;
  }
  try {
    const login = readDesktopLogin();
    log.verbose(`凭证来源 默认登录态（uid ${login.uid || "-"}）`);
    return { token: login.token, uid: login.uid };
  } catch {

  }
  throw new CatPawError(503, "CatPaw 没有可用的登录凭证：请在账号页添加账号（粘贴登录态或从本机客户端导入）", {
    fatal: true,
  });
}

module.exports = {
  catpawHome,
  desktopAuthFile,
  passportTokenOf,
  readDesktopLogin,
  desktopSummary,
  envCredentials,
  resolveCredentials,
  MAX_AUTH_FILE_SIZE,
};
