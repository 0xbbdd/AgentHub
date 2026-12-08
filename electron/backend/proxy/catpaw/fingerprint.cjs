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


function jsTruthy(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value.length > 0;
  return true;
}

function isBlankTextBlock(block) {
  if (!block || typeof block !== "object" || block.type !== "text") return false;
  return !jsTruthy(block.text) && !jsTruthy(block.reasoningContent);
}

function messageFingerprint(message) {
  const parts = [];
  parts.push(jsTruthy(message && message.type) ? message.type : (jsTruthy(message && message.role) ? message.role : ""));
  const blocks = message && Array.isArray(message.content) ? message.content : [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") {
      parts.push("");
      continue;
    }
    if (isBlankTextBlock(block)) continue;
    parts.push(jsTruthy(block.type) ? block.type : "");
    if (block.text !== undefined) parts.push(block.text);
    if (jsTruthy(block.toolCallId)) parts.push(block.toolCallId);
    if (jsTruthy(block.toolName)) parts.push(block.toolName);
    if (block.toolParams !== undefined) parts.push(block.toolParams);
    if (block.toolResult !== undefined) parts.push(String(block.toolResult));
  }
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}


function fingerprintsFor(messages) {
  return (Array.isArray(messages) ? messages : []).map(messageFingerprint);
}

function locateIncrement(messages, synced) {
  const list = Array.isArray(synced) ? synced : [];
  const lastSynced = list.length ? list[list.length - 1] : "";
  if (!jsTruthy(lastSynced)) return { kind: "incremental", start: 0 };
  const fingerprints = fingerprintsFor(messages);
  for (let i = fingerprints.length - 1; i >= 0; i--) {
    if (fingerprints[i] === lastSynced) return { kind: "incremental", start: i + 1 };
  }
  return { kind: "mismatch" };
}

module.exports = { jsTruthy, messageFingerprint, fingerprintsFor, locateIncrement };
