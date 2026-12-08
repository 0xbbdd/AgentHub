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
const rules = require("../rules.cjs");
const { MODELS, normalizeModelName } = require("./models.cjs");


const MODEL_TYPES_PATH = "/api/agent/maas/model-types";

const MODEL_TYPES_BODY = { tenant: "CatDesk", scene: "CATX_APP", env: "EXTERNAL" };


function remoteModels() {
  try {
    const catalog = rules.get("catalog.json") || {};
    const section = catalog.catpaw || {};
    return Array.isArray(section.models) ? section.models : [];
  } catch {
    return [];
  }
}

function findRemote(id) {
  const wanted = String(id || "").trim().toLowerCase();
  if (!wanted) return null;
  for (const item of remoteModels()) {
    if (!item || typeof item !== "object") continue;
    for (const key of ["id", "name"]) {
      const text = String(item[key] || "").trim().toLowerCase();
      if (text && text === wanted) return item;
    }
  }
  return null;
}


function knownIds() {
  return list().map((item) => String(item.id || "")).filter(Boolean);
}

function list() {
  const remote = remoteModels();
  if (!remote.length) return staticList();
  const out = [];
  for (const source of remote) {
    if (!source || typeof source !== "object") continue;
    const entry = { ...source };
    const spec = specOf(String(entry.id || ""));
    if (spec) {
      if (!Number.isFinite(Number(entry.modelType))) entry.modelType = spec.hostModelId;
      if (!entry.maxInputTokens && spec.contextWindows.length) {
        entry.maxInputTokens = Math.max(...spec.contextWindows.map((text) => Number(text)).filter(Number.isFinite));
      }
      if (!entry.name) entry.name = spec.name;
    }
    if (!Number.isFinite(Number(entry.modelType))) continue;
    out.push(entry);
  }
  return out;
}


function staticList() {
  return MODELS.map((model) => {
    const entry = {
      id: model.id,
      name: model.name,
      capabilities: { images: model.supportImage, reasoning: model.supportThinking, tools: true },
      rate: null,
      contextLength: model.contextWindows.length ? Math.max(...model.contextWindows.map((text) => Number(text))) : 0,
      maxOutputTokens: 0,

      modelType: model.hostModelId,
    };
    if (model.defaultContextWindow) entry.defaultContextWindow = model.defaultContextWindow;
    return entry;
  });
}


function specOf(id) {
  const wanted = normalizeModelName(id);
  if (!wanted) return null;
  return MODELS.find((entry) => normalizeModelName(entry.id) === wanted || normalizeModelName(entry.name) === wanted) || null;
}

function normalizeEntry(item) {
  if (!item || typeof item !== "object") return null;
  const extended = item.extendedInfo && typeof item.extendedInfo === "object" ? item.extendedInfo : null;
  if (extended && isTruthy(extended.isAuto)) return null;
  if (String(item.provider || "").trim().toLowerCase() === "user_custom") return null;

  const id = String(item.modelTypeName || "").trim();
  if (!id) return null;
  const name = String((extended && extended.modelCaptionZhCN) || "").trim()
    || String(item.description || "").trim()
    || id;

  const rate = rateOf(extended && extended.rateMultiplier);

  let supportsThinking;
  if (item.supportThinking !== undefined) supportsThinking = isTruthy(item.supportThinking);
  else {
    const definitions = Array.isArray(item.parameterDefinitions) ? item.parameterDefinitions : [];
    supportsThinking = definitions.some((definition) => definition && definition.id === "effort");
  }
  const entry = {
    id,
    name,
    capabilities: {
      images: item.supportImage !== undefined ? isTruthy(item.supportImage) : undefined,
      reasoning: supportsThinking,
      tools: true,
    },
    rate,
    contextLength: 0,
    maxOutputTokens: 0,
  };

  if (entry.capabilities.images === undefined) delete entry.capabilities.images;
  const modelTypeId = Number(item.modelTypeId);
  if (Number.isFinite(modelTypeId)) entry.modelType = Math.trunc(modelTypeId);

  const definitions = Array.isArray(item.parameterDefinitions) ? item.parameterDefinitions : [];
  const maxWindow = enumMax(definitions, "context");
  if (maxWindow !== null) entry.contextLength = maxWindow;
  const defaultWindow = enumDefault(definitions, "context");
  if (defaultWindow) entry.defaultContextWindow = defaultWindow;
  return entry;
}

function rateOf(value) {
  let plain = "";
  if (typeof value === "string") plain = value.trim();
  else if (typeof value === "number" && Number.isFinite(value)) plain = String(value);
  if (!plain) return null;
  const number = Number(plain);
  return Number.isFinite(number) ? number : null;
}

function enumValues(definitions, id) {
  const hit = definitions.find((definition) => definition && definition.id === id);
  return hit && Array.isArray(hit.values) ? hit.values : null;
}

function enumMax(definitions, id) {
  const values = enumValues(definitions, id);
  if (!values) return null;
  const numbers = values
    .map((item) => Number(item && item.value))
    .filter((n) => Number.isFinite(n));
  return numbers.length ? Math.max(...numbers) : null;
}

function enumDefault(definitions, id) {
  const hit = definitions.find((definition) => definition && definition.id === id);
  const value = hit && typeof hit.defaultValue === "string" ? hit.defaultValue.trim() : "";
  return value || null;
}

function isTruthy(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value !== "";
  return true;
}

module.exports = {
  MODEL_TYPES_PATH,
  MODEL_TYPES_BODY,
  remoteModels,
  findRemote,
  knownIds,
  list,
  normalizeEntry,
};
