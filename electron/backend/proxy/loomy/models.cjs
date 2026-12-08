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
const client = require("./client.cjs");

const MODELS_PATH = "/api/v1/models";
const TTL_MS = 10 * 60 * 1000;


let cache = { at: 0, models: [], loaded: false };

function isReasoningModel(id) {
  const s = String(id || "").toLowerCase();
  return s === "spark-x" || s.includes("spark-x");
}


function splitRateSuffix(name) {
  const trimmed = String(name || "").trimEnd();
  let body = null, inner = null;
  if (trimmed.endsWith(")")) {
    const open = trimmed.lastIndexOf("(");
    if (open < 0) return { name, rate: null };
    body = trimmed.slice(0, open); inner = trimmed.slice(open + 1, -1).trim();
  } else if (trimmed.endsWith("）")) {
    const open = trimmed.lastIndexOf("（");
    if (open < 0) return { name, rate: null };
    body = trimmed.slice(0, open); inner = trimmed.slice(open + 1, -1).trim();
  } else {
    return { name, rate: null };
  }
  const num = inner.startsWith("x") || inner.startsWith("X") ? inner.slice(1).trim() : null;
  if (!num || !/[0-9]/.test(num) || !/^[0-9.]+$/.test(num)) return { name, rate: null };
  const cleaned = body.trimEnd();
  const rate = Number(num);
  return { name: cleaned || name, rate: Number.isFinite(rate) && rate > 0 ? rate : null };
}

function capsBool(caps, key) {
  return !!(caps && typeof caps === "object" && caps[key] === true);
}
function capsModal(caps, modal) {
  const arr = caps && caps.input_modalities;
  return Array.isArray(arr) && arr.some((v) => String(v).toLowerCase() === String(modal).toLowerCase());
}


function mapEntry(row) {
  if (!row || typeof row !== "object") return null;
  const id = String(row.id || "").trim();
  if (!id) return null;
  const rawName = String(row.name || "").trim() || id;
  const { name, rate } = splitRateSuffix(rawName);
  const caps = row.capabilities && typeof row.capabilities === "object" ? row.capabilities : null;
  const capabilities = {
    images: capsBool(caps, "vision") || capsModal(caps, "image"),
    reasoning: capsBool(caps, "reasoning") || isReasoningModel(id),
    tools: capsBool(caps, "function_calling") || caps == null,
  };
  const pickNum = (keys) => {
    for (const k of keys) {
      const v = Number(row[k]);
      if (Number.isFinite(v) && v > 0) return v;
    }
    return 0;
  };
  const contextLength = pickNum(["context_length", "context_window", "input_token_limit", "max_input_tokens", "maxInputTokens"]);
  const maxOutputTokens = pickNum(["max_output_tokens", "max_completion_tokens", "max_tokens", "maxOutputTokens"]);
  const out = { id, name, rate: null, capabilities, contextLength, maxOutputTokens };
  if (rate) out.rate = rate;
  return out;
}


function parseModels(payload) {
  const rows = (payload && Array.isArray(payload.data) && payload.data) || (Array.isArray(payload) ? payload : []);
  return rows.map(mapEntry).filter(Boolean);
}


function list(rulesDir, channel) {
  if (cache.loaded) return cache.models.map((m) => m.id);
  const file = path.join(rulesDir, "catalog.json");
  try {
    const all = JSON.parse(fs.readFileSync(file, "utf8"));
    const entry = all && all[channel];
    if (entry && Array.isArray(entry.models) && entry.models.length) {
      cache = { at: Number(entry.syncedAt) || 0, models: entry.models, loaded: true };
      return cache.models.map((m) => m.id);
    }
  } catch {   }
  return [];
}


function entries(rulesDir, channel) {
  list(rulesDir, channel);
  return cache.models;
}

async function refresh(env, rulesDir, channel, force, fetchImpl) {
  const session = String((env && env.session) || "").trim();
  if (!session) return { ok: false, message: "该账号没有凭据" };
  if (!force && cache.at > 0 && Date.now() - cache.at < TTL_MS) return { ok: true, unchanged: true, models: cache.models, count: cache.models.length };
  let payload;
  try {
    payload = await client.tokenRequest("GET", MODELS_PATH, session, null, "模型目录查询", fetchImpl);
  } catch (e) {
    return { ok: false, message: String((e && e.message) || e) };
  }
  const models = parseModels(payload);
  if (!models.length) {
    return { ok: false, message: "Loomy 模型目录为空或格式不认识（保留现有清单）" };
  }
  const count = models.length;
  cache = { at: Date.now(), models, loaded: true };

  try {
    const file = path.join(rulesDir, "catalog.json");
    let all = {};
    try { all = JSON.parse(fs.readFileSync(file, "utf8")); } catch {   }
    all[channel] = { syncedAt: cache.at, models };
    fs.writeFileSync(file, JSON.stringify(all, null, 2), "utf8");
  } catch {   }
  return { ok: true, models, added: count, count };
}

module.exports = { list, entries, refresh, parseModels, mapEntry, splitRateSuffix, isReasoningModel };
