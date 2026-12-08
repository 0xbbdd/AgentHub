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
const crypto = require("node:crypto");
const db = require("./db.cjs");
const webdav = require("./webdav.cjs");

let electron = null;
try {
  electron = require("electron");
  if (typeof electron !== "object" || !electron.net) electron = null;
} catch {

}


const LITELLM_URLS = [
  "https://cdn.jsdelivr.net/gh/BerriAI/litellm@main/model_prices_and_context_window.json",
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
];
const OPENROUTER_URL = "https://openrouter.ai/api/v1/models";
const FETCH_TIMEOUT_MS = 20000;
const PRICES_FILE = "usage-tracker/prices.json";


const REMOTE_PRICING_DEFAULTS = {
  url: "https://raw.githubusercontent.com/Wei-Shaw/model-price-repo/main/model_prices_and_context_window.json",
  hashUrl: "https://raw.githubusercontent.com/Wei-Shaw/model-price-repo/main/model_prices_and_context_window.sha256",
  intervalHours: 24,
};

async function doFetch(url, proxy, headers) {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const init = headers && Object.keys(headers).length ? { signal, headers } : { signal };
  if (electron && electron.session && electron.net) {
    const session = electron.session.fromPartition("billing-import", { cache: false });
    await session.setProxy(proxy ? { mode: "fixed_servers", proxyRules: proxy } : { mode: "system" });
    return electron.net.fetch(url, { ...init, session });
  }
  return fetch(url, init);
}


async function fetchText(urls, proxy, headers) {
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await doFetch(url, proxy, headers);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { url, text: await res.text() };
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`价格源拉取失败：${lastErr ? lastErr.message : "全部地址不可达"}`);
}

function parseLiteLLM(text) {
  const data = JSON.parse(text);
  const out = new Map();
  for (const [key, m] of Object.entries(data || {})) {
    if (!m || typeof m !== "object") continue;
    if (m.mode && m.mode !== "chat" && m.mode !== "completion") continue;
    const inC = Number(m.input_cost_per_token);
    const outC = Number(m.output_cost_per_token);
    if (!isFinite(inC) || !isFinite(outC) || inC < 0 || outC < 0) continue;
    out.set(key, {
      modelId: key,
      inputPerM: inC * 1e6,
      outputPerM: outC * 1e6,
      cacheReadPerM: (Number(m.cache_read_input_token_cost) * 1e6) || 0,
      cacheWritePerM: (Number(m.cache_creation_input_token_cost) * 1e6) || 0,
      currency: "USD",
    });
  }
  return out;
}


function parseOpenRouter(text) {
  const data = JSON.parse(text);
  const out = new Map();
  for (const m of (data && data.data) || []) {
    if (!m || !m.id || !m.pricing) continue;
    const inC = Number(m.pricing.prompt);
    const outC = Number(m.pricing.completion);
    if (!isFinite(inC) || !isFinite(outC) || inC < 0 || outC < 0) continue;
    const modelId = m.id.includes("/") ? m.id.split("/").slice(1).join("/") : m.id;
    out.set(modelId, {
      modelId,
      inputPerM: inC * 1e6,
      outputPerM: outC * 1e6,
      cacheReadPerM: (Number(m.pricing.input_cache_read) * 1e6) || 0,
      cacheWritePerM: 0,
      currency: "USD",
    });
  }
  return out;
}

const samePrice = (a, b) =>
  ["inputPerM", "outputPerM", "cacheReadPerM", "cacheWritePerM"].every(
    (k) => Math.abs((Number(a[k]) || 0) - (Number(b[k]) || 0)) < 1e-9
  ) && a.currency === b.currency;

async function previewImport(source, proxy) {
  let remote, fetched;
  if (source === "openrouter") {
    fetched = await fetchText([OPENROUTER_URL], proxy);
    remote = parseOpenRouter(fetched.text);
  } else {
    fetched = await fetchText(LITELLM_URLS, proxy);
    remote = parseLiteLLM(fetched.text);
  }
  const sourceName = source === "openrouter" ? "OpenRouter" : "LiteLLM";

  const current = new Map(
    db.listCurrentPrices().map((p) => [`${p.providerId || ""}|${p.modelId}`, p])
  );
  const aliases = new Map(db.listAliases().map((a) => [a.alias, a.targetModelId]));

  const usedModels = new Set(db.getAggregate("full", "model", null, null, null).map((r) => r.key));

  const additions = [];
  const changes = [];
  const missing = [];
  const seen = new Set();
  for (const modelId of usedModels) {

    const lookupId = aliases.get(modelId) || modelId;
    if (seen.has(lookupId)) continue;
    seen.add(lookupId);
    const hit = remote.get(lookupId) || remote.get(modelId);
    const existing = current.get(`|${lookupId}`) || current.get(`|${modelId}`);
    if (existing) {
      if (hit && !samePrice(existing, hit)) {
        changes.push({ ...hit, modelId: existing.modelId || lookupId, providerId: existing.providerId, prev: existing });
      }
      continue;
    }
    if (hit) additions.push({ ...hit, modelId: lookupId, providerId: null });
    else missing.push({ modelId });
  }
  return { sourceName, resolvedUrl: fetched.url, additions, changes, missing };
}


function applyImport(items, effectiveFrom, updatedBy) {
  let n = 0;
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !it.modelId) continue;
    db.savePrice(
      {
        providerId: it.providerId ?? null,
        modelId: it.modelId,
        inputPerM: it.inputPerM,
        outputPerM: it.outputPerM,
        cacheReadPerM: it.cacheReadPerM,
        cacheWritePerM: it.cacheWritePerM,
        currency: it.currency,
        effectiveFrom: (effectiveFrom == null || effectiveFrom === "" || !Number.isFinite(Number(effectiveFrom)) || Number(effectiveFrom) < 1) ? Date.now() : Number(effectiveFrom),
      },
      updatedBy
    );
    n++;
  }
  return n;
}

function sha1(text) {
  return crypto.createHash("sha1").update(text).digest("hex");
}


function localPricesUpdatedAt() {
  return Number(db.getMeta("prices_local_updated") || 0);
}

async function syncPrices(wd, deviceName) {
  if (!wd || !wd.endpoint) return { action: "skipped", reason: "未配置 WebDAV" };
  const url = webdav.joinUrl(wd.endpoint, wd.root, PRICES_FILE);

  const text = await webdav.getText(url, wd);
  let remote = null;
  if (text) {
    try {
      remote = JSON.parse(text);
      if (!remote || typeof remote !== "object") remote = null;
    } catch {
      remote = null;
    }
  }
  const remoteUpdated = remote ? Number(remote.updatedAt) || 0 : 0;
  const localUpdated = localPricesUpdatedAt();

  if (remote && remoteUpdated > Date.now() + 5 * 60 * 1000) {
    db.addLog("merge", "warn", "远端价格表时间戳明显领先本机时钟，请检查各设备系统时间是否准确（时间偏差会影响价格表新旧判定）");
  }

  if (remote && remoteUpdated > localUpdated) {
    const count = Array.isArray(remote.prices) ? remote.prices.length : 0;
    db.replacePrices(remote.prices, remoteUpdated, remote.aliases);
    return { action: "downloaded", count, remoteBy: remote.updatedBy || "其他设备" };
  }
  if (!remote || localUpdated > remoteUpdated) {
    const payload = JSON.stringify({
      v: 1,
      updatedAt: localUpdated || Date.now(),
      updatedBy: deviceName || "",
      prices: db.listAllPrices(),
      aliases: db.listAliases(),
    });
    const hashKey = `prices_uploaded:${wd.endpoint}${wd.root || ""}`;
    if (db.getMeta(hashKey) !== sha1(payload)) {
      await webdav.put(url, wd, payload);
      db.setMeta(hashKey, sha1(payload));
      return { action: remote ? "uploaded" : "created" };
    }
    return { action: "unchanged" };
  }
  return { action: "unchanged" };
}

function getRemotePricingStatus() {
  return {
    lastAt: Number(db.getMeta("remote_pricing_at") || 0) || null,
    lastHash: db.getMeta("remote_pricing_hash") || null,
    lastModels: Number(db.getMeta("remote_pricing_models") || 0) || null,
  };
}

async function pullRemotePricing(opts = {}) {
  const url = String(opts.url || REMOTE_PRICING_DEFAULTS.url).trim();
  const hashUrl = String(opts.hashUrl || "").trim();
  if (!url) return { action: "skipped", reason: "未配置拉取网址" };


  let remoteHash = null;
  if (hashUrl && !opts.force) {
    try {
      remoteHash = (await fetchText([hashUrl], opts.proxy)).text.trim();
      if (remoteHash && remoteHash === db.getMeta("remote_pricing_hash")) {
        return { action: "unchanged", hash: remoteHash };
      }
    } catch {
      remoteHash = null;
    }
  }


  const { text } = await fetchText([url], opts.proxy);
  const parsed = parseLiteLLM(text);


  const usedModels = db.getAggregate("full", "model", null, null, null).map((r) => r.key);
  const aliases = new Map(db.listAliases().map((a) => [a.alias, a.targetModelId]));
  const seen = new Set();
  const candidates = [];
  for (const modelId of usedModels) {
    const lookupId = aliases.get(modelId) || modelId;
    if (seen.has(lookupId)) continue;
    const hit = parsed.get(lookupId) || parsed.get(modelId);
    if (hit) {
      seen.add(lookupId);
      candidates.push({ ...hit, modelId: lookupId, providerId: null });
    }
  }


  const applied = db.applyRemotePricing(candidates);


  const syncHash = remoteHash || crypto.createHash("sha256").update(text).digest("hex");
  db.setMeta("remote_pricing_hash", syncHash);
  db.setMeta("remote_pricing_at", String(Date.now()));
  db.setMeta("remote_pricing_models", String(candidates.length));
  return { action: "updated", total: parsed.size, ...applied, models: candidates.length, hash: syncHash };
}

const NEWAPI_DEFAULT_GROUP = "default";

const NEWAPI_UNCONFIGURED_RATIO = 37.5;
const NEWAPI_DEFAULT_CACHE_RATIO = 1.0;
const NEWAPI_DEFAULT_CREATE_CACHE_RATIO = 1.25;
const NEWAPI_MAX_PRICE_PER_M = 2000;
const NEWAPI_RETRY_AFTER_FAIL_MS = 60 * 60 * 1000;

const hasNum = (v) => v !== undefined && v !== null && isFinite(Number(v));

function normalizeModelName(name) {
  let s = String(name || "").trim().toLowerCase();
  if (!s) return "";
  const slash = s.lastIndexOf("/");
  if (slash > 0 && slash < s.length - 1) s = s.slice(slash + 1);
  s = s.replace(/:(?:free|beta|extended|thinking|online)$/, "");
  s = s.replace(/[-@](?:\d{4}-?\d{2}-?\d{2}|v\d+(?:\.\d+)*|latest)$/, "");
  return s;
}

function parseNewApi(text, opts = {}) {
  const payload = JSON.parse(text);
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.data)) {
    throw new Error("返回内容不是 New API 定价数据（缺少 data 数组）");
  }
  const ratioMap = payload.group_ratio && typeof payload.group_ratio === "object" ? payload.group_ratio : {};
  const usable = payload.usable_group && typeof payload.usable_group === "object" ? payload.usable_group : {};
  const wanted = String(opts.group || "").trim();
  let group = wanted;
  let groupRatio = 1;
  if (wanted && hasNum(ratioMap[wanted])) {
    groupRatio = Number(ratioMap[wanted]);
  } else if (!wanted) {

    group = NEWAPI_DEFAULT_GROUP;
    if (hasNum(ratioMap[NEWAPI_DEFAULT_GROUP])) groupRatio = Number(ratioMap[NEWAPI_DEFAULT_GROUP]);
  }

  const prices = new Map();
  const skipped = { request: [], tiered: [], invalid: [], suspect: [] };
  for (const m of payload.data) {
    if (!m || typeof m !== "object") continue;
    const modelId = typeof m.model_name === "string" ? m.model_name.trim() : "";
    if (!modelId) continue;
    if (Number(m.quota_type) === 1) { skipped.request.push(modelId); continue; }
    if (m.billing_mode === "tiered_expr") { skipped.tiered.push(modelId); continue; }
    if (!hasNum(m.model_ratio) || Number(m.model_ratio) <= 0) { skipped.invalid.push(modelId); continue; }

    const base = Number(m.model_ratio) * 2 * groupRatio;
    const completion = hasNum(m.completion_ratio) && Number(m.completion_ratio) > 0 ? Number(m.completion_ratio) : 1;
    const cacheRead = hasNum(m.cache_ratio) ? Number(m.cache_ratio) : NEWAPI_DEFAULT_CACHE_RATIO;
    const cacheWrite = hasNum(m.create_cache_ratio) ? Number(m.create_cache_ratio) : NEWAPI_DEFAULT_CREATE_CACHE_RATIO;

    const reason = Number(m.model_ratio) === NEWAPI_UNCONFIGURED_RATIO
      ? "倍率未配置（站点兜底 37.5）"
      : base > NEWAPI_MAX_PRICE_PER_M ? `单价异常（$${base.toFixed(2)}/M）` : "";
    if (reason) { skipped.suspect.push({ modelId, reason, inputPerM: base }); continue; }

    prices.set(modelId, {
      modelId,
      inputPerM: base,
      outputPerM: base * completion,
      cacheReadPerM: base * cacheRead,
      cacheWritePerM: base * cacheWrite,
      currency: "USD",
    });
  }
  return {
    prices, skipped, group, groupRatio,
    groups: Object.keys(ratioMap),
    usableGroups: usable,
    total: payload.data.length,
  };
}


function buildPriceIndex(prices) {
  const exact = new Map();
  const lower = new Map();
  const normalized = new Map();
  for (const [name, row] of prices) {
    exact.set(name, row);
    const lo = name.toLowerCase();
    if (!lower.has(lo)) lower.set(lo, row);
  }


  for (const [name, row] of prices) {
    const nk = normalizeModelName(name);
    if (nk && !normalized.has(nk)) normalized.set(nk, row);
  }
  for (const [name, row] of prices) {
    const nk = normalizeModelName(name);
    if (nk && nk === name.toLowerCase()) normalized.set(nk, row);
  }
  return { exact, lower, normalized };
}


function matchModel(index, modelId) {
  const raw = String(modelId || "");
  if (!raw) return null;
  if (index.exact.has(raw)) return { row: index.exact.get(raw), via: "exact" };
  const lo = raw.toLowerCase();
  if (index.lower.has(lo)) return { row: index.lower.get(lo), via: "case" };
  const nk = normalizeModelName(raw);
  if (nk && index.normalized.has(nk)) return { row: index.normalized.get(nk), via: "normalized" };
  return null;
}


function newApiPricingUrl(baseUrl) {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  if (/\/api\/pricing$/i.test(base)) return base;
  if (/\/api$/i.test(base)) return `${base}/pricing`;
  return `${base}/api/pricing`;
}


function explainNewApiError(status, body) {
  const text = String(body || "");
  if (status === 401) return "访问令牌无效或已过期：请在 New API「个人设置 → 生成系统访问令牌」后重新填写";
  if (status === 403) {
    if (/disabled/i.test(text)) return "该站点未开启「价格」页面：请在 New API 后台「设置 → 功能 → 侧边栏模块」中启用 pricing";
    return "站点拒绝了匿名访问：请填写 New API 的系统访问令牌（不是 sk- 开头的渠道密钥）";
  }
  if (status === 404) return "接口不存在：请填写站点根地址（如 https://api.example.com），不要带 /v1 或 /api";
  if (status >= 500) return `站点服务异常（HTTP ${status}），稍后会自动重试`;
  return `HTTP ${status}`;
}

async function fetchNewApiText(baseUrl, proxy, token) {
  const url = newApiPricingUrl(baseUrl);
  if (!url) throw new Error("未配置 New API 站点地址");
  const headers = token ? { Authorization: `Bearer ${String(token).trim()}` } : undefined;
  const res = await doFetch(url, proxy, headers);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(explainNewApiError(res.status, body));
  }
  const text = await res.text();

  if (text.trimStart().slice(0, 1) !== "{") {
    throw new Error("返回的是网页而不是数据：站点可能要求登录，请填写系统访问令牌");
  }
  return { text, url };
}


function getNewApiStatus() {
  return {
    lastAt: Number(db.getMeta("newapi_pricing_at") || 0) || null,
    lastHash: db.getMeta("newapi_pricing_hash") || null,
    lastModels: Number(db.getMeta("newapi_pricing_models") || 0) || null,
    lastTotal: Number(db.getMeta("newapi_pricing_total") || 0) || null,
    lastGroup: db.getMeta("newapi_pricing_group") || null,
    lastGroupRatio: db.getMeta("newapi_pricing_group_ratio") || null,
    lastError: db.getMeta("newapi_pricing_error") || null,
    lastErrorAt: Number(db.getMeta("newapi_pricing_error_at") || 0) || null,
  };
}


function newApiInCooldown() {
  const at = Number(db.getMeta("newapi_pricing_error_at") || 0);
  return at > 0 && Date.now() - at < NEWAPI_RETRY_AFTER_FAIL_MS;
}

async function previewNewApi(opts = {}) {
  const { text, url } = await fetchNewApiText(opts.baseUrl, opts.proxy, opts.token);
  const parsed = parseNewApi(text, { group: opts.group });
  const index = buildPriceIndex(parsed.prices);
  const current = new Map(db.listCurrentPrices().map((p) => [p.modelId, p]));
  const aliases = new Map(db.listAliases().map((a) => [a.alias, a.targetModelId]));
  const usedModels = db.getAggregate("full", "model", null, null, null).map((r) => r.key);

  const additions = [];
  const changes = [];
  const unchanged = [];
  const unmatched = [];
  const fuzzy = [];
  for (const modelId of usedModels) {
    const lookupId = aliases.get(modelId) || modelId;
    const hit = matchModel(index, lookupId);
    if (!hit) { unmatched.push({ modelId }); continue; }
    const row = { ...hit.row, modelId: lookupId };
    if (hit.via === "normalized") fuzzy.push({ modelId, matchedFrom: hit.row.modelId });
    const cur = current.get(lookupId) || current.get(modelId);
    if (!cur) { additions.push(row); continue; }
    if (samePrice(cur, row)) { unchanged.push({ modelId }); continue; }


    changes.push({ ...row, prev: cur, overriddenSource: cur.source, willApply: cur.source !== "manual" });
  }
  return {
    url,
    group: parsed.group,
    groupRatio: parsed.groupRatio,
    groups: parsed.groups,
    usableGroups: parsed.usableGroups,
    total: parsed.total,
    pricedCount: parsed.prices.size,
    additions, changes, unchanged, unmatched, fuzzy,
    skipped: parsed.skipped,
  };
}

async function pullNewApiPricing(opts = {}) {
  const baseUrl = String(opts.baseUrl || "").trim();
  if (!baseUrl) return { action: "skipped", reason: "未配置 New API 站点地址" };
  const force = !!opts.force;

  const hasSegments = db.countSourcePrices("newapi") > 0;

  const { text } = await fetchNewApiText(baseUrl, opts.proxy, opts.token);
  const parsed = parseNewApi(text, { group: opts.group });

  const hash = crypto.createHash("sha256").update(`${parsed.group}|${parsed.groupRatio}|${text}`).digest("hex");
  if (!force && hasSegments && hash === db.getMeta("newapi_pricing_hash")) {
    db.setMeta("newapi_pricing_at", String(Date.now()));
    db.setMeta("newapi_pricing_error", "");
    db.setMeta("newapi_pricing_error_at", "");
    return { action: "unchanged", hash };
  }

  const index = buildPriceIndex(parsed.prices);
  const usedModels = db.getAggregate("full", "model", null, null, null).map((r) => r.key);
  const candidates = [];
  let unmatched = 0;
  for (const modelId of usedModels) {
    const hit = matchModel(index, modelId);
    if (hit) candidates.push({ ...hit.row, modelId, providerId: null });
    else unmatched++;
  }

  if (!candidates.length) {
    db.setMeta("newapi_pricing_error", "本次未匹配到任何本地模型，已保留原价格");
    db.setMeta("newapi_pricing_error_at", String(Date.now()));
    return { action: "empty", total: parsed.total, unmatched, skipped: parsed.skipped };
  }

  const applied = db.applySourcePricing(candidates, "newapi");


  const manualModels = new Set(
    db.listCurrentPrices().filter((p) => p.source === "manual").map((p) => p.modelId)
  );
  const shadowed = candidates.filter((c) => manualModels.has(c.modelId)).length;
  db.setMeta("newapi_pricing_hash", hash);
  db.setMeta("newapi_pricing_at", String(Date.now()));
  db.setMeta("newapi_pricing_models", String(candidates.length));
  db.setMeta("newapi_pricing_total", String(parsed.total));
  db.setMeta("newapi_pricing_group", parsed.group || "");
  db.setMeta("newapi_pricing_group_ratio", String(parsed.groupRatio));
  db.setMeta("newapi_pricing_error", "");
  db.setMeta("newapi_pricing_error_at", "");
  return {
    action: "updated",

    added: applied.added, updated: applied.updated, same: applied.skipped,
    models: candidates.length, total: parsed.total, hash,
    group: parsed.group, groupRatio: parsed.groupRatio,
    unmatched, shadowed, skipped: parsed.skipped,
  };
}

module.exports = {
  parseLiteLLM, parseOpenRouter, previewImport, applyImport, syncPrices, pullRemotePricing, getRemotePricingStatus,
  parseNewApi, normalizeModelName, buildPriceIndex, matchModel, newApiPricingUrl,
  previewNewApi, pullNewApiPricing, getNewApiStatus, newApiInCooldown,
  LITELLM_URLS, OPENROUTER_URL, PRICES_FILE, REMOTE_PRICING_DEFAULTS,
};
