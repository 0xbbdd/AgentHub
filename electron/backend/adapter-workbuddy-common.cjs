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
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { normalizeModel, providerName } = require("./adapter-zcode.cjs");
const { homeDir, toMs } = require("./adapter-utils.cjs");

function makeWorkBuddyAdapter(id, name, dirName, envKey) {

  function defaultDir() {
    return path.join(homeDir(), dirName);
  }


  function resolveDir() {
    const env = String(process.env[envKey] || "").trim();
    return env ? path.resolve(env) : defaultDir();
  }

  function detect() {
    const dir = resolveDir();
    if (!fs.existsSync(dir)) return null;

    return fs.existsSync(path.join(dir, "projects")) || fs.existsSync(path.join(dir, "workbuddy.db"))
      ? dir
      : null;
  }

  function validate(dir) {
    return !!dir && fs.existsSync(path.join(dir, "projects"));
  }

  function getDeviceId(dir) {
    try {
      const value = fs.readFileSync(path.join(dir, "device-id"), "utf8").trim();
      return value || null;
    } catch {
      return null;
    }
  }


  function findTranscripts(dir) {
    const out = [];
    const pending = [path.join(dir, "projects")];
    while (pending.length) {
      const current = pending.pop();
      if (!current || !fs.existsSync(current)) continue;
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) pending.push(full);
        else if (entry.isFile() && /\.jsonl$/i.test(entry.name)) out.push(full);
      }
    }
    return out;
  }


  function providerFor(modelId) {
    const n = providerName("", modelId);
    return n.startsWith("未知供应商") ? name : n;
  }


  function normalizeStatus(v) {
    const s = typeof v === "string" ? v.trim() : "";
    return !s || s === "completed" ? "success" : s;
  }


  function extract(dir, deviceId, deviceName, since) {
    if (!validate(dir)) throw new Error(`未找到 ${name} 会话目录：${path.join(dir, "projects")}`);

    const sinceMs = Number.isFinite(since) ? since : 0;
    const out = [];
    const seen = new Set();

    for (const file of findTranscripts(dir)) {


      if (sinceMs > 0) {
        try {
          if (fs.statSync(file).mtimeMs <= sinceMs) continue;
        } catch {

        }
      }

      let text;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }

      const fallbackSession = path.basename(file, ".jsonl");
      let lineIndex = 0;
      for (const line of text.split(/\r?\n/)) {
        lineIndex++;
        if (!line.trim()) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        const message = entry && typeof entry.message === "object" ? entry.message : null;
        const usage = message && typeof message.usage === "object" ? message.usage : null;
        if (!usage) continue;

        const startedAt = toMs(entry.timestamp);
        if (startedAt === null || startedAt <= sinceMs) continue;

        const pd = entry.providerData && typeof entry.providerData === "object" ? entry.providerData : {};
        const raw = pd.rawUsage && typeof pd.rawUsage === "object" ? pd.rawUsage : {};


        let msgKey = typeof pd.messageId === "string" && pd.messageId ? pd.messageId : "";
        if (!msgKey && typeof entry.id === "string" && entry.id) msgKey = entry.id;
        if (!msgKey) msgKey = crypto.createHash("sha1").update(`${file}:${lineIndex}`).digest("hex");
        if (seen.has(msgKey)) continue;
        seen.add(msgKey);

        const modelRaw = typeof pd.model === "string" && pd.model.trim() ? pd.model : "unknown";
        const modelId = normalizeModel(modelRaw);

        const details = raw.completion_tokens_details && typeof raw.completion_tokens_details === "object"
          ? raw.completion_tokens_details : {};
        const reasoning = details.reasoning_tokens ?? raw.completion_thinking_tokens ?? 0;
        const cacheCreation = raw.cache_creation_input_tokens ?? raw.prompt_cache_write_tokens ?? 0;

        out.push({
          id: `${deviceId}:${id}:${msgKey}`,
          deviceId,
          deviceName,
          source: id,
          providerId: providerFor(modelId),
          modelId,
          variant: typeof pd.requestModelId === "string" && pd.requestModelId ? pd.requestModelId : undefined,
          sessionId: typeof entry.sessionId === "string" && entry.sessionId ? entry.sessionId : fallbackSession,
          inputTokens: usage.input_tokens ?? 0,
          outputTokens: usage.output_tokens ?? 0,
          reasoningTokens: reasoning ?? 0,
          cacheCreationTokens: cacheCreation ?? 0,
          cacheReadTokens: usage.cache_read_input_tokens ?? 0,
          startedAt,
          completedAt: startedAt,
          status: normalizeStatus(entry.status),
        });
      }
    }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }

  return { id, name, detect, validate, getDeviceId, extract };
}

module.exports = { makeWorkBuddyAdapter };
