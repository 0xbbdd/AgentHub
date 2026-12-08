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
const { normalizeMessages } = require("./messages.cjs");
const { compressMessages } = require("./imageCompress.cjs");
const { resolveModelRequest, resolveEffort, resolveContextWindow } = require("./models.cjs");
const { normalizeTools, selectTools, toolChoiceMode } = require("./tools.cjs");
const catalog = require("./catalog.cjs");


function prepare(body) {
  const source = body || {};
  const resolution = resolveModelRequest(source.model, { find: catalog.findRemote, knownIds: catalog.knownIds });
  const effort = resolveEffort(source);
  const context = resolveContextWindow(source, resolution);
  const choice = toolChoiceMode(source.tool_choice);
  const allTools = normalizeTools(source.tools);


  const selectedTools = selectTools(allTools, choice);


  if (source.parallel_tool_calls !== undefined && source.parallel_tool_calls !== null) {
    if (typeof source.parallel_tool_calls !== "boolean") {
      throw CatPawError.badRequest("parallel_tool_calls 必须是布尔值");
    }
  }

  if (!Array.isArray(source.messages)) throw CatPawError.badRequest("messages 必须是非空数组");


  const normalized = normalizeMessages(source.messages, {});
  const messages = compressMessages(normalized.messages);
  const finalMessage = messages.length ? messages[messages.length - 1] : null;
  if (!finalMessage) throw CatPawError.badRequest("system/developer 之外至少需要一条对话消息");

  return {
    resolution,
    messages,
    finalMessage,
    systemPrompt: normalized.systemPrompt,
    rulesMessage: normalized.rulesMessage,
    effort,
    context,
    choice,
    selectedTools,
  };
}

module.exports = { prepare };
