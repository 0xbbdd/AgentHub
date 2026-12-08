/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-21
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */

"use strict";

const endpoints = require("./endpoints.cjs");
const sign = require("./sign.cjs");

const REQUEST_TIMEOUT_MS = 20000;
const SUCCESS_CODE = "000000";
const AUTH_ERROR_CODES = new Set(["020002", "100002"]);

function businessCode(payload) {
  return String((payload && payload.code) || "").trim();
}
function isAuthErrorCode(code) {
  return AUTH_ERROR_CODES.has(String(code || ""));
}
function upstreamMessage(payload) {
  const p = payload || {};
  return String(p.desc || p.message || "").trim();
}

async function signedPost(path, body, what, fetchImpl) {
  const fetchFn = fetchImpl || globalThis.fetch;
  const url = `${endpoints.xfyunBaseUrl()}${path}`;
  const headers = { "Content-Type": "application/json", ...sign.signedHeaders("POST", path, body) };
  let resp;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      resp = await fetchFn(url, { method: "POST", headers, body: JSON.stringify(body), signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    throw Object.assign(new Error(timedOut ? `${what}超时，请稍后重试` : `${what}失败：${e.message}`), {
      status: timedOut ? 504 : 502,
    });
  }
  const text = await resp.text().catch(() => "");
  if (!resp.ok) {
    throw Object.assign(new Error(`${what}返回 HTTP ${resp.status}（上游地址 ${endpoints.xfyunBaseUrl()}）`), {
      status: resp.status,
      body: text,
    });
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function tokenRequest(method, path, session, body, what, fetchImpl) {
  if (!String(session || "").trim()) {
    throw Object.assign(new Error("Loomy 账号缺少 session"), { status: 401 });
  }
  const fetchFn = fetchImpl || globalThis.fetch;
  const url = `${endpoints.integrationBaseUrl()}${path}`;
  const headers = {
    token: session,
    Authorization: `Bearer ${session}`,
    "Content-Type": "application/json",
  };
  let resp;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      resp = await fetchFn(url, {
        method: method || "GET",
        headers,
        body: body == null ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    throw Object.assign(new Error(timedOut ? `${what}超时，请稍后重试` : `${what}失败：${e.message}`), {
      status: timedOut ? 504 : 502,
    });
  }
  const text = await resp.text().catch(() => "");
  if (!resp.ok) {
    if (resp.status === 401 || resp.status === 403) {
      throw Object.assign(new Error(`${what}：Loomy 登录态已失效，请重新登录（HTTP ${resp.status}）`), { status: 401 });
    }
    throw Object.assign(new Error(`${what}返回 HTTP ${resp.status}`), { status: resp.status, body: text });
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

module.exports = { signedPost, tokenRequest, businessCode, isAuthErrorCode, upstreamMessage, SUCCESS_CODE };
