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

const protocol = require("./protocol.cjs");


function field(value, camel, snake) {
  const v = value && (value[camel] !== undefined && value[camel] !== null ? value[camel] : value[snake]);
  return v === undefined || v === null ? undefined : v;
}
function textField(value, camel, snake) {
  const v = field(value, camel, snake);
  return typeof v === "string" ? v.trim() : "";
}
function boolField(value, camel, snake) {
  return field(value, camel, snake) === true;
}


function parsePart(part) {
  const thought = !!(part && part.thought);
  const functionCall = part && (part.functionCall || part.function_call);
  if (functionCall) {
    let args = "";
    const raw = functionCall.argsJson !== undefined ? functionCall.argsJson : functionCall.args_json;
    if (typeof raw === "string") args = raw;
    else if (raw !== undefined && raw !== null) args = JSON.stringify(raw);
    else if (functionCall.args !== undefined) {
      args = typeof functionCall.args === "string" ? functionCall.args : JSON.stringify(functionCall.args || {});
    }
    return { kind: "function_call", id: textField(functionCall, "id", "id"), name: textField(functionCall, "name", "name"), args };
  }
  if (part && typeof part.text === "string") {
    return thought ? { kind: "thought", text: part.text } : { kind: "text", text: part.text };
  }
  return { kind: "other" };
}


function parseUsage(usage) {
  const number = (camel, snake) => {
    const v = field(usage, camel, snake);
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const prompt = number("promptTokenCount", "prompt_token_count");
  const completion = number("candidatesTokenCount", "candidates_token_count");
  const thoughts = number("thoughtsTokenCount", "thoughts_token_count");
  const explicit = number("totalTokenCount", "total_token_count");
  const total = explicit > 0 ? explicit : prompt + completion + thoughts;
  const cached = number("cachedContentTokenCount", "cached_content_token_count");
  const out = {
    prompt_tokens: prompt,
    completion_tokens: completion + thoughts,
    total_tokens: total,
  };
  if (cached > 0) out.prompt_tokens_details = { cached_tokens: cached };
  return out;
}

function parseFrame(data) {
  const trimmed = String(data || "").trim();
  if (!trimmed || trimmed === "[DONE]" || trimmed === "[done]") return null;
  let value;
  try { value = JSON.parse(trimmed); } catch { return null; }
  if (!value || typeof value !== "object") return null;
  const frame = {
    turnComplete: boolField(value, "turnComplete", "turn_complete"),
    finishReason: textField(value, "finishReason", "finish_reason"),
    errorCode: textField(value, "errorCode", "error_code"),
    errorMessage: textField(value, "errorMessage", "error_message"),
    parts: [],
    usage: null,
  };
  const usage = field(value, "usageMetadata", "usage_metadata");
  if (usage && typeof usage === "object") frame.usage = parseUsage(usage);
  const content = value.content;
  if (content && Array.isArray(content.parts)) {
    for (const part of content.parts) frame.parts.push(parsePart(part));
  }
  return frame;
}

function frameIsError(frame) {
  return !!(frame && (frame.errorCode || frame.errorMessage));
}
function frameErrorText(frame) {
  let text = "";
  if (frame.errorCode) text += `[${frame.errorCode}] `;
  text += frame.errorMessage;
  return text;
}

class Translator {
  constructor(responseId, modelName) {
    this.responseId = responseId;
    this.created = Math.floor(Date.now() / 1000);
    this.modelName = modelName;
    this.toolState = [];
    this.roleSent = false;
    this.usage = null;
    this.finishReason = null;
    this.content = "";
    this.reasoning = "";
    this.sawToolCall = false;
  }


  accumulateCall(id, name, args) {
    const last = this.toolState[this.toolState.length - 1];
    const canExtend = !!last && (() => {
      if (id && last.id && id !== last.id) return false;
      if (name && last.name && name !== last.name) return false;
      let previousComplete = false, incomingComplete = false;
      try { if (last.args) { JSON.parse(last.args); previousComplete = true; } } catch {   }
      try { if (args) { JSON.parse(args); incomingComplete = true; } } catch {   }
      return !(previousComplete && incomingComplete);
    })();
    if (canExtend) {
      if (!last.id && id) last.id = id;
      if (!last.name && name) last.name = name;
      last.args += args;
      return this.toolState.length - 1;
    }
    this.toolState.push({ id: id || "", name: name || "", args: args || "", announced: false });
    return this.toolState.length - 1;
  }

  consume(frame) {
    const out = [];
    if (!frame) return out;
    if (frame.usage) this.usage = frame.usage;
    if (frame.finishReason) this.finishReason = protocol.finishReason(frame.finishReason);
    for (const part of frame.parts) {
      if (part.kind === "text") {
        if (part.text) { this.content += part.text; out.push({ kind: "content", text: part.text }); }
      } else if (part.kind === "thought") {
        if (part.text) { this.reasoning += part.text; out.push({ kind: "reasoning", text: part.text }); }
      } else if (part.kind === "function_call") {
        const index = this.accumulateCall(part.id, part.name, part.args);
        const entry = this.toolState[index];
        const announce = !entry.announced;
        entry.announced = true;

        if (announce || part.args) {
          this.sawToolCall = true;
          out.push({
            kind: "tool_call",
            index,
            id: announce && entry.id ? entry.id : undefined,
            name: announce && entry.name ? entry.name : undefined,
            arguments: part.args || undefined,
          });
        }
      }
    }
    return out;
  }


  takeRoleFrame() {
    if (this.roleSent) return false;
    this.roleSent = true;
    return true;
  }


  finalFinishReason() {
    return this.finishReason || (this.sawToolCall ? "tool_calls" : "stop");
  }


  finalToolCalls() {
    return this.toolState
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.name)
      .map(({ entry, index }) => ({
        index,
        id: entry.id || `call_${index}`,
        type: "function",
        function: { name: entry.name, arguments: entry.args || "{}" },
      }));
  }
}

module.exports = { parseFrame, frameIsError, frameErrorText, parseUsage, Translator };
