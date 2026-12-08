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

function includeUsage(body) {
  const opts = body && body.stream_options;
  return !!(opts && typeof opts === "object" && opts.include_usage === true);
}

function unwrapApiData(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const code = value.code;
  if (code !== undefined && code !== null) {
    const codeNumber = Number(code);
    if (Number.isFinite(codeNumber) && codeNumber !== 0 && codeNumber !== 200) {
      const message = String(value.msg || value.message || "").trim() || `上游 API 返回错误 code=${codeNumber}`;
      const status = Number(value.httpStatus) || 502;
      throw new CatPawError(status >= 100 && status < 600 ? status : 502, message, {
        code: codeNumber,
        unifyCode: Number.isFinite(Number(value.unifyCode)) ? Number(value.unifyCode) : null,
      });
    }
  }
  if (Object.prototype.hasOwnProperty.call(value, "data")) return value.data;
  return value;
}


function responseError(data) {
  if (!data || typeof data !== "object") return null;
  const error = data.error
    || (data.data && data.data.error)
    || (data.result && data.result.error);
  if (!error || typeof error !== "object") return null;
  const message = String(error.message || error.msg || "").trim()
    || `上游返回错误 code=${error.code !== undefined ? String(error.code) : "unknown"}`;
  const status = Number(error.httpStatus) || 502;
  return new CatPawError(status >= 100 && status < 600 ? status : 502, message, {
    code: Number.isFinite(Number(error.code)) ? Number(error.code) : null,
    unifyCode: Number.isFinite(Number(error.unifyCode)) ? Number(error.unifyCode) : null,
  });
}


function responseMessage(data) {
  if (!data || typeof data !== "object") return null;
  return data.message
    || (data.data && data.data.message)
    || (data.result && data.result.message)
    || null;
}

class SseReader {
  constructor() {
    this.tail = Buffer.alloc(0);
  }


  push(chunk) {
    const out = [];
    this.tail = this.tail.length ? Buffer.concat([this.tail, Buffer.from(chunk)]) : Buffer.from(chunk);
    let start = 0;
    let offset = this.tail.indexOf(0x0a, start);
    while (offset >= 0) {
      const line = this.tail.toString("utf8", start, offset);
      const event = parseLine(line);
      if (event) out.push(event);
      start = offset + 1;
      offset = this.tail.indexOf(0x0a, start);
    }
    this.tail = this.tail.subarray(start);
    return out;
  }


  finish() {
    const line = this.tail.toString("utf8");
    this.tail = Buffer.alloc(0);
    return parseLine(line);
  }
}


function parseLine(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed.startsWith("data:")) return null;
  const raw = trimmed.slice("data:".length).trim();
  if (!raw || raw === "[DONE]") return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {

    require("./log.cjs").verbose("忽略无法解析的 SSE 行");
    return null;
  }
  try {
    return { data: unwrapApiData(value) };
  } catch (e) {
    return { failed: e };
  }
}


function suffixAfter(current, previous) {
  if (current === previous) return null;
  if (current.startsWith(previous)) return current.slice(previous.length);
  return current;
}

class TurnTranslator {
  constructor({ choice }) {
    this.text = "";
    this.reasoning = "";
    this.tools = new Map();
    this.order = [];
    this.latest = null;
    this.lastMessage = null;
    this.completed = false;
    this.choice = choice || { kind: "auto" };
  }


  consume(event) {
    this.latest = event;
    const error = responseError(event);
    if (error) throw error;
    const message = responseMessage(event);
    if (!message) return [];
    const deltas = [];
    const delta = this.messageDelta(message);
    if (delta && Object.keys(delta).length) deltas.push(delta);
    if (message.finished === true) this.completed = true;
    this.lastMessage = message;
    return deltas;
  }

  finish() {
    if (!this.completed) throw CatPawError.upstream("上游 SSE 在消息完成前结束");
    const message = this.lastMessage;
    if (!message) throw CatPawError.upstream("上游没有返回消息");
    const calls = this.checkChoice(message);
    const finishReason = calls.length ? "tool_calls" : "stop";
    return {
      conversationId: String((this.latest && this.latest.conversationId) || ""),
      openaiMessage: openaiMessage(message, calls),
      text: extractMessageText(message),
      reasoning: extractReasoning(message),
      toolCalls: calls,
      message,
      raw: this.latest || null,
      finishReason,
      usage: this.finalUsage(),
    };
  }


  checkChoice(message) {
    const all = extractToolCalls(message);
    if (this.choice.kind === "none") {
      if (all.length) throw CatPawError.upstream("tool_choice=none 时上游仍返回了 tool_call");
      return [];
    }
    if (this.choice.kind === "auto") return all;
    if (this.choice.kind === "required") {
      if (!all.length) throw CatPawError.upstream("tool_choice=required 时上游未返回 tool_call");
      return all;
    }
    const selected = all.filter((call) => call.function && call.function.name === this.choice.name);
    if (!selected.length) {
      throw CatPawError.upstream(`tool_choice 要求调用 ${this.choice.name}，但上游未返回该工具`);
    }
    return selected;
  }


  finalUsage() {
    return usageFromResponse(this.latest) || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  }


  messageDelta(message) {
    const blocks = Array.isArray(message.content) ? message.content : [];
    const textBlocks = blocks.filter((block) => block && block.type === "text");
    const text = textBlocks.map((block) => (typeof block.text === "string" ? block.text : "")).join("");
    const reasoning = textBlocks.map((block) => (typeof block.reasoningContent === "string" ? block.reasoningContent : "")).join("");
    const textDelta = suffixAfter(text, this.text);
    const reasoningDelta = suffixAfter(reasoning, this.reasoning);
    this.text = text;
    this.reasoning = reasoning;

    const delta = {};
    if (textDelta !== null) delta.content = textDelta;
    if (reasoningDelta !== null) delta.reasoning_content = reasoningDelta;
    const calls = this.toolDeltas(blocks);
    if (calls) delta.tool_calls = calls;
    return delta;
  }


  toolDeltas(blocks) {
    const calls = [];
    for (const block of blocks) {
      if (!block || block.type !== "tool_use") continue;
      const id = typeof block.toolCallId === "string" ? block.toolCallId : "";
      const name = typeof block.toolName === "string" ? block.toolName : "";
      if (!id || !name) continue;
      const args = typeof block.toolParams === "string" ? block.toolParams : "";
      const previous = this.tools.has(id) ? this.tools.get(id).args : "";
      const seen = this.tools.has(id);
      const argsDelta = suffixAfter(args, previous);
      this.tools.set(id, { args, name });
      let toolIndex = this.order.indexOf(id);
      if (toolIndex < 0) {
        this.order.push(id);
        toolIndex = this.order.length - 1;
      }
      if (!seen) {
        calls.push({ index: toolIndex, id, type: "function", function: { name, arguments: "" } });
        if (argsDelta !== null) calls.push({ index: toolIndex, function: { arguments: argsDelta } });
      } else if (argsDelta !== null) {
        calls.push({ index: toolIndex, function: { arguments: argsDelta } });
      }
    }
    return calls.length ? calls : null;
  }
}


function openaiMessage(message, calls) {
  const text = extractMessageText(message);
  const reasoning = extractReasoning(message);
  const out = { role: "assistant", content: text || null };
  if (reasoning) out.reasoning_content = reasoning;
  if (calls && calls.length) out.tool_calls = calls;
  return out;
}

function extractToolCalls(message) {
  const blocks = Array.isArray(message && message.content) ? message.content : [];
  const out = [];
  const ids = [];
  for (const block of blocks) {
    if (!block || block.type !== "tool_use") continue;
    const id = typeof block.toolCallId === "string" ? block.toolCallId : "";
    if (ids.includes(id)) throw CatPawError.upstream(`上游返回重复的 tool_call_id: ${id}`);
    ids.push(id);
    out.push({
      id,
      type: "function",
      function: {
        name: typeof block.toolName === "string" ? block.toolName : "",
        arguments: typeof block.toolParams === "string" ? block.toolParams : "",
      },
    });
  }
  return out;
}

function extractMessageText(message) {
  const blocks = Array.isArray(message && message.content) ? message.content : [];
  return blocks.filter((b) => b && b.type === "text").map((b) => (typeof b.text === "string" ? b.text : "")).join("");
}

function extractReasoning(message) {
  const blocks = Array.isArray(message && message.content) ? message.content : [];
  return blocks.filter((b) => b && b.type === "text").map((b) => (typeof b.reasoningContent === "string" ? b.reasoningContent : "")).join("");
}

function usageFromResponse(data) {
  if (!data || typeof data !== "object") return null;
  const usage = data.usage || (data.contextInfo && data.contextInfo.usage);
  if (!usage || typeof usage !== "object") return null;
  const prompt = numberOf(usage.prompt_tokens) ?? numberOf(usage.promptTokens) ?? 0;
  const completion = numberOf(usage.completion_tokens) ?? numberOf(usage.completionTokens) ?? 0;
  const upstreamTotal = numberOf(usage.total_tokens) ?? numberOf(usage.totalTokens) ?? 0;
  const fullPrompt = upstreamTotal > 0 ? Math.max(prompt, upstreamTotal - completion) : prompt;
  return { prompt_tokens: fullPrompt, completion_tokens: completion, total_tokens: fullPrompt + completion };
}

function numberOf(value) {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

module.exports = {
  includeUsage,
  unwrapApiData,
  extractToolCalls,
  usageFromResponse,
  SseReader,
  TurnTranslator,

};
