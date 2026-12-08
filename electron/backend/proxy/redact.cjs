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


const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;

const BEARER_RE = /\b(bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi;

const KV_RE = /\b(access[-_]?token|refresh[-_]?token|api[-_]?key|client[-_]?secret|clientSecret|device[-_]?token|machineToken|api[-_]?token|authorization|password|secret|token|jwt)(["']?)(\s*[:=]\s*["']?)([A-Za-z0-9._~+/=-]{12,})/gi;


const BARE_RE = /\b(token|jwt|apikey|api[-_]key)\s+([A-Fa-f0-9]{16,})\b/g;


function redact(value) {
  const s = String(value == null ? "" : value);
  if (!s) return s;
  return s
    .replace(JWT_RE, "<redacted-jwt>")
    .replace(BEARER_RE, "$1 <redacted>")
    .replace(KV_RE, "$1$2$3<redacted>")
    .replace(BARE_RE, "$1 <redacted>");
}

module.exports = { redact };
