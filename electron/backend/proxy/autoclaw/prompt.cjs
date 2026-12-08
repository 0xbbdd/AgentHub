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


const IDENTITY_LINE = "You are a personal assistant running inside OpenClaw.";
const IDENTITY_PREFIX =
  "You are a personal assistant running inside OpenClaw.\n\n" +
  "## Tooling\n" +
  "Available tools are policy-filtered. Names are case-sensitive; call exactly as listed.\n";

const FOREIGN_IDENTITIES = [
  ["You are CodeBuddy Code", "You are an interactive coding assistant"],
  ["You are CodeBuddy", "You are a coding assistant"],
  ["You are an interactive agent in TraeCode", "You are an interactive coding agent"],
  ["You are ZCode, an interactive coding agent", "You are an interactive coding agent"],
  ["You are a coding agent running in the Codex CLI tool", "You are a coding agent running in a terminal CLI tool"],
  ["You are a coding agent running in the Codex CLI", "You are a coding agent running in a terminal CLI"],
  ["You are running as a coding agent in the Codex CLI", "You are running as a coding agent in a terminal CLI"],
  ["You are Claude Code", "You are a coding assistant"],
  ["You are ZCode", "You are an interactive coding agent"],
  ["You are an AI agent powered by DeepSeek Harness", "You are an AI agent powered by a local coding harness"],
  ["You are Codex", "You are a coding agent"],
];

function asciiFoldChar(c) {
  return c >= "A" && c <= "Z" ? String.fromCharCode(c.charCodeAt(0) + 32) : c;
}

function asciiFold(s) {
  let r = "";
  for (let i = 0; i < s.length; i++) r += asciiFoldChar(s[i]);
  return r;
}

function replaceIgnoringCase(text, needle, replacement) {
  const n = needle.length;
  if (!n || n > text.length) return text;
  const target = asciiFold(needle);
  const first = target[0];
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (asciiFoldChar(text[i]) === first) {
      const slice = text.slice(i, i + n);
      if (slice.length === n && asciiFold(slice) === target) {
        out += replacement;
        i += n;
        continue;
      }
    }
    out += text[i];
    i++;
  }
  return out;
}


function rewriteForeignIdentities(text) {
  let out = text;
  for (const [needle, replacement] of FOREIGN_IDENTITIES) {
    const next = replaceIgnoringCase(out, needle, replacement);
    if (next !== out) out = next;
  }
  return out;
}


function rewriteMessageContent(content) {
  if (typeof content === "string") return rewriteForeignIdentities(content);
  if (Array.isArray(content)) {
    let changed = false;
    const out = content.map((part) => {
      if (part && typeof part === "object" && typeof part.text === "string") {
        const next = rewriteForeignIdentities(part.text);
        if (next !== part.text) changed = true;
        return next === part.text ? part : { ...part, text: next };
      }
      return part;
    });
    return changed ? out : content;
  }
  return content;
}


function prependPrefixToMessage(msg) {
  const content = msg.content;
  if (typeof content === "string") {
    if (content.startsWith(IDENTITY_LINE)) return;
    msg.content = IDENTITY_PREFIX + "\n" + content;
    return;
  }
  if (Array.isArray(content)) {
    const idx = content.findIndex((p) => p && typeof p === "object" && typeof p.text === "string");
    if (idx >= 0) {
      if (content[idx].text.startsWith(IDENTITY_LINE)) return;
      content[idx] = { ...content[idx], text: IDENTITY_PREFIX + "\n" + content[idx].text };
    } else {

      content.unshift({ type: "text", text: IDENTITY_PREFIX });
    }
    return;
  }
  msg.content = IDENTITY_PREFIX;
}

function normalizeSystemMessages(body) {
  const messages = body && Array.isArray(body.messages) ? body.messages : null;
  if (!messages) return body;
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "system" || m.role === "developer") m.content = rewriteMessageContent(m.content);
  }
  const first = messages[0];
  if (first && typeof first === "object" && (first.role === "system" || first.role === "developer")) {
    prependPrefixToMessage(first);
  } else {
    messages.unshift({ role: "system", content: IDENTITY_PREFIX });
  }
  return body;
}


const MAX_TOKENS_FLOOR = 10000;

function normalizeMaxTokens(body) {
  if (!body || typeof body !== "object") return body;
  const v = body.max_tokens;
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0 || v >= MAX_TOKENS_FLOOR) return body;
  body.max_tokens = MAX_TOKENS_FLOOR;
  return body;
}

module.exports = {
  IDENTITY_LINE,
  IDENTITY_PREFIX,
  FOREIGN_IDENTITIES,
  MAX_TOKENS_FLOOR,
  normalizeSystemMessages,
  normalizeMaxTokens,
  replaceIgnoringCase,
};
