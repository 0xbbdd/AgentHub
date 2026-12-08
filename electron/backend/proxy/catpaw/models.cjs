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
const CatPawError = require("./errors.cjs");

const MODELS = [
  {
    id: "kimi-k3",
    name: "Kimi-K3",
    hostModelId: 83,
    supportImage: true,
    supportThinking: true,
    contextWindows: [],
    defaultContextWindow: null,
  },
  {
    id: "glm-5.3-flash",
    name: "GLM-5.3-Flash",
    hostModelId: 91,
    supportImage: true,
    supportThinking: true,
    contextWindows: ["204800", "512000", "1024000"],
    defaultContextWindow: "1024000",
  },
];


function normalizeModelName(value) {
  return String(value || "").trim().replace(/[\s_.]/g, "-").toLowerCase();
}


function findModelEntry(model) {
  if (typeof model === "number" && Number.isFinite(model)) {
    return MODELS.find((entry) => entry.hostModelId === Math.trunc(model));
  }
  if (typeof model !== "string") return null;
  const trimmed = model.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const asNumber = Number(trimmed);
    return MODELS.find((entry) => entry.hostModelId === asNumber) || null;
  }
  const normalized = normalizeModelName(trimmed);
  return MODELS.find((entry) => normalizeModelName(entry.id) === normalized || normalizeModelName(entry.name) === normalized) || null;
}


const EFFORTS = ["low", "high", "max"];

const LEVEL_RANK = { minimal: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
function effortForLevel(level) {
  const rank = LEVEL_RANK[String(level || "").trim().toLowerCase()];
  if (rank === undefined) return null;
  return EFFORTS[Math.min(Math.floor(rank / 2), EFFORTS.length - 1)];
}

const OFF_LEVELS = ["off", "none", "disabled", "disable"];

function resolveEffort(body) {
  const source = body || {};
  let raw;
  for (const key of ["reasoning_effort", "reasoningEffort", "effort"]) {
    if (source[key] !== undefined && source[key] !== null) {
      raw = source[key];
      break;
    }
  }
  if (raw === undefined) return null;
  const value = String(typeof raw === "object" ? JSON.stringify(raw) : raw).trim().toLowerCase();
  if (OFF_LEVELS.includes(value)) return null;
  if (EFFORTS.includes(value)) return value;
  const mapped = effortForLevel(value);
  if (mapped) return mapped;
  throw new CatPawError(
    400,
    "reasoning_effort 仅支持 off / minimal / low / medium / high / xhigh / max（本家三档 low·high·max，通用档位自动归并）",
    { fatal: true }
  );
}

const CONTEXT_WINDOW_ALIASES = new Map([
  ["200k", "204800"],
  ["204800", "204800"],
  ["500k", "512000"],
  ["512000", "512000"],
  ["1m", "1024000"],
  ["1024k", "1024000"],
  ["1024000", "1024000"],
]);

function resolveContextWindow(body, resolution) {
  const source = body || {};
  const candidates = [
    source.context_window,
    source.contextWindow,
    source.context_length,
    source.contextLength,
    source.model_params && source.model_params.context,
    source.modelParams && source.modelParams.context,
    source.request_context && source.request_context.modelParams && source.request_context.modelParams.declarativeParams && source.request_context.modelParams.declarativeParams.context,
    source.requestContext && source.requestContext.modelParams && source.requestContext.modelParams.declarativeParams && source.requestContext.modelParams.declarativeParams.context,
  ];
  const requested = candidates.find((value) => value !== undefined && value !== null && String(value).trim() !== "");
  let raw;
  if (requested !== undefined) {
    raw = String(requested);
  } else if (resolution.entry && resolution.entry.defaultContextWindow) {
    raw = resolution.entry.defaultContextWindow;
  } else {
    return null;
  }
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  if (!CONTEXT_WINDOW_ALIASES.has(text)) {
    throw CatPawError.badRequest("context_window 仅支持 200K / 500K / 1M");
  }
  const normalized = CONTEXT_WINDOW_ALIASES.get(text);
  const supported = (resolution.entry && resolution.entry.contextWindows) || [];
  if (!supported.length) {
    throw CatPawError.badRequest(`模型 ${resolution.displayName} 不支持 context_window 参数`);
  }
  if (!supported.includes(normalized)) {
    throw CatPawError.badRequest(`模型 ${resolution.displayName} 不支持请求的上下文长度`);
  }
  return normalized;
}

function resolveModelRequest(model, remote) {
  const requested = typeof model === "number" ? String(model) : (typeof model === "string" ? model.trim() : "");
  const entry = findModelEntry(model);
  if (entry) {
    return { modelType: entry.hostModelId, displayName: entry.id, entry };
  }
  if (requested && remote && typeof remote.find === "function") {
    const item = remote.find(requested);
    if (item && Number.isFinite(Number(item.modelType))) {
      return {
        modelType: Math.trunc(Number(item.modelType)),
        displayName: String(item.id || requested),
        entry: null,
      };
    }
  }
  if (requested && /^\d+$/.test(requested)) {

    return { modelType: Number(requested), displayName: requested, entry: null };
  }
  const names = (remote && typeof remote.knownIds === "function" ? remote.knownIds() : []).join("、");
  throw CatPawError.badRequest(
    `CatPaw 上游不支持模型 ${requested || "(未指定)"}（可用: ${names || "无"}）`
  );
}

module.exports = {
  MODELS,
  EFFORTS,
  normalizeModelName,
  findModelEntry,
  resolveModelRequest,
  resolveEffort,
  effortForLevel,
  resolveContextWindow,
};
