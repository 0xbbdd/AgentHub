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
const config = require("../config.cjs");
const server = require("./server.cjs");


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


const FIXED = {
  claude: "agenthub-gateway-claude",
  codex: "agenthub-gateway-codex",
  "claude-desktop": "agenthub-gateway-claude-desktop",
};
const APP_NAMES = {
  claude: "AgentHub 网关（Claude Code）",
  codex: "AgentHub 网关（Codex）",
  "claude-desktop": "AgentHub 网关（Claude Desktop）",
};
const ICONS = {
  claude: { icon: "anthropic", iconColor: "#D4915D" },
  codex: { icon: "openai", iconColor: "#10A37F" },
  "claude-desktop": { icon: "claude", iconColor: "#D4915D" },
};


const BACKUP_KEEP = 10;

const CCS_PROXY_PORT = 15721;

function classifyLiveTarget(rawUrl, gatewayPort) {
  const url = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!url) return { url: "", target: "unset" };
  let host = "";
  let port = 0;
  try {
    const u = new URL(url);
    host = u.hostname;
    port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  } catch {
    return { url, target: "other" };
  }


  const local = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (local && port === gatewayPort) return { url, target: "gateway" };
  if (local && port === CCS_PROXY_PORT) return { url, target: "ccswitch" };
  return { url, target: "other" };
}

function readLiveRouting(gatewayPort) {
  const read = (fn) => {
    try {
      return fn();
    } catch {
      return { url: "", target: "unset" };
    }
  };
  const claude = read(() => {
    const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude", "settings.json"), "utf8"));
    return classifyLiveTarget(j && j.env && j.env.ANTHROPIC_BASE_URL, gatewayPort);
  });
  const codex = read(() => {
    const toml = fs.readFileSync(path.join(os.homedir(), ".codex", "config.toml"), "utf8");
    const cur = /^\s*model_provider\s*=\s*"([^"]+)"/m.exec(toml);
    let url = "";
    if (cur) {

      const esc = cur[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const sec = new RegExp(`\\[\\s*model_providers\\.${esc}\\s*\\]([\\s\\S]*?)(?:\\n\\[|$)`).exec(toml);
      if (sec) url = (/^\s*base_url\s*=\s*"([^"]+)"/m.exec(sec[1]) || [])[1] || "";
    }
    return classifyLiveTarget(url, gatewayPort);
  });
  return { claude, codex };
}

const INSERT_COLS = [
  "id", "app_type", "name", "settings_config", "website_url", "category",
  "created_at", "sort_index", "notes", "icon", "icon_color", "meta",
  "is_current", "in_failover_queue",
];

function ccDir() {
  return process.env.CCSWITCH_DB_PATH ? path.dirname(process.env.CCSWITCH_DB_PATH) : path.join(os.homedir(), ".cc-switch");
}

function dbPath() {
  return process.env.CCSWITCH_DB_PATH || path.join(os.homedir(), ".cc-switch", "cc-switch.db");
}


function openDb() {
  if (!Database) throw new Error("SQLite 驱动不可用（node:sqlite / better-sqlite3 均加载失败）");
  const db = driver === "better-sqlite3" ? new Database(dbPath(), { timeout: 3000 }) : new Database(dbPath());
  db.exec("PRAGMA busy_timeout = 3000");
  return db;
}

function formatTimestamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const p3 = (n) => String(n).padStart(3, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p3(d.getMilliseconds())}`;
}

function backupTo(backupPath) {
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  let target = backupPath;
  let n = 0;
  while (fs.existsSync(target)) {
    n += 1;
    target = `${backupPath}.${n}`;
  }
  const src = openDb();
  try {
    const esc = String(target).replace(/\\/g, "\\\\").replace(/'/g, "''");
    src.exec(`VACUUM INTO '${esc}'`);
  } catch {

    for (const suffix of ["", "-wal", "-shm"]) {
      const f = dbPath() + suffix;
      if (fs.existsSync(f)) fs.copyFileSync(f, target + suffix);
    }
  } finally {
    src.close();
  }
  if (!fs.existsSync(target)) throw new Error("备份失败：未生成备份文件");
  return target;
}

function rotateBackups(dir, keep) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  const prefix = "cc-switch.db.bak_agenthub_";
  const mine = names
    .filter((n) => n.startsWith(prefix))
    .map((n) => {
      const full = path.join(dir, n);
      let mtime = 0;
      try {
        mtime = fs.statSync(full).mtimeMs;
      } catch {
        mtime = 0;
      }
      return { name: n, full, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);
  let removed = 0;
  for (const f of mine.slice(keep)) {
    try {
      fs.unlinkSync(f.full);
      removed++;
    } catch {

    }
  }
  return removed;
}


function buildEntry(appType, { base, apiKey, model }) {
  if (appType === "claude") {

    const upstream = String(model);
    return {
      settings_config: {
        env: {
          ANTHROPIC_BASE_URL: base,
          ANTHROPIC_AUTH_TOKEN: apiKey,
          ANTHROPIC_MODEL: upstream,
          ANTHROPIC_DEFAULT_SONNET_MODEL: upstream,
          ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: upstream,
          ANTHROPIC_DEFAULT_OPUS_MODEL: upstream,
          ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: upstream,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: upstream,
          ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: upstream,
          CLAUDE_CODE_SUBAGENT_MODEL: upstream,
        },
      },
      meta: {
        apiFormat: "openai_chat",
        commonConfigEnabled: true,
        apiKeyField: "ANTHROPIC_AUTH_TOKEN",
      },
    };
  }
  if (appType === "claude-desktop") {

    const upstream = String(model);
    return {
      settings_config: {
        env: {
          ANTHROPIC_BASE_URL: base,
          ANTHROPIC_AUTH_TOKEN: apiKey,
        },
      },
      meta: {
        apiFormat: "openai_chat",
        claudeDesktopMode: "proxy",

        claudeDesktopModelRoutes: {
          "claude-sonnet-5": { model: upstream, labelOverride: upstream },
          "claude-opus-5": { model: upstream, labelOverride: upstream },
          "claude-haiku-4-5": { model: upstream, labelOverride: upstream },
          "claude-fable-5": { model: upstream, labelOverride: upstream },
        },
      },
    };
  }

  const esc = String(model).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const toml = [
    'model_provider = "custom"',
    `model = "${esc}"`,
    'model_reasoning_effort = "high"',
    "disable_response_storage = true",
    "",
    "[model_providers.custom]",
    'name = "AgentHub"',
    `base_url = "${base}/v1"`,
    'wire_api = "responses"',
    "requires_openai_auth = true",
    "",
  ].join("\n");
  return {
    settings_config: {
      auth: { OPENAI_API_KEY: apiKey },
      config: toml,

      modelCatalog: {
        models: [
          {
            model,
            displayName: model,
            contextWindow: 300000,
            reasoningLevels: ["low", "high", "max"],
            defaultReasoningLevel: "high",
          },
        ],
      },
    },
    meta: {
      apiFormat: "openai_chat",
      commonConfigEnabled: true,

      codexChatReasoning: {
        supportsThinking: true,
        supportsEffort: true,
        thinkingParam: "thinking",
        effortParam: "reasoning_effort",
        effortValueMode: "passthrough",
        outputFormat: "auto",
      },
    },
  };
}

function status({ port } = {}) {

  let gwPort = 0;
  if (Number.isFinite(port) && port > 0) gwPort = port;
  if (!gwPort) {
    try {
      if (server.status().port) gwPort = server.status().port;
    } catch {   }
  }
  if (!gwPort) {
    try {
      const cfgProxy = (config.loadConfig() || {}).proxy || {};
      if (Number.isFinite(cfgProxy.port) && cfgProxy.port > 0) gwPort = cfgProxy.port;
    } catch {   }
  }
  if (!gwPort) gwPort = 9527;
  const p = dbPath();
  if (!fs.existsSync(p)) {
    return {
      installed: false,
      dbPath: p,
      takeover: { claude: false, codex: false, claudeDesktop: false },
      live: readLiveRouting(gwPort),
      entries: [
        { appType: "claude", registered: false },
        { appType: "codex", registered: false },
        { appType: "claude-desktop", registered: false },
      ],
    };
  }
  const db = openDb();
  try {
    let rows = [];
    let incompatible = false;

    let takeover = { claude: false, codex: false, claudeDesktop: false };
    try {

      const hasTable = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='providers'`).get();
      if (!hasTable) throw new Error("no providers table");
      const cols = new Set(db.prepare(`PRAGMA table_info(providers)`).all().map((c) => c.name));
      if (INSERT_COLS.some((c) => !cols.has(c))) throw new Error("missing providers columns");
      rows = db.prepare(`SELECT id, name FROM providers WHERE id IN (?, ?, ?)`)
        .all(FIXED.claude, FIXED.codex, FIXED["claude-desktop"]);
      try {


        const ps = db.prepare(`SELECT app_type, proxy_enabled, enabled FROM proxy_config WHERE app_type IN ('claude','codex')`).all();
        takeover = {
          claude: !!ps.find((r) => r.app_type === "claude")?.enabled,
          codex: !!ps.find((r) => r.app_type === "codex")?.enabled,
          claudeDesktop: !!ps.find((r) => r.app_type === "claude")?.proxy_enabled,
        };
      } catch {

      }
    } catch {
      incompatible = true;
    }
    return {
      installed: true,
      incompatible,
      dbPath: p,
      takeover,
      live: readLiveRouting(gwPort),
      entries: ["claude", "codex", "claude-desktop"].map((t) => {
        const row = rows.find((r) => r.id === FIXED[t]);
        return { appType: t, registered: !!row, name: row ? row.name : undefined };
      }),
    };
  } finally {
    db.close();
  }
}


function register({ appType, apiKey, model, port } = {}) {
  const t = String(appType || "");
  if (t !== "claude" && t !== "codex" && t !== "claude-desktop") return { ok: false, message: `未知应用类型 "${t}"` };
  const key = String(apiKey || "").trim();
  const mdl = String(model || "").trim();
  if (!key) return { ok: false, message: "请先选择网关 API Key" };
  if (!mdl) return { ok: false, message: "请填写默认模型" };
  if (!Number.isFinite(port) || port <= 0) {
    const cfg = config.loadConfig();
    port = (cfg && cfg.proxy && cfg.proxy.port) || 9527;
  }
  const p = dbPath();
  if (!fs.existsSync(p)) {
    return { ok: false, message: "未检测到 CC Switch（缺少 ~/.cc-switch/cc-switch.db），请先安装并启动一次 CC Switch" };
  }


  let backupPath = "";
  try {
    backupPath = backupTo(path.join(ccDir(), "backups", `cc-switch.db.bak_agenthub_${formatTimestamp()}`));
  } catch (e) {
    return { ok: false, message: `备份失败，已中止：${(e && e.message) || e}` };
  }
  rotateBackups(path.dirname(backupPath), BACKUP_KEEP);


  const db = openDb();
  try {
    const hasTable = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='providers'`).get();
    if (!hasTable) return { ok: false, message: "CC Switch 数据库版本不兼容（providers 表不存在）" };
    const cols = new Set(db.prepare(`PRAGMA table_info(providers)`).all().map((c) => c.name));
    const missing = INSERT_COLS.filter((c) => !cols.has(c));
    if (missing.length) {
      return { ok: false, message: `CC Switch 数据库版本不兼容（providers 缺列：${missing.join("、")}），请升级 CC Switch 后重试` };
    }


    const base = `http://127.0.0.1:${port}`;
    const entry = buildEntry(t, { base, apiKey: key, model: mdl });
    const now = Date.now();
    const name = APP_NAMES[t];
    const settings = JSON.stringify(entry.settings_config);
    const meta = JSON.stringify(entry.meta);
    const notes = `由 AgentHub 生态接入页生成（${new Date(now).toLocaleString("zh-CN")}）`;
    const upd = db.prepare(`UPDATE providers SET name = ?, settings_config = ?, notes = ?, meta = ? WHERE id = ?`)
      .run(name, settings, notes, meta, FIXED[t]);
    let action = "updated";
    if (!upd.changes) {

      const maxRow = db.prepare(
        `SELECT COALESCE(MAX(sort_index), 0) AS m FROM providers WHERE app_type = ? AND id NOT IN (?, ?, ?)`
      ).get(t, FIXED.claude, FIXED.codex, FIXED["claude-desktop"]);
      const sortIndex = Number((maxRow && maxRow.m) || 0) + 1;
      db.prepare(
        `INSERT INTO providers (${INSERT_COLS.join(", ")})
         VALUES (${INSERT_COLS.map(() => "?").join(", ")})`
      ).run(
        FIXED[t], t, name, settings, "https://github.com/0xbbdd/AgentHub", "custom",
        now, sortIndex, notes, ICONS[t].icon, ICONS[t].iconColor, meta, "0", "0"
      );
      action = "inserted";
    }

    return { ok: true, action, backupPath, dbPath: p, appType: t, name };
  } finally {
    db.close();
  }
}

module.exports = { status, register, classifyLiveTarget };
