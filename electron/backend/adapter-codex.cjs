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
const crypto = require("node:crypto");
const { normalizeModel, providerName } = require("./adapter-zcode.cjs");
const { homeDir } = require("./adapter-utils.cjs");

const ID = "codex";
const NAME = "Codex";

function defaultDir() {
  return path.join(homeDir(), ".codex");
}

function detect() {
  const dir = defaultDir();
  return fs.existsSync(dir) ? dir : null;
}

function validate(dir) {
  return fs.existsSync(path.join(dir, "sessions"));
}

function getDeviceId(dir) {
  try {
    const value = fs.readFileSync(path.join(dir, "installation_id"), "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

function findRolloutFiles(root) {
  const out = [];
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    if (!current || !fs.existsSync(current)) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile() && /^rollout-.*\.jsonl$/i.test(entry.name)) out.push(full);
    }
  }
  return out;
}

function findRollouts(dir) {
  return findRolloutFiles(path.join(dir, "sessions"));
}

function findArchivedRollouts(dir) {
  return findRolloutFiles(path.join(dir, "archived_sessions"));
}


function buildArchivedIndex(dir) {
  const index = {};
  for (const file of findArchivedRollouts(dir)) {
    try {
      index[file] = fs.statSync(file).size;
    } catch {

    }
  }
  return index;
}

function firstModel(value) {
  if (!value || typeof value !== "object") return null;
  if (typeof value.model === "string" && value.model.trim()) return value.model;
  for (const child of Object.values(value)) {
    const found = firstModel(child);
    if (found) return found;
  }
  return null;
}

function sessionIdFromFile(file) {
  const match = path.basename(file).match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i);
  return match ? match[1] : path.basename(file, ".jsonl");
}


function parseRolloutFile(file, deviceId, deviceName, since) {
  const events = [];
  let sessionId = sessionIdFromFile(file);
  let model = null;


  const fileSeqSalt = crypto.createHash("sha1").update(file).digest("hex").slice(0, 8);
  let fallbackSequence = 0;

  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }

    if (item.type === "session_meta" && typeof item.payload?.id === "string") {
      sessionId = item.payload.id;
    }
    if (!model) model = firstModel(item);

    if (item.type !== "event_msg" || item.payload?.type !== "token_count") continue;
    const usage = item.payload.info?.last_token_usage;
    if (!usage || typeof usage !== "object") continue;
    fallbackSequence++;
    const startedAt = new Date(item.timestamp).getTime();
    if (!Number.isFinite(startedAt) || startedAt <= since) continue;

    events.push({
      sequence: item.ordinal ?? `${fileSeqSalt}:${fallbackSequence}`,
      startedAt,
      usage,
    });
  }

  const modelId = normalizeModel(model || "unknown");
  const out = [];
  for (const event of events) {
    const usage = event.usage;
    out.push({
      id: `${deviceId}:codex:${sessionId}:${event.sequence}`,
      deviceId,
      deviceName,
      source: ID,
      providerId: providerName("openai", modelId),
      modelId,
      sessionId,
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      reasoningTokens: usage.reasoning_output_tokens ?? 0,
      cacheCreationTokens: usage.cache_write_input_tokens ?? 0,
      cacheReadTokens: usage.cached_input_tokens ?? 0,
      startedAt: event.startedAt,
      completedAt: event.startedAt,
      status: "success",
    });
  }
  return out;
}


function extract(dir, deviceId, deviceName, since) {
  if (!validate(dir)) throw new Error(`未找到 Codex 会话目录：${path.join(dir, "sessions")}`);

  const out = [];
  for (const file of findRollouts(dir)) {


    if (since > 0) {
      try {
        if (fs.statSync(file).mtimeMs <= since) continue;
      } catch {

      }
    }
    out.push(...parseRolloutFile(file, deviceId, deviceName, since));
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}


function extractArchived(dir, deviceId, deviceName, knownIndex) {
  const archivedRoot = path.join(dir, "archived_sessions");
  if (!fs.existsSync(archivedRoot)) {
    throw new Error(`未找到 Codex 归档会话目录：${archivedRoot}`);
  }

  const out = [];
  for (const file of findArchivedRollouts(dir)) {
    if (knownIndex) {
      let size = -1;
      try {
        size = fs.statSync(file).size;
      } catch {
        continue;
      }
      if (knownIndex[file] === size) continue;
    }
    out.push(...parseRolloutFile(file, deviceId, deviceName, 0));
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

module.exports = { id: ID, name: NAME, detect, validate, getDeviceId, extract, findArchivedRollouts, buildArchivedIndex, extractArchived };