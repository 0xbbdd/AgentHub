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
const crypto = require("node:crypto");

function uuid() {
  return crypto.randomUUID();
}


function traceId() {
  return `00-${crypto.randomBytes(16).toString("hex")}-${crypto.randomBytes(16).toString("hex")}-01`;
}


function jwtDecode(token) {
  let t = String(token || "").trim();
  t = t.replace(/^Cloud-IDE-JWT\s+/i, "").replace(/^Bearer\s+/i, "");
  const parts = t.split(".");
  if (parts.length < 2) return { token: t, uid: "", exp: 0, payload: null };
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    const uid = String((payload.data && payload.data.id) || payload.auth_id || payload.sub || payload.user_id || "");
    const exp = Number(payload.exp) || 0;
    return { token: t, uid, exp, payload };
  } catch {
    return { token: t, uid: "", exp: 0, payload: null };
  }
}


function dig(node, re, depth) {
  if (node == null || (depth != null && depth < 0)) return undefined;
  if (Array.isArray(node)) {
    for (const v of node) {
      const hit = dig(v, re, (depth == null ? 6 : depth) - 1);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (re.test(k) && (typeof v === "number" || typeof v === "string" || typeof v === "boolean")) return v;
    }
    for (const v of Object.values(node)) {
      const hit = dig(v, re, (depth == null ? 6 : depth) - 1);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}


function toMs(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "string" && /[-T:]/.test(v)) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : 0;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? n * 1000 : n;
}

function normalizeExpiryMs(raw, farYears) {
  const years = Number(farYears) > 0 ? Number(farYears) : 5;
  let v = raw;
  if (typeof v === "string") {
    const s = v.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) v = s + "T23:59:59";
  }
  const ms = toMs(v);
  if (!ms) return 0;
  if (ms > Date.now() + years * 365 * 86400000) return 0;
  return ms;
}


function isCompleteJson(s) {
  if (!s || s === "[DONE]") return false;
  try { JSON.parse(s); return true; } catch { return false; }
}

function parseRetryAfterHeaders(headers) {
  if (!headers || typeof headers.get !== "function") return 0;
  const CAP = 2 * 3600 * 1000;
  for (const [name, kind] of [["retry-after", "s"], ["retry-after-ms", "ms"], ["x-ratelimit-reset", "epoch"]]) {
    const v = String(headers.get(name) || "").trim();
    if (!v || !/^[0-9]+$/.test(v)) continue;
    const n = Number(v);
    if (n <= 0) continue;
    if (kind === "s") { const ms = n * 1000; if (ms <= CAP) return ms; continue; }
    if (kind === "ms") { if (n <= CAP) return n; continue; }

    const sec = String(v).length >= 12 ? n / 1000 : n;
    const remain = sec * 1000 - Date.now();
    if (remain > 0 && remain <= CAP) return remain;
  }
  return 0;
}


function stableConvId(messages) {
  try {
    const head = (Array.isArray(messages) ? messages : [])
      .slice(0, 3)
      .map((m) => `${(m && m.role) || ""}:${typeof (m && m.content) === "string" ? m.content : JSON.stringify((m && m.content) ?? null)}`)
      .join("|");
    if (!head || head === "||") return "";
    return crypto.createHash("sha256").update(head).digest("hex").slice(0, 16);
  } catch {
    return "";
  }
}

function promptCacheKey(uid, conversation) {
  const u = String(uid || "-");
  const uid8 = u.slice(0, 8) || "-";
  const conv = crypto.createHash("sha256").update(`${u}|${String(conversation || "")}`).digest("hex").slice(0, 16);
  return `agenthub-${uid8}-${conv}`;
}

function isDeepSeekModel(model) {
  return /^deepseek/i.test(String(model || "").trim());
}

function injectThinking(obj, defaultEffort) {
  if (!obj || !isDeepSeekModel(obj.model)) return;
  const dft = String(defaultEffort || "high");
  const th = obj.thinking && typeof obj.thinking === "object" ? obj.thinking : null;
  const typ = th ? String(th.type || "").trim() : "";
  const ensureEffort = () => {
    if (obj.reasoning_effort != null || obj.reasoningEffort != null) return;
    obj.reasoning_effort = dft;
  };
  if (typ) {
    if (/^disabled$/i.test(typ)) {
      delete obj.reasoning_effort;
      delete obj.reasoningEffort;
      return;
    }
    ensureEffort();
    return;
  }
  if (th) th.type = "enabled";
  else obj.thinking = { type: "enabled" };
  ensureEffort();
}

const EFFORT_RANK = { off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 };


const EFFORT_LEVELS = Object.keys(EFFORT_RANK);

function normalizeReasoningEffort(obj, reasoningMeta) {
  const supported = (reasoningMeta && Array.isArray(reasoningMeta.supportedEfforts))
    ? reasoningMeta.supportedEfforts.map(String).filter((s) => EFFORT_RANK[s] != null)
    : [];
  if (!supported.length || !obj) return;
  const cur = typeof obj.reasoning_effort === "string" ? obj.reasoning_effort : "";
  if (!cur || EFFORT_RANK[cur] == null) return;

  if (cur === "off") return;
  const sorted = [...new Set(supported)].sort((a, b) => EFFORT_RANK[a] - EFFORT_RANK[b]);
  if (sorted.includes(cur)) return;
  const curRank = EFFORT_RANK[cur];
  const lower = sorted.filter((s) => EFFORT_RANK[s] <= curRank);
  obj.reasoning_effort = lower.length ? lower[lower.length - 1] : sorted[0];
}

function backfillReasoningContent(obj) {
  if (!obj || !isDeepSeekModel(obj.model)) return;
  const msgs = Array.isArray(obj.messages) ? obj.messages : [];
  if (!msgs.length) return;
  const hasTrace = msgs.some((m) => m && typeof m === "object" && (
    (typeof m.reasoning === "string" && m.reasoning !== "") || "reasoning_content" in m
  ));
  if (!hasTrace) return;
  for (const m of msgs) {
    if (!m || typeof m !== "object" || m.role !== "assistant") continue;
    if ("reasoning_content" in m) continue;
    m.reasoning_content = typeof m.reasoning === "string" ? m.reasoning : "";
  }
}

class SseScanner {
  constructor(onEvent) {
    this.buf = "";
    this.event = "";
    this.data = [];
    this.onEvent = onEvent;
  }

  feed(text) {
    this.buf += text;
    let idx;
    while ((idx = this.buf.indexOf("\n")) >= 0) {
      let line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.line(line);
    }
  }
  line(line) {
    if (line === "") {
      if (this.data.length) {
        const raw = this.data.join("\n");
        this.data = [];
        const ev = this.event;
        this.event = "";
        this.onEvent(ev, raw);
      }
      return;
    }
    if (line.startsWith(":")) return;
    if (line.startsWith("event:")) {
      this.event = line.slice(6).trim();
      return;
    }
    if (line.startsWith("data:")) {
      this.data.push(line.slice(5).replace(/^ /, ""));


      const joined = this.data.join("\n");
      if (joined === "[DONE]" || isCompleteJson(joined)) {
        const raw = this.data.join("\n");
        this.data = [];
        const ev = this.event;
        this.event = "";
        this.onEvent(ev, raw);
      }
      return;
    }
  }

  flush() {
    const rest = this.buf.trim();
    this.buf = "";
    if (rest) this.line(rest);
    if (this.data.length) this.line("");
  }
}

function stripEmptyDelta(d) {
  const out = {};
  if (!d || typeof d !== "object") return out;
  for (const [k, v] of Object.entries(d)) {
    if (k === "role") continue;
    if (v === null || v === undefined) continue;
    if (v === "") continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out;
}

function hasConsumableDelta(d) {
  if (!d || typeof d !== "object") return false;
  const fc = d.function_call;
  const hasLegacyFn = !!fc && typeof fc === "object" && (!!fc.name || !!fc.arguments);
  return !!d.reasoning_content
    || !!d.content
    || (Array.isArray(d.tool_calls) && d.tool_calls.length > 0)
    || hasLegacyFn;
}

const INPUT_TOO_LARGE_MARKERS = [
  "too long",
  "too many tokens",
  "context length",
  "maximum context",
  "context window",
  "request entity too large",
  "input too large",
  "输入过长",
  "内容过长",
  "上下文过长",
  "上下文长度",
  "超出模型上限",
];


function isInputTooLargeMsg(message) {
  const lower = String(message || "").toLowerCase();
  if (!lower) return false;
  return INPUT_TOO_LARGE_MARKERS.some((m) => lower.includes(m.toLowerCase()));
}


function chunk(reqId, model, delta, finishReason, usage) {
  const c = {
    id: `chatcmpl-${reqId}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta: delta || {}, finish_reason: finishReason || null }],
  };
  if (usage) c.usage = usage;
  return `data: ${JSON.stringify(c)}\n\n`;
}

const DONE = "data: [DONE]\n\n";


class Aggregator {
  constructor(reqId, model) {
    this.reqId = reqId;
    this.model = model;
    this.content = "";
    this.reasoning = "";
    this.toolCalls = new Map();
    this.finishReason = "stop";
    this.usage = null;
  }
  pushDelta(delta) {
    if (!delta) return;
    if (delta.content) this.content += delta.content;
    if (delta.reasoning_content) this.reasoning += delta.reasoning_content;
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        if (!tc || typeof tc !== "object") continue;
        const i = tc.index || 0;
        const existing = this.toolCalls.get(i);
        const fn = tc.function && typeof tc.function === "object" ? tc.function : null;

        if (!existing && !tc.id && !(fn && (fn.name || fn.arguments))) continue;
        const cur = existing || { id: tc.id || `call_${uuid().replace(/-/g, "").slice(0, 24)}`, type: "function", function: { name: "", arguments: "" } };
        if (tc.id) cur.id = tc.id;
        if (fn) {
          if (fn.name) cur.function.name += fn.name;
          if (fn.arguments) cur.function.arguments += fn.arguments;
        }
        this.toolCalls.set(i, cur);
      }
    }
  }
  result() {
    const message = { role: "assistant", content: this.content || "" };
    if (this.reasoning) message.reasoning_content = this.reasoning;
    if (this.toolCalls.size) {
      message.tool_calls = [...this.toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    }
    const body = {
      id: `chatcmpl-${this.reqId}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: this.model,
      choices: [{ index: 0, message, finish_reason: this.finishReason }],
      usage: this.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    };
    return body;
  }
}


function openaiError(message, type, code) {
  return { error: { message: String(message), type: type || "server_error", param: null, code: code || null } };
}


function validateChatBody(body) {
  if (!body || typeof body !== "object") return "请求体必须是 JSON 对象";
  if (!Array.isArray(body.messages) || !body.messages.length) return "messages 缺失或为空";
  if (!body.model || typeof body.model !== "string") return "model 缺失";
  return "";
}

const KNOWN_ROLES = new Set(["system", "user", "assistant", "tool"]);

function normalizeRoles(messages) {
  if (!Array.isArray(messages)) return messages;
  const unknown = new Map();
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    if (typeof msg.role !== "string") continue;
    const role = msg.role.trim().toLowerCase();
    if (role === "developer") {
      msg.role = "system";
    } else if (role === "function") {

      msg.role = msg.tool_call_id ? "tool" : "user";
    } else if (KNOWN_ROLES.has(role) && role !== msg.role) {


      msg.role = role;
    }
    if (!KNOWN_ROLES.has(msg.role)) {
      unknown.set(msg.role, (unknown.get(msg.role) || 0) + 1);
    }
  }
  if (unknown.size) {


    const detail = Array.from(unknown, ([r, n]) => `${JSON.stringify(r)}×${n}`).join(" ");
    console.warn(`[proxy] 未知 role 将在适配器改写时被丢弃：${detail}（支持：system/user/assistant/tool，另有 developer/function 自动归一）`);
  }
  return messages;
}


function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || "").length / 4));
}

function byteSafeHeaderValue(value) {
  const s = String(value ?? "");
  return /[^\x00-\xff]/.test(s) ? Buffer.from(s, "utf8").toString("latin1") : s;
}


function byteSafeHeaders(headers) {
  if (!headers || typeof headers !== "object") return headers;
  let out = null;
  for (const [key, value] of Object.entries(headers)) {
    const s = String(value ?? "");
    if (!/[^\x00-\xff]/.test(s)) continue;
    if (!out) out = { ...headers };
    out[key] = Buffer.from(s, "utf8").toString("latin1");
  }
  return out || headers;
}

module.exports = {
  uuid, traceId, jwtDecode, dig, toMs, normalizeExpiryMs,
  isCompleteJson, parseRetryAfterHeaders, stableConvId, promptCacheKey,
  isDeepSeekModel, injectThinking, normalizeReasoningEffort, backfillReasoningContent, EFFORT_RANK, EFFORT_LEVELS,
  SseScanner, stripEmptyDelta, hasConsumableDelta, chunk, DONE, Aggregator, openaiError, validateChatBody, normalizeRoles, estimateTokens,
  isInputTooLargeMsg, INPUT_TOO_LARGE_MARKERS,
  byteSafeHeaderValue, byteSafeHeaders,
};
