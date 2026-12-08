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

const REASON_BATCH_CHARS = 24;
const REASON_BATCH_MS = 120;

function create(ctx) {
  const { res, reqId, requestedModel, wantStream } = ctx;


  let clientGone = false;
  res.on("close", () => { clientGone = true; });
  const write = (text) => {
    if (clientGone || res.writableEnded) return;
    res.write(text);
  };

  let agg = new util.Aggregator(reqId, requestedModel);
  let reasoningBuf = "";
  let reasoningLastFlush = 0;


  const flushReasoning = () => {
    if (wantStream && reasoningBuf) {
      write(util.chunk(reqId, requestedModel, { reasoning_content: reasoningBuf }));
      reasoningBuf = "";
    }
  };

  const commitHead = () => {
    if (!wantStream || res.headersSent) return;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      "connection": "keep-alive",
    });
    write(util.chunk(reqId, requestedModel, { role: "assistant" }));
  };

  return {
    protocol: "openai",


    writeHead: commitHead,

    onDelta(d) {
      const delta = d || {};
      const rc = delta.reasoning_content;

      const rest = util.stripEmptyDelta(delta);
      delete rest.reasoning_content;

      const substantive = util.hasConsumableDelta(delta);
      if (!wantStream) {
        agg.pushDelta(delta);
        return substantive;
      }
      if (rc) {
        reasoningBuf += rc;
        const now = Date.now();
        if (reasoningBuf.length >= REASON_BATCH_CHARS || now - reasoningLastFlush >= REASON_BATCH_MS) {
          flushReasoning();
          reasoningLastFlush = now;
        }
      }
      if (Object.keys(rest).length) {
        flushReasoning();
        write(util.chunk(reqId, requestedModel, rest));
      }
      return substantive;
    },

    onUsage(usage) {
      if (!wantStream) agg.usage = usage;
    },

    onFinish(reason) {
      if (!wantStream) agg.finishReason = reason;
      flushReasoning();
    },


    onStreamError(err, { sent }) {
      if (!(wantStream && sent)) return false;
      flushReasoning();
      write(`data: ${JSON.stringify(util.openaiError(err.message, "upstream_error", err.code || null))}\n\n`);
      return true;
    },


    keepAlive() {
      if (wantStream) write(": keep-alive\n\n");
    },

    comment(text) {
      if (!wantStream) return;
      commitHead();
      write(`: ${text}\n\n`);
    },


    endOk(finishReason, usage) {
      if (wantStream) {
        flushReasoning();
        write(util.chunk(reqId, requestedModel, {}, finishReason, usage));
        write(util.DONE);
        res.end();
        return;
      }
      agg.finishReason = finishReason;
      agg.usage = usage;
      res.json(agg.result());
    },

    endErr(status, message, type, code) {
      if (res.headersSent) {
        write(`data: ${JSON.stringify(util.openaiError(message, type || "upstream_error", code || null))}\n\n`);
        write(util.DONE);
        res.end();
        return;
      }
      res.status(status).json(util.openaiError(message, type || "server_error", code || null));
    },


    aggregated() {
      return agg;
    },

    resetAttempt() {
      agg = new util.Aggregator(reqId, requestedModel);
      reasoningBuf = "";
    },
  };
}

module.exports = { create, REASON_BATCH_CHARS, REASON_BATCH_MS };
