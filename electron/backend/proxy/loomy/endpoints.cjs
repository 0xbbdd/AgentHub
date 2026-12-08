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

const DEFAULT_XFYUN_BASE_URL = "https://account.xfinfr.com";
const DEFAULT_INTEGRATION_BASE_URL = "https://loomyad.xunfei.cn";
const DEFAULT_ACCESS_KEY_ID = "2thryby66wxi53sk";
const DEFAULT_ACCESS_KEY_SECRET = "zsak6eadrbawz683wf5r3m2snrwj868r";
const DEFAULT_APP_ID = "GM3LOOMY";

function envOverride(name) {
  const v = String(process.env[name] || "").trim().replace(/\/+$/, "");
  return v || null;
}

module.exports = {
  xfyunBaseUrl: () => envOverride("LOOMY_XFYUN_BASE_URL") || DEFAULT_XFYUN_BASE_URL,
  integrationBaseUrl: () => envOverride("LOOMY_POINTS_BASE_URL") || DEFAULT_INTEGRATION_BASE_URL,
  modelBaseUrl: () => `${module.exports.integrationBaseUrl()}/api/v1`,
  accessKeyId: () => envOverride("LOOMY_XFYUN_ACCESS_KEY_ID") || DEFAULT_ACCESS_KEY_ID,
  accessKeySecret: () => envOverride("LOOMY_XFYUN_ACCESS_KEY_SECRET") || DEFAULT_ACCESS_KEY_SECRET,
  appId: () => envOverride("LOOMY_XFYUN_APP_ID") || DEFAULT_APP_ID,
};
