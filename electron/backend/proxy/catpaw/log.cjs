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

function enabled() {
  const v = process.env.CATPAW_DEBUG;
  return !!v && v !== "0" && v !== "false";
}

function verbose(message) {
  if (!enabled()) return;
  try {
    console.log(`[CatPaw] ${message}`);
  } catch {

  }
}

module.exports = { verbose, enabled };
