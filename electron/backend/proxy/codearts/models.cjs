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

const fs = require("node:fs");
const path = require("node:path");
const signer = require("./signer.cjs");

const CACHE_TTL_MS = 5 * 60 * 1000;


async function signedJson(credential, base, method, p, body, fetchImpl) {
  const url = `${base}${p}`;
  const payload = body == null ? null : Buffer.from(JSON.stringify(body), "utf8");
  const headers = [["Content-Type", "application/json"]];
  const signed = signer.sign(method, url, headers, payload || Buffer.alloc(0), credential, false);
  const fetchFn = fetchImpl || globalThis.fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  let resp;
  try {
    resp = await fetchFn(url, {
      method,
      headers: Object.fromEntries(signed),
      body: payload || undefined,
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, status: 0, message: String((e && e.message) || e) };
  }
  clearTimeout(timer);
  let data = null;
  try { data = await resp.json(); } catch {   }
  return { ok: resp.ok, status: resp.status, data };
}


function normalizeEntry(id, source, extra) {
  return {
    id: String(id || "").trim(),
    name: String((extra && extra.name) || id || "").trim(),
    rate: null,
    capabilities: {
      images: !!(extra && extra.images),
      reasoning: !!(extra && extra.reasoning),
      tools: true,
    },
    contextLength: Number((extra && extra.contextLength) || 0),
    maxOutputTokens: 0,
    source,
  };
}


function mergeCatalog(agentModels, builtinModels, benefitModels) {
  const out = [];
  const seen = new Set();
  const push = (list, source) => {
    for (const m of list || []) {
      const id = String((m && (m.id || m.model_id || m.modelId)) || "").trim();
      if (!id) continue;
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(normalizeEntry(id, source, m));
    }
  };
  push(agentModels, "agent");
  push(builtinModels, "builtin");
  push(benefitModels, "benefit");
  return out;
}


function isBenefitId(catalog, modelId) {
  const key = String(modelId || "").toLowerCase();
  return (catalog || []).some((m) => m.source === "benefit" && String(m.id).toLowerCase() === key);
}


function resolveModelId(catalog, requested) {
  const key = String(requested || "").trim().toLowerCase();
  if (!key) return null;
  const hit = (catalog || []).find((m) => String(m.id).toLowerCase() === key);
  return hit ? hit.id : null;
}

module.exports = { signedJson, mergeCatalog, isBenefitId, resolveModelId, normalizeEntry, CACHE_TTL_MS };
