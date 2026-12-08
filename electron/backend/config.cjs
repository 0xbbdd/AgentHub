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
const { roamingAppData } = require("./platform-paths.cjs");
const autostart = require("./autostart.cjs");
const secureStore = require("./platform/secure-store.cjs");


let electronApp = null;
try {
  const electron = require("electron");
  if (electron && typeof electron === "object" && electron.app) electronApp = electron.app;
} catch {

}


function isPortable() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return true;
  if (electronApp && electronApp.isPackaged) {
    try {
      if (fs.existsSync(path.join(path.dirname(process.execPath), "portable.flag"))) return true;
    } catch {   }
  }
  return false;
}

const ENC_PREFIX = secureStore.ENC_PREFIX;
const AES_PREFIX = secureStore.AES_PREFIX;
const isEncrypted = secureStore.isEncrypted;

function encryptSecret(plain) {
  return secureStore.encrypt(plain);
}

function decryptSecret(stored) {
  return secureStore.decrypt(stored);
}

function secureStorageStatus() {
  return secureStore.status();
}

function dataDir() {
  const dir = process.env.AGENTHUB_DATA_DIR || (electronApp ? electronApp.getPath("userData") : path.join(roamingAppData(), "AgentHub"));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function hubDir() {
  const custom = process.env.AGENT_SKILLS_HOME;
  if (custom && custom.trim()) return path.resolve(custom.trim());
  return path.join(os.homedir(), ".agent_skills");
}

function ensureHub() {
  const root = hubDir();
  for (const sub of ["skills", "reports", ".trash"]) {
    fs.mkdirSync(path.join(root, sub), { recursive: true });
  }
  return root;
}


function configPath() {
  return path.join(dataDir(), "config.json");
}


function defaultConfig() {
  return {
    theme: "dark",


    remoteTargets: [],
    remoteActiveId: "local",
    moduleOrder: ["skills", "sync", "proxy", "memory"],

    modules: {
      skills: { enabled: true },
      sync: { enabled: true },
      proxy: { enabled: true },
      memory: { enabled: true },
    },


    tools: {
      zcode: { enabled: true, paths: [".zcode/skills"] },
      codex: { enabled: true, paths: [".codex/skills"] },
      claude: { enabled: true, paths: [".claude/skills"] },
      antigravity: { enabled: true, paths: [".gemini/antigravity/skills", ".gemini/config/skills"] },
      agents: { enabled: true, paths: [".agents/skills"] },
    },
    customDirs: [],
    mountMode: "junction",
    l3: { enabled: false, threshold: 0.85 },
    trashDays: 7,
    update: { channel: "stable", autoCheck: true, notifiedVersion: "" },

    webdav: {
      endpoint: "",
      username: "",
      password: "",
      root: "/agent-skills",
      deviceId: "",
      deviceName: "",
    },

    webdavShared: {
      type: "webdav",
      endpoint: "",
      username: "",
      password: "",
      encryptionPassphrase: "",
      s3: {
        bucket: "",
        region: "",
        pathStyle: false,
      },
      roots: {
        skills: "/agent-skills",
        usage: "/dosage-sync",
        proxy: "/agenthub-proxy",
        memory: "/agenthub-memory",
      },
    },

    memory: {
      enabled: true,
      rootDir: "",
    },

    schedule: {
      minimizeToTray: true,

      shortcutToggle: "Alt+`",

      lightweightMode: false,
      autoStart: false,
      hourly: false,
      daily: false,
      dailyTime: "09:00",
      notifyOnSuccess: false,
    },

    watch: {
      enabled: true,
      intervalSeconds: 15,
    },

    proxy: {
      port: 9527,
      bind: "127.0.0.1",
      restoreOnLaunch: false,
      routeStrategy: "smart",
      fixedChannel: "trae",
      routeOrder: "score",

      rateLimitPerMin: 120,
      concurrency: 8,
      creditsRefreshMin: 30,
      usageRetentionDays: 90,

      expiringSoonDays: 1,


      poolsyncSchedule: {

        hourly: false,
        hourlyInterval: 6,
        daily: false,
        dailyTime: "04:00",
      },
      debugStatus: false,
      modelOverrides: {},
      humanizeJitter: true,
      disabledModels: [],
      modelFallback: {},
      modelAliases: {},
      modelReverseAliases: {},
      modelCustom: {},
      autoFallbackEnabled: true,
      fallbackModel: "",
      channelFailover: true,

      channelFailoverMax: 3,
      channelCooldownMs: 120000,
      channelCooldownCapMs: 900000,
      checkinAutoRules: {},

      channelEnabled: {},

      ccSwitchModel: "",

      firstByteBaseMs: 30000,
      firstByteMaxMs: 180000,
      streamIdleMs: 300000,
      httpJsonTimeoutMs: 60000,
      retrySameAccountCount: 1,
      retrySameAccountIntervalMs: 1000,
      rateRetryDelayMs: 1000,

      dedupeSameBody: true,


      dedupeWaitMs: 45000,

    },
  };
}

function mergeConfig(def, cfg) {
  const out = { ...def };
  if (!cfg || typeof cfg !== "object") return out;
  for (const k of Object.keys(cfg)) {
    const dv = def ? def[k] : undefined;
    const cv = cfg[k];
    if (dv && typeof dv === "object" && !Array.isArray(dv) && cv && typeof cv === "object" && !Array.isArray(cv)) {
      out[k] = mergeConfig(dv, cv);
    } else if (cv !== undefined && cv !== null) {
      out[k] = cv;
    }
  }
  return out;
}


function normalizeModuleOrder(order) {
  const known = defaultConfig().moduleOrder;
  const list = (Array.isArray(order) ? order : []).filter((k) => known.includes(k));
  for (const k of known) if (!list.includes(k)) list.push(k);
  return list;
}

const CHECKIN_RULE_CHANNELS = ["trae", "workbuddy", "workbuddy_ai", "raccoon", "modelscope", "lobster", "zcode", "qoder", "qoder_intl", "autoclaw", "autoclaw_intl"];


function normalizeHm(v) {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(String(v || "").trim());
  if (!m) return "09:00";
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return "09:00";
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}


function normalizeJitter(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(180, Math.max(0, n)) : 0;
}


function normalizeCheckinRules(rules) {
  const out = {};
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) return out;
  for (const [id, r] of Object.entries(rules)) {
    if (!r || typeof r !== "object") continue;
    out[id] = { enabled: r.enabled === true, time: normalizeHm(r.time), jitterMin: normalizeJitter(r.jitterMin) };
  }
  return out;
}

const PASSWORD_MASK = "••••••••";


function normalizeShared(s) {
  const def = defaultConfig().webdavShared;
  const out = s && typeof s === "object" ? s : {};
  const roots = out.roots && typeof out.roots === "object" ? out.roots : {};
  const s3 = out.s3 && typeof out.s3 === "object" ? out.s3 : {};
  const normRoot = (v, d) => {
    const r = typeof v === "string" ? v.trim().replace(/^\/+|\/+$/g, "") : "";
    return r ? "/" + r : d;
  };
  return {
    type: out.type === "s3" ? "s3" : "webdav",
    endpoint: typeof out.endpoint === "string" ? out.endpoint.trim() : "",
    username: typeof out.username === "string" ? out.username.trim() : "",
    password: typeof out.password === "string" ? out.password : "",
    encryptionPassphrase: typeof out.encryptionPassphrase === "string" ? out.encryptionPassphrase : "",
    s3: {
      bucket: typeof s3.bucket === "string" ? s3.bucket.trim() : "",
      region: typeof s3.region === "string" ? s3.region.trim() : "",
      pathStyle: s3.pathStyle === true,
    },
    roots: {
      skills: normRoot(roots.skills, def.roots.skills),
      usage: normRoot(roots.usage, def.roots.usage),
      proxy: normRoot(roots.proxy, def.roots.proxy),
      memory: normRoot(roots.memory, def.roots.memory),
    },
  };
}

let sharedBusy = false;

function loadSharedWebdav() {
  if (sharedBusy) throw new Error("webdavShared 正在迁移中");
  const cfg = loadConfig();
  let s = normalizeShared(cfg.webdavShared);
  if (!s.endpoint) {
    sharedBusy = true;
    try {
      let dirty = false;

      const oldFw = cfg.webdav || {};
      if (oldFw.endpoint && String(oldFw.endpoint).trim()) {
        s.endpoint = String(oldFw.endpoint).trim();
        s.username = String(oldFw.username || "");
        s.password = String(oldFw.password || "");
        if (oldFw.root && String(oldFw.root).trim()) s.roots.skills = normalizeShared({ roots: { skills: oldFw.root } }).roots.skills;
        dirty = true;
      }

      try {
        const sc = require("./sync-config.cjs");
        const ucfg = sc.loadConfig();
        const uw = (ucfg && ucfg.webdav) || {};
        if (!s.endpoint && uw.endpoint && String(uw.endpoint).trim()) {
          s.endpoint = String(uw.endpoint).trim();
          s.username = String(uw.username || "");
          s.password = String(uw.password || "");
          dirty = true;
        }
        if (uw.root && String(uw.root).trim()) s.roots.usage = normalizeShared({ roots: { usage: uw.root } }).roots.usage;

        if (!ucfg.webdav.useShared || uw.endpoint || uw.username || uw.password) {
          ucfg.webdav.useShared = true;
          uw.endpoint = "";
          uw.username = "";
          uw.password = "";
          sc.saveConfig(ucfg);
        }
      } catch {   }
      if (dirty) {
        try {

          cfg.webdav.endpoint = "";
          cfg.webdav.username = "";
          cfg.webdav.password = "";
          cfg.webdavShared = s;
          saveConfig(cfg);
        } catch {   }
        s = normalizeShared(loadConfig().webdavShared);
      }
    } finally {
      sharedBusy = false;
    }
  }
  return s;
}


function saveSharedWebdav(incoming) {
  const cur = loadSharedWebdav();
  const next = normalizeShared(incoming);
  if (next.password === PASSWORD_MASK) next.password = cur.password;

  if (next.encryptionPassphrase === PASSWORD_MASK) next.encryptionPassphrase = cur.encryptionPassphrase;

  if (next.type === "s3" && !next.s3.bucket) return { ok: false, message: "S3 模式必须填写桶名（Bucket）" };


  const explicitPassphraseClear = next.encryptionPassphrase === "" && !!cur.encryptionPassphrase;
  const cfg = loadConfig();
  cfg.webdavShared = next;
  return saveConfig(cfg, explicitPassphraseClear ? { forceClearSharedSecrets: true } : {});
}

function clearSharedWebdav() {
  const cfg = loadConfig();
  cfg.webdavShared = normalizeShared({});
  cfg.webdav.endpoint = "";
  cfg.webdav.username = "";
  cfg.webdav.password = "";
  return saveConfig(cfg, { forceClearSharedSecrets: true });
}


function maskedSharedWebdav() {
  const s = loadSharedWebdav();
  return {
    ...s,
    password: s.password ? PASSWORD_MASK : "",
    encryptionPassphrase: s.encryptionPassphrase ? PASSWORD_MASK : "",
  };
}

function moduleWebdav(moduleKey) {
  const s = loadSharedWebdav();
  const root = (s.roots && s.roots[moduleKey]) || "";
  const passphrase = sharedEncryptionPassphrase();
  if (s.type === "s3") {
    return {
      __s3: true,
      endpoint: s.endpoint,
      username: s.username,
      password: s.password,
      passphrase,
      bucket: s.s3.bucket,
      region: s.s3.region,
      pathStyle: s.s3.pathStyle,
      root,
    };
  }
  return {
    endpoint: s.endpoint,
    username: s.username,
    password: s.password,
    passphrase,
    root,
  };
}


function skillsSyncConfig(baseCfg) {
  const c = baseCfg ? { ...baseCfg } : loadConfig();
  const baseWebdav = c.webdav || {};
  c.webdav = {
    ...moduleWebdav("skills"),
    deviceId: baseWebdav.deviceId || "",
    deviceName: baseWebdav.deviceName || "",
  };
  return c;
}

function sharedEncryptionPassphrase() {
  const s = loadSharedWebdav();
  return s.encryptionPassphrase || s.password;
}

let configCache = null;

function invalidateConfigCache() {
  configCache = null;
}

function statKeyOf(p) {
  try {
    const st = fs.statSync(p);
    return `${p}\0${st.mtimeMs}\0${st.size}\0${st.ino || 0}\0${process.env.AGENTHUB_SECRET_KEY || ""}`;
  } catch {
    return "";
  }
}


function loadConfig() {
  const p = configPath();
  const statKey = statKeyOf(p);
  if (statKey && configCache && configCache.key === statKey) {
    return structuredClone(configCache.value);
  }
  let disk = {};
  if (statKey) {
    try {
      disk = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      try { fs.rmSync(p + ".bak", { force: true }); fs.renameSync(p, p + ".bak"); } catch {   }
      disk = {};
    }
  }

  if (!disk || typeof disk !== "object" || Array.isArray(disk)) disk = {};
  const merged = mergeConfig(defaultConfig(), disk);


  for (const key of ["fx", "fxParticles", "fxPools", "fxCursor"]) delete merged[key];


  if (merged.proxy && "autoStart" in merged.proxy) delete merged.proxy.autoStart;

  {
    const legacyOn = merged.proxy.checkinAuto === true;
    const legacyTime = normalizeHm(merged.proxy.checkinAutoTime);
    delete merged.proxy.checkinAuto;
    delete merged.proxy.checkinAutoTime;
    if (legacyOn && !Object.keys(normalizeCheckinRules(merged.proxy.checkinAutoRules)).length) {
      const seeded = {};
      for (const id of CHECKIN_RULE_CHANNELS) seeded[id] = { enabled: true, time: legacyTime, jitterMin: 0 };
      merged.proxy.checkinAutoRules = seeded;
    }
  }
  merged.proxy.checkinAutoRules = normalizeCheckinRules(merged.proxy.checkinAutoRules);
  if (merged.theme !== "dark" && merged.theme !== "light") merged.theme = "dark";
  merged.moduleOrder = normalizeModuleOrder(merged.moduleOrder);


  merged.modules = merged.modules && typeof merged.modules === "object" ? merged.modules : {};
  for (const k of ["skills", "sync", "proxy", "memory"]) {
    const m = merged.modules[k] && typeof merged.modules[k] === "object" ? merged.modules[k] : {};
    m.enabled = m.enabled !== false;
    merged.modules[k] = m;
  }
  if (merged.memory && merged.memory.enabled === false) merged.modules.memory.enabled = false;
  merged.webdav.password = decryptSecret(merged.webdav.password);
  merged.webdavShared = normalizeShared(merged.webdavShared);
  merged.webdavShared.password = decryptSecret(merged.webdavShared.password);
  merged.webdavShared.encryptionPassphrase = decryptSecret(merged.webdavShared.encryptionPassphrase);

  if (!merged.webdav.deviceId || !merged.webdav.deviceName) {
    if (!merged.webdav.deviceId) merged.webdav.deviceId = crypto.randomUUID();
    if (!merged.webdav.deviceName) merged.webdav.deviceName = os.hostname();
    try { saveConfig(merged); } catch {   }
  }
  const finalKey = statKeyOf(p);
  if (finalKey) {
    configCache = { key: finalKey, value: structuredClone(merged) };
  }
  return merged;
}


function validateToolConfig(cfg) {
  const { isBuiltinId, expandPath } = require("./adapter.cjs");
  const hub = path.resolve(hubDir());
  const errors = [];
  const pathOk = (p) => {
    if (typeof p !== "string" || !p.trim()) return true;
    const abs = expandPath(p).toLowerCase();
    return abs !== hub.toLowerCase() && !abs.startsWith(hub.toLowerCase() + path.sep);
  };
  for (const [id, t] of Object.entries(cfg.tools || {})) {
    if (!isBuiltinId(id) && !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) errors.push(`工具 id "${id}" 不合法（小写字母数字开头，可含 -_，最长 32 位）`);
    if (!t || typeof t !== "object" || Array.isArray(t)) { errors.push(`工具 ${id} 的配置损坏`); continue; }
    if (!isBuiltinId(id) && !String(t.name || "").trim()) errors.push(`工具 ${id} 缺显示名`);
    for (const p of t.paths || []) {
      if (!pathOk(p)) errors.push(`工具 ${id} 的候选路径指向中央仓库内部，会自己扫自己`);
    }
  }
  for (const p of cfg.customDirs || []) {
    if (!pathOk(p)) errors.push(`自定义目录 ${p} 指向中央仓库内部，会自己扫自己`);
  }
  return errors;
}

function saveConfig(cfg, opts = {}) {
  const errors = validateToolConfig(cfg);
  if (errors.length) {
    const e = new Error("配置校验未通过：" + errors.slice(0, 3).join("；"));
    e.toolErrors = errors;
    throw e;
  }
  ensureHub();
  const p = configPath();
  const disk = JSON.parse(JSON.stringify(cfg));
  disk.webdav.password = encryptSecret(disk.webdav.password);
  if (Array.isArray(disk.remoteTargets)) {
    disk.remoteTargets = disk.remoteTargets.map((target) => ({
      ...target,
      tokenEnc: target && target.tokenEnc ? encryptSecret(target.tokenEnc) : "",
    }));
  }
  if (disk.webdavShared) {
    disk.webdavShared = normalizeShared(disk.webdavShared);

    try {
      const raw = JSON.parse(fs.readFileSync(p, "utf8"));
      const dsh = raw && raw.webdavShared;
      if (dsh && typeof dsh.password === "string" && dsh.password
          && !disk.webdavShared.password
          && !(opts && opts.forceClearSharedSecrets)
          && String(dsh.endpoint || "") === disk.webdavShared.endpoint
          && String(dsh.username || "") === disk.webdavShared.username) {
        disk.webdavShared.password = dsh.password;
      }
      if (dsh && typeof dsh.encryptionPassphrase === "string" && dsh.encryptionPassphrase
          && !disk.webdavShared.encryptionPassphrase
          && !(opts && opts.forceClearSharedSecrets)) {
        disk.webdavShared.encryptionPassphrase = dsh.encryptionPassphrase;
      }
    } catch {   }
    disk.webdavShared.password = encryptSecret(disk.webdavShared.password);
    disk.webdavShared.encryptionPassphrase = encryptSecret(disk.webdavShared.encryptionPassphrase);
  }


  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(disk, null, 2), "utf8");
  fs.renameSync(tmp, p);
  invalidateConfigCache();
  return { ok: true, message: "设置保存成功" };
}

const OUT_OF_BAND_PROXY_FIELDS = ["channelEnabled", "checkinAutoRules", "enableAnthropic", "enableResponses"];

function protectSensitiveDataAtRest() {
  const p = configPath();
  if (!fs.existsSync(p)) return { ok: true, changed: false, migrated: 0, dropped: 0 };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return { ok: false, changed: false, migrated: 0, dropped: 0, reason: "config.json 无法解析" };
  }
  const status = secureStorageStatus();
  const canEncrypt = !!status.encrypted;
  const strict = !!(status.policy && status.policy.failClosed);
  if (!canEncrypt && !strict) return { ok: true, changed: false, migrated: 0, dropped: 0 };
  let migrated = 0;
  let dropped = 0;
  const protect = (obj, key) => {
    const value = obj && obj[key];
    if (typeof value !== "string" || !value || isEncrypted(value)) return;
    obj[key] = canEncrypt ? encryptSecret(value) : "";
    if (canEncrypt) migrated++;
    else dropped++;
  };
  protect(raw.webdav, "password");
  protect(raw.webdavShared, "password");
  protect(raw.webdavShared, "encryptionPassphrase");
  if (Array.isArray(raw.remoteTargets)) {
    for (const target of raw.remoteTargets) protect(target, "tokenEnc");
  }
  if (!migrated && !dropped) return { ok: true, changed: false, migrated, dropped };
  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), "utf8");
  fs.renameSync(tmp, p);
  invalidateConfigCache();
  return { ok: true, changed: true, migrated, dropped };
}

function saveConfigFromUI(cfg) {
  const next = cfg && typeof cfg === "object" ? cfg : {};
  try {
    const disk = loadConfig();
    if (!next.proxy || typeof next.proxy !== "object") next.proxy = {};
    const diskProxy = (disk && disk.proxy) || {};
    for (const k of OUT_OF_BAND_PROXY_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(diskProxy, k)) next.proxy[k] = diskProxy[k];
    }

    if (disk && disk.webdavShared) next.webdavShared = disk.webdavShared;


    if (disk && Array.isArray(disk.remoteTargets)) next.remoteTargets = disk.remoteTargets;
    if (disk && typeof disk.remoteActiveId === "string") next.remoteActiveId = disk.remoteActiveId;

    if (disk && disk.modules) next.modules = disk.modules;
  } catch {   }
  return saveConfig(next);
}
function getUpdateNotified() {
  try {
    return loadConfig().update.notifiedVersion || "";
  } catch {
    return "";
  }
}

function setUpdateNotified(version) {
  try {
    const cfg = loadConfig();
    cfg.update.notifiedVersion = version || "";
    saveConfig(cfg);
  } catch {

  }
}


function applyAutoStart(cfg) {
  if (isPortable() || !electronApp || process.env.VITE_DEV_SERVER_URL) return;
  try {
    if (!electronApp.isPackaged) return;
    autostart.applyLoginItem(electronApp, !!(cfg.schedule && cfg.schedule.autoStart));
  } catch {   }
}

module.exports = {
  dataDir, configPath, hubDir, ensureHub, loadConfig, saveConfig, defaultConfig, ENC_PREFIX,
  getUpdateNotified, setUpdateNotified, isPortable, encryptSecret, decryptSecret, isEncrypted, secureStorageStatus, protectSensitiveDataAtRest, applyAutoStart,
  loadSharedWebdav, saveSharedWebdav, clearSharedWebdav, maskedSharedWebdav, moduleWebdav, skillsSyncConfig, sharedEncryptionPassphrase, PASSWORD_MASK,
  normalizeHm, normalizeJitter,
  saveConfigFromUI, OUT_OF_BAND_PROXY_FIELDS,
};
