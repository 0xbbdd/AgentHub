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


const PROTECTED_HEADERS = new Set(["authorization", "content-type", "accept", "x-task-id"]);

function buildUpstreamHeaders(cfg, base) {
  const out = {};
  for (const [k, v] of Object.entries(base || {})) out[String(k).toLowerCase()] = String(v);
  for (const [k, v] of Object.entries((cfg && cfg.upstreamHeaders) || {})) {
    const key = String(k).toLowerCase();
    if (PROTECTED_HEADERS.has(key)) continue;
    const val = String(v == null ? "" : v);
    if (!val) {
      delete out[key];
      continue;
    }
    out[key] = val;
  }
  return out;
}

module.exports = { buildUpstreamHeaders, PROTECTED_HEADERS };
