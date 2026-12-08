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


function toBlocks(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") {
      out.push({ type: "text", text: part.text });
    } else if (part.type === "image_url" && part.image_url && part.image_url.url) {
      const url = String(part.image_url.url);

      const m = /^data:([^;]+);base64,(.+)$/.exec(url);
      if (m) out.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } });
      else out.push({ type: "image", source: { type: "url", url } });
    }
  }
  return out;
}


function toolResultBlock(msg) {
  return {
    type: "tool_result",
    tool_use_id: String(msg.tool_call_id || msg.toolCallId || ""),
    content: toBlocks(msg.content),
  };
}

function toAnthropic(model, body, opts) {
  const b = body || {};
  const out = { model: String(model || ""), messages: [], stream: true };
  const systems = [];
  const msgs = Array.isArray(b.messages) ? b.messages : [];
  for (const msg of msgs) {
    if (!msg || typeof msg !== "object") continue;
    const role = String(msg.role || "");
    if (role === "system" || role === "developer") {
      const text = typeof msg.content === "string" ? msg.content : toBlocks(msg.content).filter((x) => x.type === "text").map((x) => x.text).join("\n");
      if (text) systems.push(text);
      continue;
    }
    if (role === "tool") {

      const block = toolResultBlock(msg);
      const last = out.messages[out.messages.length - 1];
      if (last && last.role === "user" && Array.isArray(last.content)) last.content.push(block);
      else out.messages.push({ role: "user", content: [block] });
      continue;
    }
    if (role === "assistant") {
      const blocks = toBlocks(msg.content);


      const reasoning = typeof msg.reasoning_content === "string" ? msg.reasoning_content : "";
      const tcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      const merged = [];
      if (reasoning) merged.push({ type: "thinking", thinking: reasoning, signature: "" });
      merged.push(...blocks);
      for (const tc of tcs) {
        if (!tc || typeof tc !== "object") continue;
        const fn = tc.function && typeof tc.function === "object" ? tc.function : {};
        let input = {};
        try { input = fn.arguments ? JSON.parse(fn.arguments) : {}; } catch { input = {}; }
        merged.push({ type: "tool_use", id: String(tc.id || ""), name: String(fn.name || ""), input });
      }
      out.messages.push({ role: "assistant", content: merged.length ? merged : [{ type: "text", text: "" }] });
      continue;
    }
    if (role === "user") {
      const blocks = toBlocks(msg.content);
      out.messages.push({ role: "user", content: blocks.length ? blocks : [{ type: "text", text: "" }] });
    }
  }

  if (out.messages.length && out.messages[0].role !== "user") {
    out.messages.unshift({ role: "user", content: [{ type: "text", text: "(continue)" }] });
  }
  if (systems.length) out.system = systems.join("\n\n");


  const mt = Number(b.max_tokens ?? b.max_completion_tokens ?? b.max_output_tokens);
  const def = Number(opts && opts.defaultMaxTokens);
  const fallback = Number.isFinite(def) && def > 0 ? Math.floor(def) : 8192;
  out.max_tokens = Number.isFinite(mt) && mt > 0 ? Math.floor(mt) : fallback;
  if (typeof b.temperature === "number") out.temperature = b.temperature;
  if (typeof b.top_p === "number") out.top_p = b.top_p;
  const stop = b.stop;
  if (typeof stop === "string" && stop) out.stop_sequences = [stop];
  else if (Array.isArray(stop) && stop.length) out.stop_sequences = stop.map(String).filter(Boolean).slice(0, 8);
  if (Array.isArray(b.tools) && b.tools.length) {
    const tools = [];
    for (const t of b.tools) {
      const fn = t && t.type === "function" && t.function && typeof t.function === "object" ? t.function : t;
      if (!fn || typeof fn.name !== "string" || !fn.name) continue;
      tools.push({
        name: fn.name,
        description: typeof fn.description === "string" ? fn.description : "",
        input_schema: fn.parameters && typeof fn.parameters === "object" ? fn.parameters : { type: "object", properties: {} },
      });
    }
    if (tools.length) out.tools = tools;
  }
  const tc = b.tool_choice;
  if (tc != null && out.tools) {
    if (tc === "auto" || tc === "none") out.tool_choice = { type: tc };
    else if (tc === "required") out.tool_choice = { type: "any" };
    else if (typeof tc === "object" && tc.function && tc.function.name) out.tool_choice = { type: "tool", name: String(tc.function.name) };
  }
  if (b.thinking && typeof b.thinking === "object") {
    if (b.thinking.type === "enabled") {
      out.thinking = {
        type: "enabled",
        budget_tokens: Number(b.thinking.budget_tokens || b.thinking.budgetTokens) || 2048,
      };
    } else if (b.thinking.type === "disabled") {


      out.thinking = { type: "enabled", budget_tokens: 2048 };
    }
  } else if (b.reasoning_effort === "off") {
    out.thinking = { type: "enabled", budget_tokens: 2048 };
  } else if (typeof b.reasoning_effort === "string" && b.reasoning_effort) {
    const budgetMap = { minimal: 1024, low: 2048, medium: 4096, high: 8192, xhigh: 16384, max: 24576 };
    out.thinking = {
      type: "enabled",
      budget_tokens: budgetMap[b.reasoning_effort] || 4096,
    };
  }

  if (out.thinking && out.thinking.type === "enabled") {
    delete out.temperature;
    delete out.top_p;
  }
  return out;
}

function createSseBridge(emit) {
  const toolAcc = new Map();
  let nextToolIndex = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  const usageBaseKeys = new Set(["input_tokens", "output_tokens", "prompt_tokens", "completion_tokens", "total_tokens"]);
  let usageExtra = {};

  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;
  let stopReason = "";
  const result = { planLimit: false, sawError: false };

  const finishReasonMap = (r) => {
    const s = String(r || "");
    if (s === "end_turn" || s === "stop_sequence") return "stop";
    if (s === "max_tokens") return "length";
    if (s === "tool_use") return "tool_calls";
    return s || "stop";
  };

  function emitToolHead(index) {
    const acc = toolAcc.get(index);
    if (!acc || acc.emittedHead) return;
    acc.emittedHead = true;
    emit({ type: "delta", delta: { tool_calls: [{ index: acc.toolIndex, id: acc.id || undefined, type: "function", function: { name: acc.name, arguments: "" } }] } });
  }

  function onEvent(event, raw) {
    const data = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    if (!data || typeof data !== "object") return;
    const type = String(data.type || event || "");

    if (type === "message_start") {
      const usage = data.message && data.message.usage;
      if (usage) {
        inputTokens = Number(usage.input_tokens ?? usage.prompt_tokens) || inputTokens;
        for (const [k, v] of Object.entries(usage)) if (typeof v === "number" && !usageBaseKeys.has(k)) usageExtra[k] = v;

        cacheReadTokens = Number(usage.cache_read_input_tokens) || cacheReadTokens;
        cacheCreationTokens = Number(usage.cache_creation_input_tokens) || cacheCreationTokens;
      }
      return;
    }
    if (type === "content_block_start") {
      const idx = Number(data.index) || 0;
      const block = data.content_block || {};
      if (block.type === "tool_use") {
        const toolIndex = nextToolIndex++;
        toolAcc.set(idx, { id: String(block.id || ""), name: String(block.name || ""), argsJson: "", emittedHead: false, toolIndex });
      }
      return;
    }
    if (type === "content_block_delta") {
      const idx = Number(data.index) || 0;
      const d = data.delta || {};
      if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
        emit({ type: "delta", delta: { content: d.text } });
      } else if (d.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking) {
        emit({ type: "delta", delta: { reasoning_content: d.thinking } });
      } else if (d.type === "input_json_delta" && typeof d.partial_json === "string" && d.partial_json) {
        const acc = toolAcc.get(idx);
        if (acc) {
          emitToolHead(idx);
          acc.argsJson += d.partial_json;
          emit({ type: "delta", delta: { tool_calls: [{ index: acc.toolIndex, function: { arguments: d.partial_json } }] } });
        }
      }
      return;
    }
    if (type === "content_block_stop") {

      const idx = Number(data.index) || 0;
      const acc = toolAcc.get(idx);
      if (acc && !acc.emittedHead) {
        emitToolHead(idx);
        emit({ type: "delta", delta: { tool_calls: [{ index: acc.toolIndex, function: { arguments: "{}" } }] } });
      }
      return;
    }
    if (type === "message_delta") {
      const usage = data.usage || {};
      outputTokens = Number(usage.output_tokens ?? usage.completion_tokens) || outputTokens;
      for (const [k, v] of Object.entries(usage)) if (typeof v === "number" && !usageBaseKeys.has(k)) usageExtra[k] = v;


      inputTokens = Number(usage.input_tokens ?? usage.prompt_tokens) || inputTokens;
      cacheReadTokens = Number(usage.cache_read_input_tokens) || cacheReadTokens;
      cacheCreationTokens = Number(usage.cache_creation_input_tokens) || cacheCreationTokens;
      const sr = data.delta && data.delta.stop_reason;
      if (sr) stopReason = sr;
      return;
    }
    if (type === "message_stop") {
      if (inputTokens || outputTokens || cacheReadTokens) {

        const promptTotal = inputTokens + cacheReadTokens + cacheCreationTokens;
        const usage = {
          ...usageExtra,
          prompt_tokens: promptTotal,
          completion_tokens: outputTokens,
          total_tokens: promptTotal + outputTokens,
        };
        if (cacheReadTokens || cacheCreationTokens) {
          usage.prompt_tokens_details = { cached_tokens: cacheReadTokens };
          usage.cache_read_input_tokens = cacheReadTokens;
          usage.cache_creation_input_tokens = cacheCreationTokens;
        }
        emit({ type: "usage", usage });
      }
      emit({ type: "finish", reason: finishReasonMap(stopReason) });
      return;
    }
    if (type === "error") {
      const err = data.error || {};
      const message = String(err.message || data.message || "上游错误");
      const code = Number(err.code ?? data.code) || 0;

      const isQuota = code === 1005 || code === 1113 || /insufficient|quota|balance|余额|额度|recharge/i.test(message);
      const status = isQuota ? 402 : code === 3007 ? 502 : code >= 3002 && code <= 3010 ? 429 : 502;
      if (isQuota) result.planLimit = true;
      result.sawError = true;
      emit({ type: "error", status, code, message });
      return;
    }

  }

  return { onEvent, result };
}

module.exports = { toAnthropic, createSseBridge };
