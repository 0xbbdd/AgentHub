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


const CLOUD_PREFIX = "cline-cloud/";

function parseRecommended(payload) {
  const out = [];
  const seen = new Set();
  const push = (item, group) => {
    if (!item || typeof item !== "object") return;
    const id = String(item.id || "").trim();
    if (!id || seen.has(id)) return;
    if (id.startsWith(CLOUD_PREFIX)) return;
    seen.add(id);
    let pool = group;
    if (!pool) {

      pool = id.startsWith("cline-free/") ? "free" : "pass";
    }
    const name = String(item.name || "").trim() || id;
    out.push({ id, name, pool });
  };
  const groupOf = (key) => (key === "clinePass" ? "pass" : key === "free" ? "free" : null);
  for (const key of ["clinePass", "free", "recommended"]) {
    const items = payload && payload[key];
    if (!Array.isArray(items)) continue;
    const group = groupOf(key);
    for (const item of items) push(item, group);
  }
  return out;
}


function filterByPool(entries, pool) {
  return entries.filter((e) => e.pool === pool);
}

function friendlyAlias(id) {
  const s = String(id || "").trim();
  for (const prefix of ["cline-free/", "cline-pass/", CLOUD_PREFIX]) {
    if (s.startsWith(prefix)) return s.slice(prefix.length) || null;
  }
  return null;
}

function resolveBodyModel(model, entries, pool) {
  const raw = String(model || "").trim();
  if (!raw || !Array.isArray(entries) || !entries.length) return raw;
  const prefix = pool === "free" ? "cline-free/" : "cline-pass/";
  const lower = raw.toLowerCase();

  for (const e of entries) {
    if (String(e.id || "").toLowerCase() === lower) return String(e.id);
  }


  if (raw.includes("/")) return raw;

  for (const e of entries) {
    const alias = friendlyAlias(e.id);
    if (alias && alias.toLowerCase() === lower && String(e.id).startsWith(prefix)) return String(e.id);
  }
  return raw;
}

module.exports = { CLOUD_PREFIX, parseRecommended, filterByPool, friendlyAlias, resolveBodyModel };
