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
const { unwrapApiData } = require("./openai.cjs");
const util = require("../util.cjs");

const DEFAULT_CFG = {
  baseUrl: "https://ai.catpaw.meituan.com",
  source: "CatX",
  mode: "CATX_APP",
  toolVersion: "2.0.2",
  agentVersion: "1.0.1",
  appKey: "fe_com.sankuai.catpaw.external.front",
  permissionMode: "unsafeBypassPermissions",
  requestTimeoutMs: 30000,
  stopTimeoutMs: 3000,
  sseTimeoutMs: 15 * 60 * 1000,
};


function settings() {
  let raw = null;
  try {
    const wb = require("../rules.cjs").get("headers.json") || {};
    raw = wb.catpaw && typeof wb.catpaw === "object" ? wb.catpaw : null;
  } catch {
    raw = null;
  }
  const merged = { ...DEFAULT_CFG };
  if (raw) {
    for (const [key, value] of Object.entries(raw)) {
      if (value !== undefined && value !== null) merged[key] = value;
    }
  }
  return merged;
}


function upstreamBaseUrl() {
  const raw = String(process.env.CATPAW_UPSTREAM_BASE_URL || "").trim().replace(/\/+$/, "");
  return raw || String(settings().baseUrl).replace(/\/+$/, "");
}


function requestHeaders(credentials, accept) {
  const cfg = settings();
  const headers = {
    Accept: accept,
    "Content-Type": "application/json",
    "M-TRACEID": util.uuid().replace(/-/g, ""),
    "M-APPKEY": String(cfg.appKey),
    "gray-set": "new-agent-sdk",
    enableHeartBeat: "true",
    "X-Agent-Version": String(cfg.agentVersion),
  };
  const token = String((credentials && credentials.token) || "").trim();
  if (token) headers.Cookie = `X-Passport-Token=${token}`;
  const uid = String((credentials && credentials.uid) || "").trim();
  if (uid) headers["user-uid"] = uid;
  return headers;
}


async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (e) {
    if (e && e.name === "AbortError") {
      throw CatPawError.upstream(`上游请求超时（${Math.round(timeoutMs / 1000)}s）`);
    }
    throw CatPawError.upstream(`上游请求失败: ${String((e && e.message) || e)}`);
  } finally {
    clearTimeout(timer);
  }
}


async function postJson(baseUrl, path, credentials, body, timeoutMs) {
  const url = `${String(baseUrl || DEFAULT_CFG.baseUrl).replace(/\/+$/, "")}${path}`;
  const response = await fetchWithTimeout(url, {
    method: "POST",
    headers: requestHeaders(credentials, "application/json"),
    body: JSON.stringify(body),
  }, timeoutMs || settings().requestTimeoutMs);
  const status = response.status;
  const text = await response.text().catch(() => "");
  if (status < 200 || status >= 300) {
    const detail = String(text || "").trim().slice(0, 500);
    throw CatPawError.http(status, detail ? `上游 ${path} HTTP ${status}: ${detail}` : `上游 ${path} HTTP ${status}`);
  }
  if (!text.trim()) return null;
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return unwrapApiData(parsed);
}


async function reportStatus(baseUrl, credentials, conversationId, status, error) {
  const data = { status };
  if (error) {
    data.failReason = error.message;
    if (Number.isFinite(Number(error.code))) data.failCode = Number(error.code);
    if (Number.isFinite(Number(error.unifyCode))) data.unifyCode = Number(error.unifyCode);
  }
  const body = { conversationId, eventType: "conversation", data };
  return postJson(baseUrl, "/api/agent/conversation/event", credentials, body, settings().requestTimeoutMs);
}

async function reportTerminal(baseUrl, credentials, conversationId, status, error) {
  if (!conversationId) return;
  try {
    await reportStatus(baseUrl, credentials, conversationId, status, error);
  } catch (e) {
    require("./log.cjs").verbose(`终态 ${status} 上报失败: ${(e && e.message) || e}`);
  }
}


async function stopTurn(baseUrl, credentials, conversationId, turnRequestId) {
  if (!conversationId || !turnRequestId) return;
  const body = { conversationId, turnRequestId };
  try {
    await postJson(baseUrl, "/api/agent/conversation/turn/stop", credentials, body, settings().stopTimeoutMs);
  } catch (e) {
    require("./log.cjs").verbose(`turn/stop 失败: ${(e && e.message) || e}`);
  }
}

async function turnRequest(baseUrl, credentials, body) {
  const url = `${String(baseUrl || DEFAULT_CFG.baseUrl).replace(/\/+$/, "")}/api/agent/conversation/turn`;
  const timeoutMs = settings().sseTimeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: requestHeaders(credentials, "text/event-stream"),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === "AbortError") throw CatPawError.upstream(`上游 turn 超时（${Math.round(timeoutMs / 1000)} 秒）`);
    throw CatPawError.upstream(`上游请求失败: ${String((e && e.message) || e)}`);
  }
  if (response.status < 200 || response.status >= 300) {
    clearTimeout(timer);
    const text = await response.text().catch(() => "");
    const detail = String(text || "").trim().slice(0, 500);
    throw CatPawError.http(response.status, detail ? `上游 turn HTTP ${response.status}: ${detail}` : `上游 turn HTTP ${response.status}`);
  }
  return { response, cancelTimer: () => clearTimeout(timer) };
}

module.exports = {
  settings,
  upstreamBaseUrl,
  requestHeaders,
  postJson,
  reportStatus,
  reportTerminal,
  stopTurn,
  turnRequest,
};
