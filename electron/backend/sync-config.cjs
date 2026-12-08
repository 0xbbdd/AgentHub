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


const adapter = require("./sync-adapter.cjs");

const secureStore = require("./platform/secure-store.cjs");
const ENC_PREFIX = secureStore.ENC_PREFIX;

const PASSWORD_MASK = "••••••••";


function encryptPassword(plain) {
  return secureStore.encrypt(plain);
}


function decryptPassword(stored) {
  return secureStore.decrypt(stored);
}


function sourceEnabled(cfg, id) {
  const s = (cfg && cfg.sources || []).find((x) => x.source === id);
  return !!s && s.enabled;
}


function applySharedWebdav(cfg) {
  if (!cfg || !cfg.webdav || cfg.webdav.useShared === false) return;
  try {
    const fw = require("./config.cjs");
    const shared = fw.loadSharedWebdav();
    cfg.webdav.useShared = true;
    cfg.webdav.endpoint = shared.endpoint;
    cfg.webdav.username = shared.username;
    cfg.webdav.password = shared.password;
    if (shared.roots && shared.roots.usage) cfg.webdav.root = shared.roots.usage;


    if (shared.type === "s3") {
      cfg.webdav.__s3 = true;
      cfg.webdav.bucket = shared.s3.bucket;
      cfg.webdav.region = shared.s3.region;
      cfg.webdav.pathStyle = shared.s3.pathStyle;
    } else {
      delete cfg.webdav.__s3;
    }
  } catch {   }
}

function migrateLegacyAppData(targetDir) {
  try {
    const legacy = process.env.APPDATA ? path.join(process.env.APPDATA, "DosageSync") : null;
    if (!legacy || legacy === targetDir) return;
    const dbTarget = path.join(targetDir, "dosage-sync.sqlite");
    const dbLegacy = path.join(legacy, "dosage-sync.sqlite");

    if (fs.existsSync(dbTarget) || !fs.existsSync(dbLegacy)) return;
    fs.mkdirSync(targetDir, { recursive: true });
    for (const name of ["dosage-sync.sqlite", "dosage-sync.sqlite-wal", "dosage-sync.sqlite-shm", "config.json", "config.json.bak"]) {
      const src = path.join(legacy, name);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(targetDir, name));
    }
  } catch {

  }
}

function dataDir() {
  const dir = customDataDir() || defaultDataDir();
  migrateLegacyAppData(dir);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function defaultDataDir() {
  return path.join(os.homedir(), ".Dosage_sync");
}

function locationFile() {
  return path.join(os.homedir(), ".Dosage_sync.location");
}


function customDataDir() {
  try {
    const p = locationFile();
    if (!fs.existsSync(p)) return null;
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    const dir = raw && typeof raw.path === "string" ? raw.path.trim() : "";
    if (dir && path.isAbsolute(dir)) return path.normalize(dir);
  } catch {

  }
  return null;
}


function setCustomDataDir(dir) {
  const normalized = path.normalize(dir);
  fs.writeFileSync(locationFile(), JSON.stringify({ path: normalized }, null, 2), "utf8");
  syncConfigCache = null;
  return normalized;
}


function clearCustomDataDir() {
  try { fs.rmSync(locationFile(), { force: true }); } catch {   }
  syncConfigCache = null;
}

function validateDataDir(dir) {
  const raw = typeof dir === "string" ? dir.trim() : "";
  if (!raw) return { ok: false, message: "路径不能为空" };
  if (!path.isAbsolute(raw)) return { ok: false, message: "请输入绝对路径（如 C:\\Users\\<用户名>\\.Dosage_sync）" };
  const resolved = path.normalize(raw);
  try {
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    }
    const st = fs.statSync(resolved);
    if (!st.isDirectory()) return { ok: false, message: "该路径已存在但不是目录" };

    const probe = path.join(resolved, `.dosage-write-test-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, "ok", "utf8");
    fs.rmSync(probe, { force: true });
    return { ok: true, message: "目录可用", resolved };
  } catch (e) {
    return { ok: false, message: `目录不可用：${e.code ? e.code + " " : ""}${e.message}` };
  }
}

function migrateDataDir(fromDir, toDir) {
  try {
    if (!fromDir || !toDir || fromDir === toDir) return false;
    const dbTarget = path.join(toDir, "dosage-sync.sqlite");
    const dbSource = path.join(fromDir, "dosage-sync.sqlite");
    if (fs.existsSync(dbTarget) || !fs.existsSync(dbSource)) return false;


    try { require("./db.cjs").checkpoint(); } catch {   }
    fs.mkdirSync(toDir, { recursive: true });
    for (const name of ["dosage-sync.sqlite", "dosage-sync.sqlite-wal", "dosage-sync.sqlite-shm", "config.json", "config.json.bak"]) {
      const src = path.join(fromDir, name);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(toDir, name));
    }
    return true;
  } catch {
    return false;
  }
}


function dbPath() {
  return path.join(dataDir(), "dosage-sync.sqlite");
}


function configPath() {
  return path.join(dataDir(), "config.json");
}


const BACKUP_FILE = "dosage-sync-backup.zip";

function resolveBackupDir(cfg) {
  const raw = cfg && cfg.localBackup && typeof cfg.localBackup.dir === "string" ? cfg.localBackup.dir.trim() : "";
  if (!raw) return dataDir();
  let normalized = path.normalize(raw);


  if (!path.isAbsolute(normalized)) return dataDir();

  return normalized.length > 3 && /[\\/]$/.test(normalized) ? normalized.slice(0, -1) : normalized;
}


function defaultConfig() {
  return {
    deviceName: "这台电脑",

    webdav: {
      endpoint: "",
      username: "",
      password: "",
      root: "/dosage-sync",
      preset: "feiniu",
      useShared: true,
    },

    localBackup: {
      dir: "",
    },
    sources: [
      { source: "zcode", enabled: true, dataDir: null },
      { source: "raccoon", enabled: true, dataDir: null },
      { source: "mimo", enabled: true, dataDir: null },
      { source: "codex", enabled: false, dataDir: null },
      { source: "dsh", enabled: false, dataDir: null },
      { source: "workbuddy", enabled: true, dataDir: null },
      { source: "workbuddy-ai", enabled: true, dataDir: null },
      { source: "reasonix", enabled: true, dataDir: null },
      { source: "codebuddy", enabled: false, dataDir: null },
      { source: "qoder", enabled: false, dataDir: null },
      { source: "qoder-cn", enabled: false, dataDir: null },
      { source: "antigravity", enabled: false, dataDir: null },
      { source: "antigravity-ide", enabled: false, dataDir: null },
      { source: "antigravity-legacy", enabled: false, dataDir: null },
      { source: "trae", enabled: false, dataDir: null },
      { source: "trae-cn", enabled: false, dataDir: null },
      { source: "trae-solo", enabled: false, dataDir: null },
      { source: "trae-solo-cn", enabled: false, dataDir: null },
      { source: "opensquilla", enabled: false, dataDir: null },
      { source: "grok", enabled: false, dataDir: null },
      { source: "autoclaw", enabled: true, dataDir: null },
    ],


    sourceVisibility: {
      order: ["zcode", "raccoon", "mimo", "codex", "dsh", "workbuddy", "workbuddy-ai", "reasonix", "codebuddy", "qoder", "qoder-cn", "antigravity", "antigravity-ide", "antigravity-legacy", "trae", "trae-cn", "trae-solo", "trae-solo-cn", "opensquilla", "grok", "autoclaw"],
      hidden: [],
      initialized: false,
    },
    schedule: {
      hourly: false,
      hourlyInterval: 1,
      daily: false,
      dailyTime: "23:30",
      autoStart: false,
      minimizeToTray: true,
      notifyOnSuccess: false,
    },
    totalMode: "full",
    theme: "light",

    update: {
      autoCheck: true,
      notifiedVersion: "",
    },

    billing: {
      enabled: false,
      displayCurrency: "CNY",
      usdToCny: 7.2,
      importProxy: "",


      newApi: {
        enabled: false,
        baseUrl: "",
        token: "",
        group: "",
        intervalHours: 24,
      },

      remotePricing: {
        enabled: false,
        url: "https://raw.githubusercontent.com/Wei-Shaw/model-price-repo/main/model_prices_and_context_window.json",
        hashUrl: "https://raw.githubusercontent.com/Wei-Shaw/model-price-repo/main/model_prices_and_context_window.sha256",
        intervalHours: 24,
      },
    },
  };
}


function mergeConfig(def, cfg) {
  const out = { ...def };
  if (!cfg || typeof cfg !== "object") return out;
  for (const k of Object.keys(def)) {
    if (k in cfg) {
      const dv = def[k];
      const cv = cfg[k];
      if (dv && typeof dv === "object" && !Array.isArray(dv) && cv && typeof cv === "object") {
        out[k] = mergeConfig(dv, cv);
      } else {
        out[k] = cv;
      }
    }
  }
  return out;
}

function normalizeSourceVisibility(cfg) {
  const allIds = adapter.sources.map((s) => s.id);
  const defaults = defaultConfig().sourceVisibility;
  let vis = cfg.sourceVisibility;
  if (!vis || typeof vis !== "object") {
    vis = { order: defaults.order.slice(), hidden: [], initialized: false };
    cfg.sourceVisibility = vis;
  }
  const order = Array.isArray(vis.order) ? vis.order.filter((id) => typeof id === "string") : [];
  const hidden = Array.isArray(vis.hidden) ? vis.hidden.filter((id) => typeof id === "string") : [];


  if (!vis.initialized) {
    for (const src of adapter.sources) {
      let dir = null;
      try {
        dir = src.detect();
      } catch {
        dir = null;
      }
      const detected = !!dir;
      if (detected) {

        if (!order.includes(src.id)) order.push(src.id);

        const s = (cfg.sources || []).find((item) => item.source === src.id);
        if (s) s.enabled = true;
      }
    }
    vis.initialized = true;
  }

  const rankOf = new Map(defaults.order.map((id, i) => [id, i]));
  const rankOrLast = (id) => (rankOf.has(id) ? rankOf.get(id) : Number.MAX_SAFE_INTEGER);
  const merged = order.slice();
  for (const id of allIds) {
    if (merged.includes(id)) continue;
    const target = rankOrLast(id);


    let at = 0;
    for (let i = 0; i < merged.length; i++) {
      if (rankOrLast(merged[i]) < target) at = i + 1;
    }
    merged.splice(at, 0, id);
  }
  vis.order = merged;

  vis.hidden = hidden.filter((id) => allIds.includes(id));
}

let syncConfigCache = null;

function syncConfigCacheKey(p) {
  let selfSig = "";
  try {
    const st = fs.statSync(p);
    selfSig = `${st.mtimeMs}:${st.size}:${st.ino || 0}`;
  } catch {
    return "";
  }
  let fwSig = "";
  try {
    const fwPath = require("./config.cjs").configPath();
    const fst = fs.statSync(fwPath);
    fwSig = `${fwPath}:${fst.mtimeMs}:${fst.size}`;
  } catch {   }
  return `${p}\0${selfSig}\0${fwSig}\0${process.env.AGENTHUB_SECRET_KEY || ""}`;
}


function loadConfig() {
  const p = configPath();
  const cacheKey = syncConfigCacheKey(p);
  if (cacheKey && syncConfigCache && syncConfigCache.key === cacheKey) {
    return structuredClone(syncConfigCache.value);
  }
  if (!cacheKey) {
    const cfg = defaultConfig();
    applySharedWebdav(cfg);
    normalizeSourceVisibility(cfg);
    return cfg;
  }
  try {
    const text = fs.readFileSync(p, "utf8");
    const parsed = JSON.parse(text);
    const merged = mergeConfig(defaultConfig(), parsed);
    const configured = new Map(
      (Array.isArray(parsed.sources) ? parsed.sources : [])
        .filter((item) => item && typeof item === "object")
        .map((item) => [item.source, item])
    );
    merged.sources = defaultConfig().sources.map((fallback) => {
      const saved = configured.get(fallback.source);
      return saved
        ? {
            source: fallback.source,
            enabled: typeof saved.enabled === "boolean" ? saved.enabled : fallback.enabled,
            dataDir: typeof saved.dataDir === "string" && saved.dataDir ? saved.dataDir : null,
          }
        : fallback;
    });

    for (const [id, saved] of configured) {
      if (!merged.sources.some((s) => s.source === id)) {
        merged.sources.push({
          source: id,
          enabled: typeof saved.enabled === "boolean" ? saved.enabled : false,
          dataDir: typeof saved.dataDir === "string" && saved.dataDir ? saved.dataDir : null,
        });
      }
    }

    if (!merged.localBackup || typeof merged.localBackup !== "object") merged.localBackup = { dir: "" };
    merged.localBackup.dir = typeof merged.localBackup.dir === "string" ? merged.localBackup.dir.trim() : "";

    if (merged.webdav) merged.webdav.password = decryptPassword(merged.webdav.password);

    applySharedWebdav(merged);

    if (merged.totalMode !== "full" && merged.totalMode !== "compact") merged.totalMode = "compact";

    if (merged.billing) {
      if (merged.billing.displayCurrency !== "USD") merged.billing.displayCurrency = "CNY";
      const rate = Number(merged.billing.usdToCny);
      merged.billing.usdToCny = isFinite(rate) && rate > 0 ? rate : 7.2;
      if (typeof merged.billing.importProxy !== "string") merged.billing.importProxy = "";
      merged.billing.enabled = !!merged.billing.enabled;


      const na = merged.billing.newApi;
      if (na && typeof na === "object") {
        na.enabled = !!na.enabled;
        na.baseUrl = typeof na.baseUrl === "string" ? na.baseUrl.trim() : "";
        na.group = typeof na.group === "string" ? na.group.trim() : "";
        const naHours = Number(na.intervalHours);
        na.intervalHours = isFinite(naHours) && naHours >= 1 ? naHours : 24;
        na.token = decryptPassword(typeof na.token === "string" ? na.token : "");
      } else {
        merged.billing.newApi = defaultConfig().billing.newApi;
      }
      const rp = merged.billing.remotePricing;
      if (rp && typeof rp === "object") {
        rp.enabled = !!rp.enabled;
        rp.url = typeof rp.url === "string" && rp.url.trim() ? rp.url.trim() : defaultConfig().billing.remotePricing.url;
        rp.hashUrl = typeof rp.hashUrl === "string" ? rp.hashUrl.trim() : "";
        const hours = Number(rp.intervalHours);
        rp.intervalHours = isFinite(hours) && hours >= 1 ? hours : 24;
      } else {
        merged.billing.remotePricing = defaultConfig().billing.remotePricing;
      }
    }

    normalizeSourceVisibility(merged);

    if (!merged.update || typeof merged.update !== "object") merged.update = defaultConfig().update;
    merged.update.autoCheck = !!merged.update.autoCheck;
    merged.update.notifiedVersion = typeof merged.update.notifiedVersion === "string" ? merged.update.notifiedVersion : "";
    const finalKey = syncConfigCacheKey(p);
    if (finalKey) syncConfigCache = { key: finalKey, value: structuredClone(merged) };
    return merged;
  } catch (e) {

    try { fs.rmSync(p + ".bak", { force: true }); fs.renameSync(p, p + ".bak"); } catch {   }
    return defaultConfig();
  }
}


function protectSensitiveDataAtRest() {
  const p = configPath();
  if (!fs.existsSync(p)) return { ok: true, changed: false, migrated: 0, dropped: 0 };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return { ok: false, changed: false, migrated: 0, dropped: 0, reason: "config.json 无法解析" };
  }
  const status = secureStore.status();
  const canEncrypt = !!status.encrypted;
  const strict = !!(status.policy && status.policy.failClosed);
  if (!canEncrypt && !strict) return { ok: true, changed: false, migrated: 0, dropped: 0 };
  let migrated = 0;
  let dropped = 0;
  const protect = (obj, key) => {
    const value = obj && obj[key];
    if (typeof value !== "string" || !value || secureStore.isEncrypted(value)) return;
    obj[key] = canEncrypt ? encryptPassword(value) : "";
    if (canEncrypt) migrated++;
    else dropped++;
  };
  protect(raw.webdav, "password");
  protect(raw.billing && raw.billing.newApi, "token");
  if (!migrated && !dropped) return { ok: true, changed: false, migrated, dropped };
  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), "utf8");
  fs.renameSync(tmp, p);
  syncConfigCache = null;
  return { ok: true, changed: true, migrated, dropped };
}


function saveConfig(cfg) {
  const p = configPath();
  const out = { ...cfg, webdav: { ...(cfg.webdav || {}) } };
  if (out.webdav) out.webdav.password = encryptPassword(out.webdav.password);

  if (out.billing && out.billing.newApi) {
    out.billing = { ...out.billing, newApi: { ...out.billing.newApi, token: encryptPassword(out.billing.newApi.token) } };
  }
  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
  fs.renameSync(tmp, p);
  syncConfigCache = null;
}


module.exports = {
  dataDir, dbPath, configPath, loadConfig, saveConfig, defaultConfig, sourceEnabled, PASSWORD_MASK, protectSensitiveDataAtRest,
  defaultDataDir, customDataDir, setCustomDataDir, clearCustomDataDir, validateDataDir, migrateDataDir,
  resolveBackupDir, BACKUP_FILE,
};
