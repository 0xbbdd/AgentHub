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
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const config = require("./sync-config.cjs");

let _db = null;

const SCHEMA_VERSION = 10;


const MIN_VALID_TS = 1577836800000;

const MAX_FUTURE_MS = 48 * 60 * 60 * 1000;

function isValidTs(ts) {
  return Number.isFinite(ts) && ts > MIN_VALID_TS && ts <= Date.now() + MAX_FUTURE_MS;
}

const _aggCache = new Map();


function _cached(key, compute) {
  if (_aggCache.has(key)) {
    return structuredClone(_aggCache.get(key));
  }
  const v = compute();
  _aggCache.set(key, structuredClone(v));
  return v;
}

function _invalidateAggCache() {
  _aggCache.clear();
}


function get() {
  if (_db) return _db;
  let opened;
  try {
    opened = new DatabaseSync(config.dbPath());
    opened.exec("PRAGMA journal_mode = WAL");
    opened.exec("PRAGMA synchronous = NORMAL");


    opened.exec("PRAGMA mmap_size = 134217728");
    opened.exec("PRAGMA cache_size = -32768");
    opened.exec("PRAGMA temp_store = MEMORY");
    init(opened);
  } catch (e) {


    try { if (opened) opened.close(); } catch {   }
    throw e;
  }
  _db = opened;
  return _db;
}

function checkpoint() {
  if (!_db) return;
  try { _db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch {   }
}

function close() {
  if (!_db) return;
  try { _db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch {   }
  try { _db.close(); } catch {   }
  _db = null;


  _invalidateAggCache();
}

const RECORD_COST_VIEW_SQL = `
    CREATE VIEW IF NOT EXISTS v_record_cost AS
    SELECT r.*,
      ( COALESCE(mp.input_per_m, 0)      * (r.input_tokens - r.cache_read_tokens)
      + COALESCE(mp.cache_read_per_m, 0) * r.cache_read_tokens
      + COALESCE(mp.cache_write_per_m, 0)* r.cache_creation_tokens
      + COALESCE(mp.output_per_m, 0)     * (r.output_tokens + r.reasoning_tokens)
      ) / 1000000.0 AS cost_native,
      mp.currency AS cost_currency,
      mp.id AS price_id
    FROM usage_record r
    LEFT JOIN model_price mp ON mp.id = (
      -- SQLite 子查询的 ORDER BY 不允许引用外层别名（WHERE 可以），供应商可匹配优先级
      -- 先在内层 SELECT 算成排序键（sr=来源、pm=供应商可匹配、ef=生效时间），外层只排派生列
      SELECT id FROM (
        SELECT p.id AS id,
               -- 来源优先级：手动 > New API > 远程 > 内置（必须与 listCurrentPrices 的排序键一致，
               -- 否则「价格表显示的那行」与「实际计费的那行」会分叉）
               CASE COALESCE(p.source, 'manual')
                 WHEN 'manual' THEN 0 WHEN 'newapi' THEN 1 WHEN 'remote' THEN 2 ELSE 3 END AS sr,
               CASE WHEN p.provider_id IS NOT NULL AND p.provider_id = r.provider_id THEN 2
                    WHEN p.provider_id IS NULL THEN 1 ELSE 0 END AS pm,
               p.effective_from AS ef
        FROM model_price p
        WHERE p.model_id = COALESCE((SELECT target_model_id FROM model_alias WHERE alias = r.model_id), r.model_id)
          AND (p.provider_id IS NULL OR p.provider_id = r.provider_id
               OR EXISTS (SELECT 1 FROM model_alias WHERE alias = r.model_id))
          AND (EXISTS (SELECT 1 FROM model_alias WHERE alias = r.model_id) OR p.effective_from <= r.started_at)
          AND (p.effective_to IS NULL OR p.effective_to > r.started_at)
      ) ORDER BY sr, pm DESC, ef DESC LIMIT 1
    );
  `;

function init(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_record (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        device_name TEXT NOT NULL,
        source TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        variant TEXT,
        task_type TEXT,
        session_id TEXT,
        agent TEXT,
        mode TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        credits REAL,                           -- 额度点（Qoder 官方模型按 credits 计量，token 全 0；其余源为 NULL）
        started_at INTEGER NOT NULL,
        completed_at INTEGER,
        duration_ms INTEGER,
        status TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_record_device ON usage_record(device_id);
    CREATE INDEX IF NOT EXISTS idx_record_started ON usage_record(started_at);
    CREATE INDEX IF NOT EXISTS idx_record_model ON usage_record(model_id);
    CREATE INDEX IF NOT EXISTS idx_record_source ON usage_record(source);
    CREATE INDEX IF NOT EXISTS idx_record_source_started ON usage_record(source, started_at);
    -- 覆盖索引 idx_record_cover 引用 credits 列，统一起见挪到迁移块之后创建（旧库迁移路径可能缺该列）

    CREATE TABLE IF NOT EXISTS checkpoint (
        source TEXT PRIMARY KEY,
        anchor INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS device_meta (
        device_id TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        source TEXT NOT NULL,
        last_sync_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS sync_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        time INTEGER NOT NULL,
        kind TEXT NOT NULL,
        level TEXT NOT NULL,
        message TEXT NOT NULL,
        detail TEXT
    );

    -- 模型价格（时段版本化）：改价 = 关闭现行段 + 插入新段，历史段永久保留
    -- source 三层来源：manual=手动（最高）| remote=远程拉取 | builtin=内置种子（兜底）
    CREATE TABLE IF NOT EXISTS model_price (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id TEXT,                       -- NULL = 不限供应商（通配）
        model_id TEXT NOT NULL,
        input_per_m REAL NOT NULL DEFAULT 0,    -- 单价：元（$）/ 百万 token
        output_per_m REAL NOT NULL DEFAULT 0,
        cache_read_per_m REAL NOT NULL DEFAULT 0,
        cache_write_per_m REAL NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'CNY',
        effective_from INTEGER NOT NULL,        -- epoch ms（含），生效起
        effective_to INTEGER,                   -- epoch ms（不含）；NULL = 至今
        updated_at INTEGER NOT NULL,
        updated_by TEXT,
        source TEXT NOT NULL DEFAULT 'manual'
    );
    CREATE INDEX IF NOT EXISTS idx_price_lookup ON model_price(model_id, effective_from);

    -- 模型别名（归并计费）：用量里出现的变体模型名 → 按目标模型的价格匹配链计费
    -- （deepseek-flash / sn-glm-5-3-flash 这类渠道变体归入已配置模型，避免逐个补价）
    CREATE TABLE IF NOT EXISTS model_alias (
        alias TEXT PRIMARY KEY,                 -- 用量记录中的模型名（归并来源）
        target_model_id TEXT NOT NULL           -- 归并目标：按目标模型的现行价格版本计费
    );
  `);


  const row = db.prepare("PRAGMA user_version").get();
  const current = row && Number(row.user_version) ? Number(row.user_version) : 0;
  if (current < SCHEMA_VERSION) {

    if (current < 2) {
      const n = db.prepare("SELECT COUNT(*) AS c FROM model_price").get().c;
      if (!n) seedDefaultPrices(db);
    }


    if (current < 3) {
      const cols = db.prepare("PRAGMA table_info(model_price)").all().map((c) => c.name);
      if (!cols.includes("source")) {
        db.exec("ALTER TABLE model_price ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
      }
      db.exec("UPDATE model_price SET source = 'builtin' WHERE updated_by = '内置默认'");
      db.exec("DROP INDEX IF EXISTS idx_price_period");
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_price_period ON model_price(COALESCE(provider_id, ''), model_id, source, effective_from)");
    }

    if (current < 4) {
      const cols = db.prepare("PRAGMA table_info(usage_record)").all().map((c) => c.name);
      if (!cols.includes("credits")) {
        db.exec("ALTER TABLE usage_record ADD COLUMN credits REAL");
      }
    }

    if (current < 5) {
      db.exec("DROP VIEW IF EXISTS v_record_cost");
      db.exec(RECORD_COST_VIEW_SQL);
    }


    if (current < 6) {
      db.exec("DROP VIEW IF EXISTS v_record_cost");
      db.exec(RECORD_COST_VIEW_SQL);
    }

    if (current < 7) {
      db.exec("DROP VIEW IF EXISTS v_record_cost");
      db.exec(RECORD_COST_VIEW_SQL);
    }

    if (current < 8) {
      db.exec(`UPDATE usage_record SET input_tokens = input_tokens + cache_read_tokens
                WHERE source = 'autoclaw' AND cache_read_tokens > input_tokens`);
    }


    if (current < 9) {
      db.exec("DROP VIEW IF EXISTS v_record_cost");
      db.exec(RECORD_COST_VIEW_SQL);
    }

    if (current < 10) {
      const delBuiltin = db.prepare(
        "DELETE FROM model_price WHERE provider_id IS NULL AND model_id = ? AND COALESCE(source, 'manual') = 'builtin'"
      );
      const insBuiltin = db.prepare(
        "INSERT INTO model_price (provider_id, model_id, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, effective_from, effective_to, updated_at, updated_by, source) VALUES (NULL,?,?,?,?,0,'CNY',0,NULL,?,'内置默认','builtin')"
      );

      const now = Date.now();
      for (const [model, input, output, cacheRead] of [
        ["deepseek-flash", 2, 8, 0.04],
        ["deepseek-v4-pro", 9, 27, 0.3],
      ]) {
        delBuiltin.run(model);
        insBuiltin.run(model, input, output, cacheRead, now);
      }
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_record_cover ON usage_record(
        device_id, source, started_at, model_id, provider_id,
        input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_creation_tokens, credits
    );
  `);
  db.exec(RECORD_COST_VIEW_SQL);
}

const DEFAULT_PRICES = [

  ["deepseek-flash", 2, 8, 0.04],
  ["deepseek-v4-pro", 9, 27, 0.3],
  ["deepseek-v4-flash", 1, 4, 0.2],
  ["glm-5.3", 2, 8, 0.4],
  ["glm-5.3-flash", 1, 4, 0.2],
  ["glm-5.2", 4, 16, 0.8],
  ["glm-5-turbo", 1, 4, 0.2],
  ["glm-4.5-fp8", 1, 4, 0.2],
  ["kimi-k3", 4, 16, 0.8],
  ["qwen3.7-max", 2.4, 9.6, 0.5],
  ["qwen3.7-max-preview", 2.4, 9.6, 0.5],
  ["qwen3.7-flash", 0.3, 1.2, 0.1],
  ["qwen3.5-ocr", 0.5, 2, 0.1],
  ["minimax-m3", 1, 4, 0.2],
  ["minimax-m2.7", 1, 4, 0.2],
  ["dots3-note-prev", 0.5, 2, 0.1],
  ["ox-alpha", 3, 15, 0.3, "USD"],
  ["gpt-5.6-sol", 2.5, 10, 1.25, "USD"],
  ["gpt-5.5", 1.25, 10, 0.6, "USD"],
  ["gpt-5.4", 1.25, 10, 0.6, "USD"],
  ["codex-auto-review", 0, 0, 0],
];


function seedDefaultPrices(db) {
  const stmt = db.prepare(
    "INSERT INTO model_price (provider_id, model_id, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, effective_from, updated_at, updated_by, source) VALUES (NULL,?,?,?,?,0,?,0,?,'内置默认','builtin')"
  );
  const now = Date.now();
  db.exec("BEGIN");
  try {
    for (const [model, i, o, cr, cur] of DEFAULT_PRICES) stmt.run(model, i, o, cr, cur || "CNY", now);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

const MAX_TOKEN = Number.MAX_SAFE_INTEGER;
function safeToken(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  if (n > MAX_TOKEN) return MAX_TOKEN;
  return n;
}


function safeText(v) {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}


function safeCredits(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return n > MAX_TOKEN ? MAX_TOKEN : n;
}


function insertRecords(records) {
  if (!records || records.length === 0) return 0;
  const db = get();
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO usage_record
    (id, device_id, device_name, source, provider_id, model_id, variant, task_type, session_id, agent, mode,
     input_tokens, output_tokens, reasoning_tokens, cache_creation_tokens, cache_read_tokens, credits,
     started_at, completed_at, duration_ms, status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  let written = 0;
  db.exec("BEGIN");
  try {
    for (const r of records) {

      if (!r || typeof r.id !== "string" || !r.id) continue;
      const startedAt = Number.isFinite(Number(r.startedAt)) ? Math.floor(Number(r.startedAt)) : null;


      if (startedAt === null || !isValidTs(startedAt)) continue;
      const completedAt = Number(r.completedAt);
      const durationMs = Number(r.durationMs);
      stmt.run(
        r.id, safeText(r.deviceId), safeText(r.deviceName), safeText(r.source) || "unknown",
        safeText(r.providerId), safeText(r.modelId),
        r.variant ?? null, r.taskType ?? null, r.sessionId ?? null, r.agent ?? null, r.mode ?? null,
        safeToken(r.inputTokens), safeToken(r.outputTokens), safeToken(r.reasoningTokens),
        safeToken(r.cacheCreationTokens), safeToken(r.cacheReadTokens),
        safeCredits(r.credits),
        startedAt,
        Number.isSafeInteger(completedAt) ? completedAt : null,
        Number.isSafeInteger(durationMs) ? durationMs : null,
        safeText(r.status) || "success"
      );
      written++;
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }


  if (written > 0) _invalidateAggCache();
  return written;
}

function getMeta(key) {
  const row = get().prepare("SELECT value FROM meta WHERE key = ?").get(key);
  return row ? row.value : null;
}

function setMeta(key, value) {
  get().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
}

function getLocalDeviceId() {
  return getMeta("device_id");
}

function setLocalDeviceId(id) {
  setMeta("device_id", id);
}

function getAnchor(source) {
  const row = get().prepare("SELECT anchor FROM checkpoint WHERE source = ?").get(source);
  return row ? row.anchor : 0;
}

function setAnchor(source, anchor) {
  get().prepare("INSERT OR REPLACE INTO checkpoint (source, anchor) VALUES (?, ?)").run(source, anchor);
}

function upsertDevice(deviceId, deviceName, source, lastSyncAt) {
  const existing = get().prepare("SELECT device_name FROM device_meta WHERE device_id = ?").get(deviceId);
  get().prepare(
    "INSERT OR REPLACE INTO device_meta (device_id, device_name, source, last_sync_at) VALUES (?,?,?,?)"
  ).run(deviceId, deviceName, source, lastSyncAt ?? null);

  if (deviceName && (!existing || existing.device_name !== deviceName)) {
    get().prepare(
      "UPDATE usage_record SET device_name = ? WHERE device_id = ?"
    ).run(deviceName, deviceId);

    _invalidateAggCache();
  }
}

function getLastSyncAt(deviceId) {
  const row = get().prepare("SELECT last_sync_at AS t FROM device_meta WHERE device_id = ?").get(deviceId);
  return row ? row.t : null;
}

function addLog(kind, level, message, detail) {
  get().prepare(
    "INSERT INTO sync_log (time, kind, level, message, detail) VALUES (?,?,?,?,?)"
  ).run(Date.now(), kind, level, message, detail ?? null);
}


function getLogs({ limit = 20, offset = 0, kind = null, level = null } = {}) {
  const where = [];
  const params = [];
  if (kind) { where.push("kind = ?"); params.push(kind); }
  if (level) { where.push("level = ?"); params.push(level); }
  const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const total = get().prepare(`SELECT COUNT(*) AS c FROM sync_log${w}`).get(...params).c;
  const rows = get().prepare(
    `SELECT id, time, kind, level, message, detail FROM sync_log${w} ORDER BY id DESC LIMIT ? OFFSET ?`
  ).all(...params, limit, offset);
  return { total, rows };
}

function clearLogs() {
  get().exec("DELETE FROM sync_log");
}


function pruneLogs(keep = 1000) {
  get().prepare(
    "DELETE FROM sync_log WHERE id NOT IN (SELECT id FROM sync_log ORDER BY id DESC LIMIT ?)"
  ).run(keep);
}

const billingFx = { displayCurrency: "CNY", usdToCny: 7.2 };

function setBillingFx(displayCurrency, usdToCny) {
  const nextCur = displayCurrency === "USD" ? "USD" : "CNY";
  const r = Number(usdToCny);
  const nextRate = isFinite(r) && r > 0 ? r : 7.2;
  if (billingFx.displayCurrency !== nextCur || billingFx.usdToCny !== nextRate) {
    billingFx.displayCurrency = nextCur;
    billingFx.usdToCny = nextRate;
    _invalidateAggCache();
  }
}


function toDisplay(costNative, currency) {
  if (!currency || currency === billingFx.displayCurrency) return costNative;
  if (currency === "USD" && billingFx.displayCurrency === "CNY") return costNative * billingFx.usdToCny;
  if (currency === "CNY" && billingFx.displayCurrency === "USD") {
    return billingFx.usdToCny > 0 ? costNative / billingFx.usdToCny : costNative;
  }
  return costNative;
}


function sumCostByCurrency(rows) {
  return rows.reduce((a, r) => a + toDisplay(r.s, r.cur), 0);
}


const QUOTA_SOURCES_SQL = "source NOT IN ('antigravity','antigravity-ide')";

function nowMs() {
  return Date.now();
}


function todayStartMs() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function localDayStartMs(day) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(day || "").trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));

  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return d.getTime();
}

function localDayRangeMs(startDate, endDate) {
  const from = localDayStartMs(startDate);
  const to = localDayStartMs(endDate);
  if (from == null || to == null) return null;
  return { fromMs: from, toMsExclusive: to + 86400000 };
}


function extraExpr(mode) {
  return mode === "full" ? " + reasoning_tokens" : "";
}

const num0 = (v) => {
  const n = Number(v);
  return isFinite(n) && n >= 0 ? n : 0;
};

function savePrice(entry, updatedBy = "") {
  const db = get();
  const modelId = String(entry.modelId || "").trim();
  if (!modelId) throw new Error("模型 ID 不能为空");
  const from = Math.max(0, Math.floor(Number(entry.effectiveFrom) || 0));
  const providerId = entry.providerId ? String(entry.providerId) : null;
  const currency = entry.currency === "USD" ? "USD" : "CNY";
  const source = entry.source === "remote" ? "remote" : "manual";
  db.exec("BEGIN");
  try {
    db.prepare(
      "DELETE FROM model_price WHERE model_id = ? AND COALESCE(provider_id, '') = COALESCE(?, '') AND COALESCE(source, 'manual') = ? AND effective_from >= ?"
    ).run(modelId, providerId, source, from);
    db.prepare(
      "UPDATE model_price SET effective_to = ? WHERE model_id = ? AND COALESCE(provider_id, '') = COALESCE(?, '') AND COALESCE(source, 'manual') = ? AND effective_from < ? AND (effective_to IS NULL OR effective_to > ?)"
    ).run(from, modelId, providerId, source, from, from);
    db.prepare(
      "INSERT INTO model_price (provider_id, model_id, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, effective_from, effective_to, updated_at, updated_by, source) VALUES (?,?,?,?,?,?,?,?,NULL,?,?,?)"
    ).run(providerId, modelId, num0(entry.inputPerM), num0(entry.outputPerM), num0(entry.cacheReadPerM), num0(entry.cacheWritePerM), currency, from, Date.now(), updatedBy, source);

    setMeta("prices_local_updated", String(Date.now()));
    db.exec("COMMIT");

    _invalidateAggCache();
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}


function deleteModelPrices(providerId, modelId) {
  get().prepare(
    "DELETE FROM model_price WHERE model_id = ? AND COALESCE(provider_id, '') = COALESCE(?, '')"
  ).run(modelId, providerId || null);
  setMeta("prices_local_updated", String(Date.now()));
  _invalidateAggCache();
}

function listAliases() {
  return get().prepare("SELECT alias, target_model_id AS targetModelId FROM model_alias ORDER BY alias").all();
}

function addAlias(alias, targetModelId) {
  const a = String(alias || "").trim();
  const t = String(targetModelId || "").trim();
  if (!a || !t) throw new Error("别名与归并目标都不能为空");
  if (a === t) throw new Error("归并目标不能是模型自身");
  const db = get();
  db.prepare(
    "INSERT INTO model_alias (alias, target_model_id) VALUES (?, ?) ON CONFLICT(alias) DO UPDATE SET target_model_id = excluded.target_model_id"
  ).run(a, t);

  setMeta("prices_local_updated", String(Date.now()));

  _invalidateAggCache();
  const billable = `(${QUOTA_SOURCES_SQL})`;
  const affected = db.prepare(
    `SELECT COUNT(*) AS c FROM usage_record WHERE model_id = ? AND (input_tokens + output_tokens + reasoning_tokens) > 0 AND ${billable}`
  ).get(a).c;
  const unresolved = db.prepare(
    `SELECT COUNT(*) AS c FROM v_record_cost WHERE model_id = ? AND price_id IS NULL AND (input_tokens + output_tokens + reasoning_tokens) > 0 AND ${billable}`
  ).get(a).c;
  return { affected, unresolved };
}


function removeAlias(alias) {
  get().prepare("DELETE FROM model_alias WHERE alias = ?").run(String(alias || "").trim());
  setMeta("prices_local_updated", String(Date.now()));
  _invalidateAggCache();
}

function priceRow(row) {
  return {
    id: row.id,
    providerId: row.provider_id,
    modelId: row.model_id,
    inputPerM: row.input_per_m,
    outputPerM: row.output_per_m,
    cacheReadPerM: row.cache_read_per_m,
    cacheWritePerM: row.cache_write_per_m,
    currency: row.currency,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to ?? null,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    source: row.source ?? "manual",
  };
}


function listAllPrices() {
  return get().prepare(
    "SELECT id, provider_id, model_id, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, effective_from, effective_to, updated_at, updated_by, source FROM model_price ORDER BY model_id, COALESCE(provider_id,''), effective_from"
  ).all().map(priceRow);
}

function listCurrentPrices() {
  const now = nowMs();
  return get().prepare(
    `SELECT * FROM (
       SELECT p.id, p.provider_id, p.model_id, p.input_per_m, p.output_per_m, p.cache_read_per_m, p.cache_write_per_m,
              p.currency, p.effective_from, p.effective_to, p.updated_at, p.updated_by, p.source,
              COUNT(*) OVER (PARTITION BY COALESCE(p.provider_id,''), p.model_id) AS versions,
              -- 该模型有哪些来源的价格段（被高优先级来源盖住的来源在价格表里看不见，
              -- 前端据此提示「另有远程版本」；价格表行数少，相关子查询代价可忽略）
              (SELECT GROUP_CONCAT(DISTINCT COALESCE(p2.source,'manual'))
                 FROM model_price p2
                WHERE p2.model_id = p.model_id
                  AND COALESCE(p2.provider_id,'') = COALESCE(p.provider_id,'')) AS srcs,
              ROW_NUMBER() OVER (
                PARTITION BY COALESCE(p.provider_id,''), p.model_id
                ORDER BY CASE COALESCE(p.source,'manual') WHEN 'manual' THEN 0 WHEN 'newapi' THEN 1 WHEN 'remote' THEN 2 ELSE 3 END,
                         p.effective_from DESC
              ) AS rn
       FROM model_price p
     ) WHERE rn = 1
     ORDER BY model_id, COALESCE(provider_id,'')`
  ).all().map((row) => ({
    ...priceRow(row),
    versions: row.versions,
    sources: row.srcs ? String(row.srcs).split(",") : [],
    active: row.effective_from <= now && (row.effective_to == null || row.effective_to > now),
  }));
}


function listPriceVersions(providerId, modelId) {
  return get().prepare(
    "SELECT id, provider_id, model_id, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, effective_from, effective_to, updated_at, updated_by, source FROM model_price WHERE model_id = ? AND COALESCE(provider_id,'') = COALESCE(?, '') ORDER BY effective_from DESC"
  ).all(modelId, providerId || null).map(priceRow);
}


function listUnpricedModels(source = null) {
  return get().prepare(
    `SELECT r.provider_id AS providerId, r.model_id AS modelId, COUNT(*) AS records,
            COALESCE(SUM(r.input_tokens + r.output_tokens + r.reasoning_tokens), 0) AS tokens,
            MIN(r.started_at) AS firstSeen
     FROM v_record_cost r
     WHERE r.price_id IS NULL AND (r.input_tokens + r.output_tokens + r.reasoning_tokens) > 0
       AND ${QUOTA_SOURCES_SQL} ${source ? "AND r.source = ?" : ""}
     GROUP BY r.provider_id, r.model_id ORDER BY tokens DESC`
  ).all(...(source ? [source] : []));
}

function replacePrices(prices, clockMs, aliases) {
  const db = get();


  const hadNewApi = countSourcePrices("newapi");
  const remoteHasNewApi = (Array.isArray(prices) ? prices : []).some((p) => p && p.source === "newapi");
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM model_price").run();
    const stmt = db.prepare(
      "INSERT INTO model_price (provider_id, model_id, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, effective_from, effective_to, updated_at, updated_by, source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    );
    const seenKeys = new Set();
    for (const p of Array.isArray(prices) ? prices : []) {
      if (!p || typeof p.modelId !== "string" || !p.modelId) continue;
      const providerId = p.providerId ?? null;
      const from = Math.max(0, Math.floor(Number(p.effectiveFrom) || 0));
      const source = ["manual", "newapi", "remote", "builtin"].includes(p.source) ? p.source : "manual";
      const dedupeKey = `${providerId ?? ""}|${p.modelId}|${source}|${from}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      stmt.run(
        providerId, p.modelId,
        num0(p.inputPerM), num0(p.outputPerM), num0(p.cacheReadPerM), num0(p.cacheWritePerM),
        p.currency === "USD" ? "USD" : "CNY",
        from,
        p.effectiveTo == null ? null : Number(p.effectiveTo) || null,
        Number(p.updatedAt) || Date.now(),
        typeof p.updatedBy === "string" ? p.updatedBy : "",
        source
      );
    }


    if (aliases !== undefined) {
      db.prepare("DELETE FROM model_alias").run();
      const astmt = db.prepare("INSERT INTO model_alias (alias, target_model_id) VALUES (?, ?)");
      const seenAlias = new Set();
      for (const a of Array.isArray(aliases) ? aliases : []) {
        if (!a || typeof a.alias !== "string" || !a.alias) continue;
        const t = typeof a.targetModelId === "string" ? a.targetModelId.trim() : "";
        if (!t || t === a.alias || seenAlias.has(a.alias)) continue;
        seenAlias.add(a.alias);
        astmt.run(a.alias, t);
      }
    }
    setMeta("prices_local_updated", String(Math.floor(Number(clockMs) || Date.now())));
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }

  _invalidateAggCache();

  if (hadNewApi > 0 && !remoteHasNewApi) {
    setMeta("newapi_pricing_hash", "");
    setMeta("newapi_pricing_at", "0");
    addLog("merge", "warn", "价格表同步来自旧版本客户端，New API 价格段被整表覆盖，将在下轮同步自动重新拉取");
  }
}


function remotePriceSame(row, e) {
  return row.currency === e.currency && row.effective_to === null &&
    ["input_per_m", "output_per_m", "cache_read_per_m", "cache_write_per_m"].every(
      (col, i) => Math.abs((row[col] ?? 0) - [e.inputPerM, e.outputPerM, e.cacheReadPerM, e.cacheWritePerM][i]) < 1e-9
    );
}


const SOURCE_LABELS = { newapi: "New API", remote: "远程价格源" };

function applySourcePricing(entries, source) {
  const src = source === "newapi" ? "newapi" : "remote";
  const db = get();
  const now = Date.now();
  let added = 0, updated = 0, skipped = 0;
  db.exec("BEGIN");
  try {
    const latest = db.prepare(
      "SELECT id, effective_from, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, effective_to FROM model_price WHERE model_id = ? AND COALESCE(provider_id,'') = COALESCE(?,'') AND COALESCE(source,'manual') = ? ORDER BY effective_from DESC LIMIT 1"
    );
    const closeOld = db.prepare("UPDATE model_price SET effective_to = ? WHERE id = ?");
    const ins = db.prepare(
      "INSERT INTO model_price (provider_id, model_id, input_per_m, output_per_m, cache_read_per_m, cache_write_per_m, currency, effective_from, effective_to, updated_at, updated_by, source) VALUES (NULL,?,?,?,?,?,?,?,NULL,?,?,?)"
    );
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!e || !e.modelId) continue;
      const cur = latest.get(e.modelId, e.providerId ?? null, src);
      if (cur && remotePriceSame(cur, e)) { skipped++; continue; }

      const from = cur ? Math.max(now, cur.effective_from + 1) : now;
      if (cur) closeOld.run(from, cur.id);
      ins.run(e.modelId, num0(e.inputPerM), num0(e.outputPerM), num0(e.cacheReadPerM), num0(e.cacheWritePerM),
        e.currency === "USD" ? "USD" : "CNY", from, from, SOURCE_LABELS[src], src);
      if (cur) updated++; else added++;
    }
    setMeta("prices_local_updated", String(now));
    db.exec("COMMIT");


    _invalidateAggCache();
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { added, updated, skipped };
}


function applyRemotePricing(entries) {
  return applySourcePricing(entries, "remote");
}


function countSourcePrices(source) {
  const src = String(source || "");
  if (!src) return 0;
  return get().prepare("SELECT COUNT(*) AS c FROM model_price WHERE COALESCE(source,'manual') = ?").get(src).c;
}

function recordScope(source = null, deviceId = null) {
  const clauses = [];
  const params = [];
  if (source) { clauses.push("source = ?"); params.push(source); }
  if (deviceId) { clauses.push("device_id = ?"); params.push(deviceId); }
  return { clauses, params };
}

function whereSql(clauses) {
  return clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
}

function getSummary(mode, targetDeviceId = null, source = null) {

  const cacheKey = JSON.stringify(["summary", mode, targetDeviceId ?? null, source ?? null, todayStartMs()]);
  return _cached(cacheKey, () => _getSummaryImpl(mode, targetDeviceId, source));
}

function _getSummaryImpl(mode, targetDeviceId = null, source = null) {
  const db = get();
  const extra = extraExpr(mode);
  const selectedScope = recordScope(source, targetDeviceId);

  const t0 = todayStartMs();
  const now = new Date();

  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();


  const prevMonthDays = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  const prevMonthSameDay = new Date(now.getFullYear(), now.getMonth() - 1, Math.min(now.getDate(), prevMonthDays)).getTime();

  const cacheScopeSql = !source ? "WITH cache_src AS (SELECT source FROM usage_record GROUP BY source HAVING SUM(cache_read_tokens) > 0) " : "";
  const cacheCond = !source ? "(source IN (SELECT source FROM cache_src))" : "";

  const row = db.prepare(
    `${cacheScopeSql}SELECT COALESCE(SUM(input_tokens + output_tokens${extra} + COALESCE(credits, 0)), 0) AS t,
            COUNT(*) AS c,
            COALESCE(SUM(input_tokens), 0) AS i,
            COALESCE(SUM(output_tokens), 0) AS o,
            COALESCE(SUM(reasoning_tokens), 0) AS rs,
            COALESCE(SUM(cache_read_tokens), 0) AS cr,
            COALESCE(SUM(cache_creation_tokens), 0) AS cc,
            COALESCE(SUM(CASE WHEN started_at >= ? THEN input_tokens + output_tokens${extra} + COALESCE(credits, 0) END), 0) AS td_t,
            COALESCE(SUM(CASE WHEN started_at >= ? THEN input_tokens END), 0) AS td_i,
            COALESCE(SUM(CASE WHEN started_at >= ? THEN cache_read_tokens END), 0) AS td_cr,
            COUNT(CASE WHEN started_at >= ? THEN 1 END) AS td_c
            ${cacheCond ? `,
            COALESCE(SUM(CASE WHEN ${cacheCond} THEN input_tokens END), 0) AS ci,
            COALESCE(SUM(CASE WHEN ${cacheCond} THEN cache_read_tokens END), 0) AS ccr,
            COALESCE(SUM(CASE WHEN ${cacheCond} AND started_at >= ? THEN input_tokens END), 0) AS cti,
            COALESCE(SUM(CASE WHEN ${cacheCond} AND started_at >= ? THEN cache_read_tokens END), 0) AS ctcr` : ""}
     FROM usage_record${whereSql(selectedScope.clauses)}`
  ).get(t0, t0, t0, t0, ...(cacheCond ? [t0, t0] : []), ...selectedScope.params);

  const cacheInput = cacheCond ? row.ci : row.i;
  const cacheRead = cacheCond ? row.ccr : row.cr;
  const todayCacheInput = cacheCond ? row.cti : row.td_i;
  const todayCacheRead = cacheCond ? row.ctcr : row.td_cr;

  let totalCost = 0;
  let todayCost = 0;
  let monthCost = 0;
  let monthCostPrev = 0;
  let unpricedRecords = 0;
  let unpricedTokens = 0;
  let unpricedModels = 0;
  if (row.c > 0) {
    const scopeSql = selectedScope.clauses.length ? " AND " + selectedScope.clauses.join(" AND ") : "";
    const costRows = db.prepare(
      `SELECT cost_currency AS cur,
              SUM(cost_native) AS s_total,
              COALESCE(SUM(CASE WHEN started_at >= ? THEN cost_native END), 0) AS s_today,
              COALESCE(SUM(CASE WHEN started_at >= ? THEN cost_native END), 0) AS s_month,
              COALESCE(SUM(CASE WHEN started_at >= ? AND started_at < ? THEN cost_native END), 0) AS s_prev,
              COUNT(CASE WHEN price_id IS NULL AND (input_tokens + output_tokens + reasoning_tokens) > 0 THEN 1 END) AS up_c,
              COALESCE(SUM(CASE WHEN price_id IS NULL AND (input_tokens + output_tokens + reasoning_tokens) > 0
                                THEN input_tokens + output_tokens + reasoning_tokens END), 0) AS up_t,
              COUNT(DISTINCT CASE WHEN price_id IS NULL AND (input_tokens + output_tokens + reasoning_tokens) > 0
                                  THEN model_id || '|' || provider_id END) AS up_m
       FROM v_record_cost WHERE ${QUOTA_SOURCES_SQL}${scopeSql} GROUP BY cur`
    ).all(t0, monthStart, prevMonthStart, prevMonthSameDay, ...selectedScope.params);
    for (const r of costRows) {
      totalCost += toDisplay(r.s_total, r.cur);
      todayCost += toDisplay(r.s_today, r.cur);
      monthCost += toDisplay(r.s_month, r.cur);
      monthCostPrev += toDisplay(r.s_prev, r.cur);
      unpricedRecords += r.up_c;
      unpricedTokens += r.up_t;
      unpricedModels += r.up_m;
    }
  }

  return {
    totalTokens: row.t,
    todayTokens: row.td_t,


    cacheHitRate: cacheInput > 0 ? cacheRead / cacheInput : 0,
    todayCacheHitRate: todayCacheInput > 0 ? todayCacheRead / todayCacheInput : 0,
    cacheReadTokens: cacheRead,
    inputTokens: cacheInput,
    outputTokens: row.o,
    reasoningTokens: row.rs,
    cacheCreationTokens: row.cc,
    todayInputTokens: todayCacheInput,
    todayCacheReadTokens: todayCacheRead,
    todayRecordCount: row.td_c,
    recordCount: row.c,
    totalCost,
    todayCost,
    monthCost,
    monthCostPrev,
    unpricedRecords,
    unpricedTokens,
    unpricedModels,
  };
}

function getDevices(localDeviceId, mode, source = null) {
  const db = get();
  const extra = extraExpr(mode);
  const sourceJoin = source ? " AND r.source = ?" : "";
  const params = source ? [source] : [];
  const rows = db.prepare(
    `SELECT d.device_id AS deviceId, d.device_name AS deviceName, d.source AS source, d.last_sync_at AS lastSyncAt,
            COALESCE(SUM(r.input_tokens + r.output_tokens${extra} + COALESCE(r.credits, 0)), 0) AS base, COUNT(r.id) AS recordCount
     FROM device_meta d LEFT JOIN usage_record r ON r.device_id = d.device_id${sourceJoin}
     GROUP BY d.device_id ORDER BY base DESC, d.device_name ASC`
  ).all(...params);
  const now = nowMs();
  return rows.filter((row) => !source || row.deviceId === localDeviceId || row.recordCount > 0).map((row) => ({
    deviceId: row.deviceId,
    deviceName: row.deviceName,
    source: row.source,
    lastSyncAt: row.lastSyncAt ?? null,

    online: row.deviceId === localDeviceId ? true : row.lastSyncAt != null && now - row.lastSyncAt < 7 * 86400000,
    totalTokens: row.base,
    isLocal: row.deviceId === localDeviceId,
  }));
}

function getDeviceBreakdowns(localDeviceId, mode, targetDeviceId = null, source = null) {

  const cacheKey = JSON.stringify(["deviceBreakdowns", localDeviceId ?? null, mode, targetDeviceId ?? null, source ?? null]);
  return _cached(cacheKey, () => _getDeviceBreakdownsImpl(localDeviceId, mode, targetDeviceId, source));
}

function _getDeviceBreakdownsImpl(localDeviceId, mode, targetDeviceId = null, source = null) {
  const extra = extraExpr(mode);
  const sourceJoin = source ? " AND r.source = ?" : "";
  const filter = targetDeviceId ? " WHERE d.device_id = ?" : "";
  const params = [...(source ? [source] : []), ...(targetDeviceId ? [targetDeviceId] : [])];
  const rows = get().prepare(
    `SELECT d.device_id AS deviceId, d.device_name AS deviceName,
            COALESCE(SUM(r.input_tokens + r.output_tokens${extra} + COALESCE(r.credits, 0)), 0) AS totalTokens,
            COALESCE(SUM(r.input_tokens), 0) AS inputTokens,
            COALESCE(SUM(r.output_tokens), 0) AS outputTokens,
            COALESCE(SUM(r.reasoning_tokens), 0) AS reasoningTokens,
            COALESCE(SUM(r.cache_read_tokens), 0) AS cacheReadTokens,
            COALESCE(SUM(r.cache_creation_tokens), 0) AS cacheCreationTokens,
            COUNT(r.id) AS recordCount
     FROM device_meta d LEFT JOIN usage_record r ON r.device_id = d.device_id${sourceJoin}
     ${filter}
     GROUP BY d.device_id, d.device_name ORDER BY totalTokens DESC, d.device_name ASC`
  ).all(...params);

  const costClauses = [
    ...recordScope(source, targetDeviceId).clauses,
  ];
  const costParams = recordScope(source, targetDeviceId).params;
  const costScope = costClauses.length ? " AND " + costClauses.join(" AND ") : "";
  const costRows = get().prepare(
    `SELECT device_id AS did, cost_currency AS cur, SUM(cost_native) AS s
     FROM v_record_cost WHERE ${QUOTA_SOURCES_SQL}${costScope}
     GROUP BY device_id, cur`
  ).all(...costParams);
  const costByDevice = new Map();
  for (const r of costRows) {
    costByDevice.set(r.did, (costByDevice.get(r.did) || 0) + toDisplay(r.s, r.cur));
  }
  return rows.filter((r) => r.recordCount > 0).map((r) => ({
    deviceId: r.deviceId,
    deviceName: r.deviceName,
    isLocal: r.deviceId === localDeviceId,
    totalTokens: r.totalTokens,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    reasoningTokens: r.reasoningTokens,
    cacheReadTokens: r.cacheReadTokens,
    cacheCreationTokens: r.cacheCreationTokens,
    recordCount: r.recordCount,
    cost: costByDevice.get(r.deviceId) || 0,
  }));
}

function getTrend(mode, days, targetDeviceId = null, source = null, day = null) {

  if (day == null) {
    const cacheKey = JSON.stringify(["trend", mode, days, targetDeviceId ?? null, source ?? null, todayStartMs()]);
    return _cached(cacheKey, () => _getTrendImpl(mode, days, targetDeviceId, source, null));
  }
  return _getTrendImpl(mode, days, targetDeviceId, source, day);
}

function _getTrendImpl(mode, days, targetDeviceId = null, source = null, day = null) {
  const extra = extraExpr(mode);
  const scope = recordScope(source, targetDeviceId);

  const byHour = !!day;
  const bucketExpr = byHour
    ? "strftime('%H', started_at/1000, 'unixepoch', 'localtime')"
    : "date(started_at/1000, 'unixepoch', 'localtime')";

  const dayStart = byHour ? localDayStartMs(day) : null;
  const clauses = byHour
    ? dayStart != null
      ? ["started_at >= ?", "started_at < ?", ...scope.clauses]
      : ["date(started_at/1000, 'unixepoch', 'localtime') = ?", ...scope.clauses]
    : ["started_at >= ?", ...scope.clauses];
  const params = byHour
    ? dayStart != null
      ? [dayStart, dayStart + 86400000, ...scope.params]
      : [day, ...scope.params]
    : [nowMs() - days * 86400000, ...scope.params];
  const detail = get().prepare(
    `SELECT ${bucketExpr} AS bucket, model_id AS model,
            SUM(input_tokens + output_tokens${extra} + COALESCE(credits, 0)) AS total,
            SUM(input_tokens) AS inputTokens,
            SUM(cache_read_tokens) AS cacheReadTokens
     FROM usage_record${whereSql(clauses)} GROUP BY bucket, model ORDER BY bucket ASC`
  ).all(...params);


  const byBucket = new Map();
  for (const r of detail) {
    let e = byBucket.get(r.bucket);
    if (!e) {
      e = { bucket: r.bucket, total: 0, inputTokens: 0, cacheReadTokens: 0, models: {} };
      byBucket.set(r.bucket, e);
    }
    const model = r.model || "未知模型";
    e.total += r.total || 0;
    e.inputTokens += r.inputTokens || 0;
    e.cacheReadTokens += r.cacheReadTokens || 0;
    e.models[model] = (e.models[model] || 0) + (r.total || 0);
  }

  const costScope = clauses.length ? " AND " + clauses.join(" AND ") : "";
  const costRows = get().prepare(
    `SELECT ${bucketExpr} AS bucket, cost_currency AS cur, SUM(cost_native) AS s
     FROM v_record_cost WHERE ${QUOTA_SOURCES_SQL}${costScope}
     GROUP BY bucket, cur`
  ).all(...params);
  const costByDate = new Map();
  for (const r of costRows) {
    if (!costByDate.has(r.bucket)) costByDate.set(r.bucket, []);
    costByDate.get(r.bucket).push(r);
  }

  let list = [...byBucket.values()];
  if (byHour) {
    list = Array.from({ length: 24 }, (_, i) => {
      const b = String(i).padStart(2, "0");
      return byBucket.get(b) || { bucket: b, total: 0, inputTokens: 0, cacheReadTokens: 0, models: {} };
    });
  }
  return list.map((r) => ({
    date: byHour ? r.bucket + ":00" : r.bucket,
    total: r.total,
    inputTokens: r.inputTokens || 0,
    cacheReadTokens: r.cacheReadTokens || 0,
    cacheHitRate: r.inputTokens > 0 ? (r.cacheReadTokens || 0) / r.inputTokens : 0,
    cost: sumCostByCurrency(costByDate.get(r.bucket) || []),
    models: r.models || {},
  }));
}

function getHeatmap(mode, startDate, endDate, targetDeviceId = null, source = null) {


  const cacheKey = JSON.stringify(["heatmap", mode, startDate, endDate, targetDeviceId ?? null, source ?? null]);
  return _cached(cacheKey, () => _getHeatmapImpl(mode, startDate, endDate, targetDeviceId, source));
}

function _getHeatmapImpl(mode, startDate, endDate, targetDeviceId = null, source = null) {
  const extra = extraExpr(mode);
  const scope = recordScope(source, targetDeviceId);

  const range = localDayRangeMs(startDate, endDate);
  const clauses = range
    ? ["started_at >= ?", "started_at < ?", ...scope.clauses]
    : [
        "date(started_at/1000, 'unixepoch', 'localtime') >= ?",
        "date(started_at/1000, 'unixepoch', 'localtime') <= ?",
        ...scope.clauses,
      ];
  const params = range
    ? [range.fromMs, range.toMsExclusive, ...scope.params]
    : [startDate, endDate, ...scope.params];
  const rows = get().prepare(
    `SELECT date(started_at/1000, 'unixepoch', 'localtime') AS date,
            SUM(input_tokens + output_tokens${extra} + COALESCE(credits, 0)) AS total,
            SUM(input_tokens) AS inputTokens,
            SUM(cache_read_tokens) AS cacheReadTokens,
            COUNT(*) AS callCount
     FROM usage_record
     ${whereSql(clauses)}
     GROUP BY date ORDER BY date ASC`
  ).all(...params);

  const costScope = clauses.length ? " AND " + clauses.join(" AND ") : "";
  const costRows = get().prepare(
    `SELECT date(started_at/1000, 'unixepoch', 'localtime') AS date, cost_currency AS cur, SUM(cost_native) AS s
     FROM v_record_cost WHERE ${QUOTA_SOURCES_SQL}${costScope}
     GROUP BY date, cur`
  ).all(...params);
  const costByDate = new Map();
  for (const r of costRows) {
    if (!costByDate.has(r.date)) costByDate.set(r.date, []);
    costByDate.get(r.date).push(r);
  }
  return rows.map((r) => ({ ...r, cost: sumCostByCurrency(costByDate.get(r.date) || []) }));
}

function getAggregate(mode, dim, from, to, source = null) {

  const isDevice = dim === "device";
  const dimCol = isDevice ? "device_id" : dim === "provider" ? "provider_id" : dim === "source" ? "source" : "model_id";
  const dimSel = isDevice ? `${dimCol} AS k, MAX(device_name) AS kName` : `${dimCol} AS k`;
  const extra = extraExpr(mode);
  const rows = get().prepare(
    `SELECT ${dimSel},
            SUM(input_tokens + output_tokens${extra} + COALESCE(credits, 0)) AS total,
            SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens,
            SUM(reasoning_tokens) AS reasoningTokens, SUM(cache_read_tokens) AS cacheReadTokens,
            SUM(cache_creation_tokens) AS cacheCreationTokens, COUNT(*) AS count
     FROM usage_record
     WHERE (? IS NULL OR started_at >= ?) AND (? IS NULL OR started_at <= ?)
       ${source ? "AND source = ?" : ""}
     GROUP BY k ORDER BY total DESC`
  ).all(from, from, to, to, ...(source ? [source] : []));

  const costRows = get().prepare(
    `SELECT ${dimCol} AS k, cost_currency AS cur, SUM(cost_native) AS s,
            SUM(CASE WHEN price_id IS NULL AND (input_tokens + output_tokens + reasoning_tokens) > 0 THEN 1 ELSE 0 END) AS unpriced
     FROM v_record_cost
     WHERE ${QUOTA_SOURCES_SQL} AND (? IS NULL OR started_at >= ?) AND (? IS NULL OR started_at <= ?)
       ${source ? "AND source = ?" : ""}
     GROUP BY k, cur`
  ).all(from, from, to, to, ...(source ? [source] : []));
  const costByKey = new Map();
  for (const r of costRows) {
    if (!costByKey.has(r.k)) costByKey.set(r.k, { s: 0, unpriced: 0 });
    const e = costByKey.get(r.k);
    e.s += toDisplay(r.s, r.cur);
    e.unpriced += r.unpriced;
  }
  return rows.map((r) => {
    const e = costByKey.get(r.k) || { s: 0, unpriced: 0 };
    return {
      key: r.kName || r.k,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      reasoningTokens: r.reasoningTokens,
      cacheReadTokens: r.cacheReadTokens,
      cacheCreationTokens: r.cacheCreationTokens,
      totalTokens: r.total,
      count: r.count,
      cost: e.s,
      unpricedRecords: e.unpriced,
    };
  });
}

function getDimensions(dim, source = null) {
  const col = dim === "provider" ? "provider_id" : dim === "source" ? "source" : "model_id";
  const rows = get().prepare(
    `SELECT ${col} AS k, COUNT(*) AS c FROM usage_record${source ? " WHERE source = ?" : ""} GROUP BY k ORDER BY c DESC, k ASC`
  ).all(...(source ? [source] : []));
  return rows.map((r) => r.k);
}


function rowToRecord(row) {
  return {
    id: row.id,
    deviceId: row.deviceId,
    deviceName: row.deviceName,
    source: row.source,
    providerId: row.providerId,
    modelId: row.modelId,
    variant: row.variant ?? undefined,
    taskType: row.taskType ?? undefined,
    sessionId: row.sessionId ?? undefined,
    agent: row.agent ?? undefined,
    mode: row.mode ?? undefined,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    reasoningTokens: row.reasoningTokens,
    cacheCreationTokens: row.cacheCreationTokens,
    cacheReadTokens: row.cacheReadTokens,
    credits: row.credits ?? undefined,
    startedAt: row.startedAt,
    completedAt: row.completedAt ?? undefined,
    durationMs: row.durationMs ?? undefined,
    status: row.status,
    costNative: row.costNative ?? undefined,
    costCurrency: row.costCurrency ?? undefined,
    costDisplay: row.costDisplay ?? undefined,
    priced: row.priced === undefined ? undefined : !!row.priced,
  };
}

function getRecordDays(deviceId) {
  return get().prepare(
    "SELECT DISTINCT date(started_at/1000, 'unixepoch') AS day FROM usage_record WHERE device_id = ? ORDER BY day ASC"
  ).all(deviceId).map((r) => r.day);
}


function getRecordsByDay(deviceId, day) {
  const m = String(day || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return [];
  const start = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return get().prepare(
    `SELECT id, device_id AS deviceId, device_name AS deviceName, source, provider_id AS providerId,
            model_id AS modelId, variant, task_type AS taskType, session_id AS sessionId, agent, mode,
            input_tokens AS inputTokens, output_tokens AS outputTokens, reasoning_tokens AS reasoningTokens,
            cache_creation_tokens AS cacheCreationTokens, cache_read_tokens AS cacheReadTokens,
            credits,
            started_at AS startedAt, completed_at AS completedAt, duration_ms AS durationMs, status
     FROM usage_record
     WHERE device_id = ? AND started_at >= ? AND started_at < ?
     ORDER BY started_at ASC`
  ).all(deviceId, start, start + 86400000).map(rowToRecord);
}


function buildRecordFilter(filter = {}) {
  const clauses = [];
  const params = [];
  const conds = [
    ["started_at >= ?", filter.from],
    ["started_at <= ?", filter.to],
    ["device_id = ?", filter.deviceId],
    ["source = ?", filter.source],
    ["model_id = ?", filter.model],
    ["provider_id = ?", filter.provider],
    ["status = ?", filter.status],
  ];
  for (const [clause, val] of conds) {
    if (val !== null && val !== undefined && val !== "") {
      clauses.push(clause);
      params.push(val);
    }
  }
  return { whereStr: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "", params };
}

const RECORD_SELECT = `
    SELECT id, device_id AS deviceId, device_name AS deviceName, source, provider_id AS providerId,
           model_id AS modelId, variant, task_type AS taskType, session_id AS sessionId, agent, mode,
           input_tokens AS inputTokens, output_tokens AS outputTokens, reasoning_tokens AS reasoningTokens,
           cache_creation_tokens AS cacheCreationTokens, cache_read_tokens AS cacheReadTokens,
           credits,
           started_at AS startedAt, completed_at AS completedAt, duration_ms AS durationMs, status,
           cost_native AS costNative, cost_currency AS costCurrency,
           (price_id IS NOT NULL) AS priced
    FROM v_record_cost`;

function getRecords(filter = {}) {
  const { whereStr, params } = buildRecordFilter(filter);

  const total = get().prepare(`SELECT COUNT(*) AS c FROM usage_record${whereStr}`).get(...params).c;

  const dataSql = `${RECORD_SELECT}${whereStr} ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?`;
  const records = get().prepare(dataSql).all(...params, filter.limit ?? 50, filter.offset ?? 0)
    .map(rowToRecord)
    .map((r) => {
      if (r.costNative != null && r.costCurrency) r.costDisplay = toDisplay(r.costNative, r.costCurrency);
      return r;
    });

  return { records, total };
}

function fmtLocal(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function allRecords(filter = {}) {
  const { whereStr, params } = buildRecordFilter(filter);
  return get().prepare(`${RECORD_SELECT}${whereStr} ORDER BY started_at ASC`)
    .all(...params)
    .map(rowToRecord)
    .map((r) => {
      if (r.costNative != null && r.costCurrency) r.costDisplay = toDisplay(r.costNative, r.costCurrency);
      return r;
    });
}


function exportCsv(filter = {}) {
  const records = allRecords(filter);
  const esc = (v) => {
    let s = String(v ?? "");

    if (/^[=+\-@]/.test(s)) s = "'" + s;
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  };

  const head = "时间,设备,软件源,模型,供应商,输入,输出,推理,缓存命中,缓存写入,状态,费用";
  const rows = records.map((r) =>
    [fmtLocal(r.startedAt), r.deviceName, r.source, r.modelId, r.providerId,
     r.inputTokens, r.outputTokens, r.reasoningTokens, r.cacheReadTokens, r.cacheCreationTokens, r.status,
     r.priced ? (r.costDisplay ?? 0).toFixed(6) : ""]
      .map(esc).join(",")
  );
  return { content: [head, ...rows].join("\r\n"), count: records.length };
}


function exportJson(filter = {}) {
  const records = allRecords(filter);
  return { content: JSON.stringify(records, null, 2), count: records.length };
}


function escapeLike(s) {
  return String(s).replace(/[\\%_]/g, "\\$&");
}


function deleteDeviceData(deviceId) {
  const db = get();
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM usage_record WHERE device_id = ?").run(deviceId);
    db.prepare("DELETE FROM device_meta WHERE device_id = ?").run(deviceId);
    db.prepare("DELETE FROM meta WHERE key LIKE ? ESCAPE '\\'").run(escapeLike(`merged:${deviceId}:`) + "%");
    db.exec("COMMIT");

    _invalidateAggCache();
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

function clearLocalCache(localDeviceId) {
  const db = get();
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM usage_record").run();
    db.prepare("DELETE FROM checkpoint").run();
    db.prepare("DELETE FROM device_meta WHERE device_id != ?").run(localDeviceId ?? "");
    db.prepare("DELETE FROM meta WHERE key LIKE 'uploaded:%' OR key LIKE 'merged:%' OR key IN ('codex_archived_index', 'dsh_sessions_index')").run();
    db.exec("COMMIT");

    _invalidateAggCache();
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

module.exports = {
  get,
  close,
  checkpoint,
  isValidTs,
  insertRecords,
  getMeta, setMeta,
  getLocalDeviceId, setLocalDeviceId,
  getAnchor, setAnchor,
  upsertDevice,
  addLog, getLogs, clearLogs, pruneLogs,
  getSummary, getDevices, getDeviceBreakdowns, getTrend, getHeatmap, getAggregate, getRecords,
  getDimensions,
  getRecordDays, getRecordsByDay,
  getLastSyncAt,
  deleteDeviceData, clearLocalCache,
  exportCsv, exportJson,
  todayStartMs,

  setBillingFx,
  savePrice, deleteModelPrices,
  listAllPrices, listCurrentPrices, listPriceVersions, listUnpricedModels,
  listAliases, addAlias, removeAlias,
  replacePrices, applyRemotePricing, applySourcePricing, countSourcePrices,
};
