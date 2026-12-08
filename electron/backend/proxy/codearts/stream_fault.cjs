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

const DONE_SENTINEL = "[DONE]";

function isSuccessCode(code) {
  const c = String(code || "").toLowerCase();
  return c === "0" || c === "0000" || c === "success";
}


function deltaHasContent(delta) {
  if (!delta || typeof delta !== "object") return false;
  const content = delta.content;
  if (typeof content === "string") return content.length > 0;
  if (Array.isArray(content)) return content.some((p) => p && typeof p.text === "string" && p.text.length > 0);
  if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) return true;
  return Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0;
}

function choicesHaveContent(choices) {
  if (!Array.isArray(choices)) return false;
  return choices.some((choice) =>
    deltaHasContent(choice && choice.delta) ||
    deltaHasContent(choice && choice.message) ||
    (choice && typeof choice.text === "string" && choice.text.length > 0));
}


function streamFrameFault(payload) {
  const trimmed = String(payload || "").trim();
  if (!trimmed || trimmed === DONE_SENTINEL) return null;
  let frame;
  try { frame = JSON.parse(trimmed); } catch { return null; }
  if (!frame || typeof frame !== "object") return null;
  const code = String(frame.error_code || "").trim();
  if (!code || isSuccessCode(code)) return null;


  const text = typeof frame.text === "string" ? frame.text.trim() : "";
  const hasAnswer =
    deltaHasContent(frame.delta) ||
    choicesHaveContent(frame.choices) ||
    (text && text !== DONE_SENTINEL);
  if (hasAnswer) return null;

  let message = `上游报告 ${code}`;
  const errorMsg = typeof frame.error_msg === "string" ? frame.error_msg.trim() : "";
  if (errorMsg) message += `：${errorMsg}`;

  if (Array.isArray(frame.details)) {
    for (const item of frame.details) {
      const detail = String((item && (item.error_msg || item.error_code)) || "").trim();
      if (!detail || message.includes(detail) || detail.includes(":")) continue;
      message += `（${detail}）`;
      break;
    }
  }
  if (message.toLowerCase().includes("benefit not found")) {
    message += "（该账号还没有福利档案，余额查询会自动向官方注册，稍等片刻重试即可）";
  }
  const lowered = message.toLowerCase();
  let status = 502;
  if (lowered.includes("insufficient quota")) status = 403;
  else if (code.includes("429") || lowered.includes("rate limit") || lowered.includes("too many")) status = 429;
  return { code, message, status };
}


function faultToError(fault) {
  const err = Object.assign(new Error(fault.message), { status: fault.status, code: fault.code });
  if (fault.status === 403) err.code = "insufficient_quota";
  if (fault.status === 429) err.code = "rate_limit_exceeded";
  return err;
}

module.exports = { streamFrameFault, faultToError, DONE_SENTINEL };
