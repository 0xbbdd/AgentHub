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
const { execFileSync } = require("node:child_process");
const qoderInstall = require("./qoderInstall.cjs");
const { roamingAppData } = require("../platform-paths.cjs");
const hostPlatform = require("../platform/index.cjs");
const chromiumCrypto = require("../platform/chromium-crypto.cjs");


const PRODUCTS = {


  qoder: {
    label: "Qoder CN", appDir: "com.qodercn.app.stable", homeDir: ".qoder-cn",
    openApi: "https://openapi.qoder.com.cn", gateway: "https://gateway.qoder.com.cn", exeLabel: qoderInstall.EXE_LABELS.qoder,
    authBase: "https://qoder.cn", clientId: "732aef47-9cf2-46a2-95fe-4cebb5d0d1fa", authBizVariant: "qoder",
  },
  qoder_intl: {
    label: "Qoder International", appDir: "com.qoder.app.stable", homeDir: ".qoder",
    openApi: "https://openapi.qoder.sh", gateway: "https://api2.qoder.sh", exeLabel: qoderInstall.EXE_LABELS.qoder_intl,
    authBase: "https://qoder.com", clientId: "732aef47-9cf2-46a2-95fe-4cebb5d0d1fa", authBizVariant: "qoder",
  },
};

function roamingDir() {
  return roamingAppData();
}
function homeDir() {
  return process.env.USERPROFILE || os.homedir();
}


function pathsOf(product) {
  const p = PRODUCTS[product];
  if (!p) return null;
  const appData = path.join(roamingDir(), p.appDir);
  const home = path.join(homeDir(), p.homeDir);
  return {
    appData,
    home,
    authFile: path.join(appData, "auth.v1.dat"),
    localState: path.join(appData, "Local State"),
    machineIdFile: path.join(home, ".auth", "machine_id"),
    catalogDir: path.join(home, ".models"),
    projectsDir: path.join(home, "projects"),
  };
}

function riskIdentityPath(product) {
  const p = PRODUCTS[product];
  if (!p || !p.exeLabel) return "";


  return qoderInstall.runtimeInfoPath(product);
}

function ensureMachineId(product) {
  const p = pathsOf(product);
  if (!p) return crypto.randomUUID();
  try {
    const cur = fs.readFileSync(p.machineIdFile, "utf8").trim();
    if (cur) return cur;
  } catch {   }
  const id = crypto.randomUUID();
  try {
    fs.mkdirSync(path.dirname(p.machineIdFile), { recursive: true });
    fs.writeFileSync(p.machineIdFile, id, "utf8");
  } catch {   }
  return id;
}

const RISK_CACHE_TTL_MS = 10 * 60 * 1000;
const riskCache = new Map();

function readRiskIdentity(product, uid) {
  const exe = riskIdentityPath(product);
  if (!exe || !fs.existsSync(exe)) return null;
  const hit = riskCache.get(product);
  if (hit && Date.now() - hit.at < RISK_CACHE_TTL_MS) return hit.value;
  try {
    const out = execFileSync(exe, ["--account-stdin"], {
      input: JSON.stringify({ account: String(uid || "") }),
      encoding: "utf8",
      timeout: 20000,
      windowsHide: true,
      maxBuffer: 1 << 20,
    }).trim();
    if (!out) return null;
    const j = JSON.parse(out);
    if (!j || typeof j.machineToken !== "string" || !j.machineToken) return null;
    const value = { machineToken: j.machineToken, machineType: j.machineType || "", machineCode: j.machineCode || "", vmInfo: j.vmInfo || null };
    riskCache.set(product, { at: Date.now(), value });
    return value;
  } catch {
    return null;
  }
}


function clearRiskCache() {
  riskCache.clear();
}


function detect(product) {
  const p = pathsOf(product);
  if (!p) return null;
  return fs.existsSync(p.authFile) || fs.existsSync(p.appData) ? p : null;
}

function detectAll() {
  const out = {};
  for (const id of Object.keys(PRODUCTS)) out[id] = !!detect(id);
  return out;
}

let dpapiCache = null;
const keyMaterialCache = new Map();


function dpapiUnprotectKey(b64) {
  if (dpapiCache && dpapiCache.b64 === b64) return dpapiCache.key;
  const key = chromiumCrypto.dpapiUnprotectKey(b64);
  dpapiCache = { b64, key };
  return key;
}

function keyMaterialFor(product, state, override) {
  if (override) {
    const candidate = typeof override === "function" ? override(state) : override;
    if (Buffer.isBuffer(candidate)) return chromiumCrypto.materialFromKey(candidate, candidate.length === 16 ? "cbc" : "gcm");
    if (candidate && Buffer.isBuffer(candidate.key)) return candidate;
    throw new Error("注入的 Qoder 密钥材料无效");
  }
  const p = PRODUCTS[product];
  const encryptedKeyB64 = state && state.os_crypt && state.os_crypt.encrypted_key;
  const cacheKey = `${product}:${encryptedKeyB64 || ""}`;
  if (keyMaterialCache.has(cacheKey)) return keyMaterialCache.get(cacheKey);

  let material;
  if (hostPlatform.isWindows()) {
    if (!encryptedKeyB64) throw new Error("Local State 缺少 os_crypt.encrypted_key");
    material = chromiumCrypto.materialFromKey(dpapiUnprotectKey(encryptedKeyB64), "gcm", "dpapi");
  } else {
    material = chromiumCrypto.resolveMaterial({
      platform: hostPlatform.name,
      encryptedKeyB64,
      serviceNames: [
        `${p.label} Safe Storage`,
        "Qoder Safe Storage",
        "Qoder CN Safe Storage",
        "Qoder International Safe Storage",
        p.appDir,
        "Electron Safe Storage",
      ],
      accountNames: [p.label, "Qoder", p.appDir],
      appNames: ["qoder", p.appDir, "Qoder", "electron"],
      allowBasicText: false,
    });
  }
  keyMaterialCache.set(cacheKey, material);
  return material;
}


function decryptV10(blob, key) {
  return chromiumCrypto.decryptGcm(blob, key);
}

function encryptV10(plain, key) {
  return chromiumCrypto.encryptGcm(plain, key);
}

function parseTimestampMs(v) {
  if (v == null || v === "") return 0;
  const n = Number(v);
  if (Number.isFinite(n) && String(v).trim() !== "" && !/[^\d.]/.test(String(v).trim())) {
    return n > 0 ? Math.floor(n) : 0;
  }
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : 0;
}


function readCredentials(product, opts = {}) {
  const p = pathsOf(product);
  if (!p) throw new Error(`未知渠道 ${product}`);
  if (!fs.existsSync(p.authFile)) throw new Error(`${PRODUCTS[product].label} 未登录（找不到 auth.v1.dat）`);
  const ls = JSON.parse(fs.readFileSync(p.localState, "utf8"));
  const material = keyMaterialFor(product, ls, opts.keyMaterial);
  const decrypted = chromiumCrypto.decryptV10Auto(fs.readFileSync(p.authFile), material);
  const store = JSON.parse(decrypted.plain.toString("utf8"));
  let machineId = "";
  try {
    machineId = fs.readFileSync(p.machineIdFile, "utf8").trim();
  } catch {   }
  return {
    token: String(store.token || ""),
    refreshToken: String(store.refreshToken || ""),
    expiresAt: parseTimestampMs(store.expiresAt),
    refreshTokenExpiresAt: parseTimestampMs(store.refreshTokenExpiresAt),
    user: store.user || {},
    machineId,
    product,
  };
}

function writeCredentials(product, cred, opts = {}) {
  const p = pathsOf(product);
  const ls = JSON.parse(fs.readFileSync(p.localState, "utf8"));
  const material = keyMaterialFor(product, ls, opts.keyMaterial);
  let mode = material.mode;
  try {
    mode = chromiumCrypto.decryptV10Auto(fs.readFileSync(p.authFile), material).mode;
  } catch {   }
  const iso = (ms) => (ms ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z") : "");
  const store = {
    schemaVersion: 1,
    token: cred.token,
    refreshToken: cred.refreshToken,
    expiresAt: iso(cred.expiresAt),
    refreshTokenExpiresAt: iso(cred.refreshTokenExpiresAt),
    user: cred.user || {},
  };
  const tmp = `${p.authFile}.agenthub.tmp.${process.pid}`;
  fs.writeFileSync(tmp, chromiumCrypto.encryptV10Auto(Buffer.from(JSON.stringify(store), "utf8"), material, mode));
  fs.renameSync(tmp, p.authFile);
  return true;
}

async function refreshDeviceToken(product, refreshToken, machineId, opts = {}) {
  const p = PRODUCTS[product];
  if (!p) throw new Error(`未知渠道 ${product}`);
  const url = `${p.openApi}/api/v1/deviceToken/refresh`;
  const body = JSON.stringify({ refresh_token: refreshToken, ...(machineId ? { machine_id: machineId } : {}) });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 30000);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": opts.userAgent || "qoder/0.4.3" },
      body,
      signal: ctrl.signal,
    });
    const text = await resp.text();
    let data = null;
    try { data = JSON.parse(text); } catch {   }
    if (!resp.ok || !data || !data.device_token) {
      return { ok: false, status: resp.status, message: (data && (data.message || data.error)) || text.slice(0, 160) };
    }
    return {
      ok: true,
      token: String(data.device_token),
      refreshToken: String(data.refresh_token || refreshToken),

      expiresAt: parseTimestampMs(data.expires_at),
      refreshTokenExpiresAt: parseTimestampMs(data.refresh_token_expires_at),
    };
  } finally {
    clearTimeout(timer);
  }
}

function catalogPath(product, uid) {
  const p = pathsOf(product);
  return p && uid ? path.join(p.catalogDir, uid, "catalog-v6") : null;
}

function readCatalogBlob(product, uid) {
  const f = catalogPath(product, uid);
  if (!f || !fs.existsSync(f)) return null;
  return fs.readFileSync(f, "utf8");
}

module.exports = {
  PRODUCTS,
  pathsOf,
  detect,
  detectAll,
  readCredentials,
  writeCredentials,
  refreshDeviceToken,
  catalogPath,
  readCatalogBlob,
  riskIdentityPath,
  readRiskIdentity,
  clearRiskCache,
  ensureMachineId,

  decryptV10,
  encryptV10,
  dpapiUnprotectKey,
};
