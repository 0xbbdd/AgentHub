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
const path = require("node:path");
const crypto = require("node:crypto");
const config = require("../config.cjs");
const { redact } = require("./redact.cjs");

let Database = null;
let driver = "none";
try {
  Database = require("node:sqlite").DatabaseSync;
  driver = "node:sqlite";
} catch {
  try {
    Database = require("better-sqlite3");
    driver = "better-sqlite3";
  } catch {
    Database = null;
  }
}


function proxyDir() {
  const d = path.join(config.dataDir(), "proxy");
  fs.mkdirSync(d, { recursive: true });
  return d;
}

let db = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL DEFAULT '',
  key_suffix TEXT NOT NULL DEFAULT '',
  route TEXT NOT NULL DEFAULT 'auto',
  route_order TEXT NOT NULL DEFAULT '',
  daily_quota INTEGER NOT NULL DEFAULT 0,
  rate_limit INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  display TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL DEFAULT '',
  pool_strategy TEXT NOT NULL DEFAULT 'expire_first',
  cost_tier TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  uid TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  token_enc TEXT NOT NULL DEFAULT '',
  refresh_enc TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'online',
  credits INTEGER NOT NULL DEFAULT 0,
  credits_at INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL DEFAULT 0,
  cool_until INTEGER NOT NULL DEFAULT 0,
  cool_reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'paste',
  last_used INTEGER NOT NULL DEFAULT 0,
  today_day TEXT NOT NULL DEFAULT '',
  today_req INTEGER NOT NULL DEFAULT 0,
  today_tokens INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  token_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS credits_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  account_id TEXT NOT NULL,
  day TEXT NOT NULL,
  credits INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(channel, account_id, day)
);
CREATE TABLE IF NOT EXISTS credit_packages (
  account_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  total INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  remaining INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL DEFAULT 0,
  ord INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_credit_pkg_acc ON credit_packages(account_id);
CREATE TABLE IF NOT EXISTS model_cooldowns (
  acc_id TEXT NOT NULL,
  model TEXT NOT NULL,
  until INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (acc_id, model)
);
CREATE TABLE IF NOT EXISTS usage_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  req_id TEXT NOT NULL DEFAULT '',
  key_id TEXT NOT NULL DEFAULT '',
  key_name TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL DEFAULT '',
  account_name TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_requests(ts);
CREATE INDEX IF NOT EXISTS idx_usage_key ON usage_requests(key_id, ts);
CREATE INDEX IF NOT EXISTS idx_usage_channel ON usage_requests(channel, ts);
CREATE INDEX IF NOT EXISTS idx_usage_model ON usage_requests(model, ts);
CREATE TABLE IF NOT EXISTS op_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  op TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_oplog_ts ON op_logs(ts);
`;

const QODER_INTL_ENABLED = true;

const AUTOCLAW_INTL_ENABLED = true;

const CHANNELS = [

  { id: "cline_free", display: "Cline Free", domain: "api.cline.bot", costTier: "free" },
  { id: "cline_pass", display: "Cline Pass", domain: "api.cline.bot" },
  { id: "trae", display: "Trae SOLO CN", domain: "api.trae.cn" },
  { id: "workbuddy", display: "WorkBuddy CN", domain: "copilot.tencent.com" },
  { id: "workbuddy_ai", display: "WorkBuddy AI", domain: "www.workbuddy.ai" },
  { id: "raccoon", display: "商汤小浣熊", domain: "xiaohuanxiong.com" },

  { id: "modelscope", display: "ModelScope（魔搭）", domain: "api-inference.modelscope.cn", costTier: "free" },
  { id: "lobster", display: "LobsterAI（有道）", domain: "lobsterai-server.youdao.com", costTier: "low" },
  { id: "zcode", display: "ZCode（智谱）", domain: "zcode.z.ai" },

  { id: "catpaw", display: "CatPaw（美团）", domain: "ai.catpaw.meituan.com" },


  { id: "qoder", display: "Qoder CN", domain: "gateway.qoder.com.cn" },
  ...(QODER_INTL_ENABLED ? [{ id: "qoder_intl", display: "Qoder International", domain: "api2.qoder.sh" }] : []),

  { id: "autoclaw", display: "AutoClaw 国内版", domain: "autoglm-acceleration-api.zhipuai.cn" },
  ...(AUTOCLAW_INTL_ENABLED ? [{ id: "autoclaw_intl", display: "AutoClaw 国际版", domain: "autoglm-api.autoglm.ai" }] : []),

  { id: "accio", display: "Accio", domain: "phoenix-gw.alibaba.com" },
  { id: "accio_cn", display: "Accio 国内版", domain: "phoenix-gw.alibaba.com" },


  { id: "codearts", display: "CodeArts（华为云）", domain: "snap-access.cn-north-4.myhuaweicloud.com" },


  { id: "loomy", display: "Loomy（讯飞）", domain: "loomyad.xunfei.cn", costTier: "low" },
];

const BUILTIN_IDS = new Set(CHANNELS.map((c) => c.id));


function open() {
  if (db) return db;
  if (!Database) throw new Error("无可用 SQLite 驱动（better-sqlite3 加载失败且无 node:sqlite）");
  const file = path.join(proxyDir(), "stats.db");
  db = new Database(file);
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec("PRAGMA busy_timeout=5000;");
  db.exec(SCHEMA);

  try {
    db.exec("ALTER TABLE accounts ADD COLUMN meta TEXT NOT NULL DEFAULT ''");
  } catch {   }

  try {
    db.exec("ALTER TABLE accounts ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0");
  } catch {   }

  try {
    db.exec("ALTER TABLE accounts ADD COLUMN token_at INTEGER NOT NULL DEFAULT 0");
  } catch {   }
  db.prepare("UPDATE accounts SET token_at = updated_at WHERE token_at = 0").run();

  try {
    db.exec("ALTER TABLE keys ADD COLUMN key_enc TEXT NOT NULL DEFAULT ''");
  } catch {   }

  try {
    db.exec("ALTER TABLE keys ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0");
  } catch {   }

  db.prepare("UPDATE keys SET updated_at = ? WHERE updated_at = 0").run(Date.now());

  try {
    db.exec("ALTER TABLE usage_requests ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0");
  } catch {   }


  migrateCredentialsAtRest();

  try {
    const RACCOON_ISS_UID = "xiaohuanxiong.com/iam";
    const rows = db.prepare("SELECT id, uid, name, token_enc FROM accounts WHERE channel = 'raccoon' AND uid = ?").all(RACCOON_ISS_UID);
    if (rows.length) {
      const subOf = (tok) => {
        try {
          const parts = String(tok || "").split(".");
          if (parts.length < 2) return "";
          const pl = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
          return String((pl && pl.sub) || "");
        } catch { return ""; }
      };
      const updUid = db.prepare("UPDATE accounts SET uid = ? WHERE id = ?");
      const updName = db.prepare("UPDATE accounts SET name = ? WHERE id = ?");
      let fixed = 0;
      for (const row of rows) {
        const sub = subOf(config.decryptSecret(row.token_enc));
        if (!sub || sub === RACCOON_ISS_UID) continue;
        updUid.run(sub, row.id);

        if (row.name === "账号 " + String(row.uid).slice(0, 6)) updName.run("账号 " + sub.slice(0, 12), row.id);
        fixed++;
      }
      if (fixed) {
        try { require("./oplog.cjs").log("info", "号池账号", `纠正 ${fixed} 个小浣熊账号的 uid（签发方域名 → 账号 ID）`, { channel: "raccoon" }); } catch {   }
      }
    }
  } catch {   }
  try {
    db.exec("ALTER TABLE usage_requests ADD COLUMN cache_creation_tokens INTEGER NOT NULL DEFAULT 0");
  } catch {   }

  try {
    db.exec("ALTER TABLE keys ADD COLUMN route_order TEXT NOT NULL DEFAULT ''");
  } catch {   }
  try {
    db.exec("ALTER TABLE agents ADD COLUMN cost_tier TEXT NOT NULL DEFAULT ''");
  } catch {   }

  try {
    db.exec("ALTER TABLE keys ADD COLUMN allowed_channels TEXT NOT NULL DEFAULT ''");
  } catch {   }
  try {
    db.exec("ALTER TABLE keys ADD COLUMN allowed_models TEXT NOT NULL DEFAULT ''");
  } catch {   }

  migrateProviders(db);
  const ins = db.prepare("INSERT OR IGNORE INTO agents (id, display, domain, pool_strategy, cost_tier, updated_at) VALUES (?,?,?,?,?,?)");
  const updDisplay = db.prepare("UPDATE agents SET display = ? WHERE id = ?");


  const updTier = db.prepare("UPDATE agents SET cost_tier=? WHERE id=? AND cost_tier=''");
  for (const c of CHANNELS) {
    ins.run(c.id, c.display, c.domain, "expire_first", c.costTier || "", Date.now());
    updDisplay.run(c.display, c.id);
    if (c.costTier) updTier.run(c.costTier, c.id);
  }
  gc();
  return db;
}

function migrateProviders(d) {
  const cols = [
    "kind TEXT NOT NULL DEFAULT 'builtin'",
    "base_url TEXT NOT NULL DEFAULT ''",
    "models_json TEXT NOT NULL DEFAULT '[]'",
    "extra_headers TEXT NOT NULL DEFAULT '{}'",
    "extra_body TEXT NOT NULL DEFAULT '{}'",
    "enabled INTEGER NOT NULL DEFAULT 1",
  ];
  for (const c of cols) {
    try { d.exec(`ALTER TABLE agents ADD COLUMN ${c}`); } catch {   }
  }
}

let usageRetentionDays = 90;
function setUsageRetention(days) {


  const n = Math.round(Number(days) || 0);
  if (n >= 1 && n <= 3650) usageRetentionDays = n;
}


function gc() {
  const cutoff = Date.now() - Math.max(1, usageRetentionDays) * 86400000;
  db.prepare("DELETE FROM usage_requests WHERE ts < ?").run(cutoff);
  const dayCut = dayStr(cutoff);
  db.prepare("DELETE FROM credits_history WHERE day < ?").run(dayCut);

  const logCut = Date.now() - 30 * 86400000;
  db.prepare("DELETE FROM op_logs WHERE ts < ?").run(logCut);
  db.prepare("DELETE FROM op_logs WHERE id NOT IN (SELECT id FROM op_logs ORDER BY id DESC LIMIT 50000)").run();


  db.prepare("DELETE FROM usage_requests WHERE id NOT IN (SELECT id FROM usage_requests ORDER BY id DESC LIMIT 200000)").run();
}

function dayStr(ts) {
  const d = new Date(ts == null ? Date.now() : ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function hashKey(secret) {
  return crypto.createHash("sha256").update(String(secret)).digest("hex");
}


function routeOk(route) {
  return route === "auto" || CHANNELS.some((c) => c.id === route);
}


function routeOrderOk(order) {
  return order === "" || order === "score" || order === "cost-first";
}

function validateKeyParams(p, isPatch) {
  if (!isPatch || p.name != null) {
    if (p.name != null && typeof p.name !== "string") return "name 必须是字符串";
  }
  if (!isPatch || p.dailyQuota != null) {
    if (p.dailyQuota != null && (!Number.isFinite(Number(p.dailyQuota)) || Number(p.dailyQuota) < 0))
      return "dailyQuota 必须是非负数字";
  }
  if (!isPatch || p.rateLimit != null) {
    if (p.rateLimit != null && (!Number.isFinite(Number(p.rateLimit)) || Number(p.rateLimit) < 0))
      return "rateLimit 必须是非负数字";
  }
  return "";
}

function createKey({ name, route, routeOrder, dailyQuota, rateLimit }) {
  open();
  const v = validateKeyParams({ name, route, routeOrder, dailyQuota, rateLimit });
  if (v) throw new Error(v);
  const secret = "sk-" + crypto.randomBytes(24).toString("hex");
  const id = crypto.randomUUID();
  db.prepare(
    "INSERT INTO keys (id, name, key_hash, key_enc, key_prefix, key_suffix, route, route_order, daily_quota, rate_limit, enabled, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)"
  ).run(
    id,
    String(name || "").slice(0, 64) || "未命名 Key",
    hashKey(secret),
    config.encryptSecret(secret),
    secret.slice(0, 7),
    secret.slice(-4),
    routeOk(route) ? route : "auto",
    routeOrderOk(routeOrder) ? routeOrder : "",
    Math.max(0, Number(dailyQuota) || 0),
    Math.max(0, Number(rateLimit) || 0),
    Date.now(),
    Date.now()
  );
  return { id, secret };
}


function parseKeyAllowList(raw) {
  if (!raw || typeof raw !== "string") return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().toLowerCase()) : [];
  } catch { return []; }
}


function serializeKeyAllowList(list) {
  if (!Array.isArray(list) || !list.length) return "";
  return JSON.stringify(list.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().toLowerCase()));
}


function countKeys() {
  open();
  const r = db.prepare("SELECT COUNT(*) AS c FROM keys").get();
  return Number((r && r.c) || 0);
}

function listKeys() {
  open();
  const rows = db.prepare("SELECT * FROM keys ORDER BY created_at DESC").all();
  const day = dayStr();
  const usage = db.prepare(
    "SELECT key_id, COUNT(*) AS req, SUM(prompt_tokens + completion_tokens) AS tokens FROM usage_requests WHERE ts >= ? GROUP BY key_id"
  ).all(dayStartMs(day));
  const umap = new Map(usage.map((u) => [u.key_id, u]));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    mask: `${r.key_prefix}····${r.key_suffix}`,
    secret: r.key_enc ? config.decryptSecret(r.key_enc) : "",
    route: r.route,
    routeOrder: r.route_order || "",
    dailyQuota: r.daily_quota,
    rateLimit: r.rate_limit,
    allowedChannels: parseKeyAllowList(r.allowed_channels),
    allowedModels: parseKeyAllowList(r.allowed_models),
    enabled: !!r.enabled,
    createdAt: r.created_at,
    updatedAt: r.updated_at || 0,
    todayReq: (umap.get(r.id) || {}).req || 0,
    todayTokens: (umap.get(r.id) || {}).tokens || 0,
  }));
}

function importKey({ id, name, secret, route, routeOrder, dailyQuota, rateLimit, enabled, createdAt, updatedAt, allowedChannels, allowedModels }) {
  open();
  const s = String(secret || "").trim();
  if (!s) return { ok: false, reason: "empty-secret" };
  const hash = hashKey(s);
  const rid = String(id || "");
  const remoteAt = Math.max(0, Number(updatedAt) || 0);
  const normList = (arr) => Array.isArray(arr) ? arr.map((x) => String(x || "").trim().toLowerCase()).filter(Boolean) : null;
  const chList = normList(allowedChannels);
  const modList = normList(allowedModels);
  const dup = db.prepare("SELECT * FROM keys WHERE key_hash = ? OR id = ?").get(hash, rid);
  if (dup) {
    if (dup.id === rid && remoteAt > (dup.updated_at || 0)) {
      db.prepare("UPDATE keys SET name=?, route=?, route_order=?, daily_quota=?, rate_limit=?, enabled=?, allowed_channels=?, allowed_models=?, updated_at=? WHERE id=?")
        .run(
          String(name || "").slice(0, 64) || dup.name,
          routeOk(route) ? route : dup.route,
          routeOrderOk(routeOrder) ? routeOrder : dup.route_order,
          patchNum(dailyQuota, dup.daily_quota),
          patchNum(rateLimit, dup.rate_limit),
          enabled === false ? 0 : enabled === true ? 1 : dup.enabled,
          chList ? JSON.stringify(chList) : (dup.allowed_channels || "[]"),
          modList ? JSON.stringify(modList) : (dup.allowed_models || "[]"),
          remoteAt,
          rid
        );
      return { ok: true, updated: true };
    }
    return { ok: false, reason: "exists" };
  }
  db.prepare(
    "INSERT INTO keys (id, name, key_hash, key_enc, key_prefix, key_suffix, route, route_order, daily_quota, rate_limit, enabled, allowed_channels, allowed_models, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(
    rid || crypto.randomUUID(),
    String(name || "").slice(0, 64) || "未命名 Key",
    hash,
    config.encryptSecret(s),
    s.slice(0, 7),
    s.slice(-4),
    routeOk(route) ? route : "auto",
    routeOrderOk(routeOrder) ? routeOrder : "",
    Math.max(0, Number(dailyQuota) || 0),
    Math.max(0, Number(rateLimit) || 0),
    enabled === false ? 0 : 1,
    JSON.stringify(chList || []),
    JSON.stringify(modList || []),
    Number(createdAt) || Date.now(),
    remoteAt || Date.now()
  );
  return { ok: true };
}


function patchNum(v, cur) {
  return v == null ? cur : Math.max(0, Number(v) || 0);
}

function dayStartMs(day) {
  const d = day ? new Date(day + "T00:00:00") : new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}


function findKeyBySecret(secret) {
  open();
  const r = db.prepare("SELECT * FROM keys WHERE key_hash = ?").get(hashKey(secret));
  if (!r) return null;
  return {
    id: r.id, name: r.name, route: r.route, routeOrder: r.route_order || "", dailyQuota: r.daily_quota,
    rateLimit: r.rate_limit, enabled: !!r.enabled,
    allowedChannels: parseKeyAllowList(r.allowed_channels),
    allowedModels: parseKeyAllowList(r.allowed_models),
  };
}

function updateKey(id, patch) {
  open();
  const cur = db.prepare("SELECT * FROM keys WHERE id = ?").get(String(id));
  if (!cur) return false;
  const v = validateKeyParams(patch, true);
  if (v) throw new Error(v);
  const name = patch.name != null ? String(patch.name).slice(0, 64) : cur.name;
  const route = patch.route != null && routeOk(patch.route) ? patch.route : cur.route;
  const routeOrder = patch.routeOrder != null && routeOrderOk(patch.routeOrder) ? patch.routeOrder : cur.route_order;
  const quota = patch.dailyQuota != null ? Math.max(0, Number(patch.dailyQuota) || 0) : cur.daily_quota;
  const rate = patch.rateLimit != null ? Math.max(0, Number(patch.rateLimit) || 0) : cur.rate_limit;
  const allowedChannels = patch.allowedChannels != null ? serializeKeyAllowList(patch.allowedChannels) : cur.allowed_channels;
  const allowedModels = patch.allowedModels != null ? serializeKeyAllowList(patch.allowedModels) : cur.allowed_models;

  if (patch.allowedChannels != null && !Array.isArray(patch.allowedChannels)) throw new Error("allowedChannels 必须是字符串数组");
  if (patch.allowedModels != null && !Array.isArray(patch.allowedModels)) throw new Error("allowedModels 必须是字符串数组");
  const enabled = patch.enabled != null ? (patch.enabled ? 1 : 0) : cur.enabled;

  db.prepare("UPDATE keys SET name=?, route=?, route_order=?, daily_quota=?, rate_limit=?, allowed_channels=?, allowed_models=?, enabled=?, updated_at=? WHERE id=?")
    .run(name, route, routeOrder, quota, rate, allowedChannels, allowedModels, enabled, Date.now(), cur.id);
  return true;
}

function deleteKey(id) {
  open();
  return db.prepare("DELETE FROM keys WHERE id = ?").run(String(id)).changes > 0;
}


function keyTodayReq(keyId) {
  open();
  const r = db.prepare("SELECT COUNT(*) AS c FROM usage_requests WHERE key_id = ? AND ts >= ?").get(String(keyId), dayStartMs());
  return r.c || 0;
}

function listAgents() {
  open();
  return db.prepare("SELECT * FROM agents ORDER BY rowid").all().map((r) => ({
    id: r.id, display: r.display, domain: r.domain, poolStrategy: r.pool_strategy,
    costTier: r.cost_tier || "",
    kind: BUILTIN_IDS.has(r.id) ? "builtin" : r.kind,
    enabled: !!r.enabled,
  }));
}

function setPoolStrategy(channel, strategy) {
  open();
  if (!["expire_first", "credit_first", "round_robin"].includes(strategy)) return false;
  db.prepare("UPDATE agents SET pool_strategy=?, updated_at=? WHERE id=?").run(strategy, Date.now(), String(channel));
  invalidateChannels();
  return true;
}


function setAgentCostTier(channel, tier) {
  open();
  if (!["free", "low", "normal"].includes(tier)) return false;
  db.prepare("UPDATE agents SET cost_tier=?, updated_at=? WHERE id=?").run(tier, Date.now(), String(channel));
  return true;
}

let channelsMemo = null;
function invalidateChannels() { channelsMemo = null; }

function channelList() {
  if (channelsMemo) return channelsMemo;
  open();
  const out = CHANNELS.map((c) => ({ id: c.id, display: c.display, domain: c.domain, kind: "builtin", enabled: true }));
  for (const r of db.prepare("SELECT * FROM agents ORDER BY rowid").all()) {
    if (BUILTIN_IDS.has(r.id) || r.kind === "builtin" || !r.enabled) continue;
    out.push(providerChannelView(r));
  }
  channelsMemo = out;
  return out;
}

function channelDisplay(id) {
  const k = String(id);
  const hit = channelList().find((c) => c.id === k);
  if (hit) return hit.display || k;
  const p = getProvider(k);
  return (p && p.display) || k;
}

function providerChannelView(r) {
  return {
    id: r.id,
    display: r.display || r.id,
    domain: r.domain || "",
    kind: r.kind,
    enabled: !!r.enabled,
    baseUrl: r.base_url || "",
    models: parseModelsJson(r.models_json),
    extraHeaders: parseJsonMap(r.extra_headers, r.id, "extra_headers"),
    extraBody: parseJsonMap(r.extra_body, r.id, "extra_body"),
    updatedAt: r.updated_at || 0,
  };
}

function parseModelsJson(raw) {
  try {
    const a = JSON.parse(raw || "[]");
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

function parseJsonMap(raw, id, col) {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw);
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch {
    console.warn(`[proxy.store] agents.${col} 不是合法 JSON 对象（渠道 ${id}），按空处理`);
    return {};
  }
}

function listProviders() {
  open();
  return db
    .prepare("SELECT * FROM agents WHERE kind != 'builtin' ORDER BY rowid")
    .all()
    .filter((r) => !BUILTIN_IDS.has(r.id))
    .map(providerChannelView);
}

function getProvider(id) {
  open();
  const r = db.prepare("SELECT * FROM agents WHERE id = ?").get(String(id));
  if (!r || BUILTIN_IDS.has(r.id) || r.kind === "builtin") return null;
  return providerChannelView(r);
}

function isBuiltinChannel(id) { return BUILTIN_IDS.has(String(id)); }

function saveProvider(p) {
  open();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agents (id, display, domain, pool_strategy, updated_at, kind, base_url, models_json, extra_headers, extra_body, enabled)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET display=excluded.display, domain=excluded.domain,
       pool_strategy=excluded.pool_strategy, updated_at=excluded.updated_at, kind=excluded.kind,
       base_url=excluded.base_url, models_json=excluded.models_json,
       extra_headers=excluded.extra_headers, extra_body=excluded.extra_body, enabled=excluded.enabled`
  ).run(
    String(p.id),
    String(p.display || p.id).slice(0, 64),
    String(p.domain || ""),
    ["expire_first", "credit_first", "round_robin"].includes(p.poolStrategy) ? p.poolStrategy : "round_robin",
    now,
    String(p.kind),
    String(p.baseUrl || ""),
    JSON.stringify(Array.isArray(p.models) ? p.models : []),
    JSON.stringify(p.extraHeaders && typeof p.extraHeaders === "object" ? p.extraHeaders : {}),
    JSON.stringify(p.extraBody && typeof p.extraBody === "object" ? p.extraBody : {}),
    p.enabled === false ? 0 : 1
  );
  invalidateChannels();
  return getProvider(p.id);
}

function deleteProvider(id) {
  open();
  if (!getProvider(id)) return false;
  for (const acc of db.prepare("SELECT id FROM accounts WHERE channel = ?").all(String(id))) removeAccount(acc.id);
  const n = db.prepare("DELETE FROM agents WHERE id = ?").run(String(id)).changes;
  invalidateChannels();
  return n > 0;
}

const usableCache = new Map();
function tokenUsable(r) {
  if (!r.token_enc) return false;
  const hit = usableCache.get(r.token_enc);
  if (hit !== undefined) return hit;
  if (usableCache.size > 512) usableCache.clear();
  let ok = false;
  try {
    ok = !!config.decryptSecret(r.token_enc);
  } catch {
    ok = false;
  }
  usableCache.set(r.token_enc, ok);
  return ok;
}

function accountView(r) {
  const meta = parseMeta(r.meta);

  let status = r.status;
  let coolUntil = r.cool_until;
  let coolReason = r.cool_reason || "";
  let lastError = meta.lastError || null;
  if (status === "cooling" && coolUntil && coolUntil <= Date.now()) {
    status = "online";
    coolUntil = 0;
    coolReason = "";
    lastError = null;
    const nextMeta = { ...meta };
    delete nextMeta.lastError;
    updateAccount(r.id, { status, coolUntil, coolReason, meta: nextMeta, _replaceMeta: true });
  }
  return {
    id: r.id,
    channel: r.channel,
    uid: r.uid,
    name: r.name,
    status,
    credits: r.credits,
    creditsAt: r.credits_at,
    expiresAt: r.expires_at,
    coolUntil,
    coolReason,

    lastError,

    checkin: meta.checkin && typeof meta.checkin === "object" ? meta.checkin : null,

    onboardingGrants: meta.onboardingGrants && typeof meta.onboardingGrants === "object" ? meta.onboardingGrants : null,

    note: typeof meta.note === "string" ? meta.note : "",
    source: r.source,
    lastUsed: r.last_used,
    todayReq: r.today_day === dayStr() ? r.today_req : 0,
    todayTokens: r.today_day === dayStr() ? r.today_tokens : 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at || Math.max(r.credits_at || 0, r.last_used || 0, r.created_at || 0),

    tokenAt: r.token_at || 0,
    hasToken: tokenUsable(r),
    domain: meta.domain || "",
    enterpriseId: meta.enterpriseId || "",
    meta,
  };
}

function parseMeta(raw) {
  try {
    const m = JSON.parse(raw || "{}");
    return m && typeof m === "object" && !Array.isArray(m) ? m : {};
  } catch {
    return {};
  }
}

function listAccounts(channel) {
  open();
  const rows = channel
    ? db.prepare("SELECT * FROM accounts WHERE channel = ? ORDER BY created_at").all(String(channel))
    : db.prepare("SELECT * FROM accounts ORDER BY channel, created_at").all();
  return rows.map(accountView);
}

function accountRows(channel) {
  open();
  return channel
    ? db.prepare("SELECT * FROM accounts WHERE channel = ? ORDER BY created_at").all(String(channel))
    : db.prepare("SELECT * FROM accounts ORDER BY channel, created_at").all();
}

function getAccount(id) {
  open();
  const r = db.prepare("SELECT * FROM accounts WHERE id = ?").get(String(id));
  return r || null;
}

function accountSecrets(r) {
  const meta = parseMeta(r && r.meta);

  if (meta && meta.msCookie) meta.msCookie = config.decryptSecret(meta.msCookie);
  return {
    token: config.decryptSecret(r.token_enc),
    refreshToken: config.decryptSecret(r.refresh_enc),
    meta,
  };
}

function addAccount({ channel, uid, name, token, refreshToken, source, expiresAt, meta, updatedAt, tokenAt }) {
  open();
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO accounts (id, channel, uid, name, token_enc, refresh_enc, status, credits, credits_at, expires_at, cool_until, source, last_used, today_day, today_req, today_tokens, created_at, updated_at, token_at, meta)
     VALUES (?,?,?,?,?,?, 'online', 0, 0, ?, 0, ?, 0, ?, 0, 0, ?, ?, ?, ?)`
  ).run(
    id,
    String(channel),
    String(uid || ""),
    String(name || "").slice(0, 64) || (uid ? `账号 ${String(uid).slice(-6)}` : "未命名账号"),
    config.encryptSecret(token || ""),
    config.encryptSecret(refreshToken || ""),
    Math.max(0, Number(expiresAt) || 0),
    String(source || "paste"),
    dayStr(),
    now,
    Math.max(0, Number(updatedAt) || now),

    Math.max(0, Number(tokenAt) || Number(updatedAt) || now),
    meta && typeof meta === "object" ? JSON.stringify(meta) : ""
  );
  return id;
}

const META_SENSITIVE_RE = /token|secret|password|apikey|api[-_]key|jwt|credential|cookie|session/i;

function protectMetaSecrets(meta, canEncrypt, strict) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return { value: meta, dropped: false, migrated: false };
  const out = {};
  let dropped = false;
  let migrated = false;
  for (const [k, v] of Object.entries(meta)) {
    if (META_SENSITIVE_RE.test(k)) {
      if (typeof v === "string" && v) {
        if (config.isEncrypted(v)) {
          out[k] = v;
        } else if (canEncrypt) {
          out[k] = config.encryptSecret(v);
          migrated = true;
        } else if (!strict) {
          out[k] = v;
        } else {
          dropped = true;
        }
      } else if (v && typeof v === "object") {
        const nested = protectMetaSecrets(v, canEncrypt, strict);
        if (nested.dropped) dropped = true;
        if (nested.migrated) migrated = true;
        if (!nested.dropped || Object.keys(nested.value || {}).length) out[k] = nested.value;
      } else {
        out[k] = v;
      }
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      const nested = protectMetaSecrets(v, canEncrypt, strict);
      if (nested.dropped) dropped = true;
      if (nested.migrated) migrated = true;
      out[k] = nested.value;
    } else {
      out[k] = v;
    }
  }
  return { value: out, dropped, migrated };
}

function stripSensitiveMeta(meta) {
  const status = config.secureStorageStatus();
  return protectMetaSecrets(meta, !!status.encrypted, !!(status.policy && status.policy.failClosed)).value;
}

function migrateCredentialsAtRest() {
  const status = config.secureStorageStatus();
  const canEncrypt = !!status.encrypted;
  const strict = !!(status.policy && status.policy.failClosed);
  if (!canEncrypt && !strict) return;

  for (const row of db.prepare("SELECT id, token_enc, refresh_enc, meta, status, cool_reason FROM accounts").all()) {
    let token = row.token_enc || "";
    let refresh = row.refresh_enc || "";
    let changed = false;
    let dropped = false;
    if (token && !config.isEncrypted(token)) {
      token = canEncrypt ? config.encryptSecret(token) : "";
      dropped = !canEncrypt;
      changed = true;
    }
    if (refresh && !config.isEncrypted(refresh)) {
      refresh = canEncrypt ? config.encryptSecret(refresh) : "";
      dropped = dropped || !canEncrypt;
      changed = true;
    }
    const meta = parseMeta(row.meta);
    const protectedMeta = protectMetaSecrets(meta, canEncrypt, strict);
    if (protectedMeta.dropped || protectedMeta.migrated) {
      changed = true;
      dropped = dropped || protectedMeta.dropped;
    }
    if (!changed) continue;
    if (dropped) {
      db.prepare("UPDATE accounts SET token_enc=?, refresh_enc=?, meta=?, status=?, cool_reason=? WHERE id=?").run(
        token,
        refresh,
        JSON.stringify(protectedMeta.value || {}),
        row.status === "online" ? "relogin" : row.status,
        "安全存储不可用，历史明文凭据已清除，请重新登录",
        row.id
      );
    } else {
      db.prepare("UPDATE accounts SET token_enc=?, refresh_enc=?, meta=? WHERE id=?").run(
        token,
        refresh,
        JSON.stringify(protectedMeta.value || {}),
        row.id
      );
    }
  }

  for (const row of db.prepare("SELECT id, key_enc FROM keys WHERE key_enc <> ''").all()) {
    if (config.isEncrypted(row.key_enc)) continue;
    db.prepare("UPDATE keys SET key_enc=? WHERE id=?").run(canEncrypt ? config.encryptSecret(row.key_enc) : "", row.id);
  }
}

function updateAccount(id, patch) {
  open();
  const cur = getAccount(id);
  if (!cur) return false;
  const sets = [];
  const vals = [];
  const put = (col, val) => { sets.push(`${col}=?`); vals.push(val); };

  const editClock = {};
  if (patch.name != null) {
    const next = String(patch.name).slice(0, 64);
    put("name", next);


    if (patch.renamedAt != null) editClock.renamedAt = Number(patch.renamedAt) || 0;
    else if (next !== cur.name) editClock.renamedAt = Date.now();
  }
  if (patch.status != null) put("status", String(patch.status));

  if (patch.credits != null) put("credits", Number(patch.credits) < -1 ? 0 : Math.round((Number(patch.credits) || 0) * 100) / 100);
  if (patch.creditsAt != null) put("credits_at", Number(patch.creditsAt) || 0);
  if (patch.expiresAt != null) put("expires_at", Math.max(0, Number(patch.expiresAt) || 0));
  if (patch.coolUntil != null) put("cool_until", Math.max(0, Number(patch.coolUntil) || 0));
  if (patch.coolReason != null) put("cool_reason", String(patch.coolReason));
  if (patch.lastUsed != null) put("last_used", Number(patch.lastUsed) || 0);
  if (patch.token != null) put("token_enc", config.encryptSecret(patch.token));
  if (patch.refreshToken != null) put("refresh_enc", config.encryptSecret(patch.refreshToken));

  if (patch.tokenAt != null) put("token_at", Math.max(0, Number(patch.tokenAt) || 0));
  else if (patch.token != null || patch.refreshToken != null) {
    const nextTok = patch.token != null ? String(patch.token) : config.decryptSecret(cur.token_enc);
    const nextRef = patch.refreshToken != null ? String(patch.refreshToken) : config.decryptSecret(cur.refresh_enc);
    if (nextTok !== config.decryptSecret(cur.token_enc) || nextRef !== config.decryptSecret(cur.refresh_enc)) {
      put("token_at", Date.now());
    }
  }

  const metaIn = patch.meta && typeof patch.meta === "object" && (patch._replaceMeta === true || Object.keys(patch.meta).length) ? patch.meta : null;
  if (metaIn || Object.keys(editClock).length) {
    put("meta", JSON.stringify(stripSensitiveMeta({ ...(metaIn || parseMeta(cur.meta)), ...editClock })));
  }

  const nextUpdatedAt = patch.updatedAt != null ? Number(patch.updatedAt) : Date.now();
  put("updated_at", nextUpdatedAt);
  if (!sets.length) return true;
  vals.push(cur.id);
  db.prepare(`UPDATE accounts SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
  return true;
}

function noteError(id, message) {
  const msg = redact(String(message || "").trim());
  if (!id || !msg) return;
  open();
  const cur = getAccount(id);
  if (!cur) return;
  const meta = { ...parseMeta(cur.meta), lastError: { at: Date.now(), message: msg.slice(0, 400) } };
  updateAccount(id, { meta });
}


function clearError(id) {
  if (!id) return;
  open();
  const cur = getAccount(id);
  if (!cur) return;
  const meta = parseMeta(cur.meta);
  if (!("lastError" in meta)) return;
  delete meta.lastError;
  updateAccount(id, { meta, _replaceMeta: true });
}

function noteAccount(id, note) {
  if (!id) return false;
  open();
  const cur = getAccount(id);
  if (!cur) return false;
  const meta = { ...parseMeta(cur.meta) };
  const text = String(note || "").trim().slice(0, 200);


  if ((typeof meta.note === "string" ? meta.note : "") === text) return true;


  meta.note = text;

  meta.noteAt = Date.now();
  updateAccount(id, { meta });
  return true;
}

function noteCheckin(id, result, action) {
  if (!id) return;
  open();
  const cur = getAccount(id);
  if (!cur) return;
  const r = result || {};
  const meta = {
    ...parseMeta(cur.meta),
    checkin: {
      day: dayStr(),
      at: Date.now(),
      action: action === "trial" ? "trial" : "checkin",
      ok: r.ok === true,
      already: r.already === true,
      unavailable: r.unavailable === true,
      needCaptcha: r.needCaptcha === true,
      deviceBurned: r.deviceBurned === true,
      credit: Number(r.credit || 0) || 0,
      streakDays: Number(r.streakDays || 0) || 0,
      message: String(r.message || "").slice(0, 400),
    },
  };
  updateAccount(id, { meta });
}

function noteOnboardingGrant(id, settled) {
  if (!id || !settled || typeof settled !== "object") return;
  open();
  const cur = getAccount(id);
  if (!cur) return;
  const meta = { ...parseMeta(cur.meta) };
  const ledger = meta.onboardingGrants && typeof meta.onboardingGrants === "object" ? meta.onboardingGrants : {};
  meta.onboardingGrants = { ...ledger, ...settled };
  updateAccount(id, { meta });
}

function insertOpLog(row) {
  open();
  db.prepare("INSERT INTO op_logs (ts, level, op, message, channel, target, detail) VALUES (?,?,?,?,?,?,?)").run(
    Date.now(),
    String(row.level || "info"),
    String(row.op || "").slice(0, 32),
    String(row.message || "").slice(0, 500),
    String(row.channel || "").slice(0, 32),
    String(row.target || "").slice(0, 120),
    String(row.detail || "").slice(0, 1000)
  );
}


function opLogWhere(filter) {
  const where = [];
  const vals = [];
  if (Number(filter.from) > 0) { where.push("ts >= ?"); vals.push(Number(filter.from)); }
  if (Number(filter.to) > 0) { where.push("ts <= ?"); vals.push(Number(filter.to)); }
  if (filter.level) { where.push("level = ?"); vals.push(String(filter.level)); }
  if (filter.op) { where.push("op = ?"); vals.push(String(filter.op)); }
  return { clause: where.length ? ` WHERE ${where.join(" AND ")}` : "", vals };
}


function listOpLogs(filter) {
  open();
  const { clause, vals } = opLogWhere(filter || {});
  const total = db.prepare(`SELECT COUNT(*) AS n FROM op_logs${clause}`).get(...vals).n;
  const rows = db.prepare(`SELECT * FROM op_logs${clause} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`).all(
    ...vals,
    Math.max(1, Math.min(200, Number(filter.limit) || 50)),
    Math.max(0, Number(filter.offset) || 0)
  );
  return { rows, total };
}


function listOpLogOps() {
  open();
  return db.prepare("SELECT DISTINCT op FROM op_logs ORDER BY op").all().map((r) => r.op).filter(Boolean);
}


function exportOpLogRows(filter) {
  open();
  const { clause, vals } = opLogWhere(filter || {});
  return db.prepare(`SELECT * FROM op_logs${clause} ORDER BY ts DESC, id DESC LIMIT 20000`).all(...vals);
}


function bumpAccountUsage(id, tokens) {
  open();
  const cur = getAccount(id);
  if (!cur) return;
  const today = dayStr();
  const sameDay = cur.today_day === today;
  db.prepare("UPDATE accounts SET today_day=?, today_req=?, today_tokens=?, last_used=? WHERE id=?").run(
    today,
    sameDay ? cur.today_req + 1 : 1,
    sameDay ? cur.today_tokens + (tokens || 0) : (tokens || 0),
    Date.now(),
    id
  );
}

function removeAccount(id) {
  open();
  db.prepare("DELETE FROM credits_history WHERE account_id = ?").run(String(id));
  db.prepare("DELETE FROM model_cooldowns WHERE acc_id = ?").run(String(id));
  db.prepare("DELETE FROM credit_packages WHERE account_id = ?").run(String(id));
  return db.prepare("DELETE FROM accounts WHERE id = ?").run(String(id)).changes > 0;
}

function snapshotCredits(channel, accountId, credits, expiresAt) {
  open();
  db.prepare(
    `INSERT INTO credits_history (channel, account_id, day, credits, expires_at) VALUES (?,?,?,?,?)
     ON CONFLICT(channel, account_id, day) DO UPDATE SET credits=excluded.credits, expires_at=excluded.expires_at`

  ).run(String(channel), String(accountId), dayStr(), Math.max(0, Math.round((Number(credits) || 0) * 100) / 100), Math.max(0, Number(expiresAt) || 0));
}

function normPackageRow(p, i) {
  const n = (v) => {
    const x = Number(v);
    if (!Number.isFinite(x)) return 0;
    return x < -1 ? 0 : Math.round(x);
  };
  return {
    code: String((p && p.code) || "").slice(0, 128),
    name: String((p && p.name) || "").slice(0, 128),
    total: n(p && p.total),
    used: n(p && p.used),
    remaining: n(p && p.remaining),
    expiresAt: Math.max(0, Number(p && p.expiresAt) || 0),
    ord: Number.isFinite(Number(p && p.ord)) ? Math.round(Number(p.ord)) : i,
  };
}

function setCreditPackages(accountId, channel, packages) {
  open();
  const id = String(accountId || "");
  if (!id) return;
  const list = Array.isArray(packages) ? packages : [];
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM credit_packages WHERE account_id = ?").run(id);
    const ins = db.prepare(
      `INSERT INTO credit_packages (account_id, channel, code, name, total, used, remaining, expires_at, ord)
       VALUES (?,?,?,?,?,?,?,?,?)`
    );
    list.forEach((p, i) => {
      const r = normPackageRow(p, i);
      ins.run(id, String(channel || ""), r.code, r.name, r.total, r.used, r.remaining, r.expiresAt, r.ord);
    });
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch {   }
    throw e;
  }
}


function packageView(r) {
  return { code: r.code, name: r.name, total: r.total, used: r.used, remaining: r.remaining, expiresAt: r.expires_at };
}

function listCreditPackages(accountId) {
  open();
  const rows = db.prepare("SELECT * FROM credit_packages WHERE account_id = ? ORDER BY ord, rowid").all(String(accountId || ""));
  return rows.map(packageView);
}

function listAllCreditPackages() {
  open();
  const rows = db.prepare("SELECT * FROM credit_packages ORDER BY ord, rowid").all();
  const byAccount = new Map();
  for (const r of rows) {
    const list = byAccount.get(r.account_id);
    if (list) list.push(packageView(r));
    else byAccount.set(r.account_id, [packageView(r)]);
  }
  return byAccount;
}

function insertUsage(row) {
  open();
  db.prepare(
    `INSERT INTO usage_requests (ts, req_id, key_id, key_name, channel, account_id, account_name, model, prompt_tokens, completion_tokens, cache_read_tokens, cache_creation_tokens, ttft_ms, latency_ms, status, error)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    row.ts || Date.now(),
    row.reqId || "",
    row.keyId || "",
    row.keyName || "",
    row.channel || "",
    row.accountId || "",
    row.accountName || "",
    row.model || "",
    row.promptTokens || 0,
    row.completionTokens || 0,
    row.cacheReadTokens || 0,
    row.cacheCreationTokens || 0,
    row.ttftMs || 0,
    row.latencyMs || 0,
    row.status || 0,
    String(row.error || "").slice(0, 300)
  );
}


function statsToday() {
  open();
  const r = db.prepare(
    `SELECT COUNT(*) AS req, SUM(prompt_tokens + completion_tokens) AS tokens,
            SUM(CASE WHEN status >= 200 AND status < 300 THEN 1 ELSE 0 END) AS ok,
            AVG(CASE WHEN ttft_ms > 0 THEN ttft_ms END) AS ttft
     FROM usage_requests WHERE ts >= ?`
  ).get(dayStartMs());
  return {
    req: r.req || 0,
    tokens: r.tokens || 0,
    successRate: r.req ? Math.round(((r.ok || 0) / r.req) * 1000) / 10 : 100,
    ttftAvg: Math.round(r.ttft || 0),
  };
}


function statsTrend(days) {
  open();
  const n = Math.min(90, Math.max(1, days || 7));
  const from = dayStartMs() - (n - 1) * 86400000;
  const rows = db.prepare(
    `SELECT strftime('%Y-%m-%d', ts / 1000, 'unixepoch', 'localtime') AS day,
            COUNT(*) AS req,
            SUM(prompt_tokens + completion_tokens) AS tokens
     FROM usage_requests
     WHERE ts >= ?
     GROUP BY day`
  ).all(from);
  const buckets = new Map();
  for (let i = 0; i < n; i++) buckets.set(dayStr(from + i * 86400000), { req: 0, tokens: 0 });
  for (const r of rows) {
    if (r && r.day && buckets.has(r.day)) {
      buckets.set(r.day, { req: Number(r.req) || 0, tokens: Number(r.tokens) || 0 });
    }
  }
  return [...buckets.entries()].map(([day, v]) => ({ day, req: v.req, tokens: v.tokens }));
}


function statsTop(dim, days) {
  open();
  const col = { channel: "channel", model: "model", key: "key_name", account: "account_name" }[dim] || "channel";
  const from = dayStartMs() - (Math.min(90, Math.max(1, days || 7)) - 1) * 86400000;
  return db.prepare(
    `SELECT ${col} AS name, COUNT(*) AS req, SUM(prompt_tokens + completion_tokens) AS tokens
     FROM usage_requests WHERE ts >= ? AND ${col} != '' GROUP BY ${col} ORDER BY req DESC LIMIT 10`
  ).all(from);
}

const DAY_MS = 86400000;
const MAX_RANGE_DAYS = 366;


function normRange(from, to) {
  const now = Date.now();
  let f = Number(from);
  let t = Number(to);
  if (!Number.isFinite(t) || t <= 0) t = now;
  if (!Number.isFinite(f) || f <= 0) f = t - 7 * DAY_MS;
  if (t < f) { const tmp = f; f = t; t = tmp; }
  if (t - f > MAX_RANGE_DAYS * DAY_MS) f = t - MAX_RANGE_DAYS * DAY_MS;
  return { from: Math.round(f), to: Math.round(t) };
}


function pickGranularity(from, to, g) {
  const span = to - from;
  if (g === "day") return "day";
  if (g === "hour") return span <= 7 * DAY_MS ? "hour" : "day";
  return span <= 2 * DAY_MS ? "hour" : "day";
}

function hourStr(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`;
}


const AGG_COLS = `
  COUNT(*) AS req,
  SUM(CASE WHEN status >= 200 AND status < 300 THEN 1 ELSE 0 END) AS ok,
  SUM(prompt_tokens) AS prompt_tokens,
  SUM(completion_tokens) AS completion_tokens,
  SUM(cache_read_tokens) AS cache_read_tokens,
  SUM(cache_creation_tokens) AS cache_creation_tokens,
  AVG(CASE WHEN ttft_ms > 0 THEN ttft_ms END) AS ttft,
  AVG(CASE WHEN latency_ms > 0 THEN latency_ms END) AS latency`;


function shapeAgg(r) {
  const req = Number(r && r.req) || 0;
  const ok = Number(r && r.ok) || 0;
  const p = Number(r && r.prompt_tokens) || 0;
  const c = Number(r && r.completion_tokens) || 0;
  return {
    req, ok, err: req - ok,
    successRate: req ? Math.round((ok / req) * 1000) / 10 : 0,
    promptTokens: p,
    completionTokens: c,
    cacheReadTokens: Number(r && r.cache_read_tokens) || 0,
    cacheCreationTokens: Number(r && r.cache_creation_tokens) || 0,
    tokens: p + c,
    ttftAvg: Math.round(Number(r && r.ttft) || 0),
    latencyAvg: Math.round(Number(r && r.latency) || 0),
  };
}


function statsTtftP50(from, to) {
  const c = db.prepare("SELECT COUNT(*) AS c FROM usage_requests WHERE ts >= ? AND ts <= ? AND ttft_ms > 0").get(from, to).c || 0;
  if (!c) return 0;
  const row = db.prepare(
    "SELECT ttft_ms AS v FROM usage_requests WHERE ts >= ? AND ts <= ? AND ttft_ms > 0 ORDER BY ttft_ms LIMIT 1 OFFSET ?"
  ).get(from, to, Math.floor((c - 1) / 2));
  return Math.round((row && row.v) || 0);
}


function statsSummary(from, to) {
  open();
  const r = db.prepare(
    `SELECT ${AGG_COLS},
            COUNT(DISTINCT NULLIF(channel, '')) AS channels,
            COUNT(DISTINCT NULLIF(model, '')) AS models,
            COUNT(DISTINCT NULLIF(key_id, '')) AS keys,
            COUNT(DISTINCT NULLIF(account_id, '')) AS accounts
     FROM usage_requests WHERE ts >= ? AND ts <= ?`
  ).get(from, to);
  const s = shapeAgg(r);
  return {
    req: s.req, ok: s.ok, err: s.err,

    successRate: s.req ? s.successRate : 100,
    promptTokens: s.promptTokens, completionTokens: s.completionTokens,
    cacheReadTokens: s.cacheReadTokens, cacheCreationTokens: s.cacheCreationTokens,
    totalTokens: s.tokens,
    ttftAvg: s.ttftAvg, ttftP50: statsTtftP50(from, to), latencyAvg: s.latencyAvg,
    channels: Number(r.channels) || 0, models: Number(r.models) || 0,
    keys: Number(r.keys) || 0, accounts: Number(r.accounts) || 0,
  };
}


function statsSeries(from, to, granularity) {
  open();
  const fmt = granularity === "hour" ? "%Y-%m-%d %H:00" : "%Y-%m-%d";
  const rows = db.prepare(
    `SELECT strftime('${fmt}', ts / 1000, 'unixepoch', 'localtime') AS k, ${AGG_COLS}
     FROM usage_requests WHERE ts >= ? AND ts <= ?
     GROUP BY k`
  ).all(from, to);
  const map = new Map();
  for (const r of rows) if (r && r.k) map.set(r.k, r);
  const out = [];
  if (granularity === "hour") {
    const start = new Date(from);
    start.setMinutes(0, 0, 0);
    for (let t = start.getTime(); t <= to; t += 3600000) {
      const k = hourStr(t);
      out.push({ t, label: k, ...shapeAgg(map.get(k)) });
    }
  } else {
    const start = new Date(from);
    start.setHours(0, 0, 0, 0);
    for (let t = start.getTime(); t <= to; t += DAY_MS) {
      const k = dayStr(t);
      out.push({ t, label: k, ...shapeAgg(map.get(k)) });
    }
  }
  return out;
}

const TOP_GROUP = {
  channel: {col: "channel"},
  model: {col: "model"},
  key: {col: "key_id", nameCol: "key_name"},
  account: {col: "account_id", nameCol: "account_name"},
};


function statsTopRich(dim, from, to, limit) {
  open();
  const g = TOP_GROUP[dim] || TOP_GROUP.channel;
  const n = Math.min(200, Math.max(1, Number(limit) || 50));
  const rows = db.prepare(
    `SELECT ${g.col} AS gid, MAX(ts) AS last_ts, ${g.nameCol || g.col} AS name, ${AGG_COLS}
     FROM usage_requests
     WHERE ts >= ?
       AND ts <= ?
       AND ${g.col} != ''
     GROUP BY ${g.col}
     ORDER BY req DESC LIMIT ?`
  ).all(from, to, n);

  const names = g.nameCol === "key_name" ? currentKeyNames()
    : g.nameCol === "account_name" ? currentAccountNames() : null;
  return rows.map((r) => ({id: r.gid, name: (names && names.get(r.gid)) || r.name || "", ...shapeAgg(r)}));
}

function statsKeys(from, to) {
  open();
  const rows = db.prepare(
    `SELECT key_id, MAX(ts) AS last_ts, key_name AS name, ${AGG_COLS}
     FROM usage_requests WHERE ts >= ? AND ts <= ? AND key_id != ''
     GROUP BY key_id ORDER BY req DESC LIMIT 100`
  ).all(from, to);
  const keyNames = currentKeyNames();
  return rows.map((r) => ({
    keyId: r.key_id,
    id: r.key_id,
    name: keyNames.get(r.key_id) || r.name || "",
    lastTs: Number(r.last_ts) || 0, ...shapeAgg(r)
  }));
}


function statsStatus(from, to) {
  open();
  const rows = db.prepare(
    `SELECT CASE
              WHEN status >= 200 AND status < 300 THEN 'ok'
              WHEN status >= 400 AND status < 500 THEN '4xx'
              WHEN status >= 500 THEN '5xx'
              ELSE 'other' END AS b,
            COUNT(*) AS c
     FROM usage_requests WHERE ts >= ? AND ts <= ? GROUP BY b`
  ).all(from, to);
  const m = { ok: 0, "4xx": 0, "5xx": 0, other: 0 };
  for (const r of rows) if (r && Object.prototype.hasOwnProperty.call(m, r.b)) m[r.b] = Number(r.c) || 0;
  return [
    { name: "成功 2xx", key: "ok", value: m.ok },
    { name: "客户端 4xx", key: "4xx", value: m["4xx"] },
    { name: "服务端 5xx", key: "5xx", value: m["5xx"] },
    { name: "无响应", key: "other", value: m.other },
  ];
}


function statsTokenMix(from, to) {
  open();
  const r = db.prepare(
    "SELECT SUM(prompt_tokens) AS p, SUM(completion_tokens) AS c FROM usage_requests WHERE ts >= ? AND ts <= ?"
  ).get(from, to);
  return [
    { name: "输入 Token", key: "prompt", value: Number(r.p) || 0 },
    { name: "输出 Token", key: "completion", value: Number(r.c) || 0 },
  ];
}


function likeArg(s) {
  return "%" + String(s).replace(/[\\%_]/g, (m) => "\\" + m) + "%";
}


function statusWhere(status) {
  if (status === "ok") return "status >= 200 AND status < 300";
  if (status === "4xx") return "status >= 400 AND status < 500";
  if (status === "5xx") return "status >= 500";
  if (status === "other") return "(status < 200 OR (status >= 300 AND status < 400))";
  return "";
}

function statsOverview(opts) {
  const o = opts || {};
  const { from, to } = normRange(o.from, o.to);
  const granularity = pickGranularity(from, to, o.granularity);
  return {
    range: { from, to, granularity },
    summary: statsSummary(from, to),
    series: statsSeries(from, to, granularity),
    tops: {
      channel: statsTopRich("channel", from, to),
      model: statsTopRich("model", from, to),
      key: statsTopRich("key", from, to),
      account: statsTopRich("account", from, to),
    },
    keys: statsKeys(from, to),
    status: statsStatus(from, to),
    tokenMix: statsTokenMix(from, to),
  };
}

function statsDetail(opts) {
  open();
  const o = opts || {};
  const size = Math.min(100, Math.max(5, o.pageSize || 20));
  const p = Math.max(1, o.page || 1);
  const where = [];
  const vals = [];
  const from = Number(o.from);
  const to = Number(o.to);
  if (Number.isFinite(from) && from > 0) { where.push("ts >= ?"); vals.push(Math.round(from)); }
  if (Number.isFinite(to) && to > 0) { where.push("ts <= ?"); vals.push(Math.round(to)); }
  if (o.channel) { where.push("channel = ?"); vals.push(o.channel); }
  if (o.keyId) { where.push("key_id = ?"); vals.push(o.keyId); }
  if (o.key) { where.push("(key_name LIKE ? ESCAPE '\\' OR key_id LIKE ? ESCAPE '\\')"); vals.push(likeArg(o.key), likeArg(o.key)); }
  if (o.model) { where.push("model LIKE ? ESCAPE '\\'"); vals.push(likeArg(o.model)); }
  const sw = statusWhere(o.status);
  if (sw) where.push(sw);
  const w = where.length ? "WHERE " + where.join(" AND ") : "";
  const total = db.prepare(`SELECT COUNT(*) AS c FROM usage_requests ${w}`).get(...vals).c;
  const agg = shapeAgg(db.prepare(`SELECT ${AGG_COLS} FROM usage_requests ${w}`).get(...vals));
  const rows = db.prepare(
    `SELECT * FROM usage_requests ${w} ORDER BY ts DESC LIMIT ? OFFSET ?`
  ).all(...vals, size, (p - 1) * size);
  const accNames = currentAccountNames();
  const keyNames = currentKeyNames();
  return {
    total, page: p, pageSize: size,
    agg: {
      req: agg.req, promptTokens: agg.promptTokens, completionTokens: agg.completionTokens,
      cacheReadTokens: agg.cacheReadTokens, cacheCreationTokens: agg.cacheCreationTokens, tokens: agg.tokens,
    },
    rows: rows.map((r) => usageView(r, accNames, keyNames)),
  };
}

function cleanupUsage(days, all) {
  open();
  if (all) {
    const r = db.prepare("DELETE FROM usage_requests").run();
    return { deleted: r.changes, cutoff: 0 };
  }
  const raw = Number(days);


  const n = Math.min(3650, Math.max(1, Math.round(Number.isFinite(raw) && raw > 0 ? raw : 90)));
  const cutoff = Date.now() - n * 86400000;
  const r = db.prepare("DELETE FROM usage_requests WHERE ts < ?").run(cutoff);
  return { deleted: r.changes, cutoff };
}

function recentRequests(limit) {
  open();
  const rows = db.prepare("SELECT * FROM usage_requests ORDER BY ts DESC LIMIT ?").all(Math.min(50, limit || 10));
  const accNames = currentAccountNames();
  const keyNames = currentKeyNames();
  return rows.map((r) => usageView(r, accNames, keyNames));
}

function usageView(r, accNames, keyNames) {
  return {
    id: r.id, ts: r.ts, reqId: r.req_id, keyId: r.key_id,


    keyName: (keyNames && keyNames.get(r.key_id)) || r.key_name,
    channel: r.channel, accountId: r.account_id,


    accountName: (accNames && accNames.get(r.account_id)) || r.account_name,
    model: r.model,
    promptTokens: r.prompt_tokens, completionTokens: r.completion_tokens,
    cacheReadTokens: r.cache_read_tokens || 0, cacheCreationTokens: r.cache_creation_tokens || 0,
    ttftMs: r.ttft_ms, latencyMs: r.latency_ms, status: r.status, error: r.error,
  };
}

function currentAccountNames() {
  const m = new Map();
  for (const r of db.prepare("SELECT id, name FROM accounts").all()) m.set(r.id, r.name);
  return m;
}

function currentKeyNames() {
  const m = new Map();
  for (const r of db.prepare("SELECT id, name FROM keys").all()) m.set(r.id, r.name);
  return m;
}


function close() {
  if (db) {
    try { db.close(); } catch {   }
    db = null;
  }
}

function listModelCooldowns() {
  open();
  db.prepare("DELETE FROM model_cooldowns WHERE until <= ?").run(Date.now());
  return db.prepare("SELECT acc_id AS accId, model, until, reason FROM model_cooldowns").all();
}

function upsertModelCooldown(accId, model, until, reason) {
  open();
  db.prepare(
    "INSERT INTO model_cooldowns (acc_id, model, until, reason) VALUES (?,?,?,?) ON CONFLICT(acc_id, model) DO UPDATE SET until = excluded.until, reason = excluded.reason"
  ).run(String(accId), String(model).toLowerCase(), Math.max(0, Number(until) || 0), String(reason || "").slice(0, 200));
}

function deleteModelCooldowns(accId, model) {
  open();
  if (model) db.prepare("DELETE FROM model_cooldowns WHERE acc_id = ? AND model = ?").run(String(accId), String(model).toLowerCase());
  else db.prepare("DELETE FROM model_cooldowns WHERE acc_id = ?").run(String(accId));
}

function vacuumInto(target) {
  open();
  db.exec(`VACUUM INTO '${String(target).replace(/'/g, "''")}'`);
}

module.exports = {
  vacuumInto,
  open, close, proxyDir, dayStr, dayStartMs,
  driver: () => driver,
  CHANNELS,
  QODER_INTL_ENABLED,
  AUTOCLAW_INTL_ENABLED,
  isBuiltinChannel,
  channelList, invalidateChannels,
  channelDisplay,
  listProviders, getProvider, saveProvider, deleteProvider, accountRows,
  createKey, importKey, countKeys, listKeys, findKeyBySecret, updateKey, deleteKey, keyTodayReq,
  validateKeyParams,
  listAgents, setPoolStrategy, setAgentCostTier,
  listAccounts, getAccount, accountView, accountSecrets, addAccount, updateAccount, bumpAccountUsage, removeAccount, noteError, clearError, noteCheckin, noteOnboardingGrant, noteAccount,
  setCreditPackages, listCreditPackages, listAllCreditPackages,
  insertOpLog, listOpLogs, listOpLogOps, exportOpLogRows,
  listModelCooldowns, upsertModelCooldown, deleteModelCooldowns,
  snapshotCredits,
  insertUsage, statsToday, statsTrend, statsTop, statsDetail, recentRequests,
  normRange, pickGranularity, statsOverview, statsSummary, statsSeries, statsTopRich,
  statsKeys, statsStatus, statsTokenMix,
  cleanupUsage, setUsageRetention,
};
