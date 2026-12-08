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
const hostPlatform = require("./platform/index.cjs");
const { normalizeModel, providerName } = require("./adapter-zcode.cjs");

const ID = "reasonix";
const NAME = "Reasonix";


const STATS_FILE_RE = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/i;

const { homeDir, num, toMs, localDateStr } = require("./adapter-utils.cjs");

function candidateRoots() {
  const out = [];
  const expand = (p) => {
    const s = String(p || "").trim();
    if (!s) return null;
    if (s === "~") return homeDir();
    if (s.startsWith("~/") || s.startsWith("~\\")) return path.join(homeDir(), s.slice(2));
    return path.resolve(s);
  };
  for (const key of ["REASONIX_STATE_HOME", "REASONIX_HOME"]) {
    const v = expand(process.env[key]);
    if (v) out.push(v);
  }
  if (hostPlatform.isWindows() && process.env.APPDATA) {
    out.push(path.join(process.env.APPDATA, "reasonix"));
  }
  out.push(path.join(homeDir(), ".reasonix"));

  return [...new Set(out)];
}


function detect() {
  for (const dir of candidateRoots()) {
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}


function validate(dir) {
  return !!dir && fs.existsSync(path.join(dir, "stats"));
}

function getDeviceId(dir) {
  for (const name of ["device-id", "device_id", ".device-id", "installation_id"]) {
    try {
      const v = fs.readFileSync(path.join(dir, name), "utf8").trim();
      if (v) return v;
    } catch {

    }
  }
  return null;
}


function defaultModel(dir) {
  for (const file of ["config.toml", "config.json"]) {
    try {
      const text = fs.readFileSync(path.join(dir, file), "utf8");

      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const m = trimmed.match(/default_model\s*=\s*["']([^"']+)["']/) || trimmed.match(/"default_model"\s*:\s*"([^"]+)"/);
        if (m && m[1]) return m[1];
      }
    } catch {

    }
  }
  return "";
}

function pick(obj, keys) {
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

const TS_KEYS = ["ts", "timestamp", "time", "at", "createdAt", "created_at", "startedAt", "started_at", "completedAt", "ratedAt"];


function recordTs(rec) {
  return toMs(pick(rec, TS_KEYS));
}


function findStatsFiles(statsDir, since) {
  let entries;
  try {
    entries = fs.readdirSync(statsDir);
  } catch {
    return [];
  }

  const minDate = since > 0 ? localDateStr(since - 86400000) : "";
  const out = [];
  for (const name of entries) {
    const m = String(name).match(STATS_FILE_RE);
    if (!m) continue;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    if (minDate && date < minDate) continue;
    out.push({ date, file: path.join(statsDir, name) });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function mapRecord(rec, date, lineNo, fallbackModel, ctx) {
  if (!rec || typeof rec !== "object") return null;

  if (rec.turn === true) return null;

  const cacheHit = num(pick(rec, ["cache_hit", "cacheHit", "cache_read", "cacheRead", "cached_tokens"]));
  const cacheMiss = num(pick(rec, ["cache_miss", "cacheMiss", "cache_miss_tokens", "uncached"]));
  const prompt = num(pick(rec, ["prompt", "prompt_tokens", "promptTokens", "input", "input_tokens"]));
  const completion = num(pick(rec, ["completion", "completion_tokens", "completionTokens", "output", "output_tokens"]));
  const reasoning = num(pick(rec, ["reasoning", "reasoning_tokens", "reasoningTokens", "completion_reasoning_tokens"]));
  const total = num(pick(rec, ["total", "total_tokens", "totalTokens"]));
  const requests = num(pick(rec, ["requests", "requestCount", "request_count", "calls"]));


  const hasUsage = prompt || cacheHit || cacheMiss || completion || reasoning || total || requests;
  if (!hasUsage) return null;


  if (reasoning > completion) return null;
  const inputTotal = cacheMiss > 0 ? cacheMiss + cacheHit : prompt;
  if (inputTotal < cacheHit) return null;


  const ts = recordTs(rec);
  const [Y, M, D] = date.split("-").map(Number);
  const startedAt = ts !== null ? ts : new Date(Y, M - 1, D, 12, 0, 0).getTime();

  const rawModel = String(pick(rec, ["model", "modelId", "model_id", "modelName", "requestModel", "requestModelId", "requested_model"]) || "").trim();
  const modelId = normalizeModel(rawModel || fallbackModel || "unknown");


  const provider = providerName("", modelId);
  const providerId = provider.startsWith("未知供应商") ? "DeepSeek" : provider;

  return {
    id: `${ctx.deviceId}:${ID}:${date}:${lineNo}`,
    deviceId: ctx.deviceId,
    deviceName: ctx.deviceName,
    source: ID,
    providerId,
    modelId,
    variant: pick(rec, ["effort", "reasoningEffort", "reasoning_effort", "preset", "variant"]),
    taskType: pick(rec, ["taskType", "task_type", "kind"]),
    sessionId: pick(rec, ["sessionId", "session_id", "sessionName", "topicId", "topic_id"]),
    mode: pick(rec, ["mode", "surface", "entry", "entrypoint"]),

    inputTokens: inputTotal,
    outputTokens: Math.max(0, completion - reasoning),
    reasoningTokens: reasoning,
    cacheCreationTokens: 0,
    cacheReadTokens: cacheHit,
    startedAt,
    completedAt: ts !== null ? ts : undefined,
    status: String(pick(rec, ["status"]) || "success"),
  };
}

function extract(dir, deviceId, deviceName, since) {
  const statsDir = path.join(dir, "stats");
  if (!fs.existsSync(statsDir)) {
    throw new Error(`未找到 Reasonix 账本目录：${statsDir}`);
  }

  const sinceMs = Number.isFinite(since) ? since : 0;
  const fallbackModel = defaultModel(dir);
  const ctx = { deviceId, deviceName };

  const out = [];
  let skipped = 0;
  let files = 0;

  for (const { date, file } of findStatsFiles(statsDir, sinceMs)) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    files++;
    let lineNo = 0;
    for (const line of text.split(/\r?\n/)) {
      lineNo++;
      if (!line.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        skipped++;
        continue;
      }


      const ts = recordTs(rec);
      if (sinceMs > 0 && ts !== null && ts <= sinceMs) continue;
      const row = mapRecord(rec, date, lineNo, fallbackModel, ctx);
      if (row) out.push(row);
      else if (!rec || typeof rec !== "object" || rec.turn !== true) skipped++;
    }
  }

  if (skipped > 0) {

    const db = require("./db.cjs");
    db.addLog("extract", "warn", `Reasonix 跳过 ${skipped} 行无法归一化或已损坏的账本记录`, `扫描 ${files} 个账本文件`);
  }

  return out.sort((a, b) => a.startedAt - b.startedAt);
}

module.exports = {
  id: ID,
  name: NAME,
  detect,
  validate,
  getDeviceId,
  extract,

  _internal: { candidateRoots, mapRecord, recordTs, toMs, num, pick, STATS_FILE_RE },
};
