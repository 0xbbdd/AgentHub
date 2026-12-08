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
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */

"use strict";

function isCJK(ch) {
  const x = ch.codePointAt(0);
  return (x >= 0x3400 && x <= 0x9fff) || (x >= 0xf900 && x <= 0xfaff) || (x >= 0x20000 && x <= 0x2a6df);
}

function isWordChar(ch) {
  return /[A-Za-z0-9_]/.test(ch);
}

function tokenizeList(text) {
  const s = String(text == null ? "" : text);
  const out = [];


  const chars = Array.from(s);
  let i = 0;
  const n = chars.length;
  while (i < n) {
    const c = chars[i];
    if (isCJK(c)) {
      let j = i;
      while (j < n && isCJK(chars[j])) j++;
      if (j - i === 1) out.push(chars[i]);
      else for (let k = i; k + 1 < j; k++) out.push(chars.slice(k, k + 2).join(""));
      i = j;
    } else if (isWordChar(c)) {
      let j = i;
      while (j < n && isWordChar(chars[j])) j++;
      out.push(chars.slice(i, j).join("").toLowerCase());
      i = j;
    } else {
      i++;
    }
  }
  return out;
}

function tokenize(text) {
  return tokenizeList(text).join(" ");
}


function weightedTitle(title, boost) {
  const t = tokenize(title);
  if (!t) return "";
  const n = Math.max(1, Math.round(boost || 3));
  return Array.from({ length: n }, () => t).join(" ");
}


function phraseQuery(text) {
  const t = Array.isArray(text) ? text : tokenizeList(text);
  return t.length ? '"' + t.map((x) => String(x).replace(/"/g, '""')).join(" ") + '"' : "";
}


function andQuery(text) {
  const t = Array.isArray(text) ? text : tokenizeList(text);
  return t.length ? t.map((x) => '"' + String(x).replace(/"/g, '""') + '"').join(" AND ") : "";
}
module.exports = { isCJK, tokenize, tokenizeList, weightedTitle, phraseQuery, andQuery };
