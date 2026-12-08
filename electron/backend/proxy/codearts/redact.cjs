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


function secretMaterial(credential) {
  const out = [];
  const push = (v) => {
    const s = String(v || "").trim();
    if (s && s.length >= 8) out.push(s);
  };
  if (credential) {
    push(credential.access_key_id);
    push(credential.secret_access_key);
    push(credential.security_token);
    push(credential.refresh_token);
    const ctx = credential.oauth_context;
    if (ctx && ctx.dpop_key_pair) {
      const priv = ctx.dpop_key_pair.private_key_jwk || {};
      push(priv.d);
      push(priv.x);
      push(priv.y);
    }
  }
  return out;
}


function redactValues(text, secrets, suffixMatch) {
  let out = String(text == null ? "" : text);

  const sorted = [...secrets].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const secret of sorted) {
    const variants = [secret];
    try { variants.push(encodeURIComponent(secret)); } catch {   }
    try { variants.push(JSON.stringify(secret).slice(1, -1)); } catch {   }
    for (const variant of variants) {
      if (!variant) continue;
      if (suffixMatch) {

        for (let len = variant.length; len >= 8; len--) {
          const tail = variant.slice(variant.length - len);
          if (out.includes(tail)) {
            out = out.split(tail).join("[REDACTED]");
            break;
          }
        }
      } else if (out.includes(variant)) {
        out = out.split(variant).join("[REDACTED]");
      }
    }
  }
  return out;
}

module.exports = { redactValues, secretMaterial };
