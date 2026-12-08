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
const { normalizeModel, providerByModel } = require("./adapter-zcode.cjs");
const { intNum: num, toMs } = require("./adapter-utils.cjs");

const ID = "autoclaw";
const NAME = "AutoClaw";

function appDataDir() {
  return roamingAppData();
}


function candidateRoots() {
  const env = String(process.env.AUTOCLAW_USAGE_HOME || "").trim();
  if (env) return [path.resolve(env)];
  return [
    path.join(appDataDir(), "AutoClaw-official"),
    path.join(appDataDir(), "AutoClaw-oversea-official"),
    path.join(appDataDir(), "AutoClaw"),
  ];
}


function accountDbs(dir) {
  if (!dir) return [];
  const direct = path.join(dir, "runtime.sqlite");
  if (fs.existsSync(direct)) return [direct];
  const nested = path.join(dir, "runtime", "runtime.sqlite");
  if (fs.existsSync(nested)) return [nested];
  const accountsDir = path.join(dir, "accounts");
  const out = [];
  try {
    for (const entry of fs.readdirSync(accountsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const db = path.join(accountsDir, entry.name, "runtime", "runtime.sqlite");
      if (fs.existsSync(db)) out.push(db);
    }
  } catch {

  }
  return out;
}


function detect() {
  for (const root of candidateRoots()) {
    if (accountDbs(root).length > 0) return root;
  }
  return null;
}


function validate(dir) {
  try {
    return accountDbs(dir).some((db) => fs.statSync(db).size > 0);
  } catch {
    return false;
  }
}


function getDeviceId(dir) {
  let cur = dir ? path.resolve(dir) : null;
  for (let i = 0; cur && i < 4; i++) {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(cur, "device", "device-id.json"), "utf8"));
      if (typeof v.deviceId === "string" && v.deviceId) return v.deviceId;
    } catch {

    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const root of (dir ? [dir, ...candidateRoots()] : candidateRoots())) {
    const dbs = accountDbs(root);
    if (dbs.length > 0) {

      const parts = dbs[0].split(/[\\/]/);
      return parts[parts.length - 3] || null;
    }
  }
  return null;
}

function parseUsage(raw) {
  if (!raw) return null;
  try {
    const u = JSON.parse(raw);
    if (!u || typeof u !== "object") return null;
    return {
      input: num(u.input),
      output: num(u.output),
      cacheRead: num(u.cacheRead),
      cacheWrite: num(u.cacheWrite),
      totalTokens: num(u.totalTokens),
    };
  } catch {
    return null;
  }
}


function providerFor(modelRaw) {
  return providerByModel(String(modelRaw || "")) || providerByModel(normalizeModel(modelRaw)) || "智谱 AutoGLM";
}

function extract(dir, deviceId, deviceName, since) {
  const dbs = accountDbs(dir);
  if (dbs.length === 0) throw new Error(`未找到 ${NAME} 账号数据库：${dir}`);
  const sinceMs = Math.floor(since > 0 ? since : 0);
  const out = [];
  const errors = [];

  for (const dbFile of dbs) {


    const parts = dbFile.split(/[\\/]/);
    const accountKey = parts.length >= 4 ? parts[parts.length - 3] : dbFile;
    let conn;
    try {
      conn = new DatabaseSync(dbFile, { readOnly: true });
    } catch (e) {
      errors.push(`${accountKey}: 打开失败 ${e.message}`);
      continue;
    }
    try {


      const has = (table) => {

        const cols = conn.prepare(`PRAGMA table_info(${table})`).all();
        return cols.length > 0;
      };

      if (has("work_runs")) {
        const runCols = new Set(conn.prepare("PRAGMA table_info(work_runs)").all().map((c) => c.name));
        if (runCols.has("run_id") && runCols.has("usage_json") && runCols.has("created_at")) {
          const pick = (c) => (runCols.has(c) ? c : "NULL");
          const rows = conn
            .prepare(
              `SELECT run_id, ${pick("session_id")} AS session_id, ${pick("status")} AS status,
                      ${pick("collaboration_mode")} AS collaboration_mode,
                      ${pick("execution_intent")} AS execution_intent,
                      ${pick("connection_model")} AS connection_model,
                      created_at, ${pick("updated_at")} AS updated_at, usage_json
                 FROM work_runs WHERE usage_json IS NOT NULL`
            )
            .all();
          for (const row of rows) {
            const usage = parseUsage(row.usage_json);
            if (!usage) continue;
            if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0) continue;
            const startedAt = toMs(row.created_at);
            if (!startedAt) continue;
            const updatedMs = toMs(row.updated_at) ?? startedAt;
            if (Math.max(updatedMs, startedAt) <= sinceMs) continue;
            const completedMs = row.status === "running" ? null : updatedMs;
            out.push({
              id: `${deviceId}:autoclaw:${accountKey}:run:${row.run_id}`,
              deviceId,
              deviceName,
              source: ID,
              providerId: providerFor(row.connection_model),
              modelId: row.connection_model ? normalizeModel(row.connection_model) : "unknown",
              sessionId: row.session_id || undefined,
              mode: row.collaboration_mode || row.execution_intent || undefined,
              inputTokens: usage.input + usage.cacheRead,
              outputTokens: usage.output,
              reasoningTokens: 0,
              cacheCreationTokens: usage.cacheWrite,
              cacheReadTokens: usage.cacheRead,
              startedAt,
              completedAt: completedMs ?? undefined,
              durationMs: completedMs ? Math.max(0, completedMs - startedAt) : undefined,
              status: row.status || "success",
            });
          }
        }
      }

      if (has("collaboration_run_agent_attempts")) {
        const attemptCols = new Set(conn.prepare("PRAGMA table_info(collaboration_run_agent_attempts)").all().map((c) => c.name));
        if (attemptCols.has("participant_id") && attemptCols.has("usage_json") && attemptCols.has("started_at")) {
          const pick = (c) => {
            const name = c.replace(/^a\./, "");
            return attemptCols.has(name) ? `a.${name}` : "NULL";
          };
          const rows = conn
            .prepare(
              `SELECT a.participant_id, a.attempt, ${pick("a.agent_id")} AS agent_id,
                      ${pick("a.outcome")} AS outcome,
                      ${pick("a.actual_model_json")} AS actual_model_json,
                      a.started_at, ${pick("a.settled_at")} AS settled_at, a.usage_json
                      ${has("collaboration_run_agent_participations") ? ", p.name AS participant_name" : ", NULL AS participant_name"}
                      ${has("work_runs") ? ", r.session_id AS session_id" : ", NULL AS session_id"}
                 FROM collaboration_run_agent_attempts a
                 ${has("collaboration_run_agent_participations") ? "LEFT JOIN collaboration_run_agent_participations p ON p.participation_id = a.participation_id" : ""}
                 ${has("work_runs") ? "LEFT JOIN work_runs r ON r.run_id = a.run_id" : ""}
                WHERE a.usage_json IS NOT NULL`
            )
            .all();
          for (const row of rows) {
            const usage = parseUsage(row.usage_json);
            if (!usage) continue;
            if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0) continue;
            const startedAt = toMs(row.started_at);
            if (!startedAt) continue;
            const settledMs = toMs(row.settled_at);
            if (Math.max(settledMs ?? 0, startedAt) <= sinceMs) continue;
            let modelRaw = null;
            try {
              const m = JSON.parse(row.actual_model_json);
              if (m && typeof m.model === "string") modelRaw = m.model;
            } catch {

            }
            out.push({
              id: `${deviceId}:autoclaw:${accountKey}:attempt:${row.participant_id}:${row.attempt ?? 1}`,
              deviceId,
              deviceName,
              source: ID,
              providerId: providerFor(modelRaw),
              modelId: modelRaw ? normalizeModel(modelRaw) : "unknown",
              sessionId: row.session_id || undefined,
              agent: row.participant_name || row.agent_id || undefined,
              mode: "subagent",
              inputTokens: usage.input + usage.cacheRead,
              outputTokens: usage.output,
              reasoningTokens: 0,
              cacheCreationTokens: usage.cacheWrite,
              cacheReadTokens: usage.cacheRead,
              startedAt,
              completedAt: settledMs ?? undefined,
              durationMs: settledMs ? Math.max(0, settledMs - startedAt) : undefined,
              status: row.outcome || "running",
            });
          }
        }
      }
    } catch (e) {
      errors.push(`${accountKey}: ${e.message}`);
    } finally {
      try { conn.close(); } catch {   }
    }
  }


  if (out.length === 0 && errors.length > 0 && errors.length === dbs.length) {
    throw new Error(`${NAME} 账号库全部不可读：${errors.join("；")}`);
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

module.exports = { id: ID, name: NAME, detect, validate, getDeviceId, extract, _internal: { accountDbs, parseUsage, providerFor, toMs, num } };
