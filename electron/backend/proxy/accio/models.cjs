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
const auth = require("./auth.cjs");
const endpoints = require("./endpoints.cjs");

const CACHE_TTL_MS = 60 * 60 * 1000;

const FALLBACK = [

  ["gemini-3-flash-preview", "Gemini 3 Flash", 1000000, true, ["low", "high"], true, "top"],
  ["gemini-3.1-pro-preview", "Gemini 3.1 Pro", 1000000, true, ["low", "high"], false, "top"],
  ["qwen3.6-plus", "Qwen 3.6 Plus", 991808, false, [], false, "top"],
  ["qwen3-max-2026-01-23", "Qwen 3 Max", 262144, false, [], false, "top"],
  ["gpt-5.4", "GPT 5.4", 1050000, true, ["low", "high"], false, "properties"],
  ["gpt-5.2-1211", "GPT 5.2", 400000, true, ["low", "high"], false, "properties"],
  ["claude-sonnet-4-6", "Claude Sonnet 4.6", 1000000, true, ["low", "medium", "high", "max"], false, "top"],
  ["claude-opus-4-6", "Claude Opus 4.6", 1000000, true, ["low", "medium", "high", "max"], false, "top"],
  ["glm-5", "GLM-5", 200000, false, [], false, "top"],
  ["MiniMax-M2.5", "MiniMax M2.5", 204800, true, [], false, "properties"],
];

const STABLE_IDS = [
  ["claude-sonnet-4-6", "Claude Sonnet 4.6"],
  ["claude-opus-4-6", "Claude Opus 4.6"],
  ["gemini-3-flash-preview", "Gemini 3 Flash"],
  ["gemini-3.1-pro-preview", "Gemini 3.1 Pro"],
  ["glm-5", "GLM-5"],
];

function stableId(code, display) {
  const hit = STABLE_IDS.find(([, name]) => name.toLowerCase() === String(display || "").toLowerCase());
  return hit ? hit[0] : code;
}

function effortPlacement(entry) {
  const p = String((entry && entry.protocol) || "").trim().toLowerCase();
  return p === "responses" || p === "openai" ? "properties" : "top";
}


function normalizeEntry(entry, forcedPlacement) {
  const code = String((entry && (entry.modelCode || entry.modelName)) || "").trim();
  if (!code) return null;
  const display = String((entry && entry.modelDisplayName) || "").trim() || code;
  const contextWindow = Number(entry && entry.contextWindow) || 0;
  const multimodal = !!(entry && entry.multimodal);
  const efforts = Array.isArray(entry && entry.reasoningEfforts)
    ? entry.reasoningEfforts.filter((e) => typeof e === "string") : [];
  const item = {
    id: stableId(code, display),
    name: display,
    rate: null,
    capabilities: { images: multimodal, reasoning: efforts.length > 0, tools: true },
    contextLength: contextWindow,
    maxOutputTokens: 0,
    isDefault: !!(entry && entry.isDefault),
    upstreamKey: code,
    reasoningEfforts: efforts,
    protocolKind: forcedPlacement || effortPlacement(entry),
  };
  return item;
}

function fallbackModels() {
  return FALLBACK.map(([code, name, window, multimodal, efforts, isDefault, placement]) =>
    normalizeEntry({ modelCode: code, modelDisplayName: name, contextWindow: window, multimodal, reasoningEfforts: efforts, isDefault }, placement));
}


const caches = new Map();
function cacheOf(channel) {
  if (!caches.has(channel)) caches.set(channel, { at: 0, models: [] });
  return caches.get(channel);
}


function regionModels(channel) {
  const cached = cacheOf(channel).models;
  return cached.length ? cached : fallbackModels();
}


function list(channel) {
  const merged = [];
  const seen = new Set();
  for (const item of regionModels(channel)) {
    const id = String(item.id || "");
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

function resolve(channel, modelName) {
  const wanted = String(modelName || "").trim();
  if (!wanted) return null;
  const candidates = regionModels(channel);
  const hit = candidates.find((item) =>
    [item.id, item.name, item.upstreamKey].some((v) => typeof v === "string" && v.trim().toLowerCase() === wanted.toLowerCase()));
  return hit || null;
}


function parseCatalog(payload) {
  const providers = (payload && Array.isArray(payload.data) && payload.data)
    || (payload && payload.data && Array.isArray(payload.data.providers) && payload.data.providers)
    || (Array.isArray(payload) ? payload : [])
    || [];
  const out = [];
  for (const provider of providers) {
    const modelList = provider && Array.isArray(provider.modelList) ? provider.modelList : [];
    for (const entry of modelList) {
      if (entry && entry.visible === false) continue;
      const item = normalizeEntry(entry);
      if (item) out.push(item);
    }
  }
  return out;
}

async function refresh(channel, env, force) {
  const token = String((env && env.token) || "").trim();
  if (!token) return { ok: false, message: "该账号没有凭据" };
  const slot = cacheOf(channel);
  if (!force && slot.at > 0 && Date.now() - slot.at < CACHE_TTL_MS) return { ok: true, unchanged: true, models: slot.models, count: slot.models.length };

  const body = { token, supportAutoModel: true };
  let lastError = "";
  let models = [];
  for (const p of [endpoints.MODEL_CONFIG_PATH, endpoints.MODEL_CONFIG_PATH_V2]) {
    let response;
    try {
      response = await auth.postJson(channel, p, body);
    } catch (e) {
      lastError = `目录请求失败：${(e && e.message) || e}`;
      continue;
    }
    if (!response.ok) {
      lastError = response.status === 401 || response.status === 403
        ? "凭证可能已失效，请重新登录" : `上游返回 HTTP ${response.status}`;
      continue;
    }
    const parsed = parseCatalog(response.data);
    if (!parsed.length) {
      lastError = "上游目录里没有可见模型";
      continue;
    }
    if (p === endpoints.MODEL_CONFIG_PATH_V2) {

      console.log(`[Models] ⚠️ Accio ${endpoints.regionOf(channel).label}目录回落到 v2 精简清单（${parsed.length} 个模型）—— v1 本次不可用`);
    }
    models = parsed;
    break;
  }
  if (!models.length) return { ok: false, message: lastError || "上游目录里没有可见模型" };

  slot.at = Date.now();
  slot.models = models;
  return { ok: true, models, added: models.length, count: models.length };
}

module.exports = { list, resolve, refresh, parseCatalog, normalizeEntry, effortPlacement, fallbackModels };
