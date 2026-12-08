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

function ev(type, data) {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

function errorEnvelope(message, type, code) {
  return { error: { message: String(message || "网关错误"), type: type || "api_error", param: null, code: code || null } };
}

function create(ctx) {
  const { res, reqId, requestedModel, wantStream } = ctx;

  let clientGone = false;
  res.on("close", () => { clientGone = true; });
  const write = (text) => {


    if (!wantStream) return;
    if (clientGone || res.writableEnded) return;
    res.write(text);
  };

  const respId = `resp_${reqId}`;
  const createdAt = Math.floor(Date.now() / 1000);
  const deferred = [];
  let opened = false;
  let terminated = false;
  let seq = 0;
  let usage = null;
  let finishReason = "";
  let lastError = "";
  const items = [];
  let textItem = null;
  let thinkItem = null;
  const toolOf = new Map();
  let synthToolKey = 0;
  const acc = { text: "", thinking: "" };


  const frame = (type, extra) => {
    const text = ev(type, Object.assign({ type, sequence_number: seq++ }, extra || {}));
    if (opened) write(text);
    else deferred.push(text);
  };

  function createdResponse() {
    return {
      id: respId, object: "response", created_at: createdAt, status: "in_progress",
      error: null, incomplete_details: null, model: requestedModel, output: [], usage: null,
    };
  }

  function ensureHead() {
    if (res.headersSent) return;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      "connection": "keep-alive",
    });
  }
  function flushDeferred() {
    if (opened) return;
    opened = true;
    if (!wantStream) { deferred.length = 0; return; }
    ensureHead();
    const first = deferred.length ? deferred.splice(0) : [ev("response.created", { type: "response.created", response: createdResponse(), sequence_number: seq++ })];
    for (const f of first) write(f);
  }

  function mkItem(kind, extra) {
    const item = {
      kind,
      id: `${kind === "message" ? "msg" : kind === "reasoning" ? "rs" : "fc"}_${reqId}_${items.length}`,
      index: -1,
      text: "",
      args: "",
      call_id: "",
      name: "",
      opened: false,
      done: false,
      addedShape() {
        if (this.kind === "message") return { type: "message", id: this.id, status: "in_progress", role: "assistant", content: [] };

        if (this.kind === "reasoning") return { type: "reasoning", id: this.id, summary: [], encrypted_content: null };
        return { type: "function_call", id: this.id, call_id: this.call_id, name: this.name, arguments: "", status: "in_progress" };
      },
      doneShape() {
        if (this.kind === "message") return { type: "message", id: this.id, status: "completed", role: "assistant", content: [{ type: "output_text", text: this.text, annotations: [] }] };
        if (this.kind === "reasoning") return { type: "reasoning", id: this.id, summary: this.text ? [{ type: "summary_text", text: this.text }] : [], encrypted_content: null };
        return { type: "function_call", id: this.id, call_id: this.call_id, name: this.name, arguments: this.args, status: "completed" };
      },
    };
    return Object.assign(item, extra || {});
  }

  function openItem(item) {
    item.index = items.length;
    item.opened = true;
    items.push(item);
    frame("response.output_item.added", { output_index: item.index, item: item.addedShape() });
    if (item.kind === "message") {
      frame("response.content_part.added", { item_id: item.id, output_index: item.index, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
    } else if (item.kind === "reasoning") {
      frame("response.reasoning_summary_part.added", { item_id: item.id, output_index: item.index, summary_index: 0, part: { type: "summary_text", text: "" } });
    }
    return item;
  }


  function closeItem(item) {
    if (!item || item.done) return;
    item.done = true;
    if (item.kind === "message") {
      frame("response.output_text.done", { item_id: item.id, output_index: item.index, content_index: 0, text: item.text });
      frame("response.content_part.done", { item_id: item.id, output_index: item.index, content_index: 0, part: { type: "output_text", text: item.text, annotations: [] } });
    } else if (item.kind === "reasoning") {
      frame("response.reasoning_summary_text.done", { item_id: item.id, output_index: item.index, summary_index: 0, text: item.text });
      frame("response.reasoning_summary_part.done", { item_id: item.id, output_index: item.index, summary_index: 0, part: { type: "summary_text", text: item.text } });
    } else {
      frame("response.function_call_arguments.done", { item_id: item.id, output_index: item.index, name: item.name, arguments: item.args });
    }
    frame("response.output_item.done", { output_index: item.index, item: item.doneShape() });
  }
  function closeAll() {
    for (const it of items) closeItem(it);
  }

  function closeCurrent() {
    if (thinkItem) { closeItem(thinkItem); thinkItem = null; }
    if (textItem) { closeItem(textItem); textItem = null; }
  }

  function textDelta(s) {
    if (!s) return;
    acc.text += s;
    if (thinkItem) { closeItem(thinkItem); thinkItem = null; }
    if (!textItem) textItem = openItem(mkItem("message"));
    textItem.text += s;
    frame("response.output_text.delta", { item_id: textItem.id, output_index: textItem.index, content_index: 0, delta: s, logprobs: [] });
  }
  function thinkingDelta(s) {
    if (!s) return;
    acc.thinking += s;
    if (!thinkItem) thinkItem = openItem(mkItem("reasoning"));
    thinkItem.text += s;
    frame("response.reasoning_summary_text.delta", { item_id: thinkItem.id, output_index: thinkItem.index, summary_index: 0, delta: s });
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
      let it = toolOf.get(key);
      if (!it) {
        it = mkItem("function_call");
        toolOf.set(key, it);
      }
      if (tc.id) it.call_id = String(tc.id);
      if (fn.name) it.name += fn.name;
      const args = typeof fn.arguments === "string" ? fn.arguments : "";

      if (!it.opened && (tc.id || it.name)) {
        closeCurrent();
        openItem(it);
      }
      if (args && it.opened) {
        it.args += args;
        frame("response.function_call_arguments.delta", { item_id: it.id, output_index: it.index, delta: args });
      }
    }
  }

  function usageObj() {
    const u = usage || {};
    const inp = Number(u.prompt_tokens || u.input_tokens) || Number(ctx.estInputTokens()) || 0;
    const outp = Number(u.completion_tokens || u.output_tokens) || 0;
    return { input_tokens: inp, output_tokens: outp, total_tokens: Number(u.total_tokens) || inp + outp };
  }

  function responsePayload(status) {
    return {
      id: respId,
      object: "response",
      created_at: createdAt,
      status,
      model: requestedModel,
      output: items.map((it) => it.doneShape()),
      output_text: acc.text,
      usage: usageObj(),
      error: status === "failed" ? { message: lastError, type: "api_error", param: null, code: null } : null,
      incomplete_details: status === "completed" && finishReason === "length" ? { reason: "max_output_tokens" } : null,
    };
  }

  return {
    protocol: "responses",

    writeHead() {
      if (!wantStream) return;
      deferred.push(ev("response.created", { type: "response.created", response: createdResponse(), sequence_number: seq++ }));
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
      if (reason) finishReason = reason;
    },


    onStreamError(err, { sent }) {
      if (!(wantStream && sent)) return false;
      lastError = String((err && err.message) || "上游错误");
      flushDeferred();
      closeAll();
      terminated = true;
      write(ev("response.failed", { type: "response.failed", response: responsePayload("failed"), sequence_number: seq++ }));
      return true;
    },

    keepAlive() {

      if (wantStream) {
        flushDeferred();
        write(": keep-alive\n\n");
      }
    },

    comment(text) {
      if (!wantStream) return;
      flushDeferred();
      write(`: ${text}\n\n`);
    },

    endOk(ignoredReason, schedUsage) {
      if (!usage) usage = schedUsage;

      if (terminated) { if (!res.writableEnded) res.end(); return; }
      flushDeferred();
      closeAll();
      if (!wantStream) {
        res.json(responsePayload("completed"));
        return;
      }
      terminated = true;
      write(ev("response.completed", { type: "response.completed", response: responsePayload("completed"), sequence_number: seq++ }));
      res.end();
    },

    endErr(status, message, type, code) {
      lastError = String(message || "网关错误");
      if (res.headersSent) {
        if (wantStream) {
          flushDeferred();
          closeAll();
          terminated = true;
          write(ev("response.failed", { type: "response.failed", response: responsePayload("failed"), sequence_number: seq++ }));
        }
        if (!res.writableEnded) res.end();
        return;
      }
      res.status(status).json(errorEnvelope(message, type, code));
    },


    aggregated() {
      return { content: acc.text, reasoning: acc.thinking };
    },

    resetAttempt() {
      usage = null;
      finishReason = "";
      lastError = "";
      items.length = 0;
      textItem = null;
      thinkItem = null;
      toolOf.clear();
      synthToolKey = 0;
      acc.text = "";
      acc.thinking = "";
    },
  };
}

module.exports = { create };
