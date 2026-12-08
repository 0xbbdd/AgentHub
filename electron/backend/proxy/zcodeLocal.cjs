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
const crypto = require("node:crypto");
const { execSync } = require("node:child_process");
const config = require("../config.cjs");
const { localAppData: defaultLocalAppData } = require("../platform-paths.cjs");
const hostPlatform = require("../platform/index.cjs");

const ENC_PREFIX = "enc:v1:";
const NONCE_SIZE = 12;

function defaultSecret() {
  if (process.env.ZCODE_CREDENTIAL_SECRET) return process.env.ZCODE_CREDENTIAL_SECRET;
  let username = "unknown";
  try { username = os.userInfo().username; } catch {   }
  return `zcode-credential-fallback:${hostPlatform.name}:${os.homedir()}:${username}`;
}

function deriveKey(secret) {
  return crypto.createHash("sha256").update(String(secret || defaultSecret())).digest();
}

function isEnc(value) {
  return typeof value === "string" && value.startsWith(ENC_PREFIX);
}


function encDecrypt(value, secret) {
  if (!isEnc(value)) return value;
  const parts = value.slice(ENC_PREFIX.length).split(".");
  if (parts.length !== 3) throw new Error("enc:v1 格式不正确（应为 nonce.tag.cipher 三段）");
  const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(secret), Buffer.from(parts[0], "base64url"));
  decipher.setAuthTag(Buffer.from(parts[1], "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(parts[2], "base64url")), decipher.final()]).toString("utf8");
}

function encEncrypt(plain, secret) {
  const nonce = crypto.randomBytes(NONCE_SIZE);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(secret), nonce);
  const text = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return ENC_PREFIX + [nonce, cipher.getAuthTag(), text].map((b) => Buffer.from(b).toString("base64url")).join(".");
}


function tryDecrypt(value, secret) {
  try {
    return encDecrypt(value, secret);
  } catch {
    return "";
  }
}

function v2Dir() {
  return process.env.ZCODE_V2_DIR || path.join(os.homedir(), ".zcode", "v2");
}

function paths() {
  const dir = v2Dir();
  return {
    dir,
    credentials: path.join(dir, "credentials.json"),
    config: path.join(dir, "config.json"),
    telemetry: path.join(dir, "telemetry-state.json"),
    setting: path.join(dir, "setting.json"),
    providerConfig: path.join(dir, "provider_config.json"),
    planCache: path.join(dir, "coding-plan-cache.json"),
    profilesJson: path.join(dir, "account-profiles", "profiles.json"),
    profilesDir: path.join(dir, "account-profiles"),
  };
}

function isNewGen() {
  return fs.existsSync(paths().providerConfig);
}

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}


function atomicWriteJson(file, obj) {
  const tmp = `${file}.agenthub-tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

function jwtPayload(token) {
  try {
    const parts = String(token || "").trim().split(".");
    if (parts.length < 2) return {};
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return payload && typeof payload === "object" ? payload : {};
  } catch {
    return {};
  }
}

function uidFromJwt(token) {
  const p = jwtPayload(token);
  return String(p.user_id || p.sub || "");
}

function parseCodingPlanKeyName(keyName) {
  const m = /^account-provider:coding-plan:account:([a-z0-9-]+-coding-plan):account:([0-9a-zA-Z-]+):api-key$/.exec(String(keyName || ""));
  return m ? { family: m[1], uid: m[2] } : null;
}

function parseCredentials(json) {
  const out = {
    provider: "", jwt: "", accessToken: "", refreshToken: "", userInfo: null,
    codingPlanKeys: [], relayPassHashEnc: "", relayKeys: {}, unknownKeys: [], decryptOk: false,
  };
  if (!json || typeof json !== "object") return out;
  const secret = defaultSecret();
  for (const [key, value] of Object.entries(json)) {
    if (key.startsWith("web-remote-control:")) {
      out.relayKeys[key] = value;
      if (key === "web-remote-control:external-relay:pass_hash") out.relayPassHashEnc = String(value || "");
      continue;
    }
    if (key === "zcodejwttoken") {
      out.jwt = tryDecrypt(value, secret);
      if (out.jwt) out.decryptOk = true;
      continue;
    }
    if (key === "oauth:active_provider") {
      out.provider = tryDecrypt(value, secret);
      continue;
    }
    let m = /^oauth:(zai|bigmodel):access_token$/.exec(key);
    if (m) { out.accessToken = tryDecrypt(value, secret); continue; }
    m = /^oauth:(zai|bigmodel):refresh_token$/.exec(key);
    if (m) { out.refreshToken = tryDecrypt(value, secret); continue; }
    m = /^oauth:(zai|bigmodel):user_info$/.exec(key);
    if (m) {
      const plain = tryDecrypt(value, secret);
      try { out.userInfo = plain ? JSON.parse(plain) : null; } catch { out.userInfo = null; }
      out.userInfoRaw = plain;
      continue;
    }
    if (key.startsWith("account-provider:coding-plan:")) {
      const info = parseCodingPlanKeyName(key);
      const plain = tryDecrypt(value, secret);
      if (info && plain) out.codingPlanKeys.push({ keyName: key, family: info.family, uid: info.uid, plain });
      continue;
    }

    out.unknownKeys.push(key);
  }
  return out;
}


function readLive() {
  const file = paths().credentials;
  const json = readJson(file);
  if (!json) return null;
  return { file, raw: json, ...parseCredentials(json) };
}

function readProfiles() {
  const p = paths();
  let list = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(p.profilesJson, "utf8"));
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    return [];
  }
  const out = [];
  for (const prof of list) {
    if (!prof || typeof prof !== "object") continue;
    const credFile = String(prof.cred_file || "");
    let cred = null;
    if (credFile && /^[\w.-]+$/.test(credFile)) {
      const json = readJson(path.join(p.profilesDir, credFile));
      if (json) cred = parseCredentials(json);
    }
    const apiKeys = {};
    const rawKeys = prof.provider_api_keys && typeof prof.provider_api_keys === "object" ? prof.provider_api_keys : {};
    for (const [k, v] of Object.entries(rawKeys)) {
      if (typeof v === "string" && v.trim()) apiKeys[k] = v.trim();
    }
    out.push({
      profileId: String(prof.id || ""),
      uid: String(prof.user_id || ""),
      name: String(prof.name || ""),
      email: String(prof.email || ""),
      avatar: String(prof.avatar || ""),
      family: String(prof.family || ""),
      providerApiKeys: apiKeys,
      cred,
      file: credFile,
    });
  }
  return out;
}

const ZSEAL_PREFIX = "ZCV1:";

function seal(plain) {
  const s = String(plain || "");
  return s ? ZSEAL_PREFIX + config.encryptSecret(s) : "";
}

function unseal(sealed) {
  const raw = String(sealed || "");
  if (!raw) return "";

  const s = raw.startsWith(ZSEAL_PREFIX) ? raw.slice(ZSEAL_PREFIX.length) : raw;

  try {
    const plain = config.decryptSecret(s);
    if (plain) return plain;
    return s.startsWith("enc:v1:") ? s : "";
  } catch {
    return s.startsWith("enc:v1:") ? s : "";
  }
}


function derivedDeviceMid(uidId) {
  const h = crypto.createHash("sha256").update(`zcode-device:${uidId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}


function extractConfigApiKeys(configJson) {
  const out = {};
  const prov = configJson && typeof configJson === "object" ? configJson.provider : null;
  if (!prov || typeof prov !== "object") return out;
  for (const [slot, v] of Object.entries(prov)) {
    const key = v && typeof v === "object" && v.options && typeof v.options === "object" ? v.options.apiKey : "";
    if (typeof key === "string" && key.trim()) out[slot] = key.trim();
  }
  return out;
}


function pickPlanKey(codingPlanKeys, profileApiKeys, expectedUid) {
  const allList = Array.isArray(codingPlanKeys) ? codingPlanKeys : [];


  const list = expectedUid ? allList.filter((k) => k.uid === expectedUid) : allList;
  const indiv = list.find((k) => /zai-individual/.test(k.family));
  if (indiv) return { plain: indiv.plain, uid: indiv.uid };
  const team = list.find((k) => /zai-team/.test(k.family));
  if (team) return { plain: team.plain, uid: team.uid };
  if (list.length) return { plain: list[0].plain, uid: list[0].uid };
  const keys = profileApiKeys || {};
  for (const slot of ["builtin:zai-coding-plan", "builtin:bigmodel-coding-plan"]) {
    if (keys[slot]) return { plain: keys[slot], uid: "" };
  }
  return { plain: "", uid: "" };
}

function accountRecord(parsed, extra) {
  const ex = extra || {};
  const jwt = parsed.jwt || ex.jwtFallback || "";
  const info = parsed.userInfo || {};

  const expectedUid = String(ex.uid || "") || uidFromJwt(jwt) || String(info.user_id || "");
  const planKey = pickPlanKey(parsed.codingPlanKeys, ex.profileApiKeys, expectedUid);
  const uid = expectedUid || planKey.uid || "";
  const email = String(info.email || ex.email || "");
  const name = String(ex.name || info.name || email || (uid ? `ZCode ${uid.slice(0, 6)}` : ""));

  const mid = (() => {
    if (ex.deviceMid) return String(ex.deviceMid);
    const live = readLive();
    const liveUid = live && (uidFromJwt(live.jwt) || (live.codingPlanKeys[0] && live.codingPlanKeys[0].uid));
    const telemetryMid = (() => {
      const t = readJson(paths().telemetry);
      return String((t && t.deviceMid) || "");
    })();
    if (telemetryMid && uid && liveUid && uid === liveUid) {
      let heldByOther = false;
      try {
        heldByOther = require("./store.cjs")
          .listAccounts("zcode")
          .some((a) => a.uid !== uid && String((a.meta && a.meta.deviceMid) || "") === telemetryMid);
      } catch {   }
      if (!heldByOther) return telemetryMid;
    }
    if (uid) return derivedDeviceMid(uid);
    return telemetryMid || "";
  })();
  return {
    uid,
    name,
    token: jwt,
    refreshToken: planKey.plain,
    meta: {
      provider: parsed.provider || String(ex.provider || "zai"),
      email,
      avatar: String(info.avatar || info.avatarUrl || ex.avatar || ""),
      ...(mid ? { deviceMid: mid } : {}),
      sw: buildSwitchSnapshot(parsed, "", uid),
    },
  };
}


function readSwitchSnapshot(acc) {
  let meta = (acc && acc.meta) || {};
  if (typeof meta === "string") {
    try { meta = JSON.parse(meta || "{}"); } catch { meta = {}; }
  }
  const sw = meta && meta.sw && typeof meta.sw === "object" ? meta.sw : null;
  if (!sw) return null;
  const secrets = require("./store.cjs").accountSecrets(acc);
  const jwt = acc.token || secrets.token || "";
  if (!jwt) return null;
  let codingPlanKeys = [];
  try {
    const arr = JSON.parse(unseal(sw.codingPlanKeys) || "[]");
    if (Array.isArray(arr)) codingPlanKeys = arr.filter((k) => k && k.keyName && k.plain);
  } catch {   }
  return {
    provider: String(meta.provider || sw.provider || "zai"),
    jwt,
    accessToken: unseal(sw.accessToken),
    refreshToken: unseal(sw.refreshToken),
    userInfoRaw: unseal(sw.userInfo),
    codingPlanKeys,
    relayPassHashEnc: unseal(sw.relayPassHash),
    deviceMid: String(meta.deviceMid || ""),
    accountId: String(acc.id || ""),
  };
}


function buildSwitchSnapshot(parsed, fallbackRelayEnc, targetUid) {
  if (!parsed) return null;
  const allKeys = Array.isArray(parsed.codingPlanKeys) ? parsed.codingPlanKeys : [];


  const relevantKeys = targetUid ? allKeys.filter((k) => k.uid === targetUid) : allKeys;
  return {
    accessToken: seal(parsed.accessToken),
    refreshToken: seal(parsed.refreshToken),
    userInfo: seal(parsed.userInfoRaw || (parsed.userInfo ? JSON.stringify(parsed.userInfo) : "")),
    codingPlanKeys: seal(JSON.stringify(relevantKeys.map((k) => ({ keyName: k.keyName, plain: k.plain })))),
    relayPassHash: seal(parsed.relayPassHashEnc || fallbackRelayEnc || ""),
  };
}

function anchorPath() {
  const dir = path.join(config.dataDir(), "proxy");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "zcode-remote-anchor.json");
}

function readAnchor() {
  const file = anchorPath();
  return readJson(file);
}

function saveAnchor(data) {
  const file = anchorPath();
  atomicWriteJson(file, data);
}


function findLatestBackupDeviceSid() {
  try {
    const root = path.join(config.dataDir(), "proxy", "zcode-switch-backup");
    if (!fs.existsSync(root)) return "";
    const dirs = fs.readdirSync(root).filter((n) => /^\d+$/.test(n)).sort((a, b) => Number(b) - Number(a));
    for (const d of dirs) {
      const sf = path.join(root, d, "setting.json");
      if (fs.existsSync(sf)) {
        const j = readJson(sf);
        if (j && j.webRemoteControlExternalRelayDevice && j.webRemoteControlExternalRelayDevice.deviceSid) {
          const sid = String(j.webRemoteControlExternalRelayDevice.deviceSid).trim();
          if (sid) return sid;
        }
      }
    }
  } catch {}
  return "";
}


function findLatestBackupPassHashEnc() {
  try {
    const root = path.join(config.dataDir(), "proxy", "zcode-switch-backup");
    if (!fs.existsSync(root)) return "";
    const dirs = fs.readdirSync(root).filter((n) => /^\d+$/.test(n)).sort((a, b) => Number(b) - Number(a));
    for (const d of dirs) {
      const cf = path.join(root, d, "credentials.json");
      if (fs.existsSync(cf)) {
        const j = readJson(cf);
        if (j && j["web-remote-control:external-relay:pass_hash"]) {
          const h = String(j["web-remote-control:external-relay:pass_hash"]).trim();
          if (h) return h;
        }
      }
    }
  } catch {}
  return "";
}

function findOriginalMidFromBackups() {
  try {
    const root = path.join(config.dataDir(), "proxy", "zcode-switch-backup");
    if (!fs.existsSync(root)) return "";
    const dirs = fs.readdirSync(root).filter((n) => /^\d+$/.test(n)).sort((a, b) => Number(a) - Number(b));
    for (const d of dirs) {
      const tf = path.join(root, d, "telemetry-state.json");
      if (fs.existsSync(tf)) {
        const j = readJson(tf);
        const mid = String((j && j.deviceMid) || "").trim();
        if (mid) return mid;
      }
    }
  } catch {}
  return "";
}


function getOrCreateAnchor() {
  let anchor = readAnchor();
  if (!anchor || typeof anchor !== "object") anchor = {};
  const p = paths();
  const liveSetting = readJson(p.setting) || {};
  const bakSetting = readJson(p.setting + ".bak") || {};
  const liveCred = readJson(p.credentials) || {};


  if (!anchor.deviceSid) {
    anchor.deviceSid =
      (liveSetting.webRemoteControlExternalRelayDevice && String(liveSetting.webRemoteControlExternalRelayDevice.deviceSid || "").trim()) ||
      (bakSetting.webRemoteControlExternalRelayDevice && String(bakSetting.webRemoteControlExternalRelayDevice.deviceSid || "").trim()) ||
      findLatestBackupDeviceSid() ||
      "";
  }


  if (!anchor.passHashEnc) {
    anchor.passHashEnc =
      (liveCred["web-remote-control:external-relay:pass_hash"] && String(liveCred["web-remote-control:external-relay:pass_hash"]).trim()) ||
      findLatestBackupPassHashEnc() ||
      "";
  }


  const projectSet = new Set(Array.isArray(anchor.projects) ? anchor.projects : []);
  for (const list of [liveSetting.recentProjects, bakSetting.recentProjects]) {
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item && typeof item === "string" && item.trim()) projectSet.add(item.trim());
      }
    }
  }
  anchor.projects = Array.from(projectSet);


  if (!Array.isArray(anchor.sessions) || anchor.sessions.length <= 1) {
    if (Array.isArray(bakSetting.lastWorkspaceSession) && bakSetting.lastWorkspaceSession.length > 1) {
      anchor.sessions = bakSetting.lastWorkspaceSession;
    } else if (Array.isArray(liveSetting.lastWorkspaceSession) && liveSetting.lastWorkspaceSession.length > 1) {
      anchor.sessions = liveSetting.lastWorkspaceSession;
    }
  }


  if (!anchor.remoteContext) {
    anchor.remoteContext =
      liveSetting.webRemoteControlLastEnabledContext ||
      bakSetting.webRemoteControlLastEnabledContext ||
      null;
  }

  if (!anchor.remoteMid) {
    const liveMid = String((readJson(p.telemetry) || {}).deviceMid || "");
    anchor.remoteMid = findOriginalMidFromBackups() || liveMid || "";
    if (anchor.remoteMid) anchor.remoteMidSavedAt = Date.now();
  }


  if (anchor.deviceSid || anchor.passHashEnc || anchor.remoteMid || (anchor.projects && anchor.projects.length)) {
    try {
      saveAnchor(anchor);
    } catch {}
  }
  return anchor;
}

function mergeWriteCredentials(target, liveJson) {
  const secret = defaultSecret();
  const out = { ...liveJson };
  const anchor = getOrCreateAnchor();


  for (const key of Object.keys(out)) {
    if (key.startsWith("account-provider:coding-plan:")) delete out[key];
  }

  for (const prov of ["zai", "bigmodel"]) {
    delete out[`oauth:${prov}:access_token`];
    delete out[`oauth:${prov}:refresh_token`];
    delete out[`oauth:${prov}:user_info`];
  }

  const p = target.provider === "bigmodel" ? "bigmodel" : "zai";
  out["oauth:active_provider"] = encEncrypt(p, secret);
  if (target.accessToken) out[`oauth:${p}:access_token`] = encEncrypt(target.accessToken, secret);
  if (target.refreshToken) out[`oauth:${p}:refresh_token`] = encEncrypt(target.refreshToken, secret);
  if (target.userInfoRaw) out[`oauth:${p}:user_info`] = encEncrypt(target.userInfoRaw, secret);
  out["zcodejwttoken"] = encEncrypt(target.jwt, secret);
  for (const k of target.codingPlanKeys || []) {
    out[k.keyName] = encEncrypt(k.plain, secret);
  }


  const passHash = anchor.passHashEnc || liveJson["web-remote-control:external-relay:pass_hash"] || target.relayPassHashEnc;
  if (passHash) {
    out["web-remote-control:external-relay:pass_hash"] = passHash;
  }
  return out;
}


function verifyCredentialsWritten(file, target, beforeJson) {
  const json = readJson(file);
  if (!json) return { ok: false, message: "回读 credentials.json 解析失败" };
  const parsed = parseCredentials(json);
  if (!parsed.jwt || parsed.jwt !== target.jwt) return { ok: false, message: "zcodejwttoken 与写入值不一致" };
  const uid = uidFromJwt(target.jwt);
  if (uid && uidFromJwt(parsed.jwt) !== uid) return { ok: false, message: "写入后的账号 uid 与目标不一致" };


  const anchor = getOrCreateAnchor();
  const currentPassHash = json["web-remote-control:external-relay:pass_hash"];
  const expectedPassHash = anchor.passHashEnc || (beforeJson && beforeJson["web-remote-control:external-relay:pass_hash"]);
  if (expectedPassHash && currentPassHash !== expectedPassHash) {
    return { ok: false, message: "远程连接 pass_hash 被改变，已拒绝生效" };
  }


  const WHITELIST = new Set([
    "oauth:active_provider", "oauth:zai:access_token", "oauth:zai:refresh_token", "oauth:zai:user_info",
    "oauth:bigmodel:access_token", "oauth:bigmodel:refresh_token", "oauth:bigmodel:user_info", "zcodejwttoken",
  ]);
  for (const k of Object.keys(beforeJson || {})) {
    if (WHITELIST.has(k) || k.startsWith("account-provider:coding-plan:")) continue;
    if (!(k in json)) return { ok: false, message: `原有键丢失：${k}` };
  }
  return { ok: true, message: "" };
}


function alignFamilyDomain(provider) {
  const file = paths().setting;
  const bakFile = file + ".bak";
  const json = readJson(file) || {};
  let bakJson = {};
  if (fs.existsSync(bakFile)) {
    try { bakJson = JSON.parse(fs.readFileSync(bakFile, "utf8")) || {}; } catch {}
  }
  const anchor = getOrCreateAnchor();


  json.providerFamilyDomain = provider;
  json.providerFamilyDomainUpdatedAt = Math.floor(Date.now());


  const projectSet = new Set();
  const mergedProjects = [];
  const candidateProjects = (json.recentProjects || [])
    .concat(bakJson.recentProjects || [])
    .concat(anchor.projects || []);
  for (const item of candidateProjects) {
    if (item && typeof item === "string" && !projectSet.has(item)) {
      projectSet.add(item);
      mergedProjects.push(item);
    }
  }
  json.recentProjects = mergedProjects;


  if (!Array.isArray(json.lastWorkspaceSession) || json.lastWorkspaceSession.length <= 1) {
    if (Array.isArray(bakJson.lastWorkspaceSession) && bakJson.lastWorkspaceSession.length > 1) {
      json.lastWorkspaceSession = bakJson.lastWorkspaceSession;
    } else if (Array.isArray(anchor.sessions) && anchor.sessions.length > 1) {
      json.lastWorkspaceSession = anchor.sessions;
    }
  }


  const targetSid =
    anchor.deviceSid ||
    (json.webRemoteControlExternalRelayDevice && String(json.webRemoteControlExternalRelayDevice.deviceSid || "").trim()) ||
    (bakJson.webRemoteControlExternalRelayDevice && String(bakJson.webRemoteControlExternalRelayDevice.deviceSid || "").trim()) ||
    "";
  if (targetSid) {
    json.webRemoteControlExternalRelayDevice = { deviceSid: targetSid };
  }


  const context = anchor.remoteContext || bakJson.webRemoteControlLastEnabledContext || json.webRemoteControlLastEnabledContext;
  if (context) {
    json.webRemoteControlLastEnabledContext = context;
  }


  try {
    saveAnchor({
      ...anchor,
      ...(targetSid ? { deviceSid: targetSid } : {}),
      projects: json.recentProjects,
      sessions: json.lastWorkspaceSession,
      ...(context ? { remoteContext: context } : {}),
    });
  } catch {}

  try {
    atomicWriteJson(file, json);
    atomicWriteJson(bakFile, json);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: String((e && e.message) || e) };
  }
}


function verifySettingWritten() {
  const file = paths().setting;
  const json = readJson(file);
  if (!json) return { ok: false, message: "回读 setting.json 解析失败" };
  if (!Number.isInteger(json.providerFamilyDomainUpdatedAt)) {
    return { ok: false, message: "providerFamilyDomainUpdatedAt 必须为整型，防止 ZCode schema 校验失败" };
  }
  const anchor = getOrCreateAnchor();
  if (anchor.deviceSid && (!json.webRemoteControlExternalRelayDevice || json.webRemoteControlExternalRelayDevice.deviceSid !== anchor.deviceSid)) {
    return { ok: false, message: "远程连接 deviceSid 与本机锚定值不一致" };
  }
  return { ok: true, message: "" };
}


function resetPlanCache() {
  try {
    fs.rmSync(paths().planCache, { force: true });
  } catch {   }
}

function applyDeviceMid(target) {
  const p = paths().telemetry;
  const cur = readJson(p) || {};
  const oldMid = String(cur.deviceMid || "");
  let mid = String((target && target.deviceMid) || "");
  let persisted = false;
  if (!mid) {
    mid = derivedDeviceMid(String((target && target.accountId) || "") || crypto.randomUUID());

    try {
      if (target && target.accountId) {
        const store = require("./store.cjs");
        const row = store.getAccount(target.accountId);
        if (row) {
          const meta = typeof row.meta === "string" ? (() => { try { return JSON.parse(row.meta); } catch { return {}; } })() : { ...(row.meta || {}) };
          if (!meta.deviceMid) {
            meta.deviceMid = mid;
            store.updateAccount(row.id, { meta });
            persisted = true;
          }
        }
      }
    } catch {   }
  }
  if (oldMid === mid) return { ok: true, unchanged: true, from: oldMid, to: mid, persisted };
  const next = { ...cur, deviceMid: mid };
  atomicWriteJson(p, next);
  const back = readJson(p);
  if (!back || String(back.deviceMid || "") !== mid) {
    return { ok: false, message: "telemetry-state.json 回读校验失败（deviceMid 未落位）" };
  }
  return { ok: true, from: oldMid, to: mid, persisted };
}

function restoreRemoteMid() {
  const anchor = getOrCreateAnchor();
  const target = String(anchor.remoteMid || "");
  if (!target) return { ok: false, message: "本机锚定指纹不存在（anchor 未初始化 remoteMid），无法恢复" };
  const r = applyDeviceMid({ deviceMid: target });
  if (!r.ok) return r;
  return { ok: true, unchanged: !!r.unchanged, from: r.from, to: r.to, anchorMid: target };
}


function remoteMidState() {
  const anchor = getOrCreateAnchor();
  const anchorMid = String(anchor.remoteMid || "");
  const liveMid = String((readJson(paths().telemetry) || {}).deviceMid || "");
  return {
    anchorMid,
    anchorSavedAt: Number(anchor.remoteMidSavedAt) || 0,
    liveMid,

    claimMode: !!(liveMid && anchorMid && liveMid !== anchorMid),
  };
}

function isZcodeRunning() {
  return hostPlatform.process.isAnyRunning(["ZCode", "zcode"]);
}


function killZcode(timeoutMs = 8000) {
  return hostPlatform.process.killMany(["ZCode", "zcode"], {
    force: true,
    tree: true,
    timeoutMs: Math.max(1000, timeoutMs),
  });
}


function findZcodeExe() {
  const home = os.homedir();
  const localData = defaultLocalAppData();
  const candidates = [

    path.join(process.env.ProgramFiles || "C:\\Program Files", "ZCode", "ZCode.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "ZCode", "ZCode.exe"),
    path.join(localData, "Programs", "ZCode", "ZCode.exe"),
    "E:\\ZCode\\ZCode.exe",
    "D:\\Program Files\\ZCode\\ZCode.exe",

    "/Applications/ZCode.app/Contents/MacOS/ZCode",
    path.join(home, "Applications", "ZCode.app", "Contents", "MacOS", "ZCode"),

    "/usr/bin/zcode",
    "/usr/local/bin/zcode",
    "/opt/ZCode/zcode",
    path.join(home, ".local", "share", "ZCode", "zcode"),
  ];
  const installed = hostPlatform.process.findExecutable(candidates);
  if (installed) return installed;

  if (hostPlatform.isWindows()) {
    try {
      const out = execSync('powershell -NoProfile -Command "Get-Process ZCode -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path"', {
        encoding: "utf8",
        windowsHide: true,
        timeout: 8000,
      }).trim();
      if (out && fs.existsSync(out)) return out;
    } catch {   }
  } else {

    const found = hostPlatform.process.which("zcode") || hostPlatform.process.which("ZCode");
    if (found && fs.existsSync(found)) return found;
  }
  return "";
}


function launchZcode(exe) {
  const file = exe || findZcodeExe();
  if (!file) return { ok: false, message: "未找到 ZCode 可执行文件，请手动启动客户端" };
  return hostPlatform.process.launch(file, [], { windowsHide: false });
}

let _capCache = { file: "", mtimeMs: 0, rules: [] };


function findClientBuiltin() {
  const root = path.join(v2Dir(), "runtime", "provider");
  const hits = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === "zcode-builtin.json") {
        try { hits.push({ p, m: fs.statSync(p).mtimeMs }); } catch {   }
      }
    }
  };
  walk(root, 0);
  hits.sort((a, b) => b.m - a.m);
  return hits[0] || null;
}


function readClientModelRules() {
  const hit = findClientBuiltin();
  if (!hit) return [];
  if (_capCache.file === hit.p && _capCache.mtimeMs === hit.m) return _capCache.rules;
  let rules = [];
  try {
    const j = JSON.parse(fs.readFileSync(hit.p, "utf8"));
    const list = ((((j || {}).config || {}).modelConfigRules) || {}).modelRules || [];
    rules = list
      .map((r) => {
        const cfg = (r || {}).config || {};
        const props = cfg.properties || {};
        const opts = cfg.optionSpecs || {};
        const maxOut = (opts.maxOutputTokens || {}).max;
        return {
          re: (r && r.modelMatch) || "",
          fmt: props.inputFormat || null,
          contextWindow: Number(props.contextWindow) || undefined,
          maxOutputTokens: Number(maxOut) || undefined,
        };
      })
      .filter((r) => r.re);
  } catch { rules = []; }
  _capCache = { file: hit.p, mtimeMs: hit.m, rules };
  return rules;
}

function resolveModelMeta(modelId) {
  const id = String(modelId || "");
  if (!id) return null;
  let hit = null;
  for (const r of readClientModelRules()) {
    let re;
    try { re = new RegExp("^(?:" + r.re + ")$", "i"); } catch { continue; }
    if (!re.test(id)) continue;
    hit = {
      inputFormat: r.fmt || (hit && hit.inputFormat) || null,
      contextWindow: r.contextWindow !== undefined ? r.contextWindow : (hit && hit.contextWindow),
      maxOutputTokens: r.maxOutputTokens !== undefined ? r.maxOutputTokens : (hit && hit.maxOutputTokens),
    };
  }
  return hit;
}


function resolveModelInputFormat(modelId) {
  const m = resolveModelMeta(modelId);
  return m ? m.inputFormat : null;
}

module.exports = {
  ENC_PREFIX, isEnc, defaultSecret, encDecrypt, encEncrypt, tryDecrypt,
  v2Dir, paths, isNewGen, readJson, atomicWriteJson,
  jwtPayload, uidFromJwt, parseCodingPlanKeyName, parseCredentials, readLive, readProfiles,
  extractConfigApiKeys, pickPlanKey, accountRecord,
  readSwitchSnapshot, buildSwitchSnapshot, seal, unseal,
  anchorPath, readAnchor, saveAnchor, getOrCreateAnchor, findOriginalMidFromBackups,
  mergeWriteCredentials, verifyCredentialsWritten, verifySettingWritten, alignFamilyDomain, resetPlanCache,
  derivedDeviceMid, applyDeviceMid, restoreRemoteMid, remoteMidState,
  isZcodeRunning, killZcode, findZcodeExe, launchZcode,
  readClientModelRules, resolveModelInputFormat, resolveModelMeta,
};
