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
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const { parseFrontmatter } = require("../store.cjs");
const { reverseClaudeDirName, reverseSessionDirName } = require("../layout.cjs");
const { rmTempDir, sweepStale, openReadOnly } = require("../../temp-util.cjs");
const dshSession = require("./dsh-session.cjs");

const FIELD_ALIASES = {
  role: ["role", "type", "speaker", "author"],
  content: ["content", "text", "message", "body"],
  time: ["timestamp", "created_at", "time", "ts", "createdAt"],
  session: ["sessionId", "session_id", "conversationId", "uuid", "conversation_id"],
  tool: ["tool_calls", "toolCalls", "function_call"],
};

const NOTE_MARKER = /^[-*]\s+\[([a-zA-Z]+)\]\s+(.+)$/;
const INLINE_TAG = /#([\u4e00-\u9fa5A-Za-z0-9_-]+)/g;
const WIKILINK = /\[\[([^\]]+)\]\]/g;

function pick(obj, keys) {
  for (const k of keys) {
    const v = k.split(".").reduce((acc, seg) => (acc && typeof acc === "object" ? acc[seg] : undefined), obj);
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

function flattenContent(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => (typeof part === "string" ? part : part && typeof part === "object" ? part.text || "" : ""))
      .join("\n")
      .trim();
  }
  if (value && typeof value === "object") return value.text || "";
  return "";
}

function isHarnessNoise(text) {
  return /^<(system-reminder|environment_context)[\s>]/.test(String(text == null ? "" : text).trim());
}

function unwrapEnvelope(obj) {
  const p = obj && obj.payload;
  if (p && typeof p === "object" && p.role && p.content !== undefined) return p;
  return obj;
}

function probeSource(source) {
  const p = source.path;
  const out = { ...source, exists: false, sizeBytes: 0, items: 0, format: source.kind, note: "" };
  if (!p) return { ...out, note: "未配置路径" };


  if (source.kind === "trae") return probeTrae(source);
  if (source.kind === "antigravity") return probeAntigravity(source);
  if (source.kind === "dsh") return dshSession.probeSource(source);
  try {
    const st = fs.statSync(p);
    out.exists = true;
    if (st.isDirectory()) {
      const files = walk(p, source.ext ? [source.ext] : [".jsonl", ".md", ".json"]).slice(0, 5000);
      out.files = files.length;
      out.sizeBytes = files.reduce((s, f) => {
        try { return s + fs.statSync(f).size; } catch { return s; }
      }, 0);
      out.items = files.length;
    } else {
      out.sizeBytes = st.size;
      out.items = 1;
    }
  } catch {
    out.exists = false;
  }
  return out;
}

function walk(dir, exts) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile() && exts.some((x) => e.name.toLowerCase().endsWith(x))) out.push(full);
    }
  }
  return out.sort();
}


function detectSource(source) {
  const p = source.path;
  if (!p || !fs.existsSync(p)) return { ok: false, message: "路径不存在" };
  if (source.kind === "trae") return detectTrae(p);
  if (source.kind === "antigravity") return detectAntigravity(p);
  if (source.kind === "dsh") return dshSession.detectSource(source);
  const st = fs.statSync(p);
  if (st.isDirectory()) {
    const files = walk(p, [".jsonl", ".md", ".json"]);
    return { ok: true, kind: "dir", files: files.length, sample: files.slice(0, 5).map((f) => path.relative(p, f)) };
  }
  const ext = path.extname(p).toLowerCase();
  if (ext === ".sqlite" || ext === ".db") return detectSqlite(p);
  if (ext === ".jsonl") return detectJsonl(p);
  return { ok: true, kind: ext.replace(".", ""), files: 1 };
}

function detectSqlite(file) {
  let db = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    const info = [];
    for (const t of tables) {
      let cols = [];
      try {
        cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
      } catch {
        continue;
      }
      let count = 0;
      try {
        count = db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
      } catch {
        count = 0;
      }
      info.push({ table: t, columns: cols, count, matched: matchMessageTable(cols) });
    }
    info.sort((a, b) => (b.matched ? 1 : 0) - (a.matched ? 1 : 0) || b.count - a.count);
    return { ok: true, kind: "sqlite", tables: info, suggested: info.find((x) => x.matched) || info[0] || null };
  } catch (e) {
    return { ok: false, message: `打开 SQLite 失败：${e.message}` };
  } finally {
    try { if (db) db.close(); } catch {   }
  }
}


function matchMessageTable(columns) {
  const lower = columns.map((c) => String(c).toLowerCase());
  const has = (k) => lower.some((c) => c.includes(k));
  const score = (has("role") ? 2 : 0) + (has("content") || has("text") || has("message") ? 2 : 0) + (has("session") ? 1 : 0) + (has("time") || has("created") ? 1 : 0);
  return score >= 4;
}

function detectJsonl(file) {
  let fd = null;
  try {
    const size = fs.statSync(file).size;
    const buf = Buffer.alloc(Math.min(size, 64 * 1024));
    fd = fs.openSync(file, "r");
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    fd = null;
    const head = buf.toString("utf8").split("\n").slice(0, 5).filter(Boolean);
    const sample = head.map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
    return { ok: true, kind: "jsonl", sizeBytes: size, sampleKeys: sample.length ? Object.keys(sample[0]) : [], sample };
  } catch (e) {
    return { ok: false, message: `读取失败：${e.message}` };
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch {   }
    }
  }
}


function matchColumn(columns, semantic) {
  const lower = columns.map((c) => String(c).toLowerCase());
  for (const alias of FIELD_ALIASES[semantic] || [semantic]) {
    const idx = lower.indexOf(String(alias).toLowerCase());
    if (idx >= 0) return columns[idx];
  }
  const partial = lower.findIndex((c) => c.includes(String(semantic).toLowerCase()));
  return partial >= 0 ? columns[partial] : null;
}

function parseSqlite(source, cursor, opts, onItem) {
  let db = null;
  try {
    db = new DatabaseSync(source.path, { readOnly: true });
  } catch (e) {
    return { items: 0, nextCursor: cursor, note: `打开库失败（可能被占用或 WAL 待恢复）：${e.message}` };
  }
  try {
    return parseSqliteInner(db, source, cursor, opts, onItem);
  } finally {
    try { db.close(); } catch {   }
  }
}


const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function parseSqliteInner(db, source, cursor, opts, onItem) {


  const table = source.table || (cursor && cursor.table) || (detectSqlite(source.path).suggested || {}).table;
  if (!table) return { items: 0, total: 0, nextCursor: cursor, note: "未识别到消息表" };
  if (!SAFE_IDENT.test(table)) return { items: 0, total: 0, nextCursor: cursor, note: "表名含非法字符，已拒绝" };
  let columnDefs = [];
  try {
    columnDefs = db.prepare(`PRAGMA table_info(${table})`).all();
  } catch (e) {
    return { items: 0, total: 0, nextCursor: cursor, note: `读取表结构失败：${e.message}` };
  }
  const columns = columnDefs.map((c) => c.name);

  const withoutRowid = (() => {
    try {
      const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table);
      return !!(ddl && ddl.sql && /WITHOUT\s+ROWID/i.test(ddl.sql));
    } catch {
      return false;
    }
  })();


  const declaredIntPk = columnDefs.find((c) => Number(c.pk) > 0 && /INT/i.test(String(c.type || "")));
  const namedIntId = columnDefs.find((c) => /^(id|_id)$/i.test(c.name) && /INT/i.test(String(c.type || "")));
  const numericPk = declaredIntPk || namedIntId;

  const pkCols = columnDefs.filter((c) => Number(c.pk) > 0);
  const textPk = pkCols.length === 1 && !/INT/i.test(String(pkCols[0].type || "")) ? pkCols[0] : null;
  const numericKey = numericPk && SAFE_IDENT.test(numericPk.name) ? numericPk.name : null;
  const textKey = textPk && SAFE_IDENT.test(textPk.name) ? textPk.name : null;


  const idCol = numericKey || (withoutRowid ? textKey : "rowid");
  const isTextKey = !!(withoutRowid && textKey && idCol === textKey);
  const roleCol = matchColumn(columns, "role");
  const contentCol = matchColumn(columns, "content");
  const timeCol = matchColumn(columns, "time");
  const sessionCol = matchColumn(columns, "session");
  const cwdCol = matchColumn(columns, "cwd");


  if (!contentCol && looksLikeZcodeDb(db, columns)) {
    return parseZcodeParts(db, source, cursor, opts, onItem);
  }


  if (!contentCol) {
    return { items: 0, total: 0, nextCursor: cursor, note: `表 ${table} 没有可识别的正文列（content/message/text 之类），无法导入；如为 ZCode 库请检查结构` };
  }

  const limit = Math.max(1, Math.min(Number(opts.batchSize || 500), 2000));


  const rawLast = cursor && cursor.lastId;
  const lastId = isTextKey ? String(rawLast == null ? "" : rawLast) : Number(rawLast) || 0;
  let rows = [];
  let total = 0;
  const fullScan = !idCol;

  const selectCols = idCol === "rowid" ? "rowid AS __rowid, *" : "*";
  try {
    rows = fullScan
      ? db.prepare(`SELECT ${selectCols} FROM ${table} LIMIT ?`).all(limit)
      : db.prepare(`SELECT ${selectCols} FROM ${table} WHERE ${idCol} > ? ORDER BY ${idCol} ASC LIMIT ?`).all(lastId, limit);
    total = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
  } catch (e) {
    return { items: 0, total: 0, nextCursor: cursor, note: `查询失败：${e.message}` };
  }
  let emitted = 0;
  let maxId = lastId;
  for (const row of rows) {
    const cursorValue = fullScan ? 0 : idCol === "rowid" ? row.__rowid : row[idCol];


    if (isTextKey) maxId = cursorValue == null ? maxId : String(cursorValue);
    else maxId = Math.max(maxId, Number(cursorValue) || maxId);
    const content = flattenContent(row[contentCol]);
    if (!content || content.length < 20) continue;
    const role = String(row[roleCol] || "unknown");
    if (role === "system" || role === "tool" || role === "developer") continue;
    if (isHarnessNoise(content)) continue;
    onItem({
      source: source.id,
      title: content.split("\n")[0].slice(0, 80),
      body: content,
      role,
      session: sessionCol ? row[sessionCol] : "",
      created: parseTime(row[timeCol]),
      cwd: cwdCol ? row[cwdCol] || "" : "",
      origin: `sqlite:${table}#${fullScan ? emitted : row[idCol]}`,
    });
    emitted++;
  }
  return {
    items: emitted,
    table,
    total,

    more: !fullScan && rows.length >= limit,
    note: fullScan
      ? `该表无可用的主键/rowid，仅导入首批 ${emitted}/${total} 条（重复运行不会重复写入）；如需全量请先给表补主键或换用其他导出格式`
      : "",
    nextCursor: { ...(cursor || {}), lastId: maxId, table, cursorColumn: idCol || "(full-scan)" },
  };
}


function looksLikeZcodeDb(db, columns) {
  const lower = columns.map((c) => String(c).toLowerCase());
  if (!lower.includes("data")) return false;
  if (!lower.some((c) => c.endsWith("_id"))) return false;
  try {
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='message'").get();
  } catch {
    return false;
  }
}

function parseZcodeParts(db, source, cursor, opts, onItem) {
  const lastId = Number(cursor && cursor.lastId) || 0;

  const limit = Math.max(1, Math.min(Number(opts.batchSize || 500), 2000));
  let rows = [];
  try {


    rows = db.prepare(
      `SELECT p.rowid AS __rowid, p.session_id AS __session, p.time_created AS __ts, p.data AS __pdata, m.data AS __mdata
         FROM part p LEFT JOIN message m ON m.id = p.message_id
        WHERE p.rowid > ? AND p.data LIKE '%"type":"text"%' ORDER BY p.rowid ASC LIMIT ?`,
    ).all(lastId, limit);
  } catch (e) {
    return { items: 0, nextCursor: cursor, note: `查询 part 失败：${e.message}` };
  }
  let emitted = 0;
  let maxId = lastId;
  for (const row of rows) {
    maxId = Math.max(maxId, Number(row.__rowid) || maxId);
    let part = null;
    try { part = JSON.parse(row.__pdata); } catch { continue; }
    if (!part || part.type !== "text") continue;
    const content = String(part.text || "").trim();
    if (!content || content.length < 20) continue;
    if (isHarnessNoise(content)) continue;
    let msg = null;
    try { msg = JSON.parse(row.__mdata); } catch {   }
    const role = String((msg && msg.role) || "unknown");
    if (role === "system" || role === "tool" || role === "developer") continue;
    const envInfo = msg && msg.contextSnapshot && msg.contextSnapshot.envInfo;
    onItem({
      source: source.id,
      title: content.split("\n")[0].slice(0, 80),
      body: content,
      role,
      session: row.__session || "",
      created: Number(row.__ts) || 0,
      cwd: (envInfo && envInfo.cwd) || "",
      origin: `zcode:part#${row.__rowid}`,
    });
    emitted++;
  }
  return {
    items: emitted,
    more: rows.length >= limit,
    nextCursor: { ...(cursor || {}), lastId: maxId, table: "part", cursorColumn: "rowid", source: "zcode" },
    note: "",
  };
}

const TRAE_DB_SUBPATH = path.join("ModularData", "ai-agent", "database.db");


let sqlcipherModule = null;
function requireSqlcipher() {
  if (!sqlcipherModule) sqlcipherModule = require("../../sqlcipher.cjs");
  return sqlcipherModule;
}


function discoverTraeDbs(root) {
  const out = [];
  if (!root) return out;
  const candidates = [];
  if (/\.db$/i.test(root)) candidates.push(root);
  candidates.push(path.join(root, TRAE_DB_SUBPATH));
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory()) candidates.push(path.join(root, e.name, TRAE_DB_SUBPATH));
    }
  } catch {

  }
  for (const file of candidates) {
    if (out.some((d) => d.file === file)) continue;
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(file).size;
    } catch {
      continue;
    }

    out.push({ app: path.basename(path.dirname(path.dirname(path.dirname(file)))), file, sizeBytes });
  }
  return out;
}

function probeTrae(source) {
  const dbs = discoverTraeDbs(source.path);
  return {
    ...source,
    exists: dbs.length > 0,
    items: dbs.length,
    sizeBytes: dbs.reduce((s, d) => s + d.sizeBytes, 0),
    format: source.kind,
    databases: dbs.map((d) => ({ app: d.app, file: d.file, sizeBytes: d.sizeBytes })),
    note: dbs.length
      ? `已识别 ${dbs.map((d) => d.app).join(" / ")} 的加密会话库`
      : "未找到 Trae 系会话库（期望 <应用>/ModularData/ai-agent/database.db）",
  };
}


function detectTrae(root) {
  const dbs = discoverTraeDbs(root);
  if (!dbs.length) return { ok: false, message: "未找到 Trae 系会话库（期望 <应用>/ModularData/ai-agent/database.db）" };
  return {
    ok: true,
    kind: "trae",
    databases: dbs.map((d) => ({ app: d.app, file: d.file, sizeBytes: d.sizeBytes })),
    hint: "加密库由 AgentHub 内置 SQLCipher 解密读取，表结构在导入干跑里校验",
  };
}


function copyDbToTemp(file, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    const base = path.basename(file);
    for (const ext of ["", "-wal", "-shm"]) {
      const from = file + ext;
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dir, base + ext));
    }
  } catch (e) {
    rmTempDir(dir);
    throw e;
  }
  sweepStale(prefix, dir);
  return dir;
}


function traeUserText(content) {
  if (!content) return "";
  let arr = null;
  try {
    arr = JSON.parse(String(content));
  } catch {
    return "";
  }
  if (!Array.isArray(arr)) return "";
  return arr
    .filter((x) => x && typeof x.text_content === "string" && (!x.type || x.type === "text"))
    .map((x) => x.text_content.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}


function traeAssistantText(content) {
  if (!content) return "";
  let o = null;
  try {
    o = JSON.parse(String(content));
  } catch {
    return "";
  }
  const msgs = o && Array.isArray(o.messages) ? o.messages : [];
  const parts = [];
  for (const m of msgs) {
    const thought = m && m.plan_item && typeof m.plan_item.thought === "string" ? m.plan_item.thought.trim() : "";
    if (thought) parts.push(thought);
  }

  return [...new Set(parts)].join("\n\n").trim();
}


function readTraeDb(entry, lastId, limit, onItem) {
  const out = { ok: false, lastId, more: false, note: "" };
  let sqlcipher = null;
  try {
    sqlcipher = requireSqlcipher();
  } catch (e) {
    return { ...out, note: `Trae 需要 SQLCipher 支持：${e.message}` };
  }
  if (!sqlcipher.available()) return { ...out, note: "Trae 需要 SQLCipher 支持（resources/sqlcipher 缺失或损坏）" };
  let tmpDir = "";
  let db = null;
  try {
    tmpDir = copyDbToTemp(entry.file, "agenthub-trae-import-");
    db = sqlcipher.open(path.join(tmpDir, path.basename(entry.file)));


    const projects = new Map();
    for (const r of sqlcipher.queryAll(db, "SELECT project_id, absolute_path FROM project")) {
      projects.set(String(r.project_id), String(r.absolute_path || ""));
    }
    const sessions = new Map();
    for (const r of sqlcipher.queryAll(db, "SELECT session_id, project_id FROM chat_session")) {
      sessions.set(String(r.session_id), { cwd: projects.get(String(r.project_id)) || "" });
    }

    const from = Math.max(0, Math.floor(Number(lastId) || 0));

    let floor = from;
    if (from > 0) {
      const mx = sqlcipher.queryAll(db, "SELECT COALESCE(MAX(id), 0) AS __max FROM chat_message");
      if ((Number(mx && mx[0] && mx[0].__max) || 0) < from) floor = 0;
    }
    const rows = sqlcipher.queryAll(
      db,
      `SELECT m.id AS __id, m.session_id AS __session, m.message_role AS __role,
              m.created_at AS __ts, g.content AS __general, t.content AS __task
         FROM chat_message m
         LEFT JOIN chat_message_general g ON g.message_id = m.message_id AND g.deleted_at = 0
         LEFT JOIN chat_message_task t ON t.message_id = m.message_id AND t.deleted_at = 0
        WHERE m.id > ${floor} AND m.deleted_at = 0
        ORDER BY m.id ASC LIMIT ${limit}`,
    );

    let maxId = floor;
    for (const row of rows) {
      const id = Number(row.__id) || 0;
      maxId = Math.max(maxId, id);
      const role = String(row.__role || "");

      const body =
        role === "user"
          ? traeUserText(row.__general) || traeAssistantText(row.__task)
          : traeAssistantText(row.__task) || traeUserText(row.__general);
      if (!body || body.length < 20) continue;
      if (isHarnessNoise(body)) continue;
      const session = String(row.__session || "");
      onItem({
        title: body.split("\n")[0].slice(0, 80),
        body,
        role: role === "user" ? "user" : "assistant",
        session,
        created: parseTime(row.__ts),
        cwd: (sessions.get(session) || {}).cwd || "",
        origin: `trae:${entry.app}:${id}`,
      });
    }
    return { ok: true, lastId: maxId, more: rows.length >= limit, note: "" };
  } catch (e) {
    return { ...out, note: `读取失败：${e.message}` };
  } finally {
    try {
      if (db) sqlcipher.close(db);
    } catch {

    }
    if (tmpDir) rmTempDir(tmpDir);
  }
}

function parseTrae(source, cursor, opts, onItem) {
  const dbs = discoverTraeDbs(source.path);
  if (!dbs.length) return { items: 0, nextCursor: cursor, note: "未找到 Trae 系会话库" };
  const files = { ...((cursor && cursor.files) || {}) };

  const limit = Math.max(1, Math.min(Number(opts.batchSize || 500), 2000));
  let emitted = 0;
  let more = false;
  let note = "";
  for (const entry of dbs) {
    const r = readTraeDb(entry, Number((files[entry.app] || {}).lastId) || 0, limit, (item) => {
      onItem({ source: source.id, ...item });
      emitted++;
    });
    if (r.note) note = r.note;
    if (r.ok) files[entry.app] = { lastId: r.lastId, table: "chat_message", app: entry.app, file: entry.file };

    if (r.more) {
      more = true;
      break;
    }
  }
  return { items: emitted, more, files: dbs.length, note, nextCursor: { ...(cursor || {}), files } };
}

const AG_LOG_FILES = ["transcript.jsonl", "transcript_full.jsonl", "overview.txt"];


function discoverAntigravityApps(root) {
  const out = [];
  if (!root) return out;
  const candidates = [];
  if (path.basename(root).toLowerCase() === "brain") candidates.push(path.dirname(root));
  candidates.push(root, path.join(root, "antigravity"), path.join(root, "antigravity-ide"));
  for (const dir of candidates) {
    if (out.includes(dir)) continue;
    try {
      if (fs.statSync(path.join(dir, "brain")).isDirectory()) out.push(dir);
    } catch {

    }
  }
  return out;
}


function listAntigravitySessions(appDir) {
  const brain = path.join(appDir, "brain");
  const out = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(brain, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return out;
  }
  for (const id of dirs) {
    const logsDir = path.join(brain, id, ".system_generated", "logs");
    let file = "";
    for (const name of AG_LOG_FILES) {
      try {
        if (fs.statSync(path.join(logsDir, name)).size > 0) {
          file = path.join(logsDir, name);
          break;
        }
      } catch {

      }
    }
    out.push({ app: path.basename(appDir), id, file });
  }
  return out;
}


function uriToPath(uri) {
  try {
    const s = String(uri || "");
    if (!/^file:\/\//i.test(s)) return "";
    return decodeURIComponent(s.replace(/^file:\/\//i, "")).replace(/^\/([A-Za-z]:)/, "$1");
  } catch {
    return "";
  }
}


function readAntigravitySummaries(appDir) {
  const file = path.join(appDir, "conversation_summaries.db");
  const map = new Map();
  if (!fs.existsSync(file)) return map;
  let conn = null;
  try {
    conn = openReadOnly(file, "agenthub-ag-sum-");
    for (const r of conn.prepare("SELECT conversation_id, workspace_uris FROM conversation_summaries").all()) {
      let cwd = "";
      try {
        const uris = JSON.parse(String(r.workspace_uris || "[]"));
        for (const u of Array.isArray(uris) ? uris : []) {
          cwd = uriToPath(u);
          if (cwd) break;
        }
      } catch {

      }
      map.set(String(r.conversation_id), { cwd });
    }
  } catch {

  } finally {
    try {
      if (conn) conn.close();
    } catch {

    }
  }
  return map;
}


function antigravityCwdFromMeta(raw) {
  const m = String(raw || "").match(/Active Document:\s*([^\r\n]+)/);
  if (!m) return "";
  const p = m[1].replace(/\s*\([A-Z_]+\)\s*$/, "").trim();
  try {
    return p ? path.dirname(p) : "";
  } catch {
    return "";
  }
}


function cleanAntigravityUserInput(raw) {
  const text = String(raw || "");
  const requests = [...text.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/g)].map((m) => m[1].trim()).filter(Boolean);
  if (requests.length) return requests.join("\n");
  return text.split(/<ADDITIONAL_METADATA>/i)[0].trim();
}


function antigravityItem(obj, session, summaries) {
  const src = String(obj.source || "");
  const type = String(obj.type || "");
  const raw = typeof obj.content === "string" ? obj.content : "";
  if (!raw.trim()) return null;
  const base = {
    session: session.id,
    created: parseTime(obj.created_at),
    origin: `antigravity:${session.app}:${session.id}#${obj.step_index == null ? "" : obj.step_index}`,
  };
  if (src === "USER_EXPLICIT" && type === "USER_INPUT") {
    const body = cleanAntigravityUserInput(raw);
    if (body.length < 20 || isHarnessNoise(body)) return null;
    return {
      ...base,
      title: body.split("\n")[0].slice(0, 80),
      body,
      role: "user",
      cwd: (summaries.get(session.id) || {}).cwd || antigravityCwdFromMeta(raw),
    };
  }
  if (src === "MODEL" && type === "PLANNER_RESPONSE") {
    const body = raw.trim();
    if (body.length < 20 || isHarnessNoise(body)) return null;
    return {
      ...base,
      title: body.split("\n")[0].slice(0, 80),
      body,
      role: "assistant",
      cwd: (summaries.get(session.id) || {}).cwd || "",
    };
  }
  return null;
}

function probeAntigravity(source) {
  const apps = discoverAntigravityApps(source.path);
  let logs = 0;
  let sizeBytes = 0;
  for (const appDir of apps) {
    for (const s of listAntigravitySessions(appDir)) {
      if (!s.file) continue;
      logs++;
      try {
        sizeBytes += fs.statSync(s.file).size;
      } catch {

      }
    }
  }
  return {
    ...source,
    exists: apps.length > 0,
    items: logs,
    sizeBytes,
    format: source.kind,
    apps: apps.map((d) => path.basename(d)),
    note: apps.length
      ? `已识别 ${apps.map((d) => path.basename(d)).join(" / ")} 的 ${logs} 份会话日志`
      : "未找到 Antigravity 会话目录（期望 <根>/antigravity[-ide]/brain）",
  };
}

function detectAntigravity(root) {
  const apps = discoverAntigravityApps(root);
  if (!apps.length) return { ok: false, message: "未找到 Antigravity 会话目录（期望 <根>/antigravity[-ide]/brain）" };
  return {
    ok: true,
    kind: "antigravity",
    apps: apps.map((appDir) => {
      const sessions = listAntigravitySessions(appDir);
      return {
        app: path.basename(appDir),
        conversations: sessions.length,
        withLog: sessions.filter((s) => s.file).length,
        logNames: [...new Set(sessions.filter((s) => s.file).map((s) => path.basename(s.file)))],
        summariesDb: fs.existsSync(path.join(appDir, "conversation_summaries.db")),
      };
    }),
    hint: "旧版 .pb 会话整文件加密、密钥不在本机，解析器只读日志型的 .jsonl/.txt",
  };
}

function parseAntigravity(source, cursor, opts, onItem) {
  const apps = discoverAntigravityApps(source.path);
  if (!apps.length) return { items: 0, nextCursor: cursor, note: "未找到 Antigravity 会话目录" };
  const files = { ...((cursor && cursor.files) || {}) };
  const maxFiles = Number(opts.maxFiles || 200);
  const state = [];
  for (const appDir of apps) {
    const summaries = readAntigravitySummaries(appDir);
    for (const s of listAntigravitySessions(appDir)) {
      if (!s.file) continue;
      const key = `${s.app}/${s.id}/${path.basename(s.file)}`;
      let size = 0;
      try {
        size = fs.statSync(s.file).size;
      } catch {

      }
      state.push({ ...s, key, prev: Number(files[key] || 0), size, summaries });
    }
  }


  const pending = state.filter((x) => x.prev !== x.size);
  const chosen = pending.slice(0, maxFiles);
  let emitted = 0;
  let more = pending.length > chosen.length;
  for (const x of chosen) {
    let consumed = x.prev;
    try {
      const r = readNewLines(x.file, x.prev, (line) => {
        let obj = null;
        try {
          obj = JSON.parse(line);
        } catch {
          return;
        }
        const item = antigravityItem(obj, x, x.summaries);
        if (!item) return;
        onItem({ source: source.id, ...item });
        emitted++;
      }, { maxChunkBytes: Number(opts.maxChunkBytes || 8 * 1024 * 1024) });

      if (r.truncated) more = true;

      if (r.shrunk) {
        consumed = 0;
        more = true;
      } else {
        consumed = r.consumed;
      }
    } catch {
      consumed = x.prev;
    }
    files[x.key] = consumed;
  }
  return { items: emitted, more, files: state.length, nextCursor: { ...(cursor || {}), files } };
}

function readNewLines(file, fromByte, onLine, opts = {}) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    if (size <= fromByte) return { lines: 0, size, consumed: fromByte, shrunk: size < fromByte };
    const maxChunk = Number(opts.maxChunkBytes || 8 * 1024 * 1024);
    const readBytes = Math.min(size - fromByte, maxChunk);
    const buf = Buffer.alloc(readBytes);
    fs.readSync(fd, buf, 0, readBytes, fromByte);
    const text = buf.toString("utf8");
    const parts = text.split("\n");
    const complete = parts.slice(0, -1);
    if (complete.length === 0) {
      if (readBytes === size - fromByte) {

        if (text.trim()) onLine(text);
        return { lines: text.trim() ? 1 : 0, size, consumed: size, shrunk: false, truncated: false };
      }

      let nextLf = -1;
      const scanBuf = Buffer.alloc(64 * 1024);
      let scanPos = fromByte + readBytes;
      while (scanPos < size) {
        const n = fs.readSync(fd, scanBuf, 0, Math.min(scanBuf.length, size - scanPos), scanPos);
        if (n <= 0) break;
        const idx = scanBuf.subarray(0, n).indexOf(0x0a);
        if (idx >= 0) {
          nextLf = scanPos + idx;
          break;
        }
        scanPos += n;
      }
      const consumed = nextLf >= 0 ? nextLf + 1 : size;
      return { lines: 0, size, consumed, shrunk: false, truncated: consumed < size, skippedOversized: true };
    }
    for (const line of complete) if (line.trim()) onLine(line);
    const consumed = fromByte + Buffer.byteLength(complete.map((l) => l + "\n").join(""), "utf8");
    return { lines: complete.length, size, consumed, shrunk: false, truncated: readBytes < size - fromByte };
  } finally {
    fs.closeSync(fd);
  }
}

function readHeadCwd(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    for (const line of buf.slice(0, n).toString("utf8").split("\n").slice(0, 5)) {
      try {
        const o = JSON.parse(line);
        const c = o && o.payload && o.payload.cwd;
        if (typeof c === "string" && c) return c;
      } catch {   }
    }
  } catch {   } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch {   } }
  }
  return "";
}

function parseJsonl(source, cursor, opts, onItem) {
  const files = fs.statSync(source.path).isDirectory() ? walk(source.path, [".jsonl"]) : [source.path];
  const cursors = { ...((cursor && cursor.files) || {}) };
  let emitted = 0;
  let scannedFiles = 0;
  const maxFiles = Number(opts.maxFiles || 200);


  const state = files.map((file) => {
    const key = path.relative(source.path, file).replace(/\\/g, "/");
    let size = 0;
    try { size = fs.statSync(file).size; } catch {   }
    return { file, key, prev: Number(cursors[key] || 0), size };
  });
  const pending = state.filter((x) => x.prev !== x.size);


  const dirCwdCache = new Map();
  const cwdOfDir = (dir) => {
    if (dirCwdCache.has(dir)) return dirCwdCache.get(dir);
    const p = opts.pathReverse === false ? "" : reverseSessionDirName(dir);
    dirCwdCache.set(dir, p);
    return p;
  };
  const chosen = pending.slice(0, maxFiles);

  let more = pending.length > chosen.length;
  for (const { file, key, prev } of chosen) {
    scannedFiles++;
    let consumed = prev;

    let fileCwd = cwdOfDir(path.basename(path.dirname(file)));
    if (prev > 0) fileCwd = readHeadCwd(file) || fileCwd;
    try {
      const r = readNewLines(file, prev, (line) => {
        let obj;
        try { obj = JSON.parse(line); } catch { return; }
        const metaCwd = obj && obj.payload && obj.payload.cwd;
        if (typeof metaCwd === "string" && metaCwd) fileCwd = metaCwd;
        const node = unwrapEnvelope(obj);
        const content = flattenContent(pick(node, FIELD_ALIASES.content) || node);
        if (!content || content.length < 20) return;
        const role = String(pick(node, FIELD_ALIASES.role) || "unknown");

        if (role === "system" || role === "tool" || role === "developer") return;
        if (isHarnessNoise(content)) return;
        onItem({
          source: source.id,
          title: content.split("\n")[0].slice(0, 80),
          body: content,
          role,
          session: pick(node, FIELD_ALIASES.session) || pick(obj, FIELD_ALIASES.session) || "",
          created: parseTime(pick(node, FIELD_ALIASES.time)) || parseTime(pick(obj, FIELD_ALIASES.time)),
          cwd: pick(node, ["cwd"]) || pick(obj, ["cwd"]) || fileCwd || "",
          origin: `${key}`,
        });
        emitted++;
      }, { maxChunkBytes: Number(opts.maxChunkBytes || 8 * 1024 * 1024) });

      if (r.truncated) more = true;

      if (r.shrunk) { consumed = 0; more = true; }
      else consumed = r.consumed;
    } catch {
      consumed = prev;
    }
    cursors[key] = consumed;
  }
  return { items: emitted, files: scannedFiles, more, nextCursor: { ...(cursor || {}), files: cursors } };
}

function parseMarkdown(source, cursor, opts, onItem) {
  const files = fs.statSync(source.path).isDirectory() ? walk(source.path, opts.ext || [".md"]) : [source.path];
  const seen = { ...((cursor && cursor.files) || {}) };
  let emitted = 0;
  const rules = opts.md || {};

  const maxFiles = Number(opts.maxFiles || 200);


  const state = files.map((file) => {
    const key = path.relative(source.path, file).replace(/\\/g, "/");
    let mtime = 0;
    try { mtime = Math.round(fs.statSync(file).mtimeMs); } catch {   }
    const prev = seen[key];
    return { file, key, mtime, changed: !mtime || !prev || prev.mtime !== mtime };
  });
  const changed = state.filter((x) => x.changed);


  const chosen = changed.slice(0, maxFiles);
  for (const { file, key, mtime } of chosen) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const { fm, body } = parseFrontmatter(text);
    const observations = [];
    if (rules.observationMarkers !== false) {
      for (const line of body.split("\n")) {
        const m = NOTE_MARKER.exec(line.trim());
        if (m) observations.push({ category: m[1].toLowerCase(), text: m[2].trim() });
      }
    }
    const tags = new Set(Array.isArray(fm.tags) ? fm.tags.map(String) : String(fm.tags || "").split(/[,，\s]+/).filter(Boolean));
    if (rules.extractTags !== false) {
      const matches = body.match(INLINE_TAG);
      for (const t of matches || []) tags.add(t.replace("#", ""));
    }
    const wiki = [];
    if (rules.extractWikiLinks) {
      const m = body.match(WIKILINK);
      for (const x of m || []) wiki.push(String(x).replace(/\[\[|\]\]/g, ""));
    }
    const base = path.basename(file).replace(/\.md$/i, "");

    const projectCandidate = fm.project
      || (opts.pathReverse === false ? "" : reverseClaudeDirName(path.basename(path.dirname(file))))
      || "";

    const proseItem = body.trim()
      ? [{
          source: source.id,
          title: fm.title || base,
          body: body.trim(),
          type: fm.category === "decision" ? "decision" : "note",
          tags: [...tags],
          created: parseTime(fm.created || fm.date) || mtime,
          project: projectCandidate,
          origin: key,
          refs: wiki,
        }]
      : [];
    const items = (observations.length
      ? observations.map((o) => ({
          source: source.id,
          title: o.text.slice(0, 80),
          body: o.text,
          type: o.category === "decision" ? "decision" : "note",
          tags: [...tags],
          created: parseTime(fm.created || fm.date) || mtime,
          project: projectCandidate,
          origin: key,
        }))
      : proseItem).concat(observations.length ? proseItem : []);
    for (const it of items) {
      if (!String(it.body || "").trim()) continue;
      onItem(it);
      emitted++;
    }
    seen[key] = { mtime, at: Date.now() };
  }
  return { items: emitted, files: files.length, more: changed.length > chosen.length, nextCursor: { ...(cursor || {}), files: seen } };
}

function parseTime(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return v > 1e12 ? v : v * 1000;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : 0;
}

function pickParser(source) {
  const kind = source.kind || "";
  if (kind === "sqlite") return { id: "sqlite", parse: parseSqlite, detect: detectSqlite };
  if (kind === "jsonl") return { id: "jsonl", parse: parseJsonl, detect: detectJsonl };
  if (kind === "dsh") return { id: "dsh", parse: dshSession.parse, detect: dshSession.detectSource };
  if (kind === "trae") return { id: "trae", parse: parseTrae, detect: detectTrae };
  if (kind === "antigravity") return { id: "antigravity", parse: parseAntigravity, detect: detectAntigravity };
  return { id: "md", parse: parseMarkdown, detect: () => ({ ok: true, kind: "md" }) };
}

module.exports = {
  probeSource,
  detectSource,
  pickParser,
  parseSqlite,
  parseJsonl,
  parseMarkdown,
  parseTrae,
  parseAntigravity,
  parseDsh: dshSession.parse,
  readNewLines,
  walk,
  FIELD_ALIASES,

  discoverTraeDbs,
  discoverAntigravityApps,
  listAntigravitySessions,
};
