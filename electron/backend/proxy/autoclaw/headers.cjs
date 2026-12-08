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
const hostPlatform = require("../../platform/index.cjs");


function authSign(appId, appKey, nowMs) {
  const ts = Math.max(0, Math.floor((nowMs || Date.now()) / 1000));
  return {
    ts: String(ts),
    sign: crypto.createHash("md5").update(`${appId}&${ts}&${appKey}`).digest("hex"),
  };
}


function llmPlatformTm() {
  return hostPlatform.isMac() ? "mac" : "win";
}

function llmHeaders(cfg, token, routeModelId, sessionHeaders) {
  return {
    "content-type": "application/json",
    accept: "*/*",
    "x-product": "autoclaw",
    "x-client-type": "pc",
    "x-tm": llmPlatformTm(),
    "x-version": cfg.llmVersion || "1.17.8",
    "x-lang": "zh-CN",
    "x-channel": "official",

    x_trace_id: "autoclaw-desktop",
    "x-authorization": `Bearer ${token}`,
    "x-request-id": crypto.randomUUID(),
    "x-request-model": routeModelId,
    ...(sessionHeaders && Object.keys(sessionHeaders).length ? sessionHeaders : {}),
  };
}


function signedAuthHeaders(cfg, token) {
  const { ts, sign } = authSign(cfg.authAppId || "100003", cfg.authAppKey || "", Date.now());
  return {
    "content-type": "application/json",
    accept: "*/*",
    "x-version": cfg.apiVersion || "1.18.5",
    "x-product": "autoclaw",
    "x-client-type": "pc",
    "x-harness-type": "zcode",
    "x-tm": hostPlatform.isWindows() ? "win" : "linux",
    "x-lang": "zh-CN",
    "x-channel": "official",
    "x-auth-appid": String(cfg.authAppId || "100003"),
    "x-auth-timestamp": ts,
    "x-auth-sign": sign,
    "x-trace-id": crypto.randomUUID(),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}


const SESSION_HEADER_MAP = [
  ["x-autoclaw-session-id", "X-Session-Id"],
  ["x-autoclaw-agent-id", "X-Agent-Id"],
  ["x-autoclaw-zcode-invocation-id", "X-ZCode-Invocation-Id"],
];

function sessionPassthroughHeaders(clientHeaders) {
  const out = {};
  if (!clientHeaders || typeof clientHeaders !== "object") return out;
  for (const [from, to] of SESSION_HEADER_MAP) {
    for (const key of Object.keys(clientHeaders)) {
      if (key.toLowerCase() === from) {
        const v = String(clientHeaders[key] || "").trim();
        if (v) out[to] = v;
      }
    }
  }
  return out;
}

module.exports = { authSign, llmHeaders, signedAuthHeaders, sessionPassthroughHeaders, llmPlatformTm, SESSION_HEADER_MAP };
