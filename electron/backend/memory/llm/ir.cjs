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
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */

"use strict";

const EFFORT_BUDGET = { minimal: 1024, low: 1024, medium: 4096, high: 16384 };


function budgetFor(effort, customBudget) {
  if (effort === "custom") return Number(customBudget) > 0 ? Number(customBudget) : EFFORT_BUDGET.medium;
  return EFFORT_BUDGET[effort] || null;
}


function makeRequest({ system, messages, model, maxTokens, temperature, effort, reasoningEnabled, customBudget, stream, jsonMode }) {
  const effortValue = reasoningEnabled === false ? "off" : effort || "off";
  return {
    system: system || "",
    messages: (messages || []).map((m) => ({ role: m.role, content: String(m.content == null ? "" : m.content) })),
    model,
    maxTokens: Number(maxTokens) > 0 ? Number(maxTokens) : 2048,
    temperature: typeof temperature === "number" ? temperature : 0.2,
    reasoning: {
      enabled: effortValue !== "off",
      effort: effortValue,
      customBudget: Number(customBudget) > 0 ? Number(customBudget) : null,
      budget: budgetFor(effortValue, customBudget),
    },
    stream: !!stream,
    jsonMode: !!jsonMode,
  };
}


function normalizeResult(decoded) {
  return {
    text: decoded.text || "",
    reasoning: decoded.reasoning || "",
    usage: { input: decoded.usage?.input || 0, output: decoded.usage?.output || 0 },
    finishReason: decoded.finishReason || "stop",
    raw: decoded.raw,
  };
}


function detectUnsupportedParam(status, bodyText) {
  if (status !== 400 && status !== 422) return null;
  const text = String(bodyText || "").toLowerCase();
  const candidates = ["reasoning_effort", "reasoning", "thinking", "max_tokens", "max_completion_tokens", "temperature", "response_format", "stream_options", "system"];
  for (const c of candidates) {
    if (text.includes(c) && (text.includes("unknown") || text.includes("unsupported") || text.includes("not support") || text.includes("invalid") || text.includes("unexpected"))) {
      return c;
    }
  }
  return null;
}


function guessFormatFromFailure(status, bodyText) {
  const text = String(bodyText || "").toLowerCase();
  if (status === 404) return { guess: "anthropic_messages", reason: "路径不存在（许多中转载体的 Claude 上游只提供 /v1/messages）" };
  if (status === 400 && (text.includes("messages") || text.includes("anthropic"))) {
    return { guess: "anthropic_messages", reason: "上游抱怨 messages/system 字段，疑似 Anthropic Messages 格式" };
  }
  if (status === 400 && (text.includes("input") || text.includes("instructions"))) {
    return { guess: "responses", reason: "上游抱怨 input/instructions 字段，疑似 Responses 格式" };
  }
  return null;
}

module.exports = { EFFORT_BUDGET, budgetFor, makeRequest, normalizeResult, detectUnsupportedParam, guessFormatFromFailure };
