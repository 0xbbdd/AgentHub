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
const log = require("./log.cjs");
const CatPawError = require("./errors.cjs");
const { SseReader, TurnTranslator } = require("./openai.cjs");
const { messageFingerprint } = require("./fingerprint.cjs");
const { reportTerminal, stopTurn } = require("./upstreamHttp.cjs");
const { sessionRecord } = require("./registry.cjs");


function turnContext({
  baseUrl,
  credentials,
  conversationId,
  turnRequestId,
  modelName,
  modelType,
  accountId,
  sessionId,
  persistent,
  choice,
  registry,
}) {
  return {
    baseUrl,
    credentials,
    conversationId,
    turnRequestId,
    modelName,
    modelType,
    accountId,
    sessionId,
    persistent,
    choice,
    registry,
  };
}

class HistoryFingerprints {
  constructor(prefix, submitted) {
    this.prefix = Array.isArray(prefix) ? prefix : [];
    this.submitted = Array.isArray(submitted) ? submitted : [];
  }

  chain(responseMessage) {
    return [...this.prefix, ...this.submitted, messageFingerprint(responseMessage)];
  }
}

class FinishGuard {
  constructor(ctx, inflight) {
    this.baseUrl = ctx.baseUrl;
    this.credentials = ctx.credentials;
    this.conversationId = ctx.conversationId;
    this.turnRequestId = ctx.turnRequestId;
    this.sessionId = ctx.sessionId;
    this.registry = ctx.registry;
    this.inflight = !!inflight;
    this.active = false;
    this.closed = false;
    this.settled = false;
  }

  markActive() {
    this.active = true;
  }


  async close(status, error) {
    if (this.closed) return;
    this.closed = true;
    this.settled = true;
    if (this.active) {
      await reportTerminal(this.baseUrl, this.credentials, this.conversationId, status, error);
    }
    this.release();
  }


  release() {
    this.settled = true;
    if (this.inflight && this.sessionId) {
      this.registry.releaseInflight(this.sessionId);
      this.inflight = false;
    }
  }


  async interrupt() {
    await stopTurn(this.baseUrl, this.credentials, this.conversationId, this.turnRequestId);
  }
}


function callIds(toolCalls) {
  return (Array.isArray(toolCalls) ? toolCalls : [])
    .map((call) => String((call && call.id) || ""))
    .filter((id) => id);
}


function handleEvent(translator, event, emit) {
  if (event.failed) throw event.failed;
  for (const delta of translator.consume(event.data)) emit({ type: "delta", delta });
}


async function driveStream(ctx, turn, guard, history, emit) {
  const translator = new TurnTranslator({ choice: ctx.choice });
  const sse = new SseReader();
  const reader = turn.response.body.getReader();
  let outcome = null;
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (e) {
        outcome = { error: CatPawError.upstream(`上游流式传输中断: ${String((e && e.message) || e)}`) };
        break;
      }
      if (chunk.done) {

        try {
          const last = sse.finish();
          if (last) handleEvent(translator, last, emit);
          outcome = { result: translator.finish() };
        } catch (e) {
          outcome = { error: e };
        }
        break;
      }
      try {
        for (const event of sse.push(chunk.value)) handleEvent(translator, event, emit);
      } catch (e) {
        outcome = { error: e };
        break;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {

    }
    turn.cancelTimer();
  }
  await finishStream(ctx, guard, history, outcome, emit);
}


async function finishStream(ctx, guard, history, outcome, emit) {
  if (outcome.result) {
    const result = outcome.result;
    writeBack(ctx, guard, history, result);

    if (result.usage) emit({ type: "usage", usage: result.usage });
    emit({ type: "finish", reason: result.finishReason });
    if (!result.toolCalls.length) {

      await guard.close("completed", null);
    } else {


      log.verbose(`轮次 ${String(guard.conversationId).slice(0, 8)} 返回 ${result.toolCalls.length} 个工具调用，等待客户端续接（不报 completed）`);
      guard.release();
    }
    return;
  }
  const error = outcome.error || CatPawError.upstream("上游没有返回消息");
  log.verbose(`轮次中断: ${error.message}`);


  emit({ type: "error", status: error.status || 502, code: error.code || null, message: error.message });
  await guard.close("failed", error);
}

function writeBack(ctx, guard, history, result) {
  log.verbose(`轮次产出 content=${result.text.length} 字符 reasoning=${result.reasoning.length} 字符 toolCalls=${result.toolCalls.length}`);
  const pending = callIds(result.toolCalls);

  const sessionId = ctx.persistent ? ctx.sessionId : "";
  if (!sessionId && !pending.length) return;
  const now = Date.now();
  const conversationId = result.conversationId || guard.conversationId;
  ctx.registry.register(sessionRecord({
    conversationId,
    fingerprints: history.chain(result.message),
    modelType: ctx.modelType,
    accountId: ctx.accountId,
    createdAt: now,
    sessionId,

    turnRequestId: pending.length ? ctx.turnRequestId : null,
    pendingCallIds: pending,
  }));
}

module.exports = { turnContext, HistoryFingerprints, FinishGuard, driveStream, writeBack, callIds };
