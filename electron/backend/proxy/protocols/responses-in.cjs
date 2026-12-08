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

const IGNORED_FIELDS = ["store", "background", "include", "truncation", "service_tier",
  "prompt_cache_key", "metadata", "user", "safety_identifier", "top_logprobs"];

function toInternal(raw) {
  const notes = [];
  if (!raw || typeof raw !== "object") return { ok: false, message: "请求体必须是 JSON 对象" };
  const model = String(raw.model || "");
  if (!model) return { ok: false, message: "model 不能为空" };


  if (raw.previous_response_id) {
    return { ok: false, message: "网关不保存会话，无法按 previous_response_id 续写；请把完整历史放在 input 里" };
  }
  if (raw.input == null && !Array.isArray(raw.messages)) return { ok: false, message: "input 不能为空" };

  const messages = [];
  const instr = instructionsText(raw.instructions);
  if (instr) messages.push({ role: "system", content: instr });

  if (typeof raw.input === "string") {
    messages.push({ role: "user", content: raw.input });
  } else if (Array.isArray(raw.input)) {
    for (const item of raw.input) messages.push(...mapItem(item, notes));
  } else if (Array.isArray(raw.messages)) {

    for (const m of raw.messages) if (m && typeof m === "object") messages.push(normalizeMessage(m, notes));
    notes.push("请求用的是 messages 而非 input（Responses 协议里没有这种写法），已按 chat 形态接收");
  }

  const body = { model, messages: mergeAdjacentToolCalls(messages), stream: !!raw.stream };
  if (Number.isFinite(Number(raw.max_output_tokens)) && Number(raw.max_output_tokens) > 0) body.max_tokens = Math.floor(Number(raw.max_output_tokens));
  if (raw.temperature != null) body.temperature = Number(raw.temperature);
  if (raw.top_p != null) body.top_p = Number(raw.top_p);
  if (raw.stop != null) body.stop = raw.stop;
  if (raw.tool_choice != null) {
    const tc = mapToolChoice(raw.tool_choice, notes);
    if (tc) body.tool_choice = tc;
  }

  if (raw.reasoning && typeof raw.reasoning === "object" && raw.reasoning.effort) {
    const eff = String(raw.reasoning.effort).toLowerCase();
    if (eff === "none") {
      body.reasoning_effort = "off";
      notes.push('reasoning.effort="none"（不推理）已归一到内部开关值 "off"');
    } else {
      body.reasoning_effort = eff;
    }
  }
  const tools = mapTools(raw.tools, notes);
  if (tools) body.tools = tools;

  if (typeof raw.parallel_tool_calls === "boolean") {
    body.parallel_tool_calls = raw.parallel_tool_calls;
  } else if (raw.parallel_tool_calls != null) {
    notes.push(`parallel_tool_calls=${JSON.stringify(raw.parallel_tool_calls)} 不是 boolean（chat 形状只收 boolean），按省略处理＝上游默认`);
  }

  if (raw.text != null) notes.push("text（结构化输出）未转发（与 chat 的 response_format 不同构，不硬映射）");
  if (raw.reasoning && typeof raw.reasoning === "object") {
    const rest = Object.keys(raw.reasoning).filter((k) => k !== "effort");
    if (rest.length) notes.push(`reasoning.${rest.join("/")} 未转发（effort 已单独映成 reasoning_effort）`);
  }

  for (const f of IGNORED_FIELDS) {
    if (raw[f] !== undefined) notes.push(`Responses 字段 ${f} 已收下并忽略（网关无对应能力）`);
  }
  return { ok: true, body, notes };
}

function mergeAdjacentToolCalls(messages) {
  const pureToolCalls = (m) =>
    !!m && m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0 && !m.content;
  const out = [];
  for (const m of messages) {
    const prev = out[out.length - 1];
    if (pureToolCalls(m) && pureToolCalls(prev)) {
      prev.tool_calls = [...prev.tool_calls, ...m.tool_calls];
      continue;
    }
    out.push(m);
  }
  return out;
}


function instructionsText(instr) {
  if (!instr) return "";
  if (typeof instr === "string") return instr;
  if (!Array.isArray(instr)) return "";
  return instr.map((b) => (typeof b === "string" ? b : String((b && (b.text || b.content)) || ""))).filter(Boolean).join("\n");
}


function mapItem(item, notes) {
  if (!item || typeof item !== "object") return [];
  const type = String(item.type || (typeof item.role === "string" ? "message" : ""));
  if (type === "message" || item.role) return [normalizeMessage(item, notes)];
  if (type === "function_call") {


    const id = String(item.call_id || item.id || "");
    return [{
      role: "assistant",
      content: "",
      tool_calls: [{ id, type: "function", function: { name: String(item.name || ""), arguments: typeof item.arguments === "string" ? item.arguments : safeStringify(item.arguments) } }],
    }];
  }
  if (type === "function_call_output") {
    const out = item.error ? `[error] ${typeof item.error === "string" ? item.error : safeStringify(item.error)}` : flattenOutput(item.output, notes);
    return [{ role: "tool", tool_call_id: String(item.call_id || ""), content: out }];
  }
  if (type === "reasoning") {
    notes.push("历史里的 reasoning item 已丢弃（思考内容不回投上游）");
    return [];
  }
  if (type === "item_reference") {
    notes.push("item_reference 未支持（网关不保存会话），该项已丢弃");
    return [];
  }

  notes.push(`未识别的 input item 类型 ${type || "(无 type)"}，已丢弃`);
  return [];
}


function flattenOutput(output, notes) {
  if (output == null) return "";
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return safeStringify(output);
  const parts = [];
  for (const c of output) {
    if (!c || typeof c !== "object") continue;
    if (c.type === "input_text" || c.type === "output_text" || c.type === "text") parts.push(String(c.text || ""));
    else if (c.type === "input_image" && c.image_url) parts.push(`[image] ${String(c.image_url)}`);
    else notes.push(`工具结果里的 ${c.type || "(无 type)"} 内容项无对应物，已丢弃`);
  }
  return parts.join("\n");
}

function normalizeMessage(m, notes) {
  const role = m.role === "assistant" ? "assistant" : m.role === "system" || m.role === "developer" ? "system" : m.role === "tool" ? "tool" : "user";
  const out = { role };
  if (m.tool_call_id) out.tool_call_id = String(m.tool_call_id);
  const content = m.content;
  if (typeof content === "string") {
    out.content = content;
  } else if (Array.isArray(content)) {
    const textParts = [];
    const parts = [];
    for (const c of content) {
      if (!c || typeof c !== "object") continue;
      const t = String(c.type || "");
      if (t === "input_text" || t === "output_text" || t === "text") textParts.push(String(c.text || ""));
      else if (t === "input_image") {
        const url = typeof c.image_url === "string" ? c.image_url : (c.image_url && c.image_url.url) || c.url || "";
        if (url) parts.push({ type: "image_url", image_url: { url: String(url) } });
        else notes.push("input_image 没有可用的 url / image_url 字段，已丢弃");
      } else if (t === "input_audio") {
        notes.push("input_audio 无对应物（网关不转码音频），已丢弃");
      } else if (t === "refusal") {
        textParts.push(String(c.refusal || ""));
      } else if (t) {
        notes.push(`未识别的内容项类型 ${t}，已丢弃`);
      }
    }
    const text = textParts.join("");
    if (parts.length) out.content = [{ type: "text", text }, ...parts];
    else out.content = text;
  } else {
    out.content = "";
  }
  if (Array.isArray(m.tool_calls) && m.tool_calls.length) out.tool_calls = m.tool_calls;
  return out;
}

function mapTools(tools, notes) {
  if (!Array.isArray(tools) || !tools.length) return null;
  const out = [];
  for (const t of tools) {
    if (!t || typeof t !== "object") continue;
    const fn = t.function && typeof t.function === "object" ? t.function : t;
    if (!fn.name) {
      notes.push(`工具类型 ${t.type || "(未声明)"} 无 name，已降级/丢弃`);
      continue;
    }
    if (t.type && t.type !== "function") {
      notes.push(`${t.type} 是 Codex/上游私有工具类型，已降级为普通 function`);
    }
    out.push({
      type: "function",
      function: {
        name: String(fn.name),
        description: fn.description ? String(fn.description) : "",
        parameters: fn.parameters && typeof fn.parameters === "object" ? fn.parameters : { type: "object", properties: {} },
        ...(fn.strict != null ? { strict: !!fn.strict } : {}),
      },
    });
  }
  return out.length ? out : null;
}

function mapToolChoice(choice, notes) {
  if (typeof choice === "string") return choice === "none" ? "none" : choice === "required" ? "required" : "auto";
  if (!choice || typeof choice !== "object") return null;
  if (choice.type === "function" || choice.function) {
    const name = (choice.function && choice.function.name) || choice.name;
    if (name) return { type: "function", function: { name: String(name) } };
  }
  if (choice.type === "hosted_tool" || choice.type === "allowed_tools" || choice.type === "mcp" || choice.type === "custom") {
    notes.push(`tool_choice.${choice.type} 无对应物，已退化为 auto`);
    return "auto";
  }
  if (choice.type === "none" || choice.type === "auto" || choice.type === "required") return choice.type;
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

module.exports = { toInternal, mapTools, mapToolChoice, IGNORED_FIELDS };
