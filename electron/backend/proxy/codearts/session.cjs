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

const DEFAULT_SESSION_LIMIT = 3;


const gate = new Map();

function limitFor(override) {
  const n = Number(override);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_SESSION_LIMIT;
}


function acquire(identity, override) {
  const key = String(identity || "anon");
  const limit = limitFor(override);
  const cur = gate.get(key) || 0;
  if (cur >= limit) return { acquired: false, status: 409, message: `该账号已达并发上限（${limit} 路）` };
  gate.set(key, cur + 1);
  return { acquired: true, release: () => release(key) };
}

function release(identity) {
  const key = String(identity || "anon");
  const cur = gate.get(key) || 0;
  if (cur <= 1) gate.delete(key);
  else gate.set(key, cur - 1);
}


function identityOf(credential, accountId) {
  const domain = String((credential && credential.domain_id) || "").trim();
  const user = String((credential && credential.user_id) || "").trim();
  if (domain && user) return `${domain}:${user}`;
  return `account:${accountId}`;
}

module.exports = { acquire, release, identityOf, DEFAULT_SESSION_LIMIT };
