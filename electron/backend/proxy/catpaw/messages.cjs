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
const { jsTruthy } = require("./fingerprint.cjs");
const CatPawError = require("./errors.cjs");
const { messageContent, normalizeToolCalls, toolResultContent } = require("./blocks.cjs");
const util = require("../util.cjs");


const INTERRUPTED_TOOL_RESULT = "[工具调用被用户中断]";


function normalizeMessage(message, index) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw CatPawError.badRequest(`messages[${index}] 必须是对象`);
  }
  const role = typeof message.role === "string" ? message.role : "";
  if (role === "system" || role === "developer") return normalizeDirective(message, index, role);
  if (role === "user") return normalizeUser(message, index);
  if (role === "assistant") return normalizeAssistant(message, index);
  if (role === "tool") return normalizeTool(message, index);
  throw CatPawError.badRequest(`不支持的消息角色: ${role}`);
}

function hasToolFields(message) {
  return ["tool_calls", "toolCalls", "tool_call_id"].some((key) => jsTruthy(message[key]));
}

function messageId(message) {
  return typeof message.id === "string" && message.id.trim() ? message.id : util.uuid();
}


function finishedFlag(message) {
  return message.finished !== false;
}

function normalizeDirective(message, index, role) {
  if (hasToolFields(message)) {
    throw CatPawError.badRequest(`messages[${index}] 的 ${role} 不允许携带工具字段`);
  }
  const content = messageContent(message);
  const text = content.filter((b) => typeof b.text === "string").map((b) => b.text).join("\n");
  const onlyText = content.every((b) => b.type === "text");
  if (!onlyText || !text.trim()) {
    throw CatPawError.badRequest(`messages[${index}] 的 ${role} 只允许非空文本内容`);
  }
  return { directive: { role, text } };
}

function normalizeUser(message, index) {
  if (hasToolFields(message)) {
    throw CatPawError.badRequest(`messages[${index}] 的 user 不允许携带工具字段`);
  }
  const content = messageContent(message);
  if (!content.length) throw CatPawError.badRequest(`messages[${index}] 的 user 内容不能为空`);
  return { message: { type: "user", messageId: messageId(message), content, finished: finishedFlag(message) } };
}

function normalizeAssistant(message, index) {
  const content = messageContent(message);
  if (content.some((b) => b.type !== "text")) {
    throw CatPawError.badRequest(`messages[${index}] 的 assistant 只允许文本与 tool_calls`);
  }


  let reasoning = message.reasoning_content !== undefined && message.reasoning_content !== null
    ? message.reasoning_content
    : message.reasoningContent;
  if (reasoning !== undefined && reasoning !== null && typeof reasoning !== "string") {
    throw CatPawError.badRequest(`messages[${index}].reasoning_content 必须是字符串`);
  }

  if (jsTruthy(reasoning)) {
    const target = content.find((b) => b.type === "text");
    if (target) target.reasoningContent = reasoning;
    else content.push({ type: "text", text: "", reasoningContent: reasoning });
  }
  for (const call of normalizeToolCalls(message)) {
    content.push({ type: "tool_use", toolCallId: call.id, toolName: call.name, toolParams: call.arguments });
  }
  return { message: { type: "assistant", messageId: messageId(message), content, finished: finishedFlag(message) } };
}

function normalizeTool(message, index) {
  const rawId = message.tool_call_id ?? message.toolCallId;
  const id = typeof rawId === "string" && rawId.trim() ? rawId : "";
  if (!id) throw CatPawError.badRequest(`messages[${index}] tool_call_id 缺失`);

  const name = typeof message.name === "string" && message.name.trim() ? message.name.trim() : undefined;
  const result = toolResultContent(message, index);
  const block = { type: "tool_result", toolCallId: id };
  if (name) block.toolName = name;
  block.toolResult = result;
  const out = { type: "tool", messageId: messageId(message), content: [block], finished: finishedFlag(message) };

  if (name) out.requestedToolName = name;
  return { message: out };
}

function messageType(message) {
  return message && typeof message.type === "string" ? message.type : undefined;
}


function hasToolUse(message) {
  return Array.isArray(message.content) && message.content.some((b) => b.type === "tool_use");
}


function collectToolUse(message) {
  if (!Array.isArray(message.content)) return [];
  return message.content
    .filter((b) => b.type === "tool_use")
    .map((b) => [String(b.toolCallId || ""), String(b.toolName || "")]);
}


function appendContent(target, extra) {
  if (!Array.isArray(target.content) || !Array.isArray(extra.content)) return;
  target.content.push(...extra.content);
}


function mergeAdjacent(stage) {
  const merged = [];
  for (const item of stage) {
    if (!item.message) {
      merged.push(item);
      continue;
    }


    let previous = null;
    for (let i = merged.length - 1; i >= 0; i -= 1) {
      if (merged[i].message) {
        previous = merged[i].message;
        break;
      }
    }
    if (!previous) {
      merged.push(item);
      continue;
    }
    const currentType = messageType(item.message);
    const previousType = messageType(previous);
    let mergeable = false;
    if (currentType === "tool" && previousType === "tool") mergeable = true;
    else if (currentType === "assistant" && previousType === "assistant") {
      mergeable = !hasToolUse(previous) || !hasToolUse(item.message);
    }
    if (mergeable) appendContent(previous, item.message);
    else merged.push(item);
  }
  return merged;
}


function synthInterruptMessage(pending) {
  return {
    type: "tool",
    messageId: util.uuid(),
    content: pending.map(([callId, toolName]) => ({
      type: "tool_result",
      toolCallId: callId,
      toolName,
      toolResult: INTERRUPTED_TOOL_RESULT,
    })),
    finished: true,
  };
}


function resolveToolMessage(message, index, pendingToolCalls) {
  if (!Array.isArray(message.content)) return message;
  const rewritten = [];
  for (const block of message.content) {
    if (!block || typeof block !== "object" || block.type !== "tool_result") {
      rewritten.push(block);
      continue;
    }
    const callId = String(block.toolCallId || "");
    const position = pendingToolCalls.findIndex(([pendingId]) => pendingId === callId);
    if (position < 0) {
      throw CatPawError.badRequest(`messages[${index}] 的 tool_call_id 没有待响应的 assistant tool_call`);
    }
    const [, expectedName] = pendingToolCalls[position];
    const actual = typeof block.toolName === "string" ? block.toolName : "";
    if (actual && actual !== expectedName) {
      throw CatPawError.badRequest(`messages[${index}] 的 tool name 与 assistant tool_call 不一致`);
    }
    rewritten.push({ ...block, toolName: expectedName });
    pendingToolCalls.splice(position, 1);
  }
  return { ...message, content: rewritten };
}


function joinDirectives(parts) {
  const joined = parts.filter(Boolean).join("\n\n");
  return joined || undefined;
}

function normalizeMessages(messages, options = {}) {
  if (!Array.isArray(messages) || !messages.length) {
    throw CatPawError.badRequest("messages 必须是非空数组");
  }
  const stage = messages.map((message, index) => normalizeMessage(message, index));
  return assemble(mergeAdjacent(stage), options);
}

function assemble(merged, options) {
  const conversation = [];
  const systemParts = [];
  const developerParts = [];
  const knownToolCalls = [];
  let pendingToolCalls = [];
  let index = -1;
  for (const item of merged) {
    index += 1;
    if (item.directive) {

      if (item.directive.role === "system") systemParts.push(item.directive.text);
      else developerParts.push(item.directive.text);
      continue;
    }
    const message = item.message;
    const type = messageType(message);
    if (type === "assistant") {
      if (pendingToolCalls.length) {
        throw CatPawError.badRequest(`messages[${index}] 前缺少 assistant tool_call 对应的 tool 结果`);
      }
      const calls = collectToolUse(message);
      for (const [callId] of calls) {
        if (knownToolCalls.includes(callId)) {
          throw CatPawError.badRequest(`messages[${index}] 重复的 tool_call_id: ${callId}`);
        }
        knownToolCalls.push(callId);
      }
      pendingToolCalls = calls;
      conversation.push(message);
    } else if (type === "tool") {
      conversation.push(resolveToolMessage(message, index, pendingToolCalls));
    } else {
      if (pendingToolCalls.length) {
        if (type === "user") {
          conversation.push(synthInterruptMessage(pendingToolCalls));
          pendingToolCalls = [];
        } else {
          throw CatPawError.badRequest(`messages[${index}] 前缺少 assistant tool_call 对应的 tool 结果`);
        }
      }
      conversation.push(message);
    }
  }
  if (pendingToolCalls.length && !options.allowTrailingToolCalls) {
    throw CatPawError.badRequest("最后一条 assistant tool_call 缺少对应的 tool 结果");
  }
  return {
    messages: conversation,
    systemPrompt: joinDirectives(systemParts),
    rulesMessage: joinDirectives(developerParts),
  };
}

function normalizeContinuationMessages(messages) {
  const normalized = [];
  (Array.isArray(messages) ? messages : []).forEach((message, index) => {
    const item = normalizeMessage(message, index);
    if (item.directive) {


      throw CatPawError.badRequest(`messages[${index}] 的 ${item.directive.role} 必须位于所有对话消息之前`);
    }
    normalized.push(item.message);
  });
  const merged = [];
  for (const message of normalized) {
    if (messageType(message) === "tool" && merged.length && messageType(merged[merged.length - 1]) === "tool") {
      appendContent(merged[merged.length - 1], message);
      continue;
    }
    merged.push(message);
  }
  return merged;
}

module.exports = { normalizeMessages, normalizeContinuationMessages, INTERRUPTED_TOOL_RESULT };
