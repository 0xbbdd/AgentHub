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
const { jsTruthy } = require("./fingerprint.cjs");
const CatPawError = require("./errors.cjs");

const MAX_IMAGE_URL_LENGTH = 8 * 1024 * 1024;
const IMAGE_DETAILS = ["auto", "low", "high"];


function messageContent(message) {
  const content = message.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (content === undefined || content === null) return [];
  if (Array.isArray(content)) return content.map(normalizeContentBlock);
  throw CatPawError.badRequest("消息 content 必须是字符串、数组或 null");
}


function normalizeContentBlock(block) {
  if (typeof block === "string") return { type: "text", text: block };
  if (!block || typeof block !== "object" || Array.isArray(block)) {
    throw CatPawError.badRequest("消息 content block 必须是对象或字符串");
  }
  if (block.type === "text" || block.type === "output_text") {
    if (typeof block.text !== "string") throw CatPawError.badRequest("文本消息缺少 text");
    const normalized = { type: "text", text: block.text };

    if (typeof block.reasoningContent === "string") normalized.reasoningContent = block.reasoningContent;
    if (typeof block.reasoning_content === "string") normalized.reasoningContent = block.reasoning_content;
    return normalized;
  }
  if (block.type === "image_url") return normalizeImageBlock(block);
  throw CatPawError.badRequest(`不支持的消息内容类型: ${block.type || ""}`);
}


function isBase64ImageDataUrl(value) {
  const comma = value.indexOf(",");
  if (comma < 0) return false;
  const header = value.slice(0, comma).toLowerCase();
  const body = value.slice(comma + 1);
  if (!header.startsWith("data:")) return false;
  if (!header.endsWith(";base64")) return false;
  const meta = header.slice("data:".length, -";base64".length);
  if (!meta.startsWith("image/")) return false;
  const subtype = meta.slice("image/".length);
  if (!["png", "jpeg", "jpg", "gif", "webp", "bmp"].includes(subtype)) return false;
  return body.length > 0 && /^[a-z0-9+/=\s]+$/i.test(body);
}


function normalizeImageBlock(block) {

  const source = jsTruthy(block.image_url) ? block.image_url : (jsTruthy(block.imageUrl) ? block.imageUrl : undefined);
  let url = "";
  if (typeof source === "string") url = source;
  else if (source && typeof source === "object" && typeof source.url === "string") url = source.url;
  if (!url) throw CatPawError.badRequest("图片消息缺少 image_url.url");
  const trimmed = url.trim();
  if (!trimmed) throw CatPawError.badRequest("图片消息缺少 image_url.url");
  if (trimmed.length > MAX_IMAGE_URL_LENGTH) throw CatPawError.badRequest("图片 URL 或 Data URL 超过大小上限");

  if (trimmed.startsWith("data:")) {
    if (!isBase64ImageDataUrl(trimmed)) {
      throw CatPawError.badRequest("图片 Data URL 仅支持 png、jpeg、gif、webp、bmp 的 Base64 格式");
    }
  } else {
    let parsed = null;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw CatPawError.badRequest("图片 URL 格式无效");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw CatPawError.badRequest("图片 URL 仅支持 http/https 协议");
    }
  }
  let detail = "auto";
  if (source && typeof source === "object" && IMAGE_DETAILS.includes(source.detail)) detail = source.detail;
  return { type: "image_url", imageUrl: { url: trimmed, detail } };
}


function validateJsonValue(value, path, depth, makeError) {
  const fail = makeError || ((msg) => CatPawError.badRequest(msg));
  if (depth > 12) throw fail(`${path} 嵌套过深`);
  if (Array.isArray(value)) {
    value.forEach((item, index) => validateJsonValue(item, `${path}[${index}]`, depth + 1, makeError));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw fail(`${path} 包含不允许的字段 ${key}`);
      }
      validateJsonValue(item, `${path}.${key}`, depth + 1, makeError);
    }
  }
}

function validateToolArguments(value, index) {
  const invalid = () => CatPawError.badRequest(`assistant.tool_calls[${index}].function.arguments 必须是 JSON 对象字符串`);
  if (typeof value === "string") {
    let parsed;
    try {
      parsed = JSON.parse(value === "" ? "{}" : value);
    } catch {
      throw invalid();
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw invalid();

    try {
      validateJsonValue(parsed, `assistant.tool_calls[${index}].function.arguments`, 0);
    } catch {
      throw invalid();
    }
    return value;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    validateJsonValue(value, `assistant.tool_calls[${index}].function.arguments`, 0);
    return JSON.stringify(value);
  }
  if (value === null || value === undefined) return "{}";
  throw CatPawError.badRequest(`assistant.tool_calls[${index}].function.arguments 必须是 JSON 对象`);
}

function normalizeToolCalls(message) {

  const calls = jsTruthy(message.tool_calls) ? message.tool_calls : (jsTruthy(message.toolCalls) ? message.toolCalls : undefined);
  if (calls === undefined) return [];
  if (!Array.isArray(calls)) throw CatPawError.badRequest("assistant.tool_calls 必须是数组");
  return calls.map((call, index) => {
    const obj = call && typeof call === "object" ? call : {};

    if (typeof obj.type === "string" && obj.type !== "function") {
      throw CatPawError.badRequest(`assistant.tool_calls[${index}].type 只支持 function`);
    }
    const rawId = jsTruthy(obj.id) ? obj.id : (jsTruthy(obj.toolCallId) ? obj.toolCallId : undefined);
    const id = typeof rawId === "string" ? rawId : "";
    if (!id.trim()) throw CatPawError.badRequest("tool_call 缺少 id");
    const fn = obj.function && typeof obj.function === "object" ? obj.function : null;
    const rawName = (fn && jsTruthy(fn.name) ? fn.name : undefined)
      ?? (jsTruthy(obj.toolName) ? obj.toolName : undefined)
      ?? (jsTruthy(obj.name) ? obj.name : undefined);
    const name = typeof rawName === "string" ? rawName : "";
    if (!name.trim()) throw CatPawError.badRequest("tool_call 缺少 function.name");

    const rawArgs = (fn && fn.arguments !== undefined && fn.arguments !== null) ? fn.arguments
      : (obj.toolParams !== undefined && obj.toolParams !== null) ? obj.toolParams
        : (obj.arguments !== undefined && obj.arguments !== null) ? obj.arguments
          : "";
    return { id, name, arguments: validateToolArguments(rawArgs, index) };
  });
}

function toolResultContent(message, index) {
  let value;
  for (const key of ["content", "toolResult", "result"]) {
    if (message[key] !== undefined && message[key] !== null) {
      value = message[key];
      break;
    }
  }
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    if (!value.length) return "";
    if (value.every((item) => typeof item === "string")) return value.join("\n");
    const allTextBlocks = value.every((item) => item && typeof item === "object"
      && (item.type === "text" || item.type === "output_text") && typeof item.text === "string");
    if (allTextBlocks) return value.map((item) => item.text).join("\n");
    validateJsonValue(value, `messages[${index}].content`, 0, (msg) => CatPawError.badRequest(msg));
    return JSON.stringify(value);
  }
  throw CatPawError.badRequest(`messages[${index}].content 必须是字符串或 JSON 结构`);
}

module.exports = {
  messageContent,
  normalizeContentBlock,
  normalizeImageBlock,
  normalizeToolCalls,
  validateToolArguments,
  validateJsonValue,
  toolResultContent,
};
