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

const hostPlatform = require("../../platform/index.cjs");

const DEFAULT_GATEWAY_BASE = "https://phoenix-gw.alibaba.com";
const ADK_LLM_PATH = "/api/adk/llm";
const OAUTH_TOKEN_PATH = "/api/oauth/token";
const REFRESH_TOKEN_PATH = "/api/auth/refresh_token";
const USER_INFO_PATH = "/api/auth/userinfo";
const QUOTA_PATH = "/api/entitlement/quota";
const SUBSCRIPTION_PATH = "/api/entitlement/currentSubscription";
const MODEL_CONFIG_PATH = "/api/llm/config";
const MODEL_CONFIG_PATH_V2 = "/api/llm/config/v2";

const CLIENT_ID = "accio-work";
const DEFAULT_TENANT = "accio-agent";
const DEFAULT_IAI_TAG = "phoenix-desktop";
const DEFAULT_APP_VERSION = "0.32.6";

const DEFAULT_APP_KEY = "35298846";
const ACCEPT_LANGUAGE = "en";

function envText(key) {
  const v = String(process.env[key] || "").trim();
  return v || null;
}
function gatewayBase() {
  return (envText("ACCIO_GATEWAY_BASE") || DEFAULT_GATEWAY_BASE).replace(/\/+$/, "");
}


const REGIONS = {
  accio: { id: "accio", label: "国际版", edition: "intl", packageRegion: "GLOBAL", loginBase: "https://www.accio.com" },
  accio_cn: { id: "accio_cn", label: "国内版", edition: "cn", packageRegion: "CN", loginBase: "https://www.accio-ai.com" },
};
function regionOf(channel) {
  return REGIONS[channel] || REGIONS.accio;
}

function apiHeaders(region) {
  return {
    "Content-Type": "application/json",
    Accept: "application/json",
    "Accept-Language": ACCEPT_LANGUAGE,
    "x-language": ACCEPT_LANGUAGE,
    "x-platform": "desktop",
    "x-os": hostPlatform.name,
    "x-app-version": envText("ACCIO_APP_VERSION") || DEFAULT_APP_VERSION,
    "x-package-region": region.packageRegion,
  };
}

module.exports = {
  gatewayBase, llmBase: () => `${gatewayBase()}${ADK_LLM_PATH}`,
  OAUTH_TOKEN_PATH, REFRESH_TOKEN_PATH, USER_INFO_PATH, QUOTA_PATH, SUBSCRIPTION_PATH,
  MODEL_CONFIG_PATH, MODEL_CONFIG_PATH_V2,
  CLIENT_ID, DEFAULT_TENANT, DEFAULT_IAI_TAG,
  appKey: () => envText("ACCIO_APP_KEY") || DEFAULT_APP_KEY,
  regionOf, apiHeaders,
};
