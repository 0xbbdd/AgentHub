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

class CatPawError extends Error {
  constructor(status, message, { code = null, unifyCode = null, fatal = false } = {}) {
    super(String(message));
    this.name = "CatPawError";
    this.status = Number(status) || 502;
    this.code = code;
    this.unifyCode = unifyCode;
    this.fatal = fatal;
  }


  static badRequest(message) {
    return new CatPawError(400, message, { fatal: true });
  }


  static upstream(message) {
    return new CatPawError(502, message);
  }

  static http(status, message, extra = {}) {
    const mapped = status >= 400 && status < 500 ? Number(status) : 502;
    return new CatPawError(mapped, message, extra);
  }
}

module.exports = CatPawError;
