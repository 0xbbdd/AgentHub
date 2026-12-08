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
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const store = require("./store.cjs");
const rules = require("./rules.cjs");


const config = require("../config.cjs");
const util = require("./util.cjs");
const adapters = require("./adapters.cjs");
const raccoonAuth = require("./raccoonAuth.cjs");
const zcodeLocal = require("./zcodeLocal.cjs");
const wbCrypto = require("./wbCrypto.cjs");
const qoderAuth = require("./qoderAuth.cjs");
const clineCredentials = require("./cline/credentials.cjs");
const clineLogin = require("./cline/login.cjs");
const { localAppData, roamingAppData } = require("../platform-paths.cjs");
const hostPlatform = require("../platform/index.cjs");

const OAUTH_PORT = 17388;
const OAUTH_TIMEOUT_MS = 180000;
const POLL_INTERVAL_MS = 1500;

function wbAuthCandidateDirs() {
  const suffix = path.join("CodeBuddyExtension", "Data", "Public", "auth");
  return [...new Set([path.join(localAppData(), suffix), path.join(roamingAppData(), suffix)])];
}

function wbAuthDir() {
  const candidates = wbAuthCandidateDirs();
  for (const d of candidates) {
    try {
      if (fs.existsSync(d)) return d;
    } catch {   }
  }
  return candidates[0];
}


const TRAE_APP_DIRS = {

  trae: ["TRAE SOLO CN", "Trae", "trae"],
  trae_cn: ["Trae CN", "Trae", "trae"],
  trae_solo_cn: ["TRAE SOLO CN", "Trae", "trae"],
};

function traeStoragePaths(appDirs) {
  const roots = [...new Set([roamingAppData(), hostPlatform.paths.configHome()])];
  const out = [];
  for (const root of roots) {
    for (const n of appDirs) {
      const p = path.join(root, n, "User", "globalStorage", "storage.json");
      try {
        if (fs.existsSync(p) && !out.includes(p)) out.push(p);
      } catch {   }
    }
  }
  return out;
}

const BC_HEADER_LEN = 6;
const BC_KEY_LEN = 32;
const BC_PREFIX_AES = Buffer.from([116, 99, 5, 16, 0, 0]);
const BC_PREFIX_AES_PRIVATE = Buffer.from([18, 57, 32, 32, 2, 3]);
const BC_AES_A = Buffer.from([82, 9, 106, 213, 48, 54, 165, 56, 191, 64, 163, 158, 129, 243, 215, 251, 124, 227, 57, 130, 155, 47, 255, 135, 52, 142, 67, 68, 196, 222, 233, 203, 84, 123, 148, 50, 166, 194, 35, 61, 238, 76, 149, 11, 66, 250, 195, 78, 8, 46, 161, 102, 40, 217, 36, 178, 118, 91, 162, 73, 109, 139, 209, 37]);
const BC_AES_B = Buffer.from([31, 221, 168, 51, 136, 7, 199, 49, 177, 18, 16, 89, 39, 128, 236, 95, 96, 81, 127, 169, 25, 181, 74, 13, 45, 229, 122, 159, 147, 201, 156, 239, 160, 224, 59, 77, 174, 42, 245, 176, 200, 235, 187, 60, 131, 83, 153, 97, 23, 43, 4, 126, 186, 119, 214, 38, 225, 105, 20, 99, 85, 33, 12, 125]);
const BC_AES_PRIVATE_A = Buffer.from([191, 192, 216, 250, 122, 246, 220, 97, 31, 254, 98, 27, 8, 72, 71, 176, 135, 99, 96, 18, 127, 101, 203, 104, 211, 102, 191, 125, 37, 72, 150, 156, 51, 229, 121, 35, 17, 153, 141, 177, 110, 131, 150, 128, 172, 255, 254, 6, 18, 140, 55, 62, 236, 249, 135, 64, 135, 12, 117, 4, 89, 149, 168, 209]);
const BC_AES_PRIVATE_B = Buffer.from([246, 204, 26, 232, 232, 70, 129, 109, 223, 146, 169, 242, 23, 241, 105, 145, 50, 196, 165, 42, 254, 120, 3, 54, 244, 207, 209, 85, 53, 6, 138, 106, 175, 148, 31, 204, 186, 186, 165, 182, 87, 142, 49, 10, 39, 110, 26, 154, 86, 56, 173, 125, 18, 64, 198, 225, 99, 99, 83, 82, 191, 134, 76, 170]);

function sha512(buf) {
  return crypto.createHash("sha512").update(buf).digest();
}


function byteCryptoDecrypt(raw) {
  if (!Buffer.isBuffer(raw) || raw.length <= BC_HEADER_LEN + BC_KEY_LEN) return null;
  const header = raw.subarray(0, BC_HEADER_LEN);
  let saltA;
  let saltB;
  if (header.equals(BC_PREFIX_AES)) {
    saltA = BC_AES_A;
    saltB = BC_AES_B;
  } else if (header.equals(BC_PREFIX_AES_PRIVATE)) {
    saltA = BC_AES_PRIVATE_A;
    saltB = BC_AES_PRIVATE_B;
  } else {
    return null;
  }
  const keyMaterial = raw.subarray(BC_HEADER_LEN, BC_HEADER_LEN + BC_KEY_LEN);
  const ciphertext = raw.subarray(BC_HEADER_LEN + BC_KEY_LEN);
  if (!ciphertext.length || ciphertext.length % 16 !== 0) return null;
  const salt = Buffer.alloc(64);
  for (let i = 0; i < 64; i++) salt[i] = saltA[i] ^ saltB[i];
  const merged = crypto.createHash("sha512").update(Buffer.concat([sha512(keyMaterial), salt])).digest();
  try {
    const decipher = crypto.createDecipheriv("aes-128-cbc", merged.subarray(0, 16), merged.subarray(16, 32));
    const out = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (out.length < 64) return null;
    if (!sha512(out.subarray(64)).equals(out.subarray(0, 64))) return null;
    return out.subarray(64);
  } catch {
    return null;
  }
}


function parseLooseValue(value) {
  if (value == null) return null;
  if (typeof value === "object") return value;
  const text = String(value).trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {   }
  try {
    const dec = byteCryptoDecrypt(Buffer.from(text, "base64"));
    if (!dec) return null;
    return JSON.parse(dec.toString("utf8"));
  } catch {
    return null;
  }
}


function pick(node, re) {
  const v = util.dig(node, re);
  return v == null ? "" : String(v);
}

function scanWorkBuddy() {
  const out = [];
  const dir = wbAuthDir();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^workbuddy.*\.info$/i.test(f));
  } catch {
    return out;
  }
  for (const f of files) {
    const full = path.join(dir, f);
    const channel = /-ai\.info$/i.test(f) ? "workbuddy_ai" : "workbuddy";
    const isHistory = !/^workbuddy-desktop(-ai)?\.info$/i.test(f);
    {
      try {

        if (fs.existsSync(`${full}.logged-out`)) continue;
        const raw = fs.readFileSync(full, "utf8");
        const parsed = (() => {
          try {
            return JSON.parse(raw);
          } catch {
            return null;
          }
        })();

        let effective = parsed;
        if (parsed && hasEncryptedWrapper(parsed)) {
          const dec = decryptWbFields(parsed);
          if (!dec) {
            out.push({ channel, uid: "", name: "", token: "", refreshToken: "", source: "scan", encrypted: true, file: f });
            continue;
          }
          effective = dec;
        }
        const token = extractWbToken(effective, typeof effective === "string" ? effective : "");
        if (!token) continue;
        const uid = pick(effective, /^(uid|userId|user_id|sub)$/i) || uidFromJwt(token);
        out.push({
          channel,
          uid,
          name: pick(effective, /^(nickname|displayName|userName|name)$/i),
          token,
          refreshToken: pick(effective, /^(refreshToken|refresh_token)$/i),
          expiresAt: util.toMs(pick(effective, /^(expiresAt|expires_at|expiresAtMs)$/i)),

          meta: {
            domain: pick(effective, /^(domain|Domain)$/i),
            enterpriseId: pick(effective, /^(enterpriseId|enterprise_id)$/i),
            editionType: pick(effective, /^editionType$/i),
          },
          source: "scan",
          file: isHistory ? `${f}（历史快照）` : f,
        });
      } catch {   }
    }
  }

  const byKey = new Map();
  for (const c of out) {
    const key = `${c.channel}:${c.uid || c.file}`;
    const cur = byKey.get(key);
    const curIsHistory = !!cur && /（历史快照）/.test(cur.file);
    const nextIsHistory = /（历史快照）/.test(c.file);
    if (!cur || (curIsHistory && !nextIsHistory)) byKey.set(key, c);
  }
  return [...byKey.values()];
}


function hasEncryptedWrapper(node) {
  if (!node || typeof node !== "object") return false;
  if (Object.prototype.hasOwnProperty.call(node, "$wbEncrypted")) return true;
  return Object.values(node).some((v) => (v && typeof v === "object" ? hasEncryptedWrapper(v) : false));
}

function decryptWbFields(node) {
  if (!wbCrypto.protectorKey()) return null;
  const walk = (n) => {
    if (wbCrypto.isEncryptedWrapper(n)) {
      return wbCrypto.decryptField(n);
    }
    if (Array.isArray(n)) {
      return n.map(walk);
    }
    if (n && typeof n === "object") {
      const out = {};
      for (const [k, v] of Object.entries(n)) out[k] = walk(v);
      return out;
    }
    return n;
  };
  return walk(node);
}


function extractWbToken(parsed, raw) {
  const fromJson = parsed ? findTokenInJson(parsed) : "";
  if (fromJson) return normalizeWbToken(fromJson).token;
  const text = String(raw || "").trim();
  if (!text) return "";
  return normalizeWbToken(text).token;
}

function findTokenInJson(node, depth = 0) {
  if (!node || depth > 4) return "";
  if (typeof node === "string") return "";
  if (Array.isArray(node)) {
    for (const v of node) {
      const hit = findTokenInJson(v, depth + 1);
      if (hit) return hit;
    }
    return "";
  }
  for (const key of ["accessToken", "access_token", "token", "jwt"]) {
    const v = node[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  for (const key of ["auth", "session", "data", "account"]) {
    const hit = findTokenInJson(node[key], depth + 1);
    if (hit) return hit;
  }
  return "";
}


function normalizeWbToken(raw) {
  const s = String(raw || "").trim().replace(/^Bearer\s+/i, "");
  const plus = s.indexOf("+");
  if (plus > 0 && plus < s.length - 8) {
    const head = s.slice(0, plus);
    const tail = s.slice(plus + 1);

    if (/^[A-Za-z0-9_-]{1,64}$/.test(head) && tail.length > 16) return { uid: head, token: tail };
  }
  return { uid: "", token: s };
}


function uidFromJwt(token) {
  const dec = util.jwtDecode(token);
  return dec.uid || "";
}

function scanTrae() {
  const out = [];
  const channels = { trae: TRAE_APP_DIRS.trae, trae_solo_cn: TRAE_APP_DIRS.trae_solo_cn };
  const seenPaths = new Set();
  for (const [channel, dirs] of Object.entries(channels)) {


    const mtime = (p) => {
      const st = fs.statSync(p, { throwIfNoEntry: false });
      return (st && st.mtimeMs) || 0;
    };
    const paths = traeStoragePaths(dirs).sort((a, b) => mtime(b) - mtime(a));
    for (const p of paths) {
      if (seenPaths.has(p)) continue;
      seenPaths.add(p);
      const candidate = readTraeStorage(p, channel);
      if (candidate) out.push(candidate);
    }
  }
  return out;
}

function readTraeStorage(storagePath, channel) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(storagePath, "utf8"));
  } catch {
    return null;
  }

  const authKey = Object.keys(data).find((k) => /^iCubeAuthInfo:\/\//.test(k) && !/^iCubeAuthInfo:\/\/(usertag|icube-dc)/.test(k));
  let token = "";
  let refreshToken = "";
  let uid = "";
  let name = "";
  let expiresAt = 0;
  let hasEnvelope = false;
  if (authKey) {
    hasEnvelope = true;
    const auth = parseLooseValue(data[authKey]);
    if (auth) {
      token = pick(auth, /^(accesstoken|access_token|token|jwt)$/i);
      refreshToken = pick(auth, /^(refreshtoken|refresh_token)$/i);
      uid = pick(auth, /^(userid|user_id|uid|id)$/i);
      name = pick(auth, /^(nickname|username|name|email)$/i);

      expiresAt = util.toMs(pick(auth, /^(expiredat|expiresat|tokenexpireat|expireat)$/i));

      if (!refreshToken) {
        const ex = auth.exchangeResponse || auth.exchange_response;
        refreshToken = pick(ex, /^(refreshtoken|refresh_token)$/i);
      }
    }
  }

  let credits = 0;
  const serverKey = Object.keys(data).find((k) => /^iCubeServerData:\/\//.test(k));
  if (serverKey) {
    const sd = parseLooseValue(data[serverKey]);
    if (sd) {
      credits = Number(util.dig(sd, /remain|balance|credit|quota/i)) || 0;
      if (!expiresAt) expiresAt = util.toMs(util.dig(sd, /expire|end_time|deadline/i));
    }
  }

  if (!uid) {
    const users = parseLooseValue(data["icube_gtm.users"]);
    if (Array.isArray(users) && users.length) uid = String(users[0].uid || users[0].id || "");
  }
  if (!token && !hasEnvelope) return null;
  return {
    channel,
    uid,
    name,
    token,
    refreshToken,
    credits,
    expiresAt,
    source: "scan",

    encrypted: !token && hasEnvelope,
    file: `${path.basename(path.dirname(path.dirname(path.dirname(storagePath))))} · storage.json`,
  };
}

function boxAgentConfigDir() {
  return path.join(os.homedir(), ".box-agent", "config");
}


function scanRaccoon() {
  const out = [];
  const file = path.join(boxAgentConfigDir(), "auth.json");
  let parsed = null;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  const token = String(parsed.access_token || "").trim();
  if (!token) return out;
  const dec = raccoonJwtPayload(token);

  const uid = String(dec.sub || dec.uid || dec.id || dec.iss || "");
  const name = String(parsed.name || parsed.nickname || dec.name || (uid ? `账号 ${uid}` : ""));
  out.push({
    channel: "raccoon",
    uid,
    name,
    token,
    refreshToken: String(parsed.refresh_token || "").trim(),

    expiresAt: 0,

    meta: { officeIdentity: String(parsed.office_identity || "").trim(), sid: String(dec.sid || "") },
    source: "scan",
    file: "auth.json",
  });
  return out;
}


function raccoonJwtPayload(token) {
  try {
    const t = String(token || "").trim().replace(/^Bearer\s+/i, "");
    const parts = t.split(".");
    if (parts.length < 2) return {};
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return payload && typeof payload === "object" ? payload : {};
  } catch {
    return {};
  }
}

function scanQoder() {
  const out = [];
  for (const product of Object.keys(qoderAuth.PRODUCTS)) {

    if (!store.CHANNELS.some((c) => c.id === product)) continue;

    if (!adapters.channelOn(product)) continue;
    const paths = qoderAuth.pathsOf(product);
    if (!paths || !fs.existsSync(paths.authFile)) continue;
    try {
      const c = qoderAuth.readCredentials(product);
      if (!c.token || !c.user || !c.user.id) continue;
      out.push({
        channel: product,
        uid: String(c.user.id),
        name: String(c.user.name || c.user.email || ""),
        token: c.token,
        refreshToken: c.refreshToken,
        expiresAt: c.expiresAt || undefined,

        meta: { machineId: c.machineId || "", product },
        source: "scan",
        file: `auth.v1.dat（${qoderAuth.PRODUCTS[product].label}）`,
      });
    } catch (e) {

      out.push({
        channel: product,
        uid: "",
        name: "",
        token: "",
        refreshToken: "",
        source: "scan",
        encrypted: true,
        file: `auth.v1.dat（${qoderAuth.PRODUCTS[product].label}）：${String((e && e.message) || e).slice(0, 90)}`,
      });
    }
  }
  return out;
}

function scanCatpaw() {
  const out = [];

  if (!adapters.channelOn("catpaw")) return out;
  let login = null;
  try {
    login = require("./catpaw/credentials.cjs").readDesktopLogin();
  } catch {
    return out;
  }
  out.push({
    channel: "catpaw",

    uid: String(login.uid || login.loginName || ""),
    name: String(login.loginName || (login.uid ? `账号 ${login.uid}` : "")),
    token: login.token,
    refreshToken: "",
    expiresAt: 0,

    meta: { desktop: true },
    source: "scan",
    file: `~/.meituan-catpaw/auth.json（登录态尾号 ${login.tokenTail}）`,
  });
  return out;
}


function scanAll(channel) {
  const all = [...scanTrae(), ...scanWorkBuddy(), ...scanRaccoon(), ...scanZcode(), ...scanQoder(), ...scanCatpaw(), ...scanAutoclaw(), ...scanCline()];
  return channel ? all.filter((candidate) => candidate.channel === channel) : all;
}


function scanAutoclaw() {
  const out = [];
  const channels = ["autoclaw", ...(store.AUTOCLAW_INTL_ENABLED ? ["autoclaw_intl"] : [])]
    .filter((ch) => store.CHANNELS.some((c) => c.id === ch) && adapters.channelOn(ch));
  if (!channels.length) return out;
  const credentials = require("./autoclaw/credentials.cjs");
  let logins;
  try { logins = credentials.readDesktopLogins(); }
  catch (e) {

    const reason = String((e && e.message) || e).slice(0, 90);
    return channels.map((channel) => ({ channel, uid: "", name: "", token: "", refreshToken: "", source: "scan", encrypted: true, file: `AutoClaw 登录态：${reason}` }));
  }
  const errors = logins.errors || {};
  const add = (channel, login) => {
    if (!login || !login.ok || !channels.includes(channel)) return;
    const exp = (() => { try { const p = util.jwtDecode(login.token); return p && p.exp ? p.exp * 1000 : 0; } catch { return 0; } })();
    out.push({
      channel,
      uid: login.uid,
      name: login.name || login.email || (login.uid ? `账号 ${String(login.uid).slice(-6)}` : ""),
      token: login.token,
      refreshToken: login.refreshToken,
      expiresAt: exp,
      meta: { desktop: true, ...(login.deviceId ? { deviceId: login.deviceId } : {}), ...(login.email ? { email: login.email } : {}) },
      source: "scan",
      file: `%APPDATA%/${login.source}`,
    });
  };

  add("autoclaw", logins.autoclaw);
  add("autoclaw_intl", logins.autoclaw_intl);

  if (logins.legacy) for (const channel of channels) add(channel, logins.legacy);

  for (const [product, channel] of [["autoclaw", "autoclaw"], ["autoclaw_intl", "autoclaw_intl"]]) {
    if (!channels.includes(channel) || out.some((c) => c.channel === channel)) continue;
    const reason = errors[product] || errors.legacy;
    if (reason) out.push({ channel, uid: "", name: "", token: "", refreshToken: "", source: "scan", encrypted: true, file: `AutoClaw 登录态：${reason}` });
  }
  return out;
}

function scanCline() {
  const out = [];
  const channels = ["cline_free", "cline_pass"].filter((ch) => store.CHANNELS.some((c) => c.id === ch) && adapters.channelOn(ch));
  if (!channels.length) return out;
  const r = clineCredentials.readDesktopProviders();
  if (!r.ok) {

    if (!r.silent) {
      for (const ch of channels) {
        out.push({ channel: ch, uid: "", name: "", token: "", refreshToken: "", source: "scan", encrypted: true, file: `Cline 登录态：${r.reason}` });
      }
    }
    return out;
  }
  const auth = r.auth;
  const uid = auth.accountId || clineCredentials.accountIdFromJwt(auth.accessToken);
  for (const ch of channels) {
    out.push({
      channel: ch,
      uid,
      name: auth.email || auth.name || (uid ? `账号 ${String(uid).slice(-6)}` : ""),
      token: auth.accessToken,
      refreshToken: auth.refreshToken,
      expiresAt: auth.expiresAt || clineCredentials.expiresAtFromJwt(auth.accessToken),
      source: "scan",
      file: "~/.cline/data/settings/providers.json",
    });
  }
  return out;
}

function zcodeCandidateFrom(parsed, extra) {
  const record = zcodeLocal.accountRecord(parsed, extra);
  return {
    channel: "zcode",
    ...record,
    expiresAt: 0,
    source: "scan",
    file: (extra && extra.file) || "credentials.json",
  };
}

function scanZcode() {
  const out = [];
  const seen = new Set();

  const live = zcodeLocal.readLive();
  if (live) {
    if (live.jwt || live.codingPlanKeys.length) {
      const c = zcodeCandidateFrom(live, { file: "credentials.json（当前登录）" });
      if (c.uid || c.token || c.refreshToken) {
        out.push(c);
        if (c.uid) seen.add(c.uid);
      }
    } else if (Object.keys(live.raw || {}).length) {

      out.push({ channel: "zcode", uid: "", name: "", token: "", refreshToken: "", source: "scan", encrypted: true, file: "credentials.json" });
    }
  }

  for (const prof of zcodeLocal.readProfiles()) {
    const cred = prof.cred;
    if (!cred) continue;
    const jwtFallback = prof.providerApiKeys["builtin:zai-start-plan"] || prof.providerApiKeys["builtin:bigmodel-start-plan"] || "";
    const c = zcodeCandidateFrom(cred, {
      profileApiKeys: prof.providerApiKeys,
      jwtFallback,
      uid: prof.uid,
      name: prof.name,
      email: prof.email,
      avatar: prof.avatar,
      provider: prof.family,
      file: `account-profiles/${prof.file || prof.profileId}`,
    });
    if (!c.uid && !c.token && !c.refreshToken) continue;
    if (c.uid && seen.has(c.uid)) continue;
    if (c.uid) seen.add(c.uid);
    out.push(c);
  }
  return out;
}

function currentLocalLogins() {
  const out = {};
  try {

    const hit = traeStoragePaths(TRAE_APP_DIRS.trae)
      .map((p) => readTraeStorage(p, "trae"))
      .find((c) => c && !c.encrypted && c.uid);
    if (hit) out.trae = { uid: hit.uid, name: hit.name || "" };
  } catch {   }
  try {
    for (const c of scanWorkBuddy()) {
      if (c.encrypted || !c.uid) continue;
      if (out[c.channel]) continue;
      if (/（历史快照）/.test(c.file || "")) continue;
      out[c.channel] = { uid: c.uid, name: c.name || "" };
    }
  } catch {   }
  try {
    const r = scanRaccoon()[0];
    if (r && r.uid) out.raccoon = { uid: r.uid, name: r.name || "" };
  } catch {   }
  try {
    const live = zcodeLocal.readLive();
    if (live) {
      const rec = zcodeLocal.accountRecord(live, {});
      const uid = String(rec.uid || zcodeLocal.uidFromJwt(live.jwt) || "");
      if (uid) out.zcode = { uid, name: String(rec.name || "") };
    }
  } catch {   }
  try {
    const login = require("./catpaw/credentials.cjs").readDesktopLogin();
    if (login.uid) out.catpaw = { uid: login.uid, name: String(login.loginName || "") };
  } catch {   }
  try {


    const logins = require("./autoclaw/credentials.cjs").readDesktopLogins();
    for (const [channel, login] of [["autoclaw", logins.autoclaw], ["autoclaw_intl", logins.autoclaw_intl]]) {
      if (login && login.ok && login.uid) out[channel] = { uid: login.uid, name: String(login.name || login.email || "") };
    }
    if (logins.legacy && logins.legacy.ok && logins.legacy.uid) {
      const name = String(logins.legacy.name || logins.legacy.email || "");
      out.autoclaw = { uid: logins.legacy.uid, name };
      if (store.AUTOCLAW_INTL_ENABLED) out.autoclaw_intl = { uid: logins.legacy.uid, name };
    }
  } catch {   }
  try {

    const r = clineCredentials.readDesktopProviders();
    if (r.ok) {
      const uid = r.auth.accountId || clineCredentials.accountIdFromJwt(r.auth.accessToken);
      if (uid) {
        const name = String(r.auth.email || r.auth.name || "");
        out.cline_free = { uid, name };
        out.cline_pass = { uid, name };
      }
    }
  } catch {   }
  return out;
}


function importCandidate(candidate, channelOverride) {
  const channel = channelOverride || candidate.channel;
  if (!candidate.token && !candidate.refreshToken) {

    const isQoder = channel === "qoder" || channel === "qoder_intl";
    if (candidate.encrypted && isQoder) {
      const reason = String(candidate.file || "").split("：").slice(1).join("：").trim();
      throw new Error(
        `Qoder 登录态解密失败${reason ? `：${reason}` : ""}。请确认 AgentHub 与 Qoder 客户端以同一 Windows 用户运行，且客户端已登录`
      );
    }
    throw new Error(
      candidate.encrypted
        ? "该本地登录态是加密信封，离线解不开，请改用「OAuth 登录」"
        : "该候选不含可用凭据"
    );
  }
  let meta = candidate.meta || {};
  if (channel === "raccoon" && !meta.deviceId) {
    const seed = crypto.createHash("sha256").update(`agenthub:raccoon:${candidate.uid || "anon"}`).digest("hex");
    meta = { ...meta, deviceId: `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-a${seed.slice(17, 20)}-${seed.slice(20, 32)}` };
  }
  const existing = store.listAccounts(channel).find((a) => a.uid && a.uid === candidate.uid);
  if (existing) {
    const curMeta = readAccountMeta(existing.id);
    store.updateAccount(existing.id, {
      token: candidate.token,
      refreshToken: candidate.refreshToken || undefined,
      expiresAt: candidate.expiresAt || undefined,

      meta: { ...curMeta, ...meta, deviceId: curMeta.deviceId || meta.deviceId, machineId: curMeta.machineId || meta.machineId },
      status: "online",
      coolUntil: 0,
      coolReason: "",
    });
    return { id: existing.id, updated: true };
  }
  const id = store.addAccount({
    channel,
    uid: candidate.uid,
    name: candidate.name,
    token: candidate.token,
    refreshToken: candidate.refreshToken,
    source: "scan",
    expiresAt: candidate.expiresAt,
    meta,
  });
  if (channel === "raccoon" && candidate.token && meta.deviceId) {
    bindRaccoonDevice(candidate.token, meta.deviceId).catch(() => {});
  }
  return { id, updated: false };
}

let oauthSession = null;

function traeCfg() {
  return rules.get("headers.json").trae || {};
}

function deviceFingerprint(seed) {
  const { deviceIds } = require("./adapters.cjs");
  return deviceIds({ id: `discovery:${seed}` });
}

function pkcePair() {
  const verifier = crypto.randomBytes(48).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
}


function extractLoginHost(data) {
  const hit = util.dig(data, /^(loginhost|login_host|loginurl|login_url|host)$/i);
  if (!hit) return "";
  let s = String(hit).trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = `https://${s.replace(/^\/+/, "")}`;
  try {
    return new URL(s).origin;
  } catch {
    return "";
  }
}

async function requestLoginGuidance() {
  const c = traeCfg();
  const urls = Array.isArray(c.loginGuidanceUrls) && c.loginGuidanceUrls.length
    ? c.loginGuidanceUrls
    : [
        "https://api.trae.cn/cloudide/api/v3/trae/GetLoginGuidance",
        "https://api.trae.com.cn/cloudide/api/v3/trae/GetLoginGuidance",
        "https://www.trae.cn/cloudide/api/v3/trae/GetLoginGuidance",
      ];
  const trace = util.uuid();
  const body = JSON.stringify({ loginTraceID: trace, login_trace_id: trace });
  for (const u of urls) {
    const r = await adapters
      .httpJson(u, { method: "POST", headers: { "content-type": "application/json", "user-agent": c.userAgent || "TraeClient/TTNet" }, body })
      .catch(() => null);
    const host = r && r.data ? extractLoginHost(r.data) : "";
    if (host) return host;
  }
  return c.loginHost || "https://www.trae.cn";
}

function buildTraeAuthUrl(host, opts) {
  const c = traeCfg();
  const url = new URL("/authorization", host);
  const q = url.searchParams;
  q.set("login_version", "1");
  q.set("auth_from", "solo");
  q.set("login_channel", "native_ide");
  q.set("plugin_version", c.pluginVersion || "local");
  q.set("auth_type", "local");
  q.set("client_id", c.clientId || "en1oxy7wnw8j9n");
  q.set("redirect", "0");
  q.set("login_trace_id", opts.traceId);
  q.set("state", opts.state);
  q.set("auth_callback_url", opts.callbackUrl);
  q.set("machine_id", opts.machineId);
  q.set("device_id", opts.deviceId);
  q.set("x_device_id", opts.deviceId);
  q.set("x_machine_id", opts.machineId);
  q.set("x_device_brand", c.deviceBrand || "CREFG-XX");
  q.set("x_device_type", "windows");
  q.set("x_os_version", c.osVersion || "Windows 11 Home China");
  q.set("x_env", "prod");
  q.set("x_app_version", c.authAppVersion || "3.5.66");
  q.set("x_app_type", "stable");
  q.set("code_challenge", opts.challenge);
  q.set("code_challenge_method", "S256");
  q.set("hide_saas_login", "true");
  return url.toString();
}

const oauthPageShell = (tone, title, detail, extraBodyHtml = "") => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AgentHub 登录</title><style>
*{box-sizing:border-box}
body{font-family:system-ui,'Microsoft YaHei UI','PingFang SC',sans-serif;background:radial-gradient(1100px 560px at 50% -12%,rgba(68,224,127,.07),transparent 60%),#0b0d0f;color:#dfe5ea;display:grid;place-items:center;min-height:100vh;margin:0;-webkit-font-smoothing:antialiased}
.card{background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.08);border-radius:20px;padding:42px 52px;text-align:center;max-width:520px;margin:16px;box-shadow:0 24px 70px rgba(0,0,0,.45);animation:in .5s ease both}
@keyframes in{from{opacity:0;transform:translateY(14px) scale(.97)}to{opacity:1;transform:none}}
.mark{width:62px;height:62px;border-radius:50%;display:grid;place-items:center;margin:0 auto 16px;font-size:30px;line-height:1;animation:pop .45s .1s cubic-bezier(.2,1.4,.4,1) both}
.ok .mark{background:rgba(68,224,127,.12);color:#44e07f;box-shadow:0 0 0 8px rgba(68,224,127,.05)}
.err .mark{background:rgba(242,109,109,.12);color:#f26d6d;box-shadow:0 0 0 8px rgba(242,109,109,.05)}
h1{font-size:19px;margin:0 0 8px;font-weight:600}
.ok h1{color:#44e07f}.err h1{color:#f26d6d}.wait h1{color:#c3ccd4}
p{font-size:13.5px;line-height:1.9;color:#97a1ac;margin:0;max-width:400px}
.spin{width:32px;height:32px;border-radius:50%;border:3px solid rgba(255,255,255,.1);border-top-color:#8fa0ad;animation:sp 1s linear infinite;margin:0 auto 16px}
@keyframes sp{to{transform:rotate(360deg)}}
</style></head><body class="${tone}"><div class="card">${tone === "wait" ? '<div class="spin"></div>' : `<div class="mark">${tone === "ok" ? "✓" : "✕"}</div>`}<h1>${title}</h1><p id="hint">${detail}</p>${extraBodyHtml}</div></body></html>`;

const OK_PAGE = (text) => oauthPageShell("ok", "登录成功", String(text).replace(/^登录成功[，,]?/, ""));
const ERR_PAGE = (text) => {
  const s = String(text);
  const m = s.match(/^(登录失败|授权失败)[：:]/);
  return oauthPageShell("err", m ? m[1] : "登录失败", m ? s.slice(m[0].length) : s);
};

const PENDING_PAGE = oauthPageShell(
  "wait",
  "正在等待授权结果…",
  "请回到官方授权页完成登录，本页将自动完成回调",
  `<script>(function(){if(window.location.hash&&window.location.hash.length>1){var hash=window.location.hash.slice(1);window.location.replace(window.location.origin+window.location.pathname+'?'+hash);return;}document.getElementById('hint').textContent='未检测到授权参数：请回到官方授权页完成登录；若已登录仍停在本页，请复制地址栏整段链接粘回应用。';})();</script>`
);

function endPageThenFinish(res, code, html, result) {
  if (!res) {
    finishOAuth(result);
    return;
  }
  res.statusCode = code;
  res.end(html, () => finishOAuth(result));
}


function listenLoopback(server) {
  return new Promise((resolve, reject) => {
    const onError = (e) => {
      server.removeListener("listening", onListening);
      if (e && e.code === "EADDRINUSE") {

        server.once("error", reject);
        server.listen(0, "127.0.0.1");
        return;
      }
      reject(e);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve(server.address().port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(OAUTH_PORT, "127.0.0.1");
  });
}

function validateTraeCallback(q, session) {
  const state = q.get("state");
  if (state != null && state !== "") {
    if (state !== session.state) {
      return { ok: false, message: "state 校验不通过（非本次发起的授权会话）" };
    }
  }


  const traceId = q.get("login_trace_id") || q.get("loginTraceID");
  if (traceId != null && traceId !== "" && session.traceId && traceId !== session.traceId) {
    console.warn(`[trae-oauth] login_trace_id 与本次会话不一致（${String(traceId).slice(0, 8)}…），告警放行`);
  }
  return { ok: true };
}


function parseJsonParam(raw) {
  if (!raw) return null;
  for (const val of [raw, decodeURIComponent(raw)]) {
    try {
      const obj = JSON.parse(val);
      if (obj && typeof obj === "object") return obj;
    } catch {   }
  }
  return null;
}


function authCodeFromInfo(raw) {
  const info = parseJsonParam(raw);
  if (!info) return "";
  const v = info.AuthCode || info.authCode || info.auth_code || info.code || (info.Result && (info.Result.AuthCode || info.Result.authCode)) || (info.result && (info.result.authCode || info.result.auth_code));
  return v ? String(v) : "";
}

async function resolveTraeCredentials(q, session) {
  let accessToken = String(q.get("accessToken") || "").replace(/^Cloud-IDE-JWT\s+/i, "");
  let refreshToken = q.get("refreshToken") || "";
  const userInfo = parseJsonParam(q.get("userInfo"));
  const userJwt = parseJsonParam(q.get("userJwt"));

  if (!refreshToken && userJwt) refreshToken = String(userJwt.RefreshToken || userJwt.refreshToken || userJwt.refresh_token || "");
  if (!accessToken && userJwt) accessToken = String(userJwt.Token || userJwt.token || userJwt.access_token || "").replace(/^Cloud-IDE-JWT\s+/i, "");
  const authCode = q.get("authCode") || q.get("code") || authCodeFromInfo(q.get("authCodeInfo") || q.get("auth_code_info"));
  const cbHost = q.get("loginHost") || q.get("login_host") || q.get("host") || q.get("consoleHost") || "";
  const extra = {
    uid: userInfo ? String(userInfo.UserID || userInfo.user_id || userInfo.uid || "") : "",
    name: userInfo ? String(userInfo.ScreenName || userInfo.nickname || userInfo.name || "") : "",
    tenantId: userInfo ? String(userInfo.TenantID || userInfo.tenant_id || "") : "",
  };
  if (accessToken) return { accessToken, refreshToken, extra };
  const adapter = adapters.get("trae");
  let lastErr = "";
  if (refreshToken) {
    const r = await adapter.refreshToken(null, { token: "", refreshToken }, cbHost ? [cbOrigin(cbHost)] : []);
    if (r.ok) return { accessToken: r.token, refreshToken: r.refreshToken || refreshToken, extra };
    lastErr = r.message || "refreshToken 换取令牌失败";
  }
  if (authCode) {
    const r = await exchangeTraeAuthCode(authCode, session, cbHost);
    if (r.ok) return { accessToken: r.token, refreshToken: r.refreshToken, extra };
    lastErr = r.message || "授权码换取令牌失败";
  }
  throw new Error(lastErr || "回调未携带凭据（accessToken / refreshToken / authCode 都没有）");
}


function cbOrigin(host) {
  let s = String(host || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    return new URL(s).origin;
  } catch {
    return "";
  }
}


async function exchangeTraeAuthCode(authCode, sessionOrVerifier, cbHost) {
  const c = traeCfg();
  const session = typeof sessionOrVerifier === "object" && sessionOrVerifier !== null ? sessionOrVerifier : {};
  const codeVerifier = typeof sessionOrVerifier === "string" ? sessionOrVerifier : (session.verifier || "");
  const deviceId = session.deviceId || deviceFingerprint("trae:oauth").deviceId;
  const machineId = session.machineId || deviceFingerprint("trae:oauth").machineId;


  let devicePublicKey = "";
  try {
    const pair = crypto.generateKeyPairSync("ec", {
      namedCurve: "P-256",
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    devicePublicKey = pair.publicKey;
  } catch {   }

  const deviceInfo = {
    DeviceID: deviceId,
    MachineID: machineId,
    PlatformCode: "SOLO_PC",
    DeviceType: "PC",
    DeviceName: "PC",
    DeviceModel: c.deviceBrand || "CREFG-XX",
    ClientVersion: c.authAppVersion || "3.5.66",
    DevicePublicKey: devicePublicKey,
    DeviceBrand: "Microsoft",
    DeviceCPU: "",
    OSInfo: "windows",
    OSVersion: c.osVersion || "Windows 11 Home China",
  };

  const body = JSON.stringify({
    ClientID: c.clientId || "en1oxy7wnw8j9n",
    AuthCode: authCode,
    CodeVerifier: codeVerifier,
    DeviceInfo: deviceInfo,
    IDEVersion: c.authAppVersion || "3.5.66",
  });

  const origins = Array.isArray(c.accountOrigins) && c.accountOrigins.length ? c.accountOrigins : ["https://api.trae.cn", "https://api.trae.com.cn"];
  const o = cbOrigin(cbHost);
  const candidates = [...(o ? [o] : []), ...origins.filter((x) => String(x).replace(/\/+$/, "") !== o)];

  let lastMsg = "";
  const paths = ["/trae/api/v3/oauth/ExchangeToken", "/cloudide/api/v3/trae/oauth/ExchangeToken"];
  for (const origin of candidates) {
    for (const p of paths) {
      const r = await adapters
        .httpJson(`${String(origin).replace(/\/$/, "")}${p}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": c.userAgent || "TraeClient/TTNet",
            "x-cloudide-token": "",
          },
          body,
        })
        .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));

      const res = (r.data && (r.data.Result || r.data.result || r.data.data)) || r.data;
      const token = res && (res.AccessToken || res.accessToken || res.Token || res.token || res.access_token);
      const refreshToken = res && (res.RefreshToken || res.refreshToken || res.refresh_token);
      if (r.ok && token) {
        return {
          ok: true,
          token: String(token).replace(/^Cloud-IDE-JWT\s+/i, ""),
          refreshToken: String(refreshToken || ""),
        };
      }
      const errObj = r.data && r.data.ResponseMetadata && r.data.ResponseMetadata.Error;
      const rawMsg = (errObj && (errObj.Message || errObj.message)) || (r.data && (r.data.message || r.data.msg)) || r.message || `HTTP ${r.status}`;
      lastMsg = (rawMsg && rawMsg.includes("{__Message.field}"))
        ? "授权码已失效或已被消费（一次性），请回到官方授权页重新登录获取新码"
        : rawMsg;
    }
  }
  return { ok: false, message: lastMsg };
}

async function saveTraeAccount(accessToken, refreshToken, channel, extra) {
  const adapter = adapters.get("trae");
  const cbUid = String((extra && extra.uid) || "");
  const cbName = String((extra && extra.name) || "");
  const info = cbUid
    ? { uid: cbUid, name: cbName }
    : await adapter.userInfo(accessToken).catch(() => ({ uid: util.jwtDecode(accessToken).uid, name: "" }));
  const uid = String(info.uid || util.jwtDecode(accessToken).uid || cbUid || "");


  if (!uid) throw new Error("未能解析账号身份（uid），已拒绝入池");
  const existing = uid ? store.listAccounts(channel).find((a) => a.uid === uid) : null;
  if (existing) {
    store.updateAccount(existing.id, { token: accessToken, refreshToken, status: "online", coolUntil: 0, coolReason: "" });
    return { id: existing.id, uid };
  }
  const id = store.addAccount({
    channel,
    uid,
    name: info.name || cbName || (uid ? `Trae ${String(uid).slice(-6)}` : "Trae 账号"),
    token: accessToken,
    refreshToken,
    source: "oauth",
    meta: extra && extra.tenantId ? { enterpriseId: extra.tenantId } : undefined,
  });
  return { id, uid };
}

function raccoonCfg() {
  return rules.get("headers.json").raccoon || {};
}


async function exchangeRaccoonAuthCode(code) {
  const c = raccoonCfg();
  const r = await adapters
    .httpJson(`${String(c.authApiBase || "https://xiaohuanxiong.com/api/web").replace(/\/+$/, "")}/auth/v1/login_with_authorization_code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authorization_code: String(code || "") }),
    })
    .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
  const d = r.data && (r.data.data || r.data);
  const token = d && (d.access_token || d.accessToken);
  if (r.ok && token) {
    return {
      ok: true,
      token: String(token),
      refreshToken: String((d.refresh_token || d.refreshToken) || ""),
      officeIdentity: String(d.office_identity || ""),
    };
  }
  const code200035 = Number((r.data && r.data.code) || 0) === 200035;
  return {
    ok: false,
    message: code200035
      ? "授权码已失效或已被消费（一次性），请回到官方授权页重新登录获取新码"
      : (r.data && (r.data.message || r.data.msg)) || r.message || `HTTP ${r.status}`,
  };
}


async function bindRaccoonDevice(token, deviceId) {
  if (!token || !deviceId) return { ok: false };
  const c = raccoonCfg();
  const base = String(c.authApiBase || "https://xiaohuanxiong.com/api/web").replace(/\/+$/, "");
  const seed = crypto.createHash("sha256").update(deviceId).digest("hex");
  const deviceName = "DESKTOP-" + seed.slice(0, 7).toUpperCase().replace(/[^A-Z0-9]/g, "X");
  const body = JSON.stringify({
    client_device_id_source: "unknown",
    client_device_id: deviceId,
    client_platform: "desktop-windows",
    client_version: c.clientVersion || "1.0.36",
    device_name: deviceName,
    os: "windows",
    os_version: "10.0.26200",
    application: "desktop",
    push_permission: "unknown",
  });
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
    authorization: `Bearer ${token}`,
    "X-Client-Platform": "desktop-windows",
    "X-Client-Device-ID": deviceId,
    "X-Client-Version": c.clientVersion || "1.0.36",
  };
  const r = await adapters.httpJson(`${base}/auth/v1/devices_current_bind`, { method: "POST", headers, body }).catch((e) => ({ ok: false, message: String((e && e.message) || e) }));
  return { ok: !!(r && r.ok), data: r && r.data };
}


async function beginRaccoonOAuth(channel, onDone, helpers) {
  const state = crypto.randomBytes(16).toString("hex");
  const c = raccoonCfg();
  const authUrl = `${String(c.authPageBase || "https://xiaohuanxiong.com").replace(/\/+$/, "")}/code/authorize?login_source=desktop&appname=${encodeURIComponent(c.authAppName || "办公小浣熊客户端")}`;
  const openWindow = helpers && helpers.openAuthWindow;


  const redeem = async (rawCode, opts) => {
    const code = String(rawCode || "").trim();
    if (!code) {
      const message = "未能从回调里提取授权码，请回到授权页重新登录获取新码";
      if (!(opts && opts.keepSession)) finishOAuth({ ok: false, message });
      return { ok: false, message };
    }
    try {
      const cred = await exchangeRaccoonAuthCode(code);
      if (!cred.ok) {
        finishOAuth({ ok: false, message: cred.message });
        return { ok: false, message: cred.message };
      }

      const uid = raccoonAuth.tokenUid(cred.token) || "";

      const sameAccount = (a) => {
        if (!a || String(a.uid || "") !== String(uid)) return false;
        const oldOi = String((a.meta && a.meta.officeIdentity) || "");
        const newOi = String(cred.officeIdentity || "");
        return oldOi && newOi ? oldOi === newOi : true;
      };
      const existing = uid ? store.listAccounts(channel).find(sameAccount) : null;
      const seed = crypto.createHash("sha256").update(`agenthub:raccoon:${uid || "anon"}`).digest("hex");
      const deviceId = `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-a${seed.slice(17, 20)}-${seed.slice(20, 32)}`;


      await bindRaccoonDevice(cred.token, deviceId).catch(() => {});
      if (existing) {
        const curMeta = readAccountMeta(existing.id);
        store.updateAccount(existing.id, {
          token: cred.token,
          refreshToken: cred.refreshToken,
          status: "online",
          coolUntil: 0,
          coolReason: "",
          meta: { ...curMeta, officeIdentity: cred.officeIdentity || "", deviceId: curMeta.deviceId || deviceId },
        });
        finishOAuth({ ok: true, id: existing.id, uid });
        return { ok: true, id: existing.id, uid, updated: true };
      }
      const id = store.addAccount({
        channel,
        uid,
        name: uid ? `账号 ${uid.slice(0, 6)}` : "小浣熊账号",
        token: cred.token,
        refreshToken: cred.refreshToken,
        source: "oauth",
        meta: { officeIdentity: cred.officeIdentity || "", deviceId },
      });
      finishOAuth({ ok: true, id, uid });
      return { ok: true, id, uid, updated: false };
    } catch (e) {
      const msg = String((e && e.message) || e);
      finishOAuth({ ok: false, message: msg });
      return { ok: false, message: msg };
    }
  };

  const session = {
    mode: "window",
    channel,
    state,
    onDone,
    timer: setTimeout(() => finishOAuth({ ok: false, message: "登录超时（3 分钟）" }), OAUTH_TIMEOUT_MS),
    closeWindow: null,

    submit: async (rawInput) => {
      if (!oauthSession || oauthSession.channel !== channel) return { ok: false, message: "当前没有进行中的登录" };
      const q = parseCallbackInput(rawInput);
      const code = q && (q.get("code") || q.get("authCode") || q.get("authorization_code"));
      if (!code) return { ok: false, message: "无法从粘贴的内容里提取授权码：请整段复制浏览器地址栏内容（形如 office-raccoon://auth/callback?code=…）" };
      return redeem(code);
    },
  };
  oauthSession = session;


  const redeemDeeplink = (deepUrl) => {
    const q = parseCallbackInput(deepUrl);
    const code = q && (q.get("code") || q.get("authCode") || q.get("authorization_code"));
    void redeem(code);
  };

  if (typeof openWindow === "function") {
    const opened = openWindow({
      title: "商汤小浣熊 · 官方授权登录",
      url: authUrl,
      onCaptured: redeemDeeplink,

      onClosed: () => {
        if (oauthSession === session) finishOAuth({ ok: false, message: "已关闭授权窗口，登录未完成" });
      },
    });
    if (!opened || opened.ok === false) {
      const msg = (opened && opened.message) || "授权窗口创建失败";
      finishOAuth({ ok: false, message: msg });
      return { ok: false, message: msg };
    }
    session.closeWindow = opened.close || null;
    session.attachCancel = () => {
      try { if (session.closeWindow) session.closeWindow(); } catch {   }
    };
  }
  return { ok: true, mode: "window" };
}

function zcodeCfg() {
  return rules.get("headers.json").zcode || {};
}


function zcodeCtlHeaders(c, bearerToken) {
  const ver = c.appVersion || "4.1.10";
  const h = {
    "content-type": "application/json",
    accept: "application/json",
    "User-Agent": `ZCode/${ver}`,
    "HTTP-Referer": c.refererOrigin || "https://zcode.z.ai",
    "X-Title": `Z Code@${c.sourceTitle || "cli"}`,
    "X-ZCode-App-Version": ver,
    "X-Platform": c.platform || "win32-x64",
    "X-Release-Channel": "stable",
    "X-Client-Language": "zh-CN",
    "X-Client-Timezone": "Asia/Shanghai",
    "X-Os-Category": "windows",
  };
  const mid = (() => {
    const t = zcodeLocal.readJson(zcodeLocal.paths().telemetry);
    return String((t && t.deviceMid) || "");
  })();
  if (mid) h["X-Device-Mid"] = mid;
  if (bearerToken) h["authorization"] = `Bearer ${bearerToken}`;
  return h;
}


function zcodeInterstitial(c) {
  const u = new URL("/app/oauth/login", c.refererOrigin || "https://zcode.z.ai");
  u.searchParams.set("redirect", "zcode://oauth/callback");
  u.searchParams.set("app_version", c.appVersion || "4.1.10");
  return u.toString();
}

async function beginQoderOAuth(channel, onDone) {
  const c = qoderAuth.PRODUCTS[channel] || qoderAuth.PRODUCTS.qoder;
  const authBase = String(c.authBase || "https://qoder.cn").replace(/\/+$/, "");
  const openApi = String(c.openApi || "").replace(/\/+$/, "");
  const clientId = c.clientId || "732aef47-9cf2-46a2-95fe-4cebb5d0d1fa";
  const bizVariant = c.authBizVariant || "qoder";

  const { verifier, challenge } = pkcePair();
  const nonce = util.uuid();
  const machineId = qoderAuth.ensureMachineId(channel);

  const selectUrl = new URL("/device/selectAccounts", authBase);
  selectUrl.searchParams.set("challenge", challenge);
  selectUrl.searchParams.set("challenge_method", "S256");
  selectUrl.searchParams.set("nonce", nonce);
  selectUrl.searchParams.set("machine_id", machineId);
  selectUrl.searchParams.set("client_id", clientId);

  const loginUrl = new URL("/users/sign-in", authBase);
  loginUrl.searchParams.set("biz_variant", bizVariant);
  loginUrl.searchParams.set("oauth_callback", selectUrl.toString());

  const pollUrl = new URL("/api/v1/deviceToken/poll", openApi);
  pollUrl.searchParams.set("nonce", nonce);
  pollUrl.searchParams.set("verifier", verifier);
  pollUrl.searchParams.set("challenge_method", "S256");

  oauthSession = {
    mode: "poll",
    channel,
    state: nonce,
    onDone,
    server: null,
    timer: null,
    intervalMs: 1000,
    deadline: Date.now() + OAUTH_TIMEOUT_MS,
  };

  const tick = async () => {
    const session = oauthSession;
    if (!session || session.state !== nonce) return;
    if (Date.now() > session.deadline) {
      finishOAuth({ ok: false, message: "登录超时（3 分钟），请重新发起" });
      return;
    }
    const r = await adapters
      .httpJson(pollUrl.toString(), { method: "GET", headers: { Accept: "application/json" } })
      .catch(() => null);

    if (oauthSession !== session) return;


    if (r && r.ok && r.data && typeof r.data.token === "string" && typeof r.data.refresh_token === "string") {
      try {
        const saved = await saveQoderAccount(channel, {
          token: r.data.token,
          refreshToken: r.data.refresh_token,
          machineId,
        });

        if (oauthSession !== session) return;
        finishOAuth({ ok: true, id: saved.id, uid: saved.uid });
      } catch (e) {
        if (oauthSession === session) finishOAuth({ ok: false, message: String((e && e.message) || e) });
      }
      return;
    }

    if (r && r.status >= 400 && r.status < 500 && r.status !== 404 && r.status !== 408 && r.status !== 429) {
      finishOAuth({ ok: false, message: `登录轮询失败（HTTP ${r.status}）` });
      return;
    }
    if (oauthSession && oauthSession.state === nonce) session.timer = setTimeout(tick, session.intervalMs);
  };
  oauthSession.timer = setTimeout(tick, 1000);

  return { ok: true, url: loginUrl.toString(), mode: "poll" };
}

async function beginClineOAuth(channel, onDone) {
  const c = (rules.get("headers.json") || {}).cline || {};
  const start = await clineLogin.startDeviceAuth(c, adapters.httpJson);
  if (!start.ok) return { ok: false, message: start.message };

  if (oauthSession) return { ok: false, message: "已有进行中的登录，请先完成或取消" };
  const deviceCode = start.deviceCode;
  const intervalMs = Math.max(2000, Number(start.intervalMs) || 5000);


  const timeoutMs = Math.max(OAUTH_TIMEOUT_MS, (Number(start.expiresIn) || 300) * 1000);
  oauthSession = {
    mode: "device",
    channel,
    state: deviceCode,
    onDone,
    server: null,
    timer: null,
    intervalMs,
    deadline: Date.now() + timeoutMs,
    timeoutMin: Math.round(timeoutMs / 60000),
  };
  const tick = async () => {
    const session = oauthSession;
    if (!session || session.state !== deviceCode) return;
    if (Date.now() > session.deadline) {
      finishOAuth({ ok: false, message: `登录超时（${session.timeoutMin || 3} 分钟），请重新发起` });
      return;
    }
    const r = await clineLogin.pollDeviceToken(c, deviceCode, adapters.httpJson);

    if (oauthSession !== session) return;
    if (r.kind === "confirmed") {

      const reg = await clineLogin.registerSession(c, r.accessToken, r.refreshToken, adapters.httpJson);

      if (oauthSession !== session) return;
      if (!reg.ok) {
        finishOAuth({ ok: false, message: reg.message });
        return;
      }
      try {
        const saved = saveClineAccount(channel, reg);
        finishOAuth({ ok: true, id: saved.id, uid: saved.uid });
      } catch (e) {
        finishOAuth({ ok: false, message: String((e && e.message) || e) });
      }
      return;
    }
    if (r.kind === "failed") {
      finishOAuth({ ok: false, message: r.message });
      return;
    }

    if (r.kind === "slowDown") session.intervalMs = Math.min(session.intervalMs + 2000, 30000);
    if (oauthSession && oauthSession.state === deviceCode) session.timer = setTimeout(tick, session.intervalMs);
  };
  oauthSession.timer = setTimeout(tick, intervalMs);

  return {
    ok: true,
    url: start.verificationUriComplete || start.verificationUri,
    mode: "device",
    userCode: start.userCode,
  };
}

function saveClineAccount(channel, sess) {
  const token = String(sess.accessToken || "").trim();
  if (!token) throw new Error("登录结果缺少 accessToken");
  const uid = clineCredentials.accountIdFromJwt(token);
  if (!uid) throw new Error("登录成功但取不到账号 id（JWT 缺少 external_id 声明），请改用「粘贴 JSON」导入");
  const name = clineCredentials.identityFromJwt(token);
  const expiresAt = clineCredentials.expiresAtFromJwt(token);
  const existing = store.listAccounts(channel).find((a) => a.uid === uid);
  if (existing) {
    const oldMeta = readAccountMeta(existing.id);
    store.updateAccount(existing.id, {
      token,
      refreshToken: String(sess.refreshToken || "").trim() || undefined,
      expiresAt: expiresAt || undefined,
      status: "online",
      coolUntil: 0,
      coolReason: "",
      meta: { ...oldMeta, email: name.includes("@") ? name : oldMeta.email || "" },
    });
    return { id: existing.id, uid, updated: true };
  }
  const id = store.addAccount({
    channel,
    uid,
    name,
    token,
    refreshToken: String(sess.refreshToken || "").trim(),
    source: "oauth",
    expiresAt: expiresAt || undefined,
    meta: { email: name.includes("@") ? name : "" },
  });
  return { id, uid, updated: false };
}

async function saveQoderAccount(channel, cred) {
  const c = qoderAuth.PRODUCTS[channel] || qoderAuth.PRODUCTS.qoder;
  let user = {};
  try {
    const r = await adapters.httpJson(new URL("/api/v1/userinfo", c.openApi).toString(), {
      method: "GET",
      headers: { Authorization: `Bearer ${cred.token}`, Accept: "application/json", "User-Agent": "Qoder" },
    });
    if (r && r.ok && r.data) user = r.data.user || r.data.data || r.data;
  } catch {   }
  const uid = String(user.id || user.user_id || user.uid || "").trim();
  if (!uid) throw new Error("登录成功但取不到账号 uid（userinfo 不可用），请改用「从本机软件导入」");
  const name = String(user.name || user.nickname || user.email || "").trim();

  const email = String(user.email || (name.includes("@") ? name : ""));

  let token = cred.token;
  let refreshToken = cred.refreshToken;
  let expiresAt = 0;
  let refreshTokenExpiresAt = 0;
  try {
    const rr = await qoderAuth.refreshDeviceToken(channel, refreshToken, cred.machineId);
    if (rr && rr.ok) {
      token = rr.token || token;
      refreshToken = rr.refreshToken || refreshToken;
      expiresAt = rr.expiresAt || 0;
      refreshTokenExpiresAt = rr.refreshTokenExpiresAt || 0;
    }
  } catch {   }

  const existing = store.listAccounts(channel).find((a) => a.uid === uid);
  const meta = { machineId: cred.machineId, product: channel, email, avatar: String(user.avatar || "") };
  if (existing) {
    const oldMeta = readAccountMeta(existing.id);
    store.updateAccount(existing.id, {
      token,
      refreshToken,
      expiresAt: expiresAt || undefined,

      meta: { ...oldMeta, ...meta, machineId: oldMeta.machineId || meta.machineId },
      status: "online",
      coolUntil: 0,
      coolReason: "",
    });
    return { id: existing.id, uid, updated: true };
  }
  const id = store.addAccount({
    channel,
    uid,
    name,
    token,
    refreshToken,
    source: "oauth",
    expiresAt: expiresAt || undefined,
    meta,
  });
  return { id, uid, updated: false };
}

async function beginZcodeOAuth(channel, onDone) {
  const c = zcodeCfg();
  const provider = String(c.oauthProvider || "zai");
  const pollToken = crypto.randomBytes(32).toString("hex");
  const initR = await adapters
    .httpJson(c.oauthInitUrl, {
      method: "POST",
      headers: { ...zcodeCtlHeaders(c, pollToken) },
      body: JSON.stringify({ provider }),
    })
    .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
  const d = initR.data && (initR.data.data || initR.data);
  const flowId = d && String(d.flow_id || "");
  const authorizeUrlRaw = d && String(d.authorize_url || "");
  if (!initR.ok || !flowId || !authorizeUrlRaw) {
    const msg = (initR.data && (initR.data.message || initR.data.msg)) || initR.message || `HTTP ${initR.status || 0}`;
    return { ok: false, message: `ZCode 登录初始化失败：${msg}` };
  }
  const intervalMs = Math.max(1000, Number(d.poll_interval_sec) * 1000 || 1500);
  const expiresAt = Number(d.expires_at) * 1000 || 0;
  const authUrl = (() => {
    try {
      const u = new URL(authorizeUrlRaw);
      u.searchParams.set(provider === "zai" ? "redirect_uri" : "redirect", zcodeInterstitial(c));
      return u.toString();
    } catch {
      return authorizeUrlRaw;
    }
  })();

  oauthSession = {
    mode: "poll",
    channel,
    state: flowId,
    pollToken,
    provider,
    intervalMs,
    server: null,
    onDone,
    timer: null,
    deadline: Math.min(Date.now() + OAUTH_TIMEOUT_MS, expiresAt || Date.now() + OAUTH_TIMEOUT_MS),

    submit: async (rawInput) => {
      const text = String(rawInput || "").trim();
      const m = /[?&]code=([^&#]+)/.exec(text);
      if (!m) return { ok: false, message: "无法从粘贴内容提取授权码：请复制形如 zcode://zai-auth/callback?code=… 的整段链接" };
      const state = (/[?&]state=([^&#]+)/.exec(text) || [])[1] || "";
      try {
        const cred = await exchangeZcodeAuthCode(decodeURIComponent(m[1]), decodeURIComponent(state));
        if (!cred.ok) {
          finishOAuth({ ok: false, message: cred.message });
          return { ok: false, message: cred.message };
        }
        const saved = await saveZcodeAccount(channel, cred);
        finishOAuth({ ok: true, id: saved.id, uid: saved.uid });
        return { ok: true, id: saved.id, uid: saved.uid, updated: saved.updated };
      } catch (e) {
        const msg = String((e && e.message) || e);
        finishOAuth({ ok: false, message: msg });
        return { ok: false, message: msg };
      }
    },
  };
  pollZcodeToken();
  return { ok: true, url: authUrl, mode: "poll" };
}

function pollZcodeToken() {
  const session = oauthSession;
  if (!session) return;
  const c = zcodeCfg();
  const tick = async () => {
    if (!oauthSession || oauthSession.state !== session.state) return;
    if (Date.now() > session.deadline) {
      finishOAuth({ ok: false, message: "登录超时（3 分钟）" });
      return;
    }
    const r = await adapters
      .httpJson(`${c.oauthPollBase}/${encodeURIComponent(session.state)}`, {
        method: "GET",
        headers: zcodeCtlHeaders(c, session.pollToken),
      })
      .catch(() => null);

    if (r && r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
      finishOAuth({ ok: false, message: `登录轮询失败（HTTP ${r.status}）` });
      return;
    }
    if (r && r.ok && r.data) {
      const code = Number(r.data.code ?? 0);
      if (code !== 0) {
        finishOAuth({ ok: false, message: `登录轮询失败（code ${code}）${r.data.message || r.data.msg || ""}` });
        return;
      }
      const d = r.data.data || {};
      const status = String(d.status || "pending");
      if (status === "ready") {
        const p = session.provider === "bigmodel" ? "bigmodel" : "zai";
        const prov = (d[p] && typeof d[p] === "object" ? d[p] : {}) || {};
        const cred = {
          jwt: String(d.token || "").trim(),
          accessToken: String(prov.access_token || "").trim(),
          refreshToken: String(prov.refresh_token || "").trim(),
          provider: p,
          user: d.user && typeof d.user === "object" ? d.user : {},
        };
        if (!cred.jwt || !cred.accessToken) {
          finishOAuth({ ok: false, message: "登录返回缺少凭据字段（token/access_token）" });
          return;
        }
        try {
          const saved = await saveZcodeAccount(session.channel, cred);
          finishOAuth({ ok: true, id: saved.id, uid: saved.uid });
        } catch (e) {
          finishOAuth({ ok: false, message: String((e && e.message) || e) });
        }
        return;
      }
      if (status === "failed") {
        finishOAuth({ ok: false, message: "授权失败，请重新发起登录" });
        return;
      }
    }
    if (oauthSession && oauthSession.state === session.state) oauthSession.timer = setTimeout(tick, session.intervalMs);
  };
  session.timer = setTimeout(tick, session.intervalMs);
}


async function exchangeZcodeAuthCode(code, state) {
  const c = zcodeCfg();
  const provider = String(c.oauthProvider || "zai");
  const r = await adapters
    .httpJson(c.oauthTokenUrl, {
      method: "POST",
      headers: zcodeCtlHeaders(c, ""),
      body: JSON.stringify({ provider, code, redirect_uri: "zcode://zai-auth/callback", state }),
    })
    .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
  const d = r.data && (r.data.data || r.data);
  const jwt = d && String(d.token || d.zcode_token || "").trim();
  const prov = (d && typeof d[provider] === "object" ? d[provider] : null) || d || {};
  const accessToken = String(prov.access_token || prov.accessToken || "").trim();
  if (r.ok && jwt && accessToken) {
    return {
      ok: true,
      jwt,
      accessToken,
      refreshToken: String(prov.refresh_token || prov.refreshToken || "").trim(),
      provider,
      user: (d && d.user) || {},
    };
  }
  return { ok: false, message: (r.data && (r.data.message || r.data.msg)) || r.message || `授权码兑换失败 HTTP ${r.status || 0}` };
}


async function saveZcodeAccount(channel, cred) {
  const uid = String(cred.user.user_id || cred.user.uid || "") || zcodeLocal.uidFromJwt(cred.jwt);
  const email = String(cred.user.email || "");
  const name = String(cred.user.name || cred.user.nickname || email || (uid ? `ZCode ${uid.slice(0, 6)}` : "ZCode 账号"));
  const deviceMid = (cred.meta && cred.meta.deviceMid) || util.uuid();
  const meta = {
    provider: cred.provider,
    email,
    avatar: String(cred.user.avatar || cred.user.avatar_url || ""),
    deviceMid,
    codingPlanResolved: false,
    sw: {
      accessToken: zcodeLocal.seal(cred.accessToken),
      refreshToken: zcodeLocal.seal(cred.refreshToken),
      userInfo: zcodeLocal.seal(JSON.stringify(cred.user || {})),
      codingPlanKeys: zcodeLocal.seal("[]"),
      relayPassHash: "",
    },
  };
  const existing = uid ? store.listAccounts(channel).find((a) => a.uid === uid) : null;
  let id;
  let updated = false;
  if (existing) {

    const oldMeta = readAccountMeta(existing.id);
    const existingCodingPlanKeys = (oldMeta.sw && oldMeta.sw.codingPlanKeys) ? oldMeta.sw.codingPlanKeys : "";
    const merged = {
      ...oldMeta,
      ...meta,
      deviceMid: oldMeta.deviceMid || meta.deviceMid,
      sw: {
        ...(oldMeta.sw || {}),
        ...meta.sw,
        codingPlanKeys: existingCodingPlanKeys || meta.sw.codingPlanKeys,
        relayPassHash: (oldMeta.sw && oldMeta.sw.relayPassHash) || "",
      },
    };
    store.updateAccount(existing.id, { token: cred.jwt, meta: merged, status: "online", coolUntil: 0, coolReason: "" });
    id = existing.id;
    updated = true;
  } else {
    id = store.addAccount({
      channel,
      uid,
      name,
      token: cred.jwt,
      refreshToken: "",
      source: "oauth",
      meta,
    });
  }

  activateZcodeAccount(id, { accessToken: cred.accessToken, jwt: cred.jwt, provider: cred.provider }).catch(() => {});
  return { id, uid, updated };
}

function readAccountMeta(id) {
  try {
    const row = store.getAccount(id);
    const m = JSON.parse((row && row.meta) || "{}");
    return m && typeof m === "object" && !Array.isArray(m) ? m : {};
  } catch {
    return {};
  }
}

async function activateZcodeAccount(accountId, cred) {
  const c = zcodeCfg();
  const mark = (patch) => {
    const meta = readAccountMeta(accountId);
    store.updateAccount(accountId, { meta: { ...meta, ...patch } });
  };

  for (const delay of [0, 3000, 10000]) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const r = await adapters
      .httpJson(c.businessLoginUrl, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ token: cred.accessToken }),
      })
      .catch(() => null);
    const bizToken = r && r.data && (r.data.access_token || r.data.accessToken || (r.data.data && r.data.data.access_token));
    if (r && r.ok && bizToken) {
      cred.bizToken = String(bizToken);
      break;
    }
    if (r && r.data && (r.data.code === 0 || r.data.code === 200 || r.data.success === true)) break;
  }

  const qs = `app_version=${encodeURIComponent(c.appVersion)}&platform=${encodeURIComponent(c.platform)}`;
  let plansReady = false;
  for (const delay of [1000, 3000, 6000, 15000, 30000, 60000]) {
    await new Promise((r) => setTimeout(r, delay));
    const r = await adapters
      .httpJson(`${c.billingBase}/billing/current?${qs}`, { method: "GET", headers: zcodeCtlHeaders(c, cred.jwt) })
      .catch(() => null);
    const plans = r && r.data && r.data.data && Array.isArray(r.data.data.plans) ? r.data.data.plans : [];
    if (plans.length) {
      plansReady = true;
      break;
    }
  }

  if (!cred.bizToken && cred.provider === "zai") {
    mark({ codingPlanResolved: false, codingPlanError: "business login 未取到 bizToken" });
    return;
  }
  try {
    const bizBase = cred.provider === "bigmodel" ? c.bigmodelBizBase : c.zaiBizBase;
    const authorization = cred.provider === "bigmodel" ? cred.accessToken : `Bearer ${cred.bizToken}`;
    const bizHeaders = { "content-type": "application/json", authorization };
    const unwrap = (r) => {
      const body = r && r.data;
      const code = body && (body.code ?? body.status);
      if (!r || !r.ok || (code != null && code !== 0 && code !== 200 && code !== "0" && code !== "200")) {
        throw new Error((body && (body.msg || body.message)) || `biz API HTTP ${(r && r.status) || 0}`);
      }
      return body.data ?? body;
    };
    const info = unwrap(await adapters.httpJson(`${bizBase}/api/biz/customer/getCustomerInfo`, { method: "GET", headers: bizHeaders }));
    const orgs = Array.isArray(info.organizations) ? info.organizations : Array.isArray(info.orgs) ? info.orgs : [];
    if (!orgs.length) throw new Error("getCustomerInfo 返回无机构");
    const org = orgs.find((o) => String(o.organizationName || o.name || "").includes("默认机构")) || orgs[0];
    const orgId = String(org.organizationId || org.id || org.orgId || "");
    const projects = Array.isArray(org.projects) ? org.projects : [];
    const proj = projects.find((p) => String(p.projectName || p.name || "").includes("默认项目")) || projects[0];
    const projectId = proj && String(proj.projectId || proj.id || "");
    if (!orgId || !projectId) throw new Error("默认机构/默认项目缺失");
    const keysUrl = `${bizBase}/api/biz/v1/organization/${orgId}/projects/${projectId}/api_keys`;
    let apiKey = "";
    try {
      const list = unwrap(await adapters.httpJson(keysUrl, { method: "GET", headers: bizHeaders }));
      const found = (Array.isArray(list) ? list : []).find((k) => k && k.name === "zcode-api-key" && typeof k.apiKey === "string" && k.apiKey);
      if (found) apiKey = found.apiKey;
    } catch {   }
    if (!apiKey) {
      const created = unwrap(await adapters.httpJson(keysUrl, { method: "POST", headers: bizHeaders, body: JSON.stringify({ name: "zcode-api-key" }) }));
      if (typeof created.apiKey !== "string" || !created.apiKey) throw new Error("API key 创建返回缺 apiKey 字段");
      apiKey = created.apiKey;
    }
    const copy = unwrap(await adapters.httpJson(`${keysUrl}/copy/${encodeURIComponent(apiKey)}`, { method: "GET", headers: bizHeaders }));
    const secret = String(copy.secretKey || copy.secret_key || "");
    if (!secret) throw new Error("API key copy 返回缺 secretKey");
    const fullKey = `${apiKey}.${secret}`;
    const uid = String((store.getAccount(accountId) || {}).uid || "");
    const keyName = `account-provider:coding-plan:account:zai-individual-coding-plan:account:${uid}:api-key`;
    const meta = readAccountMeta(accountId);
    store.updateAccount(accountId, {
      refreshToken: fullKey,
      meta: {
        ...meta,
        codingPlanResolved: true,
        sw: { ...(meta.sw || {}), codingPlanKeys: zcodeLocal.seal(JSON.stringify([{ keyName, plain: fullKey }])) },
      },
    });
  } catch (e) {
    mark({ codingPlanResolved: false, codingPlanError: String((e && e.message) || e).slice(0, 200) });
  }
}


async function beginTraeOAuth(channel, onDone) {
  const state = crypto.randomBytes(16).toString("hex");
  const traceId = util.uuid();
  const { verifier, challenge } = pkcePair();
  const fp = deviceFingerprint(`${channel}:${state}`);

  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname !== "/authorize") {
      res.statusCode = 404;
      res.end("not found");
      return;
    }
    handleTraeCallback(u.searchParams, res);
  });

  const handleTraeCallback = async (q, res) => {
    const session = oauthSession;
    if (!session) {
      if (res) res.end(ERR_PAGE("登录会话已结束，请返回应用重新发起"));
      return;
    }

    const errParam = q.get("error") || q.get("error_code") || q.get("errorCode") || q.get("err");
    if (errParam) {
      const desc = q.get("error_description") || q.get("error_desc") || q.get("errorDescription") || q.get("message") || "";
      const msg = desc ? `授权失败：${errParam}（${desc}）` : `授权失败：${errParam}`;
      endPageThenFinish(res, 400, ERR_PAGE(msg), { ok: false, message: msg });
      return { ok: false, message: msg };
    }
    if (q.get("isRedirect") === "false" || q.get("is_redirect") === "false") {
      const msg = "回调参数 isRedirect=false：授权未完成，请回到官方页完成登录";
      endPageThenFinish(res, 400, ERR_PAGE(msg), { ok: false, message: msg });
      return { ok: false, message: msg };
    }
    const hasCred = ["accessToken", "access_token", "refreshToken", "refresh_token", "userJwt", "user_jwt", "UserJwt", "userInfo", "user_info", "authCode", "auth_code", "authCodeInfo", "auth_code_info", "code", "token"].some((k) => q.get(k));
    if (!hasCred) {

      if (res) res.end(PENDING_PAGE);
      return { ok: true, pending: true };
    }

    const v = validateTraeCallback(q, session);
    if (!v.ok) {
      if (res) {
        res.statusCode = 400;
        res.end(ERR_PAGE(`登录失败：${v.message}`));
      }
      return { ok: false, message: v.message };
    }
    try {
      const cred = await resolveTraeCredentials(q, session);
      const r = await saveTraeAccount(cred.accessToken, cred.refreshToken, session.channel, cred.extra);
      endPageThenFinish(res, 200, OK_PAGE("登录成功，已加入 Trae 号池，可关闭本页"), { ok: true, id: r.id, uid: r.uid });
      return { ok: true, id: r.id, uid: r.uid };
    } catch (e) {
      const msg = String((e && e.message) || e);
      endPageThenFinish(res, 200, ERR_PAGE(`登录失败：${msg}`), { ok: false, message: msg });
      return { ok: false, message: msg };
    }
  };

  let port;
  try {
    port = await listenLoopback(server);
  } catch (e) {
    return { ok: false, message: `回环端口监听失败：${(e && e.message) || e}` };
  }
  const callbackUrl = `http://127.0.0.1:${port}/authorize`;
  const host = await requestLoginGuidance();
  const url = buildTraeAuthUrl(host, {
    callbackUrl,
    traceId,
    state,
    challenge,
    deviceId: fp.deviceId,
    machineId: fp.machineId,
  });

  oauthSession = {
    mode: "loopback",
    channel,
    state,
    traceId,
    verifier,
    deviceId: fp.deviceId,
    machineId: fp.machineId,
    server,
    host,
    callbackUrl,
    onDone,
    timer: setTimeout(() => finishOAuth({ ok: false, message: "登录超时（3 分钟）" }), OAUTH_TIMEOUT_MS),

    submit: async (rawInput) => {
      if (!oauthSession) return { ok: false, message: "当前没有进行中的登录" };
      const q = parseCallbackInput(rawInput);
      if (!q) return { ok: false, message: "无法解析回调地址：请整段复制浏览器地址栏内容（需包含 refreshToken / authCode 等参数）" };
      const v = validateTraeCallback(q, oauthSession);
      if (!v.ok) return { ok: false, message: v.message };
      return await handleTraeCallback(q, null);
    },
  };
  return { ok: true, url, mode: "loopback", port, host };
}

function parseCallbackInput(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const CRED_KEYS = ["accessToken", "access_token", "refreshToken", "refresh_token", "userJwt", "user_jwt", "UserJwt", "userInfo", "user_info", "authCode", "auth_code", "authCodeInfo", "code", "token"];
  const fromQuery = (qs) => {
    const q = new URLSearchParams(qs);
    return CRED_KEYS.some((k) => q.get(k)) ? q : null;
  };
  try {
    const u = new URL(text);
    const fromSearch = fromQuery(u.search);
    if (fromSearch) return fromSearch;

    const fromHash = fromQuery(u.hash.replace(/^#/, ""));
    if (fromHash) return fromHash;
    return null;
  } catch {   }
  const qIdx = text.indexOf("?");
  const q = qIdx >= 0 ? fromQuery(text.slice(qIdx + 1)) : null;
  if (q) return q;
  const hIdx = text.indexOf("#");
  return hIdx >= 0 ? fromQuery(text.slice(hIdx + 1)) : null;
}

function wbPluginBase(channel) {
  const c = rules.get("headers.json")[channel] || {};
  if (c.pluginBase) return String(c.pluginBase).replace(/\/+$/, "");
  try {
    return new URL(c.chatUrl || c.billingBase || c.origin || "").origin;
  } catch {
    return "";
  }
}

const WB_NO_AUTH_HEADERS = {
  "x-no-authorization": "true",
  "x-no-user-id": "true",
  "x-no-enterprise-id": "true",
  "x-no-department-info": "true",
};

function wbHeaders(channel, extra) {
  const c = rules.get("headers.json")[channel] || {};
  return {
    "content-type": "application/json",
    "user-agent": c.userAgent || "WorkBuddy",
    "origin": wbPluginBase(channel),
    "referer": `${wbPluginBase(channel)}/`,
    ...WB_NO_AUTH_HEADERS,
    ...(extra || {}),
  };
}

async function beginWorkBuddyOAuth(channel, onDone) {
  const base = wbPluginBase(channel);
  if (!base) return { ok: false, message: `渠道 ${channel} 未配置上游域，无法发起登录` };

  const platform = (rules.get("headers.json")[channel] || {}).authPlatform || "workbuddy";
  const r = await adapters
    .httpJson(`${base}/v2/plugin/auth/state?platform=${encodeURIComponent(platform)}`, { method: "POST", headers: wbHeaders(channel), body: "{}" })
    .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
  const d = (r.data && (r.data.data || r.data)) || null;
  const state = d && String(d.state || d.State || "");
  if (!r.ok || !state) {
    return {
      ok: false,
      message: `无法获取登录 state（HTTP ${r.status}）：${(r.data && (r.data.message || r.data.msg)) || r.message || "上游未返回 state"}`,
    };
  }
  const authUrl = String((d && (d.authUrl || d.auth_url || d.url)) || "") || `${base}/login?state=${encodeURIComponent(state)}`;
  const sessionId = util.uuid();
  const url = decorateWorkBuddyAuthUrl(authUrl, channel, sessionId);

  oauthSession = {
    mode: "poll",
    channel,
    state,
    server: null,
    onDone,
    timer: null,

    deadline: Date.now() + OAUTH_TIMEOUT_MS,

    submit: async () => ({ ok: false, message: "WorkBuddy 登录无需粘贴回调地址，请在浏览器完成授权后回到本窗口等待" }),
  };
  pollWorkBuddyToken(base, channel, state);
  return { ok: true, url, mode: "poll" };
}


function decorateWorkBuddyAuthUrl(authUrl, channel, sessionId) {
  const c = rules.get("headers.json")[channel] || {};
  if (!c.clientVersion) return authUrl;
  try {
    const u = new URL(authUrl);
    u.searchParams.set("version", String(c.clientVersion));
    u.searchParams.set("loginSessionId", sessionId);
    return u.toString();
  } catch {
    return authUrl;
  }
}

function pollWorkBuddyToken(base, channel, state) {
  const tick = async () => {
    if (!oauthSession || oauthSession.state !== state) return;
    if (oauthSession.deadline && Date.now() > oauthSession.deadline) {
      finishOAuth({ ok: false, message: "登录超时（3 分钟）" });
      return;
    }
    const r = await adapters
      .httpJson(`${base}/v2/plugin/auth/token?state=${encodeURIComponent(state)}`, { method: "GET", headers: wbHeaders(channel) })
      .catch(() => null);
    const d = r && r.data ? r.data.data || r.data : null;
    const code = Number((r && r.data && r.data.code) ?? 0);
    const token = d && (d.accessToken || d.access_token);
    if (r && r.ok && token && (code === 0 || code === 200)) {
      try {
        const saved = await saveWorkBuddyAccount(channel, base, state, {
          token: String(token),
          refreshToken: String(d.refreshToken || d.refresh_token || ""),
          expiresAt: tokenExpiry(d),
          domain: String(d.domain || ""),
          tokenType: String(d.tokenType || "Bearer"),
        });
        finishOAuth({ ok: true, id: saved.id, uid: saved.uid });
      } catch (e) {
        finishOAuth({ ok: false, message: String((e && e.message) || e) });
      }
      return;
    }
    if (oauthSession && oauthSession.state === state) oauthSession.timer = setTimeout(tick, POLL_INTERVAL_MS);
  };
  if (oauthSession) oauthSession.timer = setTimeout(tick, POLL_INTERVAL_MS);
}

function tokenExpiry(d) {
  const explicit = util.toMs(d.expiresAt ?? d.expires_at);
  if (explicit) return explicit;
  const secs = Number(d.expiresIn ?? d.expires_in ?? 0);
  return secs > 0 ? Date.now() + secs * 1000 : 0;
}


async function saveWorkBuddyAccount(channel, base, state, cred) {
  const info = await fetchWorkBuddyAccount(base, channel, state, cred.token).catch(() => null);
  const uid = String((info && info.uid) || uidFromJwt(cred.token) || "");
  const name = String((info && info.name) || uid || "WorkBuddy 账号");
  const meta = {
    domain: String((info && info.domain) || cred.domain || ""),
    enterpriseId: String((info && info.enterpriseId) || ""),
    tokenType: cred.tokenType || "Bearer",
  };
  const existing = uid ? store.listAccounts(channel).find((a) => a.uid === uid) : null;
  if (existing) {
    store.updateAccount(existing.id, {
      token: cred.token,
      refreshToken: cred.refreshToken,
      expiresAt: cred.expiresAt || undefined,
      meta,
      status: "online",
      coolUntil: 0,
      coolReason: "",
    });
    return { id: existing.id, uid };
  }
  const id = store.addAccount({
    channel,
    uid,
    name,
    token: cred.token,
    refreshToken: cred.refreshToken,
    source: "oauth",
    expiresAt: cred.expiresAt,
    meta,
  });
  return { id, uid };
}

async function fetchWorkBuddyAccount(base, channel, state, token) {
  const r = await adapters.httpJson(`${base}/v2/plugin/login/account?state=${encodeURIComponent(state)}`, {
    method: "GET",
    headers: { ...wbHeaders(channel), authorization: `Bearer ${token}` },
  });
  const d = r.data && (r.data.data || r.data);
  if (!r.ok || !d) return null;
  return {
    uid: String(d.uid || d.userId || d.user_id || ""),
    name: String(d.nickname || d.name || d.email || ""),
    enterpriseId: String(d.enterpriseId || d.enterprise_id || ""),
    domain: String(d.domain || ""),
  };
}

function finishOAuth(result) {
  const session = oauthSession;
  if (!session) return;
  oauthSession = null;
  if (session.timer) clearTimeout(session.timer);
  if (session.server) {
    try {
      session.server.close();
    } catch {   }
  }

  if (typeof session.attachCancel === "function") {
    try { session.attachCancel(result); } catch {   }
  }
  try {
    session.onDone(result);
  } catch {   }
}

function lobsterCfg() {
  return rules.get("headers.json").lobster || {};
}

function resolveLobsterUid(user, token) {
  const u = user || {};
  const cand = [u.userId, u.id, u.uid];
  for (const v of cand) {
    const s = v == null ? "" : String(v).trim();
    if (s && /^\d+$/.test(s)) return s;
  }

  for (const v of cand) {
    const s = v == null ? "" : String(v).trim();
    if (s && !s.includes("@")) return s;
  }
  const dec = util.jwtDecode(String(token || ""));
  const fromJwt = String(dec.uid || (dec.payload && (dec.payload.sub || dec.payload.uid)) || "").trim();
  return fromJwt && !fromJwt.includes("@") ? fromJwt : "";
}

const lobsterIssuedStates = new Map();
const LOBSTER_STATE_TTL_MS = 30 * 60 * 1000;


function rememberLobsterState(state, sess) {
  const now = Date.now();
  for (const [k, v] of lobsterIssuedStates) {
    if (now - v.at > LOBSTER_STATE_TTL_MS) lobsterIssuedStates.delete(k);
  }
  lobsterIssuedStates.set(String(state), { sess, at: now });
}


function resolveLobsterSession(state) {
  const s = String(state || "");
  if (!s) return null;
  if (oauthSession && oauthSession.channel === "lobster" && oauthSession.state === s) {
    return { sess: oauthSession.sess, live: true };
  }
  const hit = lobsterIssuedStates.get(s);
  if (!hit) return null;
  if (Date.now() - hit.at > LOBSTER_STATE_TTL_MS) {
    lobsterIssuedStates.delete(s);
    return null;
  }
  return { sess: hit.sess, live: false };
}

async function exchangeLobsterAuthCode(code, sess) {
  const c = lobsterCfg();
  const body = JSON.stringify({
    authCode: String(code || ""),
    firstKeyfrom: sess.firstKeyfrom,
    latestKeyfrom: String(Date.now()),
    uuid: sess.uuid,
    version: "0.1.0",
  });
  const r = await adapters
    .httpJson(c.exchangeUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "user-agent": `${c.clientName || "LobsterAI"}/${c.clientVersion || "0.1.0"}`,
      },
      body,
    })
    .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
  const code0 = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
  const d = (r.data && (r.data.data || r.data)) || null;
  const token = d && (d.accessToken || d.access_token);


  if (r.ok && code0 === 0 && typeof token === "string" && token.trim()) {
    const user = (d && d.user) || {};
    const expiresIn = Number(d.expiresIn || d.expires_in) || 0;

    const uid = resolveLobsterUid(user, token);
    return {
      ok: true,
      token: String(token),
      refreshToken: String((d.refreshToken || d.refresh_token) || ""),
      expiresAt: expiresIn > 0 ? Date.now() + expiresIn * 1000 : (util.jwtDecode(String(token)).exp || 0) * 1000,
      uid,
      name: String(user.nickname || user.name || ""),
      youdaoUserId: String(user.userId || ""),


      quota: (d && d.quota) || null,
    };
  }
  return {
    ok: false,
    message: (r.data && (r.data.message || r.data.msg)) || r.message || `授权码换取令牌失败（HTTP ${r.status || 0}）`,
  };
}

function saveLobsterAccount(ex, sess) {
  const uid = String(ex.uid || "").trim();

  if (!uid) return { ok: false, message: "授权码换取成功但未能解析账号 uid，已拒绝入池（请重新登录）" };
  const existing = store.listAccounts("lobster").find((a) => a.uid === uid);
  const meta = {
    uuid: sess.uuid,
    firstKeyfrom: sess.firstKeyfrom,
    latestKeyfrom: String(Date.now()),
    ...(ex.youdaoUserId ? { youdaoUserId: ex.youdaoUserId } : {}),
  };
  if (existing) {
    store.updateAccount(existing.id, {
      token: ex.token,
      refreshToken: ex.refreshToken,
      expiresAt: ex.expiresAt || 0,
      status: "online",
      coolUntil: 0,
      coolReason: "",
      meta: { ...(existing.meta || {}), ...meta },
    });
    return { ok: true, id: existing.id, uid };
  }
  const id = store.addAccount({
    channel: "lobster",
    uid,
    name: ex.name || `龙虾 ${String(uid).slice(-6)}`,
    token: ex.token,
    refreshToken: ex.refreshToken,
    source: "oauth",
    expiresAt: ex.expiresAt || 0,
    meta,
  });
  return { ok: true, id, uid };
}

async function beginLobsterOAuth(channel, onDone) {
  const c = lobsterCfg();
  const state = crypto.randomBytes(16).toString("hex");
  const sess = {
    uuid: crypto.randomUUID(),
    firstKeyfrom: String(Date.now()),
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname !== "/auth/callback") {
      res.statusCode = 404;
      res.end("not found");
      return;
    }
    handleLobsterCallback(u.searchParams, res);
  });

  const handleLobsterCallback = async (q, res) => {
    const session = oauthSession;

    const errParam = q.get("error") || q.get("error_code") || q.get("errorCode");
    if (errParam) {
      const desc = q.get("error_description") || q.get("message") || "";
      const msg = desc ? `授权失败：${errParam}（${desc}）` : `授权失败：${errParam}`;
      if (res) {
        res.statusCode = 400;
        res.end(ERR_PAGE(msg));
      }
      finishOAuth({ ok: false, message: msg });
      return;
    }


    const gotState = q.get("state");
    const resolved = resolveLobsterSession(gotState);
    if (!resolved) {

      const msg = gotState
        ? "state 校验不通过（非本应用发起的授权回调，或已超过 30 分钟宽限期）"
        : "回调缺少 state 参数，拒绝处理（无法确认是本应用发起的授权）";
      if (res) {
        res.statusCode = 400;
        res.end(ERR_PAGE(msg));
      }
      return;
    }
    const sess = resolved.sess;
    const code = q.get("code") || q.get("authCode") || q.get("auth_code");
    if (!code) {

      if (res) res.end(PENDING_PAGE);
      return;
    }
    try {
      const ex = await exchangeLobsterAuthCode(code, sess);
      if (!ex.ok) throw new Error(ex.message);
      const r = saveLobsterAccount(ex, sess);


      if (!r.ok) throw new Error(r.message);

      if (gotState) lobsterIssuedStates.delete(String(gotState));
      if (res) res.end(OK_PAGE("登录成功，已加入 LobsterAI 号池，可关闭本页"));

      if (resolved.live) finishOAuth({ ok: true, id: r.id, uid: r.uid });
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (res) res.end(ERR_PAGE(`登录失败：${msg}`));
      if (resolved.live) finishOAuth({ ok: false, message: msg });
    }
  };

  let port;
  try {
    port = await listenLoopback(server);
  } catch (e) {
    return { ok: false, message: `回环端口监听失败：${(e && e.message) || e}` };
  }
  const callbackUrl = `http://127.0.0.1:${port}/auth/callback`;
  const portal = String(c.loginPortal || "https://lobsterai.youdao.com").replace(/\/+$/, "");

  const url = `${portal}/portal#/login?source=electron&redirect_uri=${encodeURIComponent(callbackUrl)}&state=${state}`;

  rememberLobsterState(state, sess);

  oauthSession = {
    mode: "loopback",
    channel,
    state,
    sess,
    server,
    callbackUrl,
    onDone,
    timer: setTimeout(() => finishOAuth({ ok: false, message: "登录超时（3 分钟）" }), OAUTH_TIMEOUT_MS),


    submit: async (rawInput) => {
      const q = parseCallbackInput(rawInput);
      if (!q) return { ok: false, message: "无法解析回调地址：请整段复制浏览器地址栏内容（需包含 code 与 state）" };
      const hasState = q.get("state");
      if (!hasState) return { ok: false, message: "回调地址缺少 state 参数，无法确认是本应用发起的授权" };
      if (!resolveLobsterSession(hasState)) {
        return { ok: false, message: "该回调不属于本应用发起的登录（state 不认识或已超过 30 分钟宽限期）" };
      }
      await handleLobsterCallback(q, null);
      return { ok: true };
    },
  };
  return { ok: true, url, mode: "loopback", port, host: portal };
}

function modelscopeCfg() {
  return rules.get("headers.json").modelscope || {};
}


async function registerModelScopeApp(redirectUri, name) {
  const c = modelscopeCfg();
  const body = JSON.stringify({
    client_name: String(name || "AgentHub").slice(0, 60),
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "client_secret_post",
    scope: c.oauthScopes || "openid profile api-inference",
  });
  const r = await adapters.httpJson(c.oauthRegisterUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "user-agent": c.userAgent || "AgentHub" },
    body,
  }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
  if (!r.ok || !r.data || !r.data.client_id || !r.data.client_secret) {
    return { ok: false, message: `互联应用动态注册失败：HTTP ${r.status || 0}${r.data && r.data.error ? " " + r.data.error : ""}${r.message ? " " + r.message : ""}` };
  }
  return { ok: true, clientId: String(r.data.client_id), clientSecret: String(r.data.client_secret) };
}

async function exchangeModelScopeCode(code, sess) {
  const c = modelscopeCfg();
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: String(code),
    redirect_uri: String(sess.redirectUri),
    client_id: String(sess.clientId),
    client_secret: String(sess.clientSecret),
  }).toString();
  const r = await adapters.httpJson(c.oauthTokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": c.userAgent || "AgentHub" },
    body: form,
  }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
  const d = r.data || {};

  if (d.error) {
    return { ok: false, message: `换取令牌被拒：${d.error}${d.error_description ? "（" + d.error_description + "）" : ""}` };
  }
  if (!r.ok || !d.access_token) {
    return { ok: false, message: `换取令牌失败：HTTP ${r.status || 0}${r.message ? " " + r.message : ""}` };
  }

  const ui = await adapters.httpJson(c.oauthUserinfoUrl, {
    method: "GET",
    headers: { authorization: `Bearer ${d.access_token}`, accept: "application/json", "user-agent": c.userAgent || "AgentHub" },
  }).catch(() => ({ ok: false, data: null }));
  const info = (ui && ui.data) || {};
  const uid = String(info.sub || "").trim();
  return {
    ok: true,
    token: String(d.access_token),
    refreshToken: String(d.refresh_token || ""),
    expiresAt: d.expires_in ? Date.now() + Number(d.expires_in) * 1000 : 0,
    uid,
    name: String(info.nickname || info.username || "").trim() || (uid ? `魔搭 ${uid.slice(-6)}` : ""),
    scope: String(d.scope || ""),
  };
}


async function refreshModelScopeToken(clientId, clientSecret, refreshToken) {
  const c = modelscopeCfg();
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: String(refreshToken),
    client_id: String(clientId),
    client_secret: String(clientSecret),
  }).toString();
  const r = await adapters.httpJson(c.oauthTokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": c.userAgent || "AgentHub" },
    body: form,
  }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
  const d = r.data || {};
  if (d.error) return { ok: false, message: `续期被拒：${d.error}${d.error_description ? "（" + d.error_description + "）" : ""}` };
  if (!r.ok || !d.access_token) return { ok: false, message: `续期失败：HTTP ${r.status || 0}${r.message ? " " + r.message : ""}` };
  return {
    ok: true,
    token: String(d.access_token),

    refreshToken: String(d.refresh_token || refreshToken),
    rotated: !!(d.refresh_token && d.refresh_token !== refreshToken),
    expiresAt: d.expires_in ? Date.now() + Number(d.expires_in) * 1000 : 0,
  };
}

function saveModelScopeAccount(ex, sess, source) {
  const uid = String((ex && ex.uid) || "").trim();


  if (!uid) return { ok: false, message: "未能解析账号身份（uid），已拒绝入池" };
  const token = String((ex && ex.token) || "").trim();
  if (!token) return { ok: false, message: "凭据为空，已拒绝入池" };
  const cookie = String((ex && ex.cookie) || "").trim();
  const meta = {


    ...(sess && sess.clientId
      ? { oauthClientId: sess.clientId, oauthClientSecret: sess.clientSecret ? config.encryptSecret(sess.clientSecret) : "" }
      : {}),
    tokenKind: token.startsWith("ms_oauth") ? "oauth" : "token",
    scope: String((ex && ex.scope) || ""),
    savedAt: Date.now(),
  };
  if (cookie) meta.msCookie = config.encryptSecret(cookie);
  const existing = store.listAccounts("modelscope").find((a) => a.uid === uid);
  if (existing) {

    const nextMeta = { ...(existing.meta || {}), ...meta };
    if (!cookie && existing.meta && existing.meta.msCookie) nextMeta.msCookie = existing.meta.msCookie;
    if (cookie) nextMeta.cookieAt = Date.now();
    store.updateAccount(existing.id, {
      token,
      refreshToken: (ex && ex.refreshToken) || "",
      expiresAt: (ex && ex.expiresAt) || 0,
      status: "online",
      coolUntil: 0,
      coolReason: "",
      meta: nextMeta,
    });
    return { ok: true, id: existing.id, uid, updated: true, hasCookie: !!nextMeta.msCookie };
  }
  if (cookie) meta.cookieAt = Date.now();
  const id = store.addAccount({
    channel: "modelscope",
    uid,
    name: (ex && ex.name) || `魔搭 ${String(uid).slice(-6)}`,
    token,
    refreshToken: (ex && ex.refreshToken) || "",
    source: source || "paste",
    expiresAt: (ex && ex.expiresAt) || 0,
    meta,
  });
  return { ok: true, id, uid, updated: false, hasCookie: !!cookie };
}


async function importModelScopeToken(token) {
  const c = modelscopeCfg();
  const tk = String(token || "").trim();
  if (!tk) return { ok: false, message: "令牌为空" };

  if (tk.startsWith(String(c.oauthTokenPrefix || "ms_oauth"))) {
    return { ok: false, message: "这是 OAuth 访问令牌，请改用「OAuth 登录」（粘贴路径需 ms- 开头的访问令牌）" };
  }
  const base = String(c.apiBase || "https://www.modelscope.cn").replace(/\/+$/, "");
  const r = await adapters.httpJson(`${base}${c.userInfoPath || "/openapi/v1/users/me"}`, {
    method: "GET",
    headers: {
      authorization: `Bearer ${tk}`,
      "OpenAPI-Token": tk,
      "X-Modelfun-Token": tk,
      accept: "application/json",
      "user-agent": c.userAgent || "AgentHub",
      origin: base,
      referer: `${base}${c.refererPath || "/my/overview"}`,
    },
  }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
  if (r.status === 401 || r.status === 403) return { ok: false, message: "令牌无效或已被吊销（请到魔搭「访问令牌」页重新生成）" };
  if (!r.ok || !r.data) return { ok: false, message: `令牌校验失败：HTTP ${r.status || 0}${r.message ? " " + r.message : ""}` };
  const d = r.data.data || r.data;
  const uid = String(d.username || d.userName || "").trim();
  if (!uid) return { ok: false, message: "令牌有效但未能取到用户名，无法作为号池标识（已拒绝入池）" };

  let warn = "";
  const bal = await adapters.httpJson(`${base}${c.balancePath}`, {
    method: "GET",
    headers: {
      authorization: `Bearer ${tk}`, "OpenAPI-Token": tk, "X-Modelfun-Token": tk,
      accept: "application/json", "user-agent": c.userAgent || "AgentHub", origin: base, referer: `${base}${c.refererPath}`,
    },
  }).catch(() => ({ ok: false, status: 0, data: null }));
  if (bal.status === 401 || bal.status === 403) {
    warn = "（注意：调用推理前需先在魔搭绑定阿里云账号）";
  }
  const saved = saveModelScopeAccount({ uid, token: tk, name: String(d.nickname || uid), expiresAt: 0, scope: "token" }, null, "paste");
  if (!saved.ok) return saved;
  return { ok: true, id: saved.id, uid, updated: saved.updated, message: warn ? "令牌有效，已入池" + warn : "令牌有效，已入池" };
}

async function beginModelScopeOAuth(channel, onDone, helpers) {
  const c = modelscopeCfg();
  const state = crypto.randomBytes(16).toString("hex");
  const openWindow = helpers && helpers.openAuthWindow;

  let capturedCookie = "";
  let authWin = null;
  const server = http.createServer((req, res) => {


    res.setHeader("Content-Type", "text/html; charset=utf-8");
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname !== "/oauth/callback" && u.pathname !== "/auth/callback") {
      res.statusCode = 404;
      res.end("not found");
      return;
    }
    handleCallback(u.searchParams, res);
  });

  const handleCallback = async (q, res) => {

    const errParam = q.get("error") || q.get("error_code");
    if (errParam) {
      const desc = q.get("error_description") || q.get("message") || "";
      const msg = desc ? `授权失败：${errParam}（${desc}）` : `授权失败：${errParam}`;
      endPageThenFinish(res, 400, ERR_PAGE(msg), { ok: false, message: msg });
      return;
    }

    const gotState = q.get("state");
    const session = oauthSession;
    if (!session || !gotState || String(gotState) !== String(session.state)) {
      const msg = gotState ? "state 校验不通过（非本应用发起的授权回调）" : "回调缺少 state 参数，拒绝处理";
      endPageThenFinish(res, 400, ERR_PAGE(msg), { ok: false, message: msg });
      return;
    }
    const code = q.get("code");
    if (!code) {

      if (res) res.end(PENDING_PAGE);
      return;
    }
    try {
      const ex = await exchangeModelScopeCode(code, session.sess);
      if (!ex.ok) throw new Error(ex.message);


      if (!capturedCookie && authWin && typeof authWin.collectCookie === "function") {
        capturedCookie = await authWin.collectCookie(c.cookieDomains || ["modelscope.cn"]).catch(() => "");
      }
      const r = saveModelScopeAccount({ ...ex, cookie: capturedCookie }, session.sess, "oauth");
      if (!r.ok) throw new Error(r.message);
      const note = capturedCookie ? "（已同时获取 Web 会话，每日登录奖励与点赞可用）" : "（未取得 Web 会话：点赞与每日登录奖励不可用，建议重试一次）";
      endPageThenFinish(res, 200, OK_PAGE(`登录成功，已加入 ModelScope（魔搭）号池，可关闭本页<br>${note}`), { ok: true, id: r.id, uid: r.uid, hasCookie: !!capturedCookie });
    } catch (e) {
      const msg = String((e && e.message) || e);
      endPageThenFinish(res, 200, ERR_PAGE(`登录失败：${msg}`), { ok: false, message: msg });
    }
  };

  let port;
  try {
    port = await listenLoopback(server);
  } catch (e) {
    return { ok: false, message: `回环端口监听失败：${(e && e.message) || e}` };
  }
  const callbackUrl = `http://127.0.0.1:${port}/oauth/callback`;

  const reg = await registerModelScopeApp(callbackUrl, "AgentHub");
  if (!reg.ok) {
    try { server.close(); } catch {   }
    return { ok: false, message: reg.message };
  }
  const url = `${c.oauthAuthorizeUrl}?response_type=code&client_id=${encodeURIComponent(reg.clientId)}` +
    `&redirect_uri=${encodeURIComponent(callbackUrl)}&scope=${encodeURIComponent(c.oauthScopes || "openid profile api-inference")}` +
    `&state=${encodeURIComponent(state)}`;
  oauthSession = {
    mode: "loopback",
    channel,
    state,
    sess: { clientId: reg.clientId, clientSecret: reg.clientSecret, redirectUri: callbackUrl },
    server,
    callbackUrl,
    onDone,
    timer: setTimeout(() => finishOAuth({ ok: false, message: "登录超时（3 分钟）" }), OAUTH_TIMEOUT_MS),
    submit: async (rawInput) => {
      const q = parseCallbackInput(rawInput);
      if (!q) return { ok: false, message: "无法解析回调地址（需包含 code 与 state）" };
      await handleCallback(q, null);
      return { ok: true };
    },
  };


  if (typeof openWindow === "function") {
    const opened = openWindow({
      title: "ModelScope（魔搭）· 官方授权登录",
      url,

      onCaptured: () => {},
      onClosed: () => {
        if (oauthSession && oauthSession.channel === channel) finishOAuth({ ok: false, message: "已关闭授权窗口，登录未完成" });
      },
    });
    if (!opened || opened.ok === false) {
      try { server.close(); } catch {   }
      const msg = (opened && opened.message) || "授权窗口创建失败";
      return { ok: false, message: msg };
    }
    authWin = opened;
    oauthSession.closeWindow = opened.close || null;
    oauthSession.attachCancel = () => {
      try { if (opened.close) opened.close(); } catch {   }
      try { server.close(); } catch {   }
    };
    return { ok: true, mode: "window", host: "www.modelscope.cn" };
  }

  return { ok: true, url, mode: "loopback", port, host: "www.modelscope.cn" };
}

function autoclawCfg(channel) {
  return (rules.get("headers.json") || {})[channel] || {};
}


async function saveAutoclawAccount(channel, cred, deviceId) {
  const autoclawLogin = require("./autoclaw/login.cjs");
  const credentials = require("./autoclaw/credentials.cjs");
  const c = autoclawCfg(channel);
  const token = String(cred.token || "");
  const uid = String(cred.userId || credentials.uidFromToken(token) || "").trim();
  if (!uid) throw new Error("登录成功但取不到账号 uid（token 不是 JWT 且上游未返回 user_id），请重试");

  const email = await autoclawLogin.fetchUserEmail({ cfg: c, httpJson: adapters.httpJson, token, deviceId }).catch(() => "");
  const name = String(cred.userName || cred.name || email || (cred.phoneTail ? `手机 ${cred.phoneTail}` : "")).trim();
  const expiresAt = (() => {
    try { const p = util.jwtDecode(token); return p && p.exp ? p.exp * 1000 : 0; } catch { return 0; }
  })();
  const meta = { product: channel, ...(deviceId ? { deviceId } : {}), ...(email ? { email } : {}) };
  const existing = store.listAccounts(channel).find((a) => a.uid === uid);
  if (existing) {
    const oldMeta = readAccountMeta(existing.id);
    store.updateAccount(existing.id, {
      token,
      ...(cred.refreshToken ? { refreshToken: cred.refreshToken } : {}),
      expiresAt: expiresAt || undefined,
      meta: { ...oldMeta, ...meta },
      status: "online",
      coolUntil: 0,
      coolReason: "",
    });
    return { id: existing.id, uid, updated: true };
  }
  const id = store.addAccount({
    channel,
    uid,
    name,
    token,
    refreshToken: cred.refreshToken || "",
    source: "oauth",
    expiresAt: expiresAt || undefined,
    meta,
  });
  return { id, uid, updated: false };
}

const AUTOCLAW_CALLBACK_PORTS = [18432, 19654, 19723, 53699];

async function beginAutoClawOauth(channel, onDone, opts) {
  const autoclawLogin = require("./autoclaw/login.cjs");
  const c = autoclawCfg(channel);
  const vendor = opts && opts.vendor === "google" ? "google" : "zai";
  const captchaVerifyParam = String((opts && opts.captchaVerifyParam) || "").trim();
  if (!captchaVerifyParam) {
    return { ok: false, message: "缺少风控验证参数，请先完成滑块验证再发起登录" };
  }

  let started = null;
  const server = http.createServer((req, res) => {
    if (!started) {
      try { res.statusCode = 503; res.end("initializing"); } catch {   }
      return;
    }
    Promise.resolve().then(() => handleCallback(req, res)).catch(() => {   });
  });
  let port = 0;
  for (const p of AUTOCLAW_CALLBACK_PORTS) {
    const bound = await new Promise((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(p, "127.0.0.1", () => resolve(true));
    });
    if (bound) { port = p; break; }
  }
  if (!port) {
    return { ok: false, message: "回调端口全部被占用（可能 AutoClaw 客户端正在运行登录流程），请关闭后重试" };
  }

  const deviceId = autoclawLogin.newDeviceId();
  const navigateUri = `http://localhost:${port}${autoclawLogin.oauthPaths(c, vendor).callback}`;

  oauthSession = {
    mode: "loopback",
    channel,
    server,
    onDone,
    timer: setTimeout(() => finishOAuth({ ok: false, message: "登录超时（3 分钟），请重新发起" }), OAUTH_TIMEOUT_MS),

    submit: async (rawInput) => {
      if (!started) return { ok: false, message: "授权页尚未就绪，请稍候再试" };
      const q = parseCallbackInput(rawInput);
      if (!q) return { ok: false, message: "无法解析回调地址：请整段复制浏览器地址栏内容（需包含 code）" };
      const code = q.get("code");
      if (!code) return { ok: false, message: "回调地址缺少 code 参数（授权码）" };
      return await handleCallback({ url: `?${q.toString()}` }, null, { viaSubmit: true });
    },
  };

  started = await autoclawLogin.oauthStart({ cfg: c, httpJson: adapters.httpJson, vendor, captchaVerifyParam, navigateUri, deviceId });
  if (!started.ok) {

    finishOAuth({ ok: false, message: started.message });
    return { ok: false, message: started.message };
  }


  if (!oauthSession || oauthSession.server !== server) {
    return { ok: false, message: "登录已取消或超时，请重新发起" };
  }

  async function handleCallback(req, res, opts) {
    const writeRes = (fn) => { if (res) { try { fn(); } catch {   } } };
    const u = new URL(req.url || "/", "http://localhost");


    const viaSubmit = !!(opts && opts.viaSubmit);
    if (!viaSubmit && u.pathname !== started.callbackPath) {
      writeRes(() => { res.statusCode = 404; res.end("not found"); });
      return { ok: false, message: "回调路径不匹配" };
    }
    const q = u.searchParams;
    const errParam = q.get("error") || q.get("error_description");
    if (errParam) {
      const msg = `授权失败：${errParam}`;
      writeRes(() => { res.statusCode = 400; res.end(ERR_PAGE(msg)); });
      finishOAuth({ ok: false, message: msg });
      return { ok: false, message: msg };
    }
    const code = q.get("code");
    if (!code) { writeRes(() => res.end(PENDING_PAGE)); return { ok: false, message: "回调地址缺少 code 参数（授权码）" }; }
    const state = q.get("state") || "";

    try {
      const ex = await autoclawLogin.oauthExchange({ cfg: c, httpJson: adapters.httpJson, vendor, deviceId, code, state, navigateUri });
      if (!ex.ok) throw new Error(ex.message);
      const saved = await saveAutoclawAccount(channel, ex, deviceId);
      writeRes(() => res.end(OK_PAGE("登录成功，已加入 AutoClaw 号池，可关闭本页")));
      finishOAuth({ ok: true, id: saved.id, uid: saved.uid });
      return { ok: true, id: saved.id, uid: saved.uid };
    } catch (e) {
      const msg = String((e && e.message) || e);
      writeRes(() => res.end(ERR_PAGE(`登录失败：${msg}`)));
      finishOAuth({ ok: false, message: msg });
      return { ok: false, message: msg };
    }
  }

  return { ok: true, url: started.oauthUrl, mode: "loopback", port };
}

async function beginOAuth(channel, onDone, helpers, opts) {
  const ch = String(channel || "trae");
  if (oauthSession) throw new Error("已有进行中的登录，请先完成或取消");
  if (!adapters.get(ch)) throw new Error(`未知渠道 ${ch}`);
  if (ch === "raccoon") return beginRaccoonOAuth(ch, onDone, helpers);
  if (ch === "modelscope") return beginModelScopeOAuth(ch, onDone, helpers);
  if (ch === "lobster") return beginLobsterOAuth(ch, onDone);
  if (ch === "trae") return beginTraeOAuth(ch, onDone);
  if (ch === "zcode") return beginZcodeOAuth(ch, onDone);
  if (ch === "qoder" || ch === "qoder_intl") return beginQoderOAuth(ch, onDone);

  if (ch === "cline_free" || ch === "cline_pass") return beginClineOAuth(ch, onDone);

  if (ch === "accio" || ch === "accio_cn") return beginAccioOAuth(ch, onDone);

  if (ch === "codearts") return beginCodeArtsOAuth(ch, onDone);

  if (ch === "autoclaw_intl") return beginAutoClawOauth(ch, onDone, opts);


  if (ch === "autoclaw") {
    throw new Error("AutoClaw 国内版不支持网页登录：请用「手机验证码登录」或「从本机软件导入」");
  }


  if (ch === "catpaw") {
    throw new Error("CatPaw 不支持 OAuth 登录：请先在 CatPaw 客户端登录，再用「从本机软件导入」读取登录态（或粘贴登录态 JSON）");
  }
  if (ch === "loomy") {
    throw new Error("Loomy 不支持网页 OAuth 登录：请用「手机验证码登录」");
  }
  return beginWorkBuddyOAuth(ch, onDone);
}

async function submitLobsterCallback(input) {
  const q = parseCallbackInput(input);
  if (!q) return { ok: false, message: "无法解析回调地址：请整段复制浏览器地址栏内容（需包含 code 与 state）" };
  const state = q.get("state");
  if (!state) return { ok: false, message: "回调地址缺少 state 参数，无法确认是本应用发起的授权" };
  const resolved = resolveLobsterSession(state);
  if (!resolved) {
    return { ok: false, message: "该回调不属于本应用发起的登录（state 不认识或已超过 30 分钟宽限期）" };
  }
  const code = q.get("code") || q.get("authCode") || q.get("auth_code");
  if (!code) return { ok: false, message: "回调地址缺少 code 参数（授权码）" };
  const ex = await exchangeLobsterAuthCode(code, resolved.sess);
  if (!ex.ok) return { ok: false, message: ex.message };
  const r = saveLobsterAccount(ex, resolved.sess);
  if (!r.ok) return { ok: false, message: r.message };

  lobsterIssuedStates.delete(String(state));
  return { ok: true, uid: r.uid, id: r.id, message: "已补交回调，账号已入池" };
}


async function submitCallbackUrl(input, channel) {
  const session = oauthSession;

  if (!session) {
    if (String(channel || "") === "lobster") return submitLobsterCallback(input);
    return { ok: false, message: "当前没有进行中的登录" };
  }
  if (channel && session.channel !== channel) return { ok: false, message: "进行中的登录属于其他渠道" };
  if (typeof session.submit !== "function") return { ok: false, message: "该渠道不支持手动提交回调地址" };
  return session.submit(input);
}

function cancelOAuth() {
  const session = oauthSession;
  if (!session) return false;
  oauthSession = null;
  if (session.timer) clearTimeout(session.timer);
  if (session.server) {
    try {
      session.server.close();
    } catch {   }
  }
  if (typeof session.attachCancel === "function") {
    try { session.attachCancel({ ok: false, cancelled: true }); } catch {   }
  }
  return true;
}

const ACCIO_CALLBACK_PATH = "/auth/callback-accio";


function saveAccioAccount(channel, ex) {
  const token = String(ex.token || "").trim();
  if (!token) return { ok: false, message: "登录结果缺少 accessToken" };
  const uid = String(ex.uid || "").trim() || crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
  const name = String(ex.name || `Accio ${String(uid).slice(-6)}`).trim();
  const meta = { edition: ex.edition || (channel === "accio_cn" ? "cn" : "intl") };
  const existing = store.listAccounts(channel).find((a) => a.uid === uid);
  if (existing) {
    store.updateAccount(existing.id, {
      token,
      refreshToken: ex.refreshToken || "",
      expiresAt: ex.expiresAt || 0,
      status: "online",
      coolUntil: 0,
      coolReason: "",
      meta: { ...(existing.meta || {}), ...meta },
    });
    return { ok: true, id: existing.id, uid };
  }
  const id = store.addAccount({
    channel,
    uid,
    name,
    token,
    refreshToken: ex.refreshToken || "",
    source: "oauth",
    expiresAt: ex.expiresAt || 0,
    meta,
  });
  return { ok: true, id, uid };
}

async function beginAccioOAuth(channel, onDone) {
  const accioAdapter = adapters.get(channel);
  if (!accioAdapter || typeof accioAdapter.beginOAuth !== "function") {
    return { ok: false, message: `渠道 ${channel} 未实现 OAuth 登录` };
  }

  const settle = async (input) => {
    const r = await accioAdapter.submitCallbackUrl(input);
    const saved = saveAccioAccount(channel, r);
    if (!saved.ok) return { ok: false, message: saved.message };
    return { ok: true, id: saved.id, uid: saved.uid };
  };
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname !== ACCIO_CALLBACK_PATH) {
      res.statusCode = 404;
      res.end("not found");
      return;
    }
    const errParam = u.searchParams.get("error") || u.searchParams.get("error_code");
    if (errParam) {
      const msg = `授权被拒绝（${errParam}）`;
      endPageThenFinish(res, 400, ERR_PAGE(`登录失败：${msg}`), { ok: false, message: msg });
      return;
    }

    if (!u.searchParams.get("code")) {
      res.end(PENDING_PAGE);
      return;
    }
    settle(u.toString())
      .then((r) => {
        if (!r.ok) return endPageThenFinish(res, 200, ERR_PAGE(`登录失败：${r.message}`), r);
        endPageThenFinish(res, 200, OK_PAGE("登录成功，已加入 Accio 号池，可关闭本页"), r);
      })
      .catch((e) => {
        const msg = String((e && e.message) || e);
        endPageThenFinish(res, 200, ERR_PAGE(`登录失败：${msg}`), { ok: false, message: msg });
      });
  });
  let port;
  try {
    port = await listenLoopback(server);
  } catch (e) {
    return { ok: false, message: `回环端口监听失败：${(e && e.message) || e}` };
  }

  const returnUrl = `http://127.0.0.1:${port}${ACCIO_CALLBACK_PATH}`;
  const begun = await accioAdapter.beginOAuth(returnUrl);
  oauthSession = {
    mode: "loopback",
    channel,
    state: begun.state,
    server,
    onDone,
    timer: setTimeout(() => finishOAuth({ ok: false, message: "登录超时（6 分钟），请重新发起" }), 6 * 60 * 1000),
    submit: async (input) => {
      try {
        const r = await settle(input);
        finishOAuth(r);
        return r;
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) };
      }
    },
  };
  return { ok: true, url: begun.authUrl, mode: "loopback" };
}

function trustedCodeArtsRedirect(raw) {
  try {
    const u = new URL(String(raw || ""));
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    return /(^|\.)huaweicloud\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

function saveCodeArtsAccount(cred, context) {
  const accessKeyId = String((cred && cred.accessKeyId) || "").trim();
  if (!accessKeyId) return { ok: false, message: "登录结果缺少 accessKeyId" };
  const domainId = String((cred && cred.domainId) || "").trim();
  const userId = String((cred && cred.userId) || "").trim();
  const uid = domainId && userId ? `${domainId}:${userId}` : crypto.createHash("sha256").update(accessKeyId).digest("hex").slice(0, 16);
  const name = String((cred && cred.userName) || `CodeArts ${String(uid).slice(-6)}`).trim();
  const refreshToken = String((cred && cred.refreshToken) || "");
  const expiresAt = Number(cred && cred.expiresAt) || 0;
  const packed = JSON.stringify({
    accessKeyId,
    secretAccessKey: String((cred && cred.secretAccessKey) || ""),
    securityToken: String((cred && cred.securityToken) || ""),
    refreshToken,
    expiresAt,
    oauthContext: context || null,
  });
  const meta = { domainId, userId, userName: String((cred && cred.userName) || ""), loginType: "WEB" };
  const existing = store.listAccounts("codearts").find((a) => a.uid === uid);
  if (existing) {
    store.updateAccount(existing.id, {
      token: packed,
      refreshToken,
      expiresAt,
      status: "online",
      coolUntil: 0,
      coolReason: "",
      meta: { ...(existing.meta || {}), ...meta },
    });
    return { ok: true, id: existing.id, uid };
  }
  const id = store.addAccount({
    channel: "codearts",
    uid,
    name,
    token: packed,
    refreshToken,
    source: "oauth",
    expiresAt,
    meta,
  });
  return { ok: true, id, uid };
}

async function beginCodeArtsOAuth(channel, onDone) {
  const codeartsDpop = require("./codearts/dpop.cjs");
  const codeartsOauth = require("./codearts/oauth.cjs");

  const dpopKeyPair = codeartsDpop.generateKeyPair();
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const state = crypto.randomBytes(16).toString("hex");
  const context = { dpop_key_pair: dpopKeyPair, code_verifier: codeVerifier };


  const settle = async (params) => {
    const code = String(params.get("code") || "").trim();
    const gotState = String(params.get("state") || "").trim();
    if (!code) return { ok: false, message: "回调没有携带授权码" };


    if (gotState && gotState !== state) return { ok: false, message: "state 校验不通过（非本应用发起的授权回调）" };
    const cred = await codeartsOauth.exchangeAuthorizationCode(code, redirectUri, context);
    const saved = saveCodeArtsAccount(
      {
        accessKeyId: cred.access_key_id,
        secretAccessKey: cred.secret_access_key,
        securityToken: cred.security_token,
        refreshToken: cred.refresh_token,
        expiresAt: Date.parse(cred.expires_at) || 0,
        domainId: cred.domain_id || "",
        userId: cred.user_id || "",
        userName: cred.user_name || "",
      },
      context,
    );
    if (!saved.ok) return { ok: false, message: saved.message };
    return { ok: true, id: saved.id, uid: saved.uid };
  };

  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname !== codeartsOauth.CALLBACK_PATH) {
      res.statusCode = 404;
      res.end("not found");
      return;
    }
    const handle = (params) => {

      if (!params.get("code") && params.get("secret")) {
        const redirect = String(params.get("redirect") || "").trim();
        if (!redirect) {
          res.statusCode = 400;
          res.end(ERR_PAGE("登录失败：请把浏览器地址栏里那条回调地址（带 code）整段粘贴回应用"));
          return;
        }
        if (!trustedCodeArtsRedirect(redirect)) {
          res.statusCode = 400;
          res.end(ERR_PAGE("登录失败：回调要求跳转的地址不是华为云站点，已拒绝"));
          return;
        }
        res.statusCode = 307;
        res.setHeader("Location", redirect);
        res.end();
        return;
      }
      settle(params)
        .then((r) => {
          if (!r.ok) return endPageThenFinish(res, 200, ERR_PAGE(`登录失败：${r.message}`), r);
          endPageThenFinish(res, 200, OK_PAGE("登录成功，已加入 CodeArts 号池，可关闭本页"), r);
        })
        .catch((e) => {
          const msg = String((e && e.message) || e);
          endPageThenFinish(res, 200, ERR_PAGE(`登录失败：${msg}`), { ok: false, message: msg });
        });
    };
    if (req.method === "POST") {

      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
        if (body.length > 64 * 1024) req.destroy();
      });
      req.on("end", () => {
        let params = new URLSearchParams(body);
        if (![...params.keys()].length) {
          const query = body.split("?")[1];
          if (query) params = new URLSearchParams(query);
        }
        handle(params);
      });
      return;
    }
    handle(u.searchParams);
  });
  let port;
  try {
    port = await listenLoopback(server);
  } catch (e) {
    return { ok: false, message: `回环端口监听失败：${(e && e.message) || e}` };
  }
  const redirectUri = `http://127.0.0.1:${port}${codeartsOauth.CALLBACK_PATH}`;
  const authUrl = codeartsOauth.buildAuthorizeUrl(port, state, codeChallenge);
  oauthSession = {
    mode: "loopback",
    channel,
    state,
    server,
    onDone,
    timer: setTimeout(() => finishOAuth({ ok: false, message: "登录超时（10 分钟），请重新发起" }), 10 * 60 * 1000),
    submit: async (input) => {
      try {
        const q = typeof input === "string" ? new URLSearchParams(input.split("?")[1] || "") : new URLSearchParams(input || {});
        const r = await settle(q);
        finishOAuth(r);
        return r;
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) };
      }
    },
  };
  return { ok: true, url: authUrl, mode: "loopback" };
}

async function loomySendCode(phone) {
  const loomyLogin = require("./loomy/login.cjs");
  return loomyLogin.sendCode(phone);
}
async function loomyLoginWithCode(phone, code, msgid) {
  const loomyLogin = require("./loomy/login.cjs");
  const cred = await loomyLogin.loginWithCode(phone, code, msgid);
  const existing = store.listAccounts("loomy").find((a) => a.uid === cred.userid);
  const meta = { phone: cred.phone, phoneTail: cred.phoneTail };
  if (existing) {
    store.updateAccount(existing.id, {
      token: cred.session,
      status: "online",
      expiresAt: Date.now() + 14 * 24 * 3600 * 1000,
      coolUntil: 0,
      coolReason: "",
      meta: { ...(existing.meta || {}), ...meta },
    });
    return { ok: true, id: existing.id, uid: cred.userid };
  }
  const id = store.addAccount({
    channel: "loomy",
    uid: cred.userid,
    name: `手机 ${cred.phoneTail}`,
    token: cred.session,
    source: "oauth",
    expiresAt: Date.now() + 14 * 24 * 3600 * 1000,
    meta,
  });
  return { ok: true, id, uid: cred.userid };
}

module.exports = {
  scanAll,
  scanWorkBuddy,
  scanTrae,
  scanZcode,
  currentLocalLogins,
  importCandidate,
  beginOAuth,
  submitCallbackUrl,
  submitLobsterCallback,
  resolveLobsterUid,

  scanAutoclaw,
  saveAutoclawAccount,

  beginModelScopeOAuth,
  registerModelScopeApp,
  exchangeModelScopeCode,
  refreshModelScopeToken,
  saveModelScopeAccount,
  importModelScopeToken,
  cancelOAuth,

  saveAccioAccount,

  saveCodeArtsAccount,

  loomySendCode,
  loomyLoginWithCode,
  bindRaccoonDevice,
  byteCryptoDecrypt,
  validateTraeCallback,
  OAUTH_PORT,
  wbAuthDir,
  wbAuthCandidateDirs,
  traeStoragePaths,
};
