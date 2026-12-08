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
const { normalizeModel } = require("./adapter-zcode.cjs");
const { openReadOnly } = require("./temp-util.cjs");
const { homeDir, num } = require("./adapter-utils.cjs");

const ID = "mimo";
const NAME = "Xiaomi MiMo";
const PROVIDER = "小米 MiMo";


function defaultDir() {
  return path.join(homeDir(), ".local", "share", "mimocode");
}


function resolveRoot() {
  const env = String(process.env.MIMO_HOME || "").trim();
  return env ? path.resolve(env) : defaultDir();
}

function dbFile(dir) {
  return path.join(dir, "mimocode.db");
}

function detect() {
  const dir = resolveRoot();
  return fs.existsSync(dbFile(dir)) ? dir : null;
}

function validate(dir) {
  return fs.existsSync(dbFile(dir));
}

function getDeviceId(dir) {
  try {
    const value = fs.readFileSync(path.join(dir, "installation_id"), "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}


function mapRow(deviceId, deviceName, row, data) {
  const t = data.tokens && typeof data.tokens === "object" ? data.tokens : {};
  const cache = data.tokens && typeof data.tokens.cache === "object" ? data.tokens.cache : {};
  const input = num(t.input);
  const output = num(t.output);
  const reasoning = num(t.reasoning);
  const cacheWrite = num(cache.write);
  const cacheRead = num(cache.read);
  if (input === 0 && output === 0 && reasoning === 0 && cacheRead === 0 && cacheWrite === 0) return null;

  const startedAt = Number(row.time_created);
  if (!Number.isFinite(startedAt) || startedAt <= 0) return null;
  const completedAt = Number(data.time && data.time.completed);

  return {
    id: `${deviceId}:mimo:${row.id}`,
    deviceId,
    deviceName,
    source: ID,
    providerId: PROVIDER,
    modelId: data.modelID ? normalizeModel(data.modelID) : "unknown",
    sessionId: typeof row.session_id === "string" && row.session_id ? row.session_id : undefined,
    agent: typeof data.agent === "string" && data.agent ? data.agent : undefined,
    mode: typeof data.mode === "string" && data.mode ? data.mode : undefined,


    inputTokens: input + cacheRead,
    outputTokens: output,
    reasoningTokens: reasoning,
    cacheCreationTokens: cacheWrite,
    cacheReadTokens: cacheRead,
    startedAt,
    completedAt: Number.isFinite(completedAt) && completedAt > 0 ? completedAt : undefined,
    status: "success",
  };
}

function extract(dir, deviceId, deviceName, since) {
  if (!validate(dir)) {
    throw new Error(`未找到 ${NAME} 数据库：${dbFile(dir)}`);
  }

  const conn = openReadOnly(dbFile(dir), "dosage-sync-mimo-");
  const out = [];
  try {
    const rows = conn
      .prepare("SELECT id, session_id, time_created, data FROM message WHERE time_created > ? ORDER BY time_created ASC")
      .all(since);
    for (const row of rows) {
      let data;
      try {
        data = JSON.parse(row.data);
      } catch {
        continue;
      }
      if (!data || data.role !== "assistant") continue;
      const rec = mapRow(deviceId, deviceName, row, data);
      if (rec && rec.startedAt > since) out.push(rec);
    }
  } finally {
    conn.close();
  }
  return out;
}

module.exports = { id: ID, name: NAME, detect, validate, getDeviceId, extract, _internal: { mapRow, num } };
