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
const { roamingAppData } = require("./platform-paths.cjs");
const { normalizeModel } = require("./adapter-zcode.cjs");
const { homeDir } = require("./adapter-utils.cjs");

const ID = "raccoon";
const NAME = "商汤小浣熊";


function defaultDir() {
  return path.join(homeDir(), ".box-agent");
}


function sessionsDir(dir) {
  return path.join(dir, "sessions");
}


function deviceIdentityFile() {
  return path.join(roamingAppData(), "office-raccoon", "desktop-device-identity.json");
}

function detect() {
  const dir = defaultDir();
  return fs.existsSync(dir) ? dir : null;
}

function validate(dir) {
  return fs.existsSync(sessionsDir(dir));
}

function getDeviceId() {
  try {
    const text = fs.readFileSync(deviceIdentityFile(), "utf8");
    const v = JSON.parse(text);
    return typeof v.clientDeviceId === "string" ? v.clientDeviceId : null;
  } catch {
    return null;
  }
}


function parseSessionFile(file, deviceId, deviceName, since) {
  const sessionId = path.basename(path.dirname(file));
  const byStep = {};
  const out = [];

  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }

    const t = item.type;
    const d = item.data || {};
    const turn = d.turn;
    const step = d.step;
    if (turn === undefined || step === undefined) continue;
    const key = `${turn}:${step}`;

    if (t === "request/header") {


      byStep[key] = byStep[key] || {};
      const model = d.header?.config?.model;
      if (model) byStep[key].model = model;
      byStep[key].reqTime = item.time;
    } else if (t === "assistant/message") {
      const u = d.message?.usage;
      if (!u || typeof u.total_tokens !== "number" || u.total_tokens <= 0) continue;
      byStep[key] = byStep[key] || {};
      byStep[key].usage = u;
      byStep[key].msgTime = item.time;
    }
  }

  for (const key of Object.keys(byStep)) {
    const b = byStep[key];
    if (!b.usage) continue;
    const startedMs = b.reqTime ?? b.msgTime ?? 0;
    if (startedMs <= since) continue;

    const completedMs = b.msgTime;
    const durationMs = completedMs !== undefined && completedMs > startedMs ? completedMs - startedMs : undefined;
    const [turn, step] = key.split(":");

    out.push({
      id: `${deviceId}:${ID}:${sessionId}:${key}`,
      deviceId,
      deviceName,
      source: ID,
      providerId: "商汤",
      modelId: normalizeModel(b.model || "unknown"),
      variant: step,
      sessionId,
      inputTokens: b.usage.prompt_tokens ?? 0,
      outputTokens: b.usage.completion_tokens ?? 0,
      reasoningTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      startedAt: startedMs,
      completedAt: completedMs,
      durationMs,
      status: "success",
    });
  }

  return out;
}


function extract(dir, deviceId, deviceName, since) {
  const root = sessionsDir(dir);
  if (!fs.existsSync(root)) {
    throw new Error(`未找到小浣熊会话目录：${root}`);
  }

  const out = [];
  const RESCAN_WINDOW_MS = 24 * 60 * 60 * 1000;

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, entry.name, "session.jsonl");
    if (!fs.existsSync(file)) continue;


    if (since > 0) {
      try {
        if (fs.statSync(file).mtimeMs <= since - RESCAN_WINDOW_MS) continue;
      } catch {

      }
    }

    out.push(...parseSessionFile(file, deviceId, deviceName, since));
  }

  return out.sort((a, b) => a.startedAt - b.startedAt);
}

module.exports = { id: ID, name: NAME, detect, validate, getDeviceId, extract };
