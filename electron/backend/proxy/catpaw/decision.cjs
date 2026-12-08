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
const log = require("./log.cjs");
const { registry, REASONS, shortId } = require("./registry.cjs");
const { locateIncrement, fingerprintsFor, messageFingerprint } = require("./fingerprint.cjs");
const { normalizeContinuationMessages } = require("./messages.cjs");
const util = require("../util.cjs");

function pendingToolCallStart(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0; index--) {
    const message = list[index];
    if (!message || message.role !== "assistant") continue;
    const calls = message.tool_calls;
    if (!Array.isArray(calls) || !calls.length) continue;
    const remaining = calls
      .map((call) => (call && typeof call.id === "string" ? call.id : ""))
      .filter((id) => id);
    let valid = true;
    for (const item of list.slice(index + 1)) {
      if (!item || item.role !== "tool") {
        valid = false;
        break;
      }
      const callId = String(item.tool_call_id || item.toolCallId || "");
      const position = remaining.indexOf(callId);
      if (position >= 0) remaining.splice(position, 1);
    }
    if (!valid) continue;
    return remaining.length === 0 ? index : null;
  }
  return null;
}


function pendingCallIds(messages) {
  const start = pendingToolCallStart(messages);
  if (start === null) return [];
  const calls = Array.isArray(messages[start].tool_calls) ? messages[start].tool_calls : [];
  return calls
    .map((call) => (call && typeof call.id === "string" ? call.id : ""))
    .filter((id) => id.trim())
    .map((id) => id.trim());
}

function continuationMessage(rawMessages, session) {
  const start = pendingToolCallStart(rawMessages);
  if (start === null) throw CatPawError.badRequest("工具结果续接请求缺少对应的 assistant tool_calls");
  const calls = Array.isArray(rawMessages[start].tool_calls) ? rawMessages[start].tool_calls : [];
  const names = calls.map((call) => [
    String((call && call.id) || ""),
    String((call && call.function && call.function.name) || ""),
  ]);
  const continuation = normalizeContinuationMessages(rawMessages.slice(start + 1));
  const isSingleTool = continuation.length === 1 && continuation[0].type === "tool";
  if (!isSingleTool) {
    throw CatPawError.badRequest("工具结果续接请求只能包含当前 tool_call 对应的 tool 结果");
  }
  const message = continuation[0];
  const blocks = Array.isArray(message.content) ? message.content : [];
  const seen = [];
  const rewritten = blocks.map((block) => {
    if (!block || block.type !== "tool_result") return block;
    const callId = String(block.toolCallId || "");
    seen.push(callId);
    const hit = names.find(([id]) => id === callId);
    if (hit && hit[1]) return { ...block, toolName: hit[1] };
    return block;
  });

  if (session.pendingCallIds.length !== seen.length || session.pendingCallIds.some((id) => !seen.includes(id))) {
    throw CatPawError.badRequest("tool_result 与待处理的 assistant tool_calls 不一致");
  }
  return { ...message, content: rewritten };
}

function decide({ rawMessages, sessionId, modelType, accountId, prepared, persistent }) {


  const hits = [];
  for (const callId of pendingCallIds(rawMessages)) {
    const record = registry.lookupByCallId(callId);
    if (record && !hits.some((hit) => hit.conversationId === record.conversationId)) hits.push(record);
  }
  if (hits.length > 1) {

    throw CatPawError.badRequest("tool_call_id 命中多个待处理工具会话");
  }
  if (hits.length === 1) {
    const session = hits[0];
    return {
      mode: "tool-continuation",
      conversationId: session.conversationId,
      roundMessages: null,
      session,
      continuation: continuationMessage(rawMessages, session),
    };
  }


  if (persistent) {
    const resolution = registry.resolve(sessionId, modelType, accountId);
    if (resolution.kind === "reuse") {
      const session = resolution.record;
      const position = locateIncrement(prepared.messages, session.fingerprints);
      if (position.kind === "incremental") {
        const increment = prepared.messages.slice(position.start);
        if (!increment.length) increment.push(prepared.finalMessage);
        return {
          mode: "session-round",
          conversationId: session.conversationId,
          roundMessages: increment,
          session,
          continuation: null,
        };
      }

      log.verbose(`会话 ${shortId(session.conversationId)} 指纹不匹配（sync-mismatch），作废后全量重建`);
      registry.invalidate(sessionId, REASONS.SyncMismatch);
    } else if (resolution.reason) {
      log.verbose(`会话重建 reason=${resolution.reason}`);
    }
  }


  return {
    mode: "new-round",
    conversationId: util.uuid(),
    roundMessages: prepared.messages.slice(),
    session: null,
    continuation: null,
  };
}

function submittedFingerprints(decision) {
  const submitted = decision.roundMessages ? fingerprintsFor(decision.roundMessages) : [];
  if (decision.continuation) submitted.push(messageFingerprint(decision.continuation));
  return submitted;
}

module.exports = { decide, pendingCallIds, pendingToolCallStart, continuationMessage, submittedFingerprints };
