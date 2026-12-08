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

const crypto = require("crypto");

const BUILTIN = [


  { name: "openai-key", re: /sk-[A-Za-z0-9_-]{20,}/g },
  { name: "bearer", re: /Bearer\s+[A-Za-z0-9._\-]{8,}/g },
  { name: "aws-ak", re: /AKIA[0-9A-Z]{16}/g },
  { name: "password", re: /(?:password|passwd|pwd)\s*[:=]\s*\S+/gi },
  { name: "phone-cn", re: /\b1[3-9]\d{9}\b/g },
  { name: "id-cn", re: /\b\d{17}[\dXx]\b/g },
  { name: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/g },
];

function compile(rules) {
  const custom = [];
  for (const r of Array.isArray(rules) ? rules : []) {
    const raw = typeof r === "string" ? r : r && typeof r.re === "string" ? r.re : null;
    const name = (r && r.name) || "custom";
    if (raw) {
      if (raw.length > 250) continue;
      if (/(\([^\)]*[\+\*]\s*\)[\+\*])/.test(raw)) continue;
      try { custom.push({ name, re: new RegExp(raw, "g") }); } catch {   }
    } else if (r && r.re instanceof RegExp) {

      const flags = r.re.flags.includes("g") ? r.re.flags : r.re.flags + "g";
      custom.push({ name, re: new RegExp(r.re.source, flags) });
    }
  }

  return BUILTIN.concat(custom);
}


function fingerprint(s) {
  return "#" + crypto.createHash("sha256").update(String(s), "utf8").digest("hex").slice(0, 10);
}

function redact(text, rules, action) {
  const src = String(text == null ? "" : text);
  const list = compile(rules);
  const hits = [];
  let out = src;
  for (const { name, re } of list) {
    re.lastIndex = 0;
    if (!re.test(out)) continue;
    re.lastIndex = 0;
    out = out.replace(re, (m) => {
      hits.push({ type: name, sample: fingerprint(m) });
      return `{{REDACTED:${name}}}`;
    });
  }
  const mode = action || "mask";

  if (mode === "skip" && hits.length) return { text: src, hits, blocked: true };
  return { text: out, hits, blocked: false };
}

function detect(text, rules) {
  const list = compile(rules);
  const hits = [];
  for (const { name, re } of list) {
    re.lastIndex = 0;
    const m = re.exec(String(text == null ? "" : text));
    if (m) hits.push({ type: name, sample: fingerprint(m[0]) });
  }
  return hits;
}

module.exports = { redact, detect, BUILTIN };
