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
const util = require("../util.cjs");

const STOP_REASON = {
  stop: "end_turn",
  length: "max_tokens",
  tool_calls: "tool_use",
  function_call: "tool_use",
  content_filter: "refusal",
};

function ev(type, data) {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

function errObj(message, type) {
  return { type: "error", error: { type: type || "api_error", message: String(message || "网关错误") } };
}

const ERROR_TYPE_BY_STATUS = {
  400: "invalid_request_error",
  401: "authentication_error",
  403: "permission_error",
  404: "not_found_error",
  413: "request_too_large",
  429: "rate_limit_error",
  529: "overloaded_error",
};

function create(ctx) {
  const { res, requestedModel, wantStream } = ctx;

  let clientGone = false;
  res.on("close", () => { clientGone = true; });
  const write = (text) => {

    if (!wantStream) return;
    if (clientGone || res.writableEnded) return;
    res.write(text);
  };

  const msgId = `msg_${ctx.reqId}`;
  const deferred = [];
  let opened = false;
  let terminated = false;
  let blocks = new Map();
  let nextIndex = 0;
  let closedAll = false;
  let stopReason = "end_turn";
  let usage = null;
  let pendingTools = new Map();
  let synthToolKey = 0;

  const acc = { text: "", thinking: "", tools: [] };

  const ensureHead = () => {
    if (res.headersSent) return;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      "connection": "keep-alive",
    });
  };
  const flushDeferred = () => {
    if (opened) return;
    opened = true;
    if (!wantStream) { deferred.length = 0; return; }
    ensureHead();

    for (const f of deferred.length ? deferred.splice(0) : [startFrame()]) write(f);
  };
  function startFrame() {
    return ev("message_start", {
      type: "message_start",
      message: {
        id: msgId,
        type: "message",
        role: "assistant",
        model: requestedModel,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {

          input_tokens: Number(ctx.estInputTokens()) || 0,
          output_tokens: 0,
        },
      },
    });
  }
  const push = (frame) => {
    if (opened) write(frame);
    else deferred.push(frame);
  };

  function openBlock(kind, extra) {
    const index = nextIndex++;
    const block = { kind, index, ...(extra || {}) };
    blocks.set(kind === "tool_use" ? `tool:${extra.toolkey}` : kind, block);
    const content_block = kind === "text"
      ? { type: "text", text: "" }
      : kind === "thinking"
        ? { type: "thinking", thinking: "", signature: "" }
        : { type: "tool_use", id: extra.id, name: extra.name, input: {} };
    push(ev("content_block_start", { type: "content_block_start", index, content_block }));
    return block;
  }


  function closeBlock(block) {
    if (!block || block.done) return;
    block.done = true;
    push(ev("content_block_stop", { type: "content_block_stop", index: block.index }));
  }
  function closeKind(kind) {
    const b = blocks.get(kind);
    if (b) { closeBlock(b); blocks.delete(kind); }
  }
  function closeAll() {
    if (closedAll) return;
    closedAll = true;
    for (const key of [...blocks.keys()]) {
      const b = blocks.get(key);
      blocks.delete(key);
      closeBlock(b);
    }
  }


  function textDelta(s) {
    if (!s) return;
    acc.text += s;
    closeKind("thinking");
    let b = blocks.get("text");
    if (!b) b = openBlock("text");
    push(ev("content_block_delta", { type: "content_block_delta", index: b.index, delta: { type: "text_delta", text: s } }));
  }
  function thinkingDelta(s) {
    if (!s) return;
    acc.thinking += s;
    let b = blocks.get("thinking");
    if (!b) b = openBlock("thinking");
    push(ev("content_block_delta", { type: "content_block_delta", index: b.index, delta: { type: "thinking_delta", thinking: s } }));
  }

  function toolDelta(tcs) {
    for (const tc of tcs) {
      if (!tc || typeof tc !== "object") continue;
      const fn = (tc.function && typeof tc.function === "object") ? tc.function : {};


      let key;
      if (tc.index != null && Number.isFinite(Number(tc.index))) key = String(Number(tc.index));
      else {
        if (tc.id || fn.name) synthToolKey++;
        key = String(synthToolKey);
      }
      let cur = pendingTools.get(key);
      if (!cur) {
        cur = { id: String(tc.id || `toolu_${ctx.reqId}_${key}`), name: "", args: "" };
        pendingTools.set(key, cur);
      }
      if (tc.id) cur.id = String(tc.id);
      if (fn.name) cur.name += fn.name;
      const args = typeof fn.arguments === "string" ? fn.arguments : "";
      let block = blocks.get(`tool:${key}`);
      if (!block && (tc.id || fn.name)) {
        closeKind("thinking");
        closeKind("text");
        block = openBlock("tool_use", { id: cur.id, name: cur.name, toolkey: key });
        cur.block = block;
      }
      if (args && block) {
        cur.args += args;
        push(ev("content_block_delta", { type: "content_block_delta", index: block.index, delta: { type: "input_json_delta", partial_json: args } }));
      }
    }
  }

  function contentBlocks() {
    const out = [];
    if (acc.thinking) out.push({ type: "thinking", thinking: acc.thinking, signature: "" });
    if (acc.text) out.push({ type: "text", text: acc.text });
    for (const t of pendingTools.values()) {
      out.push({ type: "tool_use", id: t.id, name: t.name, input: parseOrRaw(t.args) });
    }
    return out;
  }
  function parseOrRaw(s) {
    try {
      const v = JSON.parse(s || "{}");
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  }

  return {
    protocol: "anthropic",

    writeHead() {

      if (!wantStream) return;
      deferred.push(startFrame());
    },

    onDelta(d) {
      const delta = d || {};
      const substantive = util.hasConsumableDelta(delta);
      if (substantive) flushDeferred();

      if (delta.reasoning_content) thinkingDelta(delta.reasoning_content);
      if (delta.content) textDelta(delta.content);
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) toolDelta(delta.tool_calls);
      return substantive;
    },

    onUsage(u) {
      usage = u;
    },

    onFinish(reason) {
      if (reason) stopReason = STOP_REASON[reason] || "end_turn";
      flushDeferred();
      closeAll();
    },

    onStreamError(err, { sent }) {
      if (!(wantStream && sent)) return false;
      flushDeferred();
      terminated = true;
      write(ev("error", errObj(err.message, "api_error")));
      return true;
    },

    keepAlive() {
      if (!wantStream) return;

      flushDeferred();
      write(ev("ping", { type: "ping" }));
    },

    comment(text) {
      if (!wantStream) return;
      flushDeferred();
      write(`: ${text}\n\n`);
    },


    endOk(finishReason, schedUsage) {


      if (!usage) usage = schedUsage;
      const stop = reasonToStop(finishReason);
      if (stop) stopReason = stop;
      if (!wantStream) {
        res.json({
          id: msgId,
          type: "message",
          role: "assistant",
          model: requestedModel,
          content: contentBlocks(),
          stop_reason: stopReason,
          stop_sequence: null,
          usage: anthropicUsage(),
        });
        return;
      }

      if (terminated) { if (!res.writableEnded) res.end(); return; }
      flushDeferred();
      closeAll();
      write(ev("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: outTokens() } }));
      write(ev("message_stop", { type: "message_stop" }));
      res.end();
    },

    endErr(status, message) {
      const type = ERROR_TYPE_BY_STATUS[Number(status)] || "api_error";
      if (res.headersSent) {
        if (wantStream) {
          flushDeferred();
          terminated = true;
          write(ev("error", errObj(message, type)));
        }
        if (!res.writableEnded) res.end();
        return;
      }
      res.status(status).json(errObj(message, type));
    },


    aggregated() {
      return { content: acc.text, reasoning: acc.thinking };
    },

    resetAttempt() {
      blocks = new Map();
      nextIndex = 0;
      closedAll = false;
      stopReason = "end_turn";
      usage = null;
      pendingTools = new Map();
      synthToolKey = 0;
      acc.text = "";
      acc.thinking = "";
      acc.tools = [];
    },
  };

  function outTokens() {
    return Number(usage && (usage.completion_tokens || usage.output_tokens)) || 0;
  }
  function anthropicUsage() {
    return {
      input_tokens: Number(usage && (usage.prompt_tokens || usage.input_tokens)) || Number(ctx.estInputTokens()) || 0,
      output_tokens: outTokens(),
    };
  }
  function reasonToStop(r) {
    return r ? STOP_REASON[r] || null : null;
  }
}

module.exports = { create, STOP_REASON };
