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
const { homeDir, num } = require("./adapter-utils.cjs");

const ID = "grok";
const NAME = "Grok";
const PROVIDER = "xAI";

function defaultDir() {
  return path.join(homeDir(), ".grok");
}


function resolveRoot() {
  const env = String(process.env.GROK_HOME || "").trim();
  return env ? path.resolve(env) : defaultDir();
}

function sessionsDir(dir) {
  return path.join(dir, "sessions");
}


function detect() {
  const dir = resolveRoot();
  return fs.existsSync(dir) ? dir : null;
}


function validate(dir) {
  try {
    return !!dir && fs.statSync(sessionsDir(dir)).isDirectory();
  } catch {
    return false;
  }
}

function getDeviceId(dir) {
  try {
    const value = fs.readFileSync(path.join(dir, "agent_id"), "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}


function findUsageFiles(dir) {
  const out = [];
  const pending = [sessionsDir(dir)];
  while (pending.length) {
    const current = pending.pop();
    if (!current || !fs.existsSync(current)) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile() && entry.name === "usage.json") out.push(full);
    }
  }
  return out;
}


function isoMs(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

function mapEntry(ctx, sessionId, turn, modelId, usage) {
  if (!usage || typeof usage !== "object") return null;
  const input = num(usage.inputTokens);
  const output = num(usage.outputTokens);
  const reasoning = num(usage.reasoningTokens);
  const cacheRead = num(usage.cachedReadTokens);
  const cacheWrite = num(usage.cacheCreationTokens);
  if (input === 0 && output === 0 && reasoning === 0 && cacheRead === 0 && cacheWrite === 0) return null;

  const endedAt = isoMs(turn.endedAt);
  if (endedAt === null || endedAt <= 0) return null;
  const model = modelId ? normalizeModel(modelId) : "unknown";

  return {
    id: `${ctx.deviceId}:grok:${sessionId}:${turn.turnNumber}:${model}`,
    deviceId: ctx.deviceId,
    deviceName: ctx.deviceName,
    source: ID,
    providerId: PROVIDER,
    modelId: model,
    sessionId,
    inputTokens: input,
    outputTokens: output,
    reasoningTokens: reasoning,
    cacheCreationTokens: cacheWrite,
    cacheReadTokens: cacheRead,
    startedAt: endedAt,
    status: "success",
  };
}

function extract(dir, deviceId, deviceName, since) {
  if (!validate(dir)) throw new Error(`未找到 ${NAME} 会话目录：${sessionsDir(dir)}`);
  const ctx = { deviceId, deviceName };
  const out = [];

  for (const file of findUsageFiles(dir)) {


    if (since > 0) {
      try {
        if (fs.statSync(file).mtimeMs <= since) continue;
      } catch {

      }
    }
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (!doc || typeof doc !== "object" || !Array.isArray(doc.turns)) continue;
    const sessionId = typeof doc.sessionId === "string" && doc.sessionId
      ? doc.sessionId
      : path.basename(path.dirname(file));

    for (const turn of doc.turns) {
      if (!turn || typeof turn !== "object") continue;
      const entries = (turn.modelUsage && typeof turn.modelUsage === "object")
        ? Object.entries(turn.modelUsage)
        : [[turn.primaryModelId || "unknown", turn]];
      for (const [modelId, usage] of entries) {
        const rec = mapEntry(ctx, sessionId, turn, modelId, usage);

        if (rec && rec.startedAt > since) out.push(rec);
      }
    }
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

module.exports = { id: ID, name: NAME, detect, validate, getDeviceId, extract, _internal: { mapEntry, num, isoMs } };