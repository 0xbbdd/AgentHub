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

const THINKING_BUDGET_THRESHOLDS = [
  { max: 4096, effort: "low" },
  { max: 16384, effort: "medium" },
  { max: 32768, effort: "high" },
  { max: Infinity, effort: "max" },
];

function budgetToEffort(thinking) {
  if (!thinking || typeof thinking !== "object") return undefined;
  if (String(thinking.type || "").trim().toLowerCase() === "disabled") return "off";
  const raw = thinking.budget_tokens;


  if (raw == null || raw === "") return undefined;
  const budget = Number(raw);
  if (budget === 0) return "off";
  if (!Number.isFinite(budget) || budget < 0) return undefined;
  for (const t of THINKING_BUDGET_THRESHOLDS) if (budget <= t.max) return t.effort;
  return "max";
}

function readKey(req) {
  const apiHeader = String(req.headers["x-api-key"] || "").trim();
  const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (apiHeader && bearer && apiHeader !== bearer) {
    return { error: "x-api-key 与 Authorization 指向两把不同的 Key，请只留一把（Claude Code 同时设置会告警）" };
  }
  return { key: apiHeader || bearer };
}


function systemText(system) {
  if (!system) return "";
  if (typeof system === "string") return system;
  if (!Array.isArray(system)) return "";
  return system.map((b) => (typeof b === "string" ? b : (b && typeof b.text === "string" ? b.text : ""))).filter(Boolean).join("\n");
}

function toImageUrl(source) {
  if (!source || typeof source !== "object") return null;
  if (source.type === "base64") {
    if (!source.media_type || !source.data) return null;
    return `data:${source.media_type};base64,${source.data}`;
  }
  if (source.type === "url" && source.url) return source.url;
  return null;
}

function flattenToolResult(content, notes) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return JSON.stringify(content);
  const parts = [];
  for (const b of content) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text") parts.push(String(b.text || ""));
    else if (b.type === "image") {
      const u = toImageUrl(b.source);
      if (u) parts.push(`[image] ${u}`);
      else if (notes) notes.push("tool_result 内 image.source.type=file 无法转发，该图已丢弃");
    } else if (b.type) {
      if (notes) notes.push(`tool_result 内未识别的块类型 ${b.type}，已丢弃`);
    }
  }
  return parts.join("\n");
}

function toInternal(raw) {
  const notes = [];
  if (!raw || typeof raw !== "object") return { ok: false, message: "请求体必须是 JSON 对象" };
  const model = String(raw.model || "");
  if (!model) return { ok: false, message: "missing_model：model 不能为空" };
  if (!Number.isFinite(Number(raw.max_tokens)) || Number(raw.max_tokens) <= 0) {

    return { ok: false, message: `max_tokens 必填且需为正整数（Anthropic Messages 协议要求）` };
  }
  if (!Array.isArray(raw.messages) || !raw.messages.length) {
    return { ok: false, message: "messages 不能为空" };
  }

  const messages = [];
  const sys = systemText(raw.system);
  if (sys) messages.push({ role: "system", content: sys });

  for (const m of raw.messages) {
    if (!m || typeof m !== "object") continue;
    const role = m.role === "assistant" ? "assistant" : m.role === "system" ? "system" : "user";
    const blocks = Array.isArray(m.content) ? m.content : null;

    if (!blocks) {


      const c = typeof m.content === "string" ? m.content : "";
      if (!c) continue;
      messages.push({ role, content: c });
      continue;
    }

    const textParts = [];
    const images = [];
    const toolCalls = [];


    const toolResults = [];
    for (const b of blocks) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "text") textParts.push(String(b.text || ""));
      else if (b.type === "image") {
        const u = toImageUrl(b.source);
        if (u) images.push({ type: "image_url", image_url: { url: u } });
        else notes.push("image.source.type=file 无法转发（Anthropic 文件存储无对应物），该图已丢弃");
      } else if (b.type === "tool_use" && role === "assistant") {

        toolCalls.push({ id: String(b.id || ""), type: "function", function: { name: String(b.name || ""), arguments: safeStringify(b.input) } });
      } else if (b.type === "tool_result") {
        const tr = { role: "tool", tool_call_id: String(b.tool_use_id || ""), content: flattenToolResult(b.content, notes) };
        if (b.is_error) tr.content = `[error] ${tr.content}`;
        toolResults.push(tr);
      } else if (b.type === "thinking" || b.type === "redacted_thinking") {


        notes.push(b.type === "thinking" ? "thinking.signature 不回投上游" : "redacted_thinking 已丢弃");
      } else if (b.type === "document") {
        notes.push("document 块未转换（无 OpenAI chat 对应物），内容已丢弃");
      } else if (b.type) {
        notes.push(`未识别的内容块类型 ${b.type}，已丢弃`);
      }
    }

    if (toolResults.length) {
      for (const tr of toolResults) messages.push(tr);

      const extra = textParts.join("");
      if (extra && images.length) messages.push({ role: "user", content: [{ type: "text", text: extra }, ...images] });
      else if (extra) messages.push({ role: "user", content: extra });
      else if (images.length) messages.push({ role: "user", content: images });
      continue;
    }

    const text = textParts.join("");
    if (!text && !images.length && !toolCalls.length) continue;
    const msg = { role, content: text };
    if (images.length) msg.content = [{ type: "text", text }, ...images];
    if (toolCalls.length) msg.tool_calls = toolCalls;
    messages.push(msg);
  }

  const body = {
    model,
    messages,
    max_tokens: Math.max(1, Number(raw.max_tokens) || 1),
    stream: !!raw.stream,
  };
  if (raw.temperature != null) body.temperature = Number(raw.temperature);
  if (raw.top_p != null) body.top_p = Number(raw.top_p);
  if (Array.isArray(raw.stop_sequences) && raw.stop_sequences.length) body.stop = raw.stop_sequences;

  const tools = mapTools(raw.tools, notes);
  if (tools) body.tools = tools;
  const tc = mapToolChoice(raw.tool_choice);
  if (tc) body.tool_choice = tc;

  if (raw.thinking) {
    body.thinking = raw.thinking;
    const eff = budgetToEffort(raw.thinking);
    if (eff === "off") {
      body.reasoning_effort = "off";
      notes.push("thinking disabled/budget=0：置 reasoning_effort=off（原件照常带上，由出站侧按渠道形态取舍）");
    } else if (eff) {
      body.reasoning_effort = eff;
      notes.push(`thinking.budget_tokens=${raw.thinking.budget_tokens} 派生 reasoning_effort=${eff}（原件同时保留）`);
    } else {

      notes.push("thinking 无有效 budget_tokens：不派生档位，按上游默认");
    }
  }


  if (raw.top_k != null) notes.push("top_k 未转发（无 OpenAI chat 对应字段）");
  if (raw.metadata) notes.push("metadata 未转发（无 OpenAI chat 对应字段；zcode 出站自造设备标识）");

  return { ok: true, body, notes };
}


function mapTools(tools, notes) {
  if (!Array.isArray(tools) || !tools.length) return null;
  const out = [];
  for (const t of tools) {
    if (!t || typeof t !== "object" || !t.name) continue;
    out.push({
      type: "function",
      function: {
        name: String(t.name),
        description: t.description ? String(t.description) : "",
        parameters: t.input_schema && typeof t.input_schema === "object" ? t.input_schema : { type: "object", properties: {} },
      },
    });
  }
  if (!out.length) return null;


  if (out.some((x) => !/^[a-zA-Z0-9_-]{1,128}$/.test(x.function.name))) notes.push("存在不符合 Anthropic 命名规则的工具名，发往 Anthropic 形态上游时需要改写");
  return out;
}


function mapToolChoice(choice) {
  if (!choice) return null;
  if (typeof choice === "string") return choice === "any" ? "required" : choice;
  if (typeof choice !== "object") return null;
  if (choice.type === "auto") return "auto";
  if (choice.type === "any") return "required";
  if (choice.type === "none") return "none";
  if (choice.type === "tool" && choice.name) return { type: "function", function: { name: String(choice.name) } };
  return null;
}

function safeStringify(v) {
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v == null ? {} : v);
  } catch {
    return "{}";
  }
}

function countTokens(raw) {
  const util = require("../util.cjs");

  const src = raw && typeof raw === "object" ? raw : {};
  const r = toInternal({ ...src, max_tokens: Number(src.max_tokens) > 0 ? src.max_tokens : 1 });
  const text = r.ok ? JSON.stringify(r.body.messages) : JSON.stringify(src);
  const n = util.estimateTokens(text);
  return { input_tokens: n };
}

module.exports = { readKey, toInternal, countTokens, _budgetToEffort: budgetToEffort };
