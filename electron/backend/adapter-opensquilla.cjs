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
const path = require("node:path");
const { roamingAppData } = require("./platform-paths.cjs");
const { DatabaseSync } = require("node:sqlite");
const { normalizeModel } = require("./adapter-zcode.cjs");
const { num } = require("./adapter-utils.cjs");

const ID = "opensquilla";
const NAME = "OpenSquilla";

function appDataDir() {
  return roamingAppData();
}


function defaultRoot() {
  return path.join(appDataDir(), "@opensquilla", "desktop-electron", "opensquilla");
}


function resolveRoot() {
  const env = String(process.env.OPEN_SQUILLA_HOME || "").trim();
  return env ? path.resolve(env) : defaultRoot();
}

function dbFile(root) {
  return path.join(root, "state", "sessions.db");
}


function detect() {
  const root = resolveRoot();
  return fs.existsSync(dbFile(root)) ? root : null;
}


function validate(root) {
  try {
    return !!root && fs.statSync(dbFile(root)).size > 0;
  } catch {
    return false;
  }
}


function getDeviceId(root) {
  try {
    const telemetry = path.join(root, "state", "install_telemetry.json");
    const text = fs.readFileSync(telemetry, "utf8");
    const v = JSON.parse(text);
    if (typeof v.install_id === "string" && v.install_id) return v.install_id;
  } catch {

  }
  try {
    const gw = path.join(root, "..", "gateway-ownership");
    const names = fs.readdirSync(gw, { withFileTypes: true }).filter((d) => d.isDirectory());
    if (names.length > 0) return names[0].name;
  } catch {

  }
  return null;
}

function mapRow(ctx, row) {
  if (!row || !row.event_id) return null;
  const input = num(row.input_tokens);
  const output = num(row.output_tokens);
  const reasoning = num(row.reasoning_tokens);
  if (input === 0 && output === 0 && reasoning === 0) return null;

  const startedAt = Number(row.started_at_ms);
  if (!Number.isFinite(startedAt) || startedAt <= 0) return null;
  const completedAt = Number(row.completed_at_ms);

  const provider = String(row.provider || "").trim();
  const model = String(row.model || "").trim();
  return {
    id: `${ctx.deviceId}:opensquilla:${row.event_id}`,
    deviceId: ctx.deviceId,
    deviceName: ctx.deviceName,
    source: ID,
    providerId: provider || "未知供应商:opensquilla",
    modelId: model ? normalizeModel(model) : "unknown",
    sessionId: row.session_id || undefined,
    agent: row.agent_id || undefined,
    mode: row.run_kind || undefined,
    inputTokens: input,
    outputTokens: output,
    reasoningTokens: reasoning,
    cacheCreationTokens: num(row.cache_write_tokens),
    cacheReadTokens: num(row.cache_read_tokens),
    startedAt,
    completedAt: Number.isFinite(completedAt) && completedAt > 0 ? completedAt : undefined,
    status: "success",
  };
}

function extract(root, deviceId, deviceName, since) {
  const db = dbFile(root);
  if (!validate(root)) throw new Error(`未找到 ${NAME} 数据库：${db}`);

  const conn = new DatabaseSync(db, { readOnly: true });
  try {
    let cols;
    try {
      cols = new Set(conn.prepare("PRAGMA table_info(usage_events)").all().map((c) => c.name));
    } catch {
      throw new Error(`${NAME} 库中缺少 usage_events 表`);
    }
    if (!cols.has("event_id") || !cols.has("started_at_ms")) {
      throw new Error(`${NAME} usage_events 表结构与发展预期不符（缺 event_id/started_at_ms）`);
    }
    const pick = (c) => (cols.has(c) ? c : "0");
    const pickText = (c) => (cols.has(c) ? c : "''");
    const totalExpr = cols.has("total_tokens")
      ? "total_tokens"
      : `(${pick("input_tokens")} + ${pick("output_tokens")} + ${pick("reasoning_tokens")} + ${pick("cache_read_tokens")} + ${pick("cache_write_tokens")})`;
    const sql = `SELECT event_id,
        ${pickText("session_id")} AS session_id,
        ${pickText("agent_id")} AS agent_id,
        ${pickText("run_kind")} AS run_kind,
        ${pickText("provider")} AS provider,
        ${pickText("model")} AS model,
        started_at_ms,
        ${pick("completed_at_ms")} AS completed_at_ms,
        ${pick("input_tokens")} AS input_tokens,
        ${pick("output_tokens")} AS output_tokens,
        ${pick("reasoning_tokens")} AS reasoning_tokens,
        ${pick("cache_read_tokens")} AS cache_read_tokens,
        ${pick("cache_write_tokens")} AS cache_write_tokens
      FROM usage_events
      WHERE (${totalExpr}) > 0 AND started_at_ms > ?
      ORDER BY started_at_ms`;

    const rows = conn.prepare(sql).all(Math.floor(since > 0 ? since : 0));
    const ctx = { deviceId, deviceName };
    const out = [];
    for (const row of rows) {
      const rec = mapRow(ctx, row);

      if (rec && rec.startedAt > since) out.push(rec);
    }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  } finally {
    conn.close();
  }
}

module.exports = { id: ID, name: NAME, detect, validate, getDeviceId, extract, _internal: { mapRow, num } };