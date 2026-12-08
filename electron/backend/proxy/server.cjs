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
const store = require("./store.cjs");
const pool = require("./pool.cjs");
const adapters = require("./adapters.cjs");
const provider = require("./provider.cjs");
const util = require("./util.cjs");
const openaiOut = require("./protocols/openai-out.cjs");
const anthropicIn = require("./protocols/anthropic-in.cjs");
const anthropicOut = require("./protocols/anthropic-out.cjs");
const responsesIn = require("./protocols/responses-in.cjs");
const responsesOut = require("./protocols/responses-out.cjs");
const events = require("./events.cjs");
const oplog = require("./oplog.cjs");
const inflight = require("./inflight.cjs");

let runtime = null;


const buckets = new Map();

function rateLimitOk(key, defaultPerMin) {
  const perMin = key.rateLimit > 0 ? key.rateLimit : defaultPerMin;
  if (!perMin) return true;
  if (buckets.size > 5000) buckets.clear();
  const now = Date.now();
  let b = buckets.get(key.id);
  if (!b) {
    b = { tokens: perMin, ts: now };
    buckets.set(key.id, b);
  }
  b.tokens = Math.min(perMin, b.tokens + ((now - b.ts) / 60000) * perMin);
  b.ts = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

function sendError(res, status, message, type, code) {
  if (res.headersSent) return;
  res.status(status).json(util.openaiError(message, type, code));
}

function maskAccountName(name) {
  const s = String(name || "").trim();
  if (s.length <= 1) return s;
  const at = s.indexOf("@");
  if (at > 0) {
    const local = s.slice(0, at);
    const domain = s.slice(at);
    const keep = local.length <= 2 ? 1 : 2;
    return local.slice(0, keep) + "····" + domain;
  }
  return s.length <= 4 ? s : s.slice(0, 4) + "…";
}

let reqEvt = { count: 0, timer: null };
function emitRequestThrottled() {
  reqEvt.count++;
  if (reqEvt.timer) return;
  reqEvt.timer = setTimeout(() => {
    const n = reqEvt.count;
    reqEvt = { count: 0, timer: null };
    events.emit({ type: "request", count: n });
  }, 2000);
}

function resolveChannel(key, model, settings) {


  const slug = provider.parseModelRef(model);
  if (slug) return { channel: slug };
  const owners = adapters.modelOwners(model, settings);
  if (owners.length === 1) return { channel: owners[0] };
  if (key.route !== "auto" && adapters.channelOn(key.route, settings)) {

    if (adapters.resolveModelTarget(model, key.route, settings)) return { channel: key.route };
    if (!adapters.reverseAliasEntry(model, settings)) return { channel: key.route };
  }
  if (owners.length > 1) {
    const ov = (settings.modelOverrides || {})[model];
    if (ov && owners.includes(ov)) return { channel: ov };
    if (settings.routeStrategy === "fixed" && owners.includes(settings.fixedChannel)) return { channel: settings.fixedChannel };
    return { channel: pickByOrder(routeOrderOf(key, settings), owners, tierGroups()) };
  }

  if (settings.routeStrategy === "fixed") {
    if (adapters.channelOn(settings.fixedChannel, settings)) return { channel: settings.fixedChannel };
    return { channel: null, disabledChannel: settings.fixedChannel };
  }

  const sole = settings.allowBareProviderModel === false ? null : provider.findUniqueByBareModel(model);
  if (sole) return { channel: sole };
  return { channel: null, unknownModel: true };
}

function channelScore(channel) {
  if (channelCooling(channel) || !adapters.channelOn(channel)) return 0;
  const s = pool.poolSummary(channel);
  return (s.onlineCount > 0 ? 1 : 0) * (1 + s.totalCredits);
}

const COST_GROUPS = { free: 0, low: 1, normal: 2 };
const COST_TIER_LABELS = { free: "免费", low: "低成本" };


function tierGroups() {
  const m = new Map();
  for (const a of store.listAgents()) m.set(a.id, COST_GROUPS[a.costTier || "normal"] ?? 2);
  return m;
}

function costFirstScore(channel) {
  const s = pool.poolSummary(channel);
  if (channelCooling(channel) || !adapters.channelOn(channel)) return 0;
  const base = (s.onlineCount > 0 ? 1 : 0) * (1 + s.totalCredits);
  return s.unlimited ? base + 1e12 : base;
}

function routeUsable(channel, settings) {
  if (channelCooling(channel) || !adapters.channelOn(channel, settings)) return false;
  const now = Date.now();
  return pool.poolAccounts(channel).some((a) =>
    a.status === "online" && a.hasToken &&


    !((a.creditsAt > 0 && a.credits === 0) && !pool.zeroBalanceUsable(channel)) &&
    !(a.expiresAt > 0 && a.expiresAt <= now));
}

function cmpByOrder(order, groups, usableTable) {
  if (order !== "cost-first") return (a, b) => channelScore(b) - channelScore(a);
  const memo = usableTable || new Map();
  const usableOf = (ch) => {
    if (!memo.has(ch)) memo.set(ch, routeUsable(ch));
    return memo.get(ch);
  };
  return (a, b) => {
    const ua = usableOf(a);
    const ub = usableOf(b);
    if (ua !== ub) return ua ? -1 : 1;
    const ga = groups.get(a) ?? 2;
    const gb = groups.get(b) ?? 2;
    if (ga !== gb) return ga - gb;
    return costFirstScore(b) - costFirstScore(a);
  };
}


function routeOrderOf(key, settings) {
  return key.routeOrder || settings.routeOrder || "score";
}


const CHANNEL_FAILOVER_MAX_CAP = 10;
const UPSTREAM_TRIES_FLOOR = 6;

function normalizeChannelFailoverMax(v) {
  const n = Number(v) || 3;
  return Math.min(CHANNEL_FAILOVER_MAX_CAP, Math.max(1, Math.round(n)));
}

const RETRY_SAME_MAX_COUNT = 5;
const RETRY_SAME_DEFAULT_COUNT = 1;
const RETRY_SAME_DEFAULT_INTERVAL_MS = 1000;
const RETRY_SAME_MIN_INTERVAL_MS = 200;
const RETRY_SAME_MAX_INTERVAL_MS = 10000;

function retrySameAccountCount(settings) {
  const raw = settings && settings.retrySameAccountCount;
  if (raw == null) return RETRY_SAME_DEFAULT_COUNT;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return RETRY_SAME_DEFAULT_COUNT;
  return Math.min(RETRY_SAME_MAX_COUNT, Math.round(n));
}


function retrySameAccountIntervalMs(settings) {
  const n = Number(settings && settings.retrySameAccountIntervalMs);
  if (!Number.isFinite(n) || n <= 0) return RETRY_SAME_DEFAULT_INTERVAL_MS;
  return Math.min(RETRY_SAME_MAX_INTERVAL_MS, Math.max(RETRY_SAME_MIN_INTERVAL_MS, Math.round(n)));
}

function perModelUpstreamBudget(failoverEnabled, failoverMax) {
  if (failoverEnabled === false) return UPSTREAM_TRIES_FLOOR;
  return Math.max(UPSTREAM_TRIES_FLOOR, normalizeChannelFailoverMax(failoverMax) + 1);
}

function concurrencyBlockedMessage(triedChannels, upstreamTries) {
  const list = triedChannels || [];
  if (upstreamTries || !list.length) return "";
  const notes = list.filter((t) => t && t.note && /^在途并发已满/.test(t.note));
  if (notes.length !== list.length) return "";
  const detail = [...new Set(notes.map((t) => `${t.chan} ${t.note}`))].join("、");
  return `所有候选渠道均在途并发已满（${detail}），请稍后重试或降低并发`;
}

function nearModelIds(model, all) {
  const norm = (s) => String(s || "").toLowerCase().replace(/[-_.]/g, "");
  const key = norm(model);
  if (!key) return [];

  const loose = key.length >= 4;
  const hits = [];
  for (const m of all || []) {
    const k = norm(m && m.id);
    if (!k) continue;
    if (k === key) hits.push({ id: m.id, d: 0 });
    else if (loose && (k.includes(key) || key.includes(k))) hits.push({ id: m.id, d: Math.abs(k.length - key.length) });
  }


  hits.sort((a, b) => a.d - b.d);
  return hits.slice(0, 3).map((h) => h.id);
}


function pickByOrder(order, candidates, groups) {
  return [...candidates].sort(cmpByOrder(order, groups))[0];
}

async function attemptChat(channel, acc, model, body, emit, meta) {
  const adapter = adapters.get(channel);
  let secrets = store.accountSecrets(store.getAccount(acc.id));

  const send = (secrets) =>
    typeof adapter.stateful === "function" && adapter.stateful() && typeof adapter.chatSession === "function"
      ? adapter.chatSession({ account: acc, secrets, model, body, emit, meta })
      : adapter.chat({ account: acc, secrets, model, body, emit, meta });
  try {
    return await send(secrets);
  } catch (e) {
    if (e && e.status === 401) {
      const r = await adapters.refreshTokenLocked(channel, acc, secrets).catch(() => ({ ok: false }));
      if (r.ok) {


        store.updateAccount(acc.id, r.noPersist
          ? { status: "online", coolUntil: 0, coolReason: "" }
          : { token: r.token, refreshToken: r.refreshToken, status: "online", coolUntil: 0, coolReason: "" });
        return await send({ ...secrets, token: r.token, refreshToken: r.refreshToken });
      }


      throw Object.assign(new Error("凭证失效且自动刷新失败"), { status: 401 });
    }
    throw e;
  }
}

function parseRateResetMs(text) {
  const m = /([0-9]{4})[-/]([0-9]{1,2})[-/]([0-9]{1,2})[ T]([0-9]{1,2}):([0-9]{2})(?::([0-9]{2}))?/.exec(String(text || ""));
  if (!m) return 0;
  const p2 = (n) => String(n).padStart(2, "0");
  const t = Date.parse(`${m[1]}-${p2(m[2])}-${p2(m[3])}T${p2(m[4])}:${m[5]}:${m[6] || "00"}+08:00`);
  return Number.isFinite(t) && t > Date.now() ? t : 0;
}


const isInputTooLargeMsg = util.isInputTooLargeMsg;

function classifyUpstream(e, planLimit, channel) {
  if (channel) {
    const ad = adapters.get(channel);
    if (ad && typeof ad.classifyError === "function") {
      const r = ad.classifyError(e);
      if (r) return r;
    }
  }
  if (planLimit || (e && e.status === 402)) return { kind: "credit", switchable: true, status: 402 };
  const msg = String((e && e.message) || "");
  const code = Number(e && e.code) || 0;
  if (code === 4001 || /model config is empty|config.*is empty/i.test(msg)) {
    return { kind: "model_config", switchable: true, status: 502 };
  }
  if (code === 4008 || /\b4008\b/.test(msg)) return { kind: "rate", switchable: true, status: 429 };


  if (code === 6004 || /\b6004\b/.test(msg)) {


    return {
      kind: "model_rate", switchable: true, status: 429,
      resetMs: parseRateResetMs(msg) || (e.retryAfterMs ? Date.now() + e.retryAfterMs : 0),
    };
  }
  if (/\b11102\b/.test(msg) || /service info not found/i.test(msg)) return { kind: "model_blocked", switchable: true, status: 404 };

  if (code === 413 || (e && e.status === 413) || isInputTooLargeMsg(msg)) {
    return { kind: "prompt_too_long", switchable: false, status: 413 };
  }
  if (/\b11115\b/.test(msg) || /prompt is too long|prompt_too_long/i.test(msg)) {
    return { kind: "prompt_too_long", switchable: false, status: 400 };
  }
  if (/\b11101\b/.test(msg)) return { kind: "bad_params", switchable: true, status: 400 };
  if (e && e.status === 429) {


    return { kind: "rate", switchable: true, status: 429, resetMs: parseRateResetMs(msg) || (e.retryAfterMs ? Date.now() + e.retryAfterMs : 0) };
  }
  if (e && e.status === 401) return { kind: "relogin", switchable: true, status: 401 };
  if (e && e.status === 404) return { kind: "not_found", switchable: true, status: 404 };
  if (e && e.status === 400) return { kind: "fatal", switchable: false, status: 400 };


  if (e && e.firstByteTimeout) return { kind: "slow", switchable: true, status: 504 };

  if (e && e.idleTimeout) return { kind: "slow", switchable: true, status: 504 };
  return { kind: "server", switchable: true, status: 502 };
}

const ACCOUNT_BLOCKED_MSG =
  "账号被上游风控拦截（403 request illegal / code 11140）：该账号的模型调用已被上游整体拒绝，" +
  "与提问内容无关（改提问无效）。请改用其它账号，或在客户端重新登录该账号以更换会话";
function humanizeAccountBlocked(e, cls) {
  if (e && cls && cls.kind === "account_blocked") e.message = ACCOUNT_BLOCKED_MSG;
  return e;
}

function isWafBlock(e) {
  return /WAF Block Page/i.test(String((e && e.body) || (e && e.message) || ""));
}

function isChannelBlock(e) {

  return isWafBlock(e) || Number(e && e.code) === 11128 || /\b11128\b/.test(String((e && e.message) || ""));
}

function isClientGate(e) {
  if (!e || e.status !== 400) return false;
  const s = String(e.body || e.message || "");
  return /channel.?verification|rejected this client|client fingerprint|unapproved (channel|client)|not a supported client/i.test(s);
}

function upstreamRef(e) {
  const s = String((e && (e.body || e.message)) || "");
  const id = /request[_-]?id["'\s:：]*([A-Za-z0-9._:-]{6,})/i.exec(s);
  const code = /\bcode["'\s:：]*["']?([A-Za-z0-9._-]{2,20})/i.exec(s);
  return [code ? `code=${code[1]}` : "", id ? `request_id=${id[1]}` : ""].filter(Boolean).join(" ");
}

const DEGRADABLE = new Set(["credit", "rate", "server", "relogin", "model_rate", "model_blocked", "not_found"]);

const channelHealth = new Map();

const channelFailStreaks = new Map();


function noteChannelFail(channel) {
  const now = Date.now();
  const cur = channelFailStreaks.get(channel);
  const n = cur && now - cur.last < 60000 ? cur.n + 1 : 1;
  channelFailStreaks.set(channel, { n, last: now });
  return n;
}


function degradeDuration(streak, settings) {
  const base = Number(settings && settings.channelCooldownMs) > 0 ? Number(settings.channelCooldownMs) : 120000;
  const cap = Number(settings && settings.channelCooldownCapMs) > 0 ? Number(settings.channelCooldownCapMs) : base * 8;
  return Math.min(base * Math.pow(2, Math.min(streak, 10)), Math.max(cap, base));
}

function degradeChannel(channel, reason, settings) {
  const now = Date.now();
  const cur = channelHealth.get(channel);
  const wave = cur ? Math.min(10000, degradeDuration(0, settings) / 2) : 0;
  const gap = cur ? now - (cur.lastHit || 0) : Infinity;
  const streak = cur ? (gap < wave ? (cur.streak || 0) : gap < 30 * 60000 ? (cur.streak || 0) + 1 : 0) : 0;
  const until = Math.max((cur && cur.until) || 0, now + degradeDuration(streak, settings));
  const why = reason || (cur && cur.reason) || "";
  channelHealth.set(channel, { until, reason: why, streak, lastHit: now });
  events.emit({ type: "channel-health", channel, state: "degraded", until, reason: why, streak });
}

function channelCooling(channel) {
  const hit = channelHealth.get(channel);
  if (!hit || hit.until <= Date.now()) return null;
  return hit;
}


function noteChannelSuccess(channel) {
  if (!channel) return;
  channelFailStreaks.delete(channel);
  if (channelHealth.has(channel)) {
    channelHealth.delete(channel);
    events.emit({ type: "channel-health", channel, state: "ok" });
  }
}


function channelHealthSnapshot() {
  const now = Date.now();
  const out = {};
  for (const [ch, v] of channelHealth) {
    if (v.until > now) out[ch] = { until: v.until, reason: v.reason || "", streak: v.streak || 0 };
  }
  return out;
}

function applyCool(accId, model, cls, message) {
  if (!accId) return;

  const silent =
    cls.kind === "model_config" ||
    cls.kind === "bad_params" ||
    cls.kind === "prompt_too_long" ||
    cls.kind === "slow" ||


    cls.kind === "model_rate" ||
    (cls.kind === "model_denied" && !cls.channelLevel);
  if (!silent && message) {
    store.noteError(accId, message);
  }
  switch (cls.kind) {
    case "model_config":
    case "fatal":
    case "bad_params":
    case "prompt_too_long":
    case "slow":
    case "model_denied":


      return;
    case "model_rate":
      pool.coolAccountModel(accId, model, cls.resetMs || Date.now() + 600000, message);
      return;
    case "model_blocked":
      pool.coolAccountModel(accId, model, 6 * 3600000, message, { backoff: true, baseMs: 6 * 3600000, capMs: 24 * 3600000 });
      return;
    case "rate": {
      const until = cls.resetMs
        || (cls.retryAfterMs > 0 ? Date.now() + cls.retryAfterMs : 0)
        || (Date.now() + pool.softBackoffMs(accId));
      pool.coolAccountMs(accId, until, message);
      return;
    }
    case "not_found":
      pool.coolAccountMs(accId, Date.now() + 60000, message);
      return;
    case "relogin":

      if (pool.noteSessionDead(accId)) pool.coolAccount(accId, "relogin", `${message || "凭证失效"}（连续 3 次，请重新登录）`);
      else pool.coolAccountMs(accId, Date.now() + 60000, `${message || "凭证失效"}（短冷却重试）`);
      return;
    case "server": {

      const until = pool.noteServerError(accId);
      if (until) pool.coolAccountMs(accId, until, message);
      return;
    }
    default:
      pool.coolAccount(accId, cls.kind, message);
  }
}

const OPENAI_SURFACE = {
  name: "openai",
  createSink: openaiOut.create,
  readKey: (req) => ({ key: String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim() }),
};
const ANTHROPIC_SURFACE = { name: "anthropic", createSink: anthropicOut.create, readKey: anthropicIn.readKey };

const RESPONSES_SURFACE = { name: "responses", createSink: responsesOut.create, readKey: OPENAI_SURFACE.readKey };

async function handleChat(req, res, settings, surface, convNotes) {
  const startedAt = Date.now();
  const reqId = util.uuid().replace(/-/g, "").slice(0, 24);
  const body = req.body || {};


  const wantStream = !!body.stream;

  let estInputCache = null;
  const estInputTokens = () => {
    if (estInputCache == null) estInputCache = util.estimateTokens(JSON.stringify(body.messages || ""));
    return estInputCache;
  };
  const sink = surface.createSink({ res, reqId, requestedModel: String(body.model || ""), wantStream, estInputTokens });

  const usageRow = { ts: startedAt, reqId, keyId: "", keyName: "", channel: "", accountId: "", accountName: "", model: String(body.model || ""), status: 0, convNotes: Array.isArray(convNotes) ? convNotes.join(" | ").slice(0, 300) : "" };

  const attempts = [];
  const describeAttempts = () => {
    if (attempts.length < 2) return "";
    return "attempts: " + attempts
      .map((a) => `${a.chan}/${a.acc || "-"}:${a.outcome || "?"}${a.ms ? `(${a.ms}ms)` : ""}`)
      .join(" → ");
  };

  const record = (extra) => {
    usageRow.latencyMs = Date.now() - startedAt;
    Object.assign(usageRow, extra || {});
    store.insertUsage(usageRow);
    if (usageRow.accountId) store.bumpAccountUsage(usageRow.accountId, (usageRow.promptTokens || 0) + (usageRow.completionTokens || 0));
    emitRequestThrottled();

    const st = Number(usageRow.status) || 0;
    oplog.log(st >= 500 || st === 0 ? "error" : st >= 400 ? "warn" : "info", "代理请求",
      `${usageRow.model || "-"} · HTTP ${st || "-"} · ${usageRow.latencyMs}ms${usageRow.error ? " · " + String(usageRow.error).slice(0, 120) : ""}`,
      { channel: usageRow.channel, target: [usageRow.keyName, usageRow.accountName].filter(Boolean).join(" / "), detail: [usageRow.error, usageRow.convNotes, describeAttempts()].filter(Boolean).join(" · ") });
  };


  const keyed = surface.readKey(req) || {};
  if (keyed.error) {
    record({ status: 401, error: "ambiguous_api_key" });
    return sink.endErr(401, keyed.error, "invalid_request_error", "invalid_api_key");
  }
  const key = keyed.key ? store.findKeyBySecret(keyed.key) : null;
  if (!key) {
    record({ status: 401, error: "invalid_api_key" });
    return sink.endErr(401, "无效的 API Key", "invalid_request_error", "invalid_api_key");
  }
  usageRow.keyId = key.id;
  usageRow.keyName = key.name;
  if (!key.enabled) {
    record({ status: 401, error: "key disabled" });
    return sink.endErr(401, "API Key 已停用", "invalid_request_error", "invalid_api_key");
  }


  const keyAllowedModels = Array.isArray(key.allowedModels) ? key.allowedModels : [];
  const keyAllowedChannels = Array.isArray(key.allowedChannels) ? key.allowedChannels : [];
  if (keyAllowedModels.length && !keyAllowedModels.includes(String(body.model || "").toLowerCase())) {
    record({ status: 403, error: "model not allowed by key" });
    return sink.endErr(403, `该 API Key 不允许请求模型 "${body.model}"（allowedModels 白名单）`, "invalid_request_error", "model_not_allowed");
  }

  if (key.dailyQuota > 0 && store.keyTodayReq(key.id) >= key.dailyQuota) {
    record({ status: 429, error: "daily quota exceeded" });
    return sink.endErr(429, "该 Key 今日配额已用尽（次日 00:00 重置）", "rate_limit_exceeded", "quota_exceeded");
  }

  if (!rateLimitOk(key, settings.rateLimitPerMin)) {
    record({ status: 429, error: "rate limited" });
    return sink.endErr(429, "请求过于频繁（单 Key 限速）", "rate_limit_exceeded", "rate_limited");
  }

  const bad = util.validateChatBody(body);
  if (bad) {
    record({ status: 400, error: bad });
    return sink.endErr(400, bad, "invalid_request_error", "invalid_params");
  }

  util.normalizeRoles(body.messages);

  const maxConc = Number(settings.concurrency) > 0 ? Math.floor(Number(settings.concurrency)) : 8;


  const requestedModel = String(body.model);


  const aliased = (settings.modelAliases || {})[requestedModel];
  const actualModel = aliased && aliased !== requestedModel ? String(aliased) : requestedModel;


  const disabledSet = new Set((settings.disabledModels || []).map((s) => String(s).toLowerCase()));
  if (disabledSet.has(actualModel.toLowerCase())) {
    record({ status: 400, error: "model disabled" });
    return sink.endErr(400, `模型 "${actualModel}" 已被禁用（模型目录页可恢复）`, "invalid_request_error", "model_disabled");
  }

  const modelChain = [actualModel];
  const perModel = (settings.modelFallback || {})[actualModel];
  const globalFb = settings.autoFallbackEnabled === false ? "" : String(settings.fallbackModel || "");
  const fallback = perModel || globalFb;

  if (fallback && fallback !== actualModel && fallback !== requestedModel && !disabledSet.has(fallback.toLowerCase())) {
    modelChain.push(fallback);
  }

  const resolvedMain = resolveChannel(key, actualModel, settings);
  if (!resolvedMain.channel && !fallback) {
    const hint = adapters.listableModels(settings).map((m) => m.id).join(", ");


    const cat = adapters.mergedModels(settings).find((m) => String(m.id).toLowerCase() === actualModel.toLowerCase());
    if (resolvedMain.disabledChannel || cat) {
      const owners = (resolvedMain.disabledChannel ? [resolvedMain.disabledChannel] : (cat.sources || []))
        .filter((c, i, arr) => arr.indexOf(c) === i);
      record({ status: 400, error: "channel disabled" });
      return sink.endErr(
        400,
        `模型 "${actualModel}" 由渠道 ${owners.map((c) => `「${store.channelDisplay(c)}」`).join("、")}提供，` +
        `当前该渠道已被关闭或号池不可用，请在上游启闭中开启、补充号池，或改用其它模型。可用模型：${hint}`,
        "invalid_request_error", "channel_disabled"
      );
    }
    record({ status: 400, error: "unknown model" });


    const similar = nearModelIds(actualModel, adapters.mergedModels(settings));
    return sink.endErr(
      400,
      `模型 "${actualModel}" 不在任何渠道目录中。` +
        (similar.length ? `相近的模型有：${similar.join("、")}。` : "") +
        `可用模型：${hint}`,
      "invalid_request_error", "model_not_found"
    );
  }

  const chatMeta = {
    conversationRequestId: crypto.randomBytes(16).toString("hex"),
    conversationId: util.stableConvId(body.messages) || "",


    clientHeaders: req.headers,
  };
  const rt = runtime;
  let keepAliveTimer = null;
  let ttftMs = 0;
  let lastUsage = null;
  let finishReason = "stop";
  let sentDelta = false;
  let streamErr = null;

  const resetAttemptState = () => {
    sink.resetAttempt();
    sentDelta = false;
    streamErr = null;
    finishReason = "stop";
    lastUsage = null;
    ttftMs = 0;
  };

  const emit = (ev) => {
    if (ev.type === "delta") {

      if (sink.onDelta(ev.delta)) {
        if (!ttftMs) ttftMs = Date.now() - startedAt;
        sentDelta = true;
      }
    } else if (ev.type === "usage") {
      lastUsage = ev.usage;
      sink.onUsage(ev.usage);
    } else if (ev.type === "finish") {
      if (ev.reason) finishReason = ev.reason;
      sink.onFinish(finishReason);
    } else if (ev.type === "error") {

      streamErr = ev;
      sink.onStreamError(ev, { sent: sentDelta });
    }
  };

  let dedupeSlot = null;
  try {

    if (settings.dedupeSameBody !== false) {
      dedupeSlot = await inflight.acquire(inflight.bodyKey(body), {
        waitMs: Number(settings.dedupeWaitMs) > 0 ? Number(settings.dedupeWaitMs) : inflight.DEFAULT_WAIT_MS,
        onWait: ({ waitedMs, inflightMs }) => oplog.log("info", "请求排队",
          `相同请求正在处理中，已等待 ${waitedMs}ms（前序在途 ${inflightMs}ms）`),
      });
    }

    rt.active += 1;
    sink.writeHead();

    let lastWrite = Date.now();
    keepAliveTimer = setInterval(() => {
      if (wantStream && Date.now() - lastWrite >= 15000) sink.keepAlive();
    }, 5000);
    const emitTimed = (ev) => {
      lastWrite = Date.now();
      emit(ev);
    };


    let done = false;
    let lastErr = null;
    let fatalErr = null;
    let usedModel = actualModel;

    let usedTargetModel = actualModel;

    let usedForwardModel = "";

    const maxTries = perModelUpstreamBudget(settings.channelFailover, settings.channelFailoverMax) * modelChain.length;

    let upstreamTries = 0;
    const triedChannels = [];


    let failoverFrom = "";
    let planLimitEnd = false;
    for (const chainModel of modelChain) {
      if (done || fatalErr) break;
      if (upstreamTries >= maxTries) break;
      const resolved = resolveChannel(key, chainModel, settings);
      if (!resolved.channel) {
        lastErr = Object.assign(new Error(`模型 "${chainModel}" 不在任何渠道目录中`), { status: 400 });
        continue;
      }
      usedModel = chainModel;
      if (chainModel !== actualModel) {


        try { res.setHeader("x-agenthub-fallback", `${actualModel} -> ${chainModel}`); } catch {   }
        sink.comment(`fallback ${actualModel} -> ${chainModel}`);
      }

      const owners = adapters.modelOwners(chainModel, settings).filter((c) => c !== resolved.channel);
      owners.sort(cmpByOrder(routeOrderOf(key, settings), tierGroups()));

      let queue = [resolved.channel, ...owners];
      if (keyAllowedChannels.length) {
        queue = queue.filter((c) => keyAllowedChannels.includes(String(c).toLowerCase()));
        if (!queue.length) {
          lastErr = Object.assign(
            new Error(`该 API Key 的 allowedChannels 白名单不含任何承载模型 "${chainModel}" 的渠道`),
            { status: 403 }
          );
          continue;
        }
      }
      queue.length = Math.min(
        queue.length,
        settings.channelFailover === false ? 1 : normalizeChannelFailoverMax(settings.channelFailoverMax)
      );
      const primaryChannel = queue[0];
      for (const chan of queue) {
        if (done || fatalErr) break;
        if (upstreamTries >= maxTries) break;

        const chCool = channelCooling(chan);
        if (chCool) {
          if (!lastErr) {
            lastErr = Object.assign(new Error(`渠道 ${chan} 降级中（${chCool.reason || "渠道级退避"}），${Math.ceil((chCool.until - Date.now()) / 1000)}s 后回切重试`), { status: 503 });
          }


          triedChannels.push({ chan, accounts: [], note: "渠道降级中" });
          continue;
        }

        const chanInflight = rt.activeByChannel.get(chan) || 0;
        if (chanInflight >= maxConc) {
          if (!lastErr) {
            lastErr = Object.assign(new Error(`渠道 ${chan} 在途并发已满（${chanInflight}/${maxConc}），请稍后重试`), { status: 429 });
          }
          triedChannels.push({ chan, accounts: [], note: `在途并发已满（${chanInflight}/${maxConc}）` });
          continue;
        }
        usageRow.channel = chan;


        const revEntry = adapters.reverseAliasEntry(chainModel, settings);
        const mappedTarget = adapters.resolveModelTarget(chainModel, chan, settings);
        if (!mappedTarget && revEntry) {

          if (!lastErr) {
            lastErr = Object.assign(new Error(`渠道 ${chan} 未配置模型 "${chainModel}" 的反向映射`), { status: 400 });
          }
          triedChannels.push({ chan, accounts: [], note: "未配置反向映射" });
          continue;
        }

        const targetModel = mappedTarget || chainModel;
        usedTargetModel = targetModel;
        const strategy = (store.listAgents().find((a) => a.id === chan) || {}).poolStrategy || "expire_first";
        const tried = new Set();
        const triedAccountNames = [];
        const rateRetried = new Set();
        const transientRetried = new Map();

        const perAccountLimit = Number(settings.concurrencyPerAccount) > 0 ? Number(settings.concurrencyPerAccount) : 3;
        let poolEmpty = false;
        let realTries = 0;
        let modelCooledSkips = 0;
        let degradedHere = "";
        let budgetOut = false;
        for (let attempt = 0; attempt <= 2 && !done; attempt++) {
          if (upstreamTries >= maxTries) { budgetOut = true; break; }
          const acc = pool.pickAccount(chan, strategy, [...tried], perAccountLimit);
          if (!acc) { poolEmpty = true; break; }
          tried.add(acc.id);

          if (pool.isModelCooled(acc.id, targetModel)) {
            lastErr = Object.assign(new Error(`模型 "${targetModel}" 在该账号冷却中`), { status: 429 });
            modelCooledSkips++;
            attempt--;
            continue;
          }

          if (!triedAccountNames.includes(acc.name)) triedAccountNames.push(acc.name);
          pool.acquireAccount(acc.id);


          rt.activeByChannel.set(chan, (rt.activeByChannel.get(chan) || 0) + 1);
          upstreamTries++;
          realTries++;
          usageRow.accountId = acc.id;
          usageRow.accountName = acc.name;

          const attemptRec = { chan, acc: maskAccountName(acc.name), model: targetModel, startedAt: Date.now(), outcome: "", ms: 0 };
          attempts.push(attemptRec);
          const markAttempt = (outcome) => {
            if (attemptRec.outcome) return;
            attemptRec.outcome = String(outcome || "?");
            attemptRec.ms = Date.now() - attemptRec.startedAt;
          };
          try {


            if (settings.humanizeJitter !== false) {
              await new Promise((r) => setTimeout(r, 40 + Math.random() * 180));
            }
            let r = null;
            resetAttemptState();

            const custom = (settings.modelCustom || {})[chainModel] || (settings.modelCustom || {})[targetModel] || null;
            let effectiveBody = body;
            if (custom && typeof custom === "object") {
              effectiveBody = { ...body };
              if (typeof custom.maxOutputTokens === "number" && custom.maxOutputTokens > 0) {
                effectiveBody.max_tokens = custom.maxOutputTokens;
                effectiveBody.max_completion_tokens = custom.maxOutputTokens;
              }
              if (typeof custom.contextLength === "number" && custom.contextLength > 0) {
                effectiveBody.prompt_max_tokens = custom.contextLength;
                effectiveBody.context_length = custom.contextLength;
              }
              if (custom.reasoningEffort) {
                if (custom.reasoningEffort === "off") {
                  effectiveBody.reasoning_effort = "off";
                  effectiveBody.thinking = { type: "disabled" };
                } else {
                  effectiveBody.reasoning_effort = custom.reasoningEffort;
                  effectiveBody.thinking = { type: "enabled" };
                }
              }
            }
            r = await attemptChat(chan, acc, targetModel, effectiveBody, emitTimed, chatMeta);

            if (r && r.model) usedForwardModel = r.model;
            if (r && r.planLimit) {
              pool.coolAccount(acc.id, "credit");
              lastErr = Object.assign(new Error("积分不足"), { status: 402 });

              if (wantStream && sentDelta) { done = true; planLimitEnd = true; break; }
              continue;
            }


            if (!sentDelta && streamErr) {

              if (isChannelBlock(streamErr)) {
                degradeChannel(chan, isWafBlock(streamErr) ? "WAF Block" : "渠道白名单 11128", settings);
                store.noteError(acc.id, String(streamErr.message || "渠道被上游边缘拦截"));
                lastErr = Object.assign(new Error(`渠道 ${chan} 被上游边缘拦截，已降级跳备选渠道`), { status: 503 });
                degradedHere = "block";
                streamErr = null;
                break;
              }
              lastErr = Object.assign(new Error(String(streamErr.message || "上游返回错误")), {
                status: streamErr.status || 502,
                code: streamErr.code || 0,

                ...(streamErr.retryAfterMs ? { retryAfterMs: Number(streamErr.retryAfterMs) } : {}),
              });

              const cls = classifyUpstream(lastErr, false, chan);
              humanizeAccountBlocked(lastErr, cls);
              applyCool(acc.id, targetModel, cls, lastErr.message);
              if (!cls.switchable) {
                fatalErr = lastErr;
                streamErr = null;
                break;
              }
              streamErr = null;
              continue;
            }
            done = true;
            markAttempt("ok");
            if (chan !== primaryChannel) failoverFrom = primaryChannel;
          } catch (e) {
            lastErr = e;


            if (sentDelta || ttftMs) {
              fatalErr = Object.assign(new Error(`上游流已输出后中断：${String((e && e.message) || "未知错误").slice(0, 200)}`), { status: 502 });
              lastErr = fatalErr;
              markAttempt("interrupted");
              break;
            }

            if (isChannelBlock(e)) {
              degradeChannel(chan, isWafBlock(e) ? "WAF Block" : "渠道白名单 11128", settings);
              store.noteError(acc.id, String(e.message || "渠道被上游边缘拦截"));
              lastErr = Object.assign(
                new Error(`渠道 ${chan} 被上游边缘拦截（${isWafBlock(e) ? "WAF Block Page" : "渠道白名单 11128"}）：与账号无关，已跳备选渠道`),
                { status: 503 }
              );
              degradedHere = "block";
              markAttempt("channel_block");
              break;
            }

            if (isClientGate(e)) {
              lastErr = Object.assign(
                new Error(`渠道 ${chan} 按客户端身份在渠道校验阶段被拒（与账号、提问内容无关，勿原样重发）：${String(e.message || "").slice(0, 120)}`),
                { status: 400 }
              );
              noteChannelFail(chan);
              markAttempt("client_gate");
              break;
            }
            if (e && e.fatal) {
              fatalErr = e;
              markAttempt("fatal");
              break;
            }
            const cls = classifyUpstream(e, false, chan);
            humanizeAccountBlocked(e, cls);
            markAttempt(cls.kind);

            if (cls.kind === "server" && !e.firstByteTimeout) {
              const maxSame = retrySameAccountCount(settings);
              const usedSame = transientRetried.get(acc.id) || 0;
              if (usedSame < maxSame) {
                transientRetried.set(acc.id, usedSame + 1);
                tried.delete(acc.id);
                attempt--;
                const delayMs = retrySameAccountIntervalMs(settings);
                oplog.log("warn", "代理重试",
                  `上游瞬时错误（${String((e && e.message) || "").slice(0, 80)}），${delayMs}ms 后同账号重发（第 ${usedSame + 1}/${maxSame} 次）`,
                  { channel: chan, target: acc.name });
                await new Promise((r) => setTimeout(r, delayMs));
                continue;
              }
            }

            if (cls.kind === "rate" && !cls.resetMs && !rateRetried.has(acc.id)) {
              rateRetried.add(acc.id);
              tried.delete(acc.id);
              attempt--;

              const rateBase = Number(settings.rateRetryDelayMs) > 0
                ? Math.min(Number(settings.rateRetryDelayMs), 15000)
                : 1000;
              const rateDelay = Math.round(rateBase * (0.85 + Math.random() * 0.3));
              await new Promise((r) => setTimeout(r, rateDelay));
              continue;
            }
            applyCool(acc.id, targetModel, cls, e.message);
            if (!cls.switchable) {
              fatalErr = e;
              break;
            }
          } finally {
            pool.releaseAccount(acc.id);
            rt.activeByChannel.set(chan, Math.max(0, (rt.activeByChannel.get(chan) || 0) - 1));

            markAttempt("retry");
          }
        }

        if (!done && !fatalErr && !budgetOut) {
          triedChannels.push({ chan, accounts: triedAccountNames });
          if (!degradedHere && realTries > 0 && lastErr) {
            const cls = classifyUpstream(lastErr, false, chan);
            if (DEGRADABLE.has(cls.kind) && noteChannelFail(chan) >= 2) {
              degradeChannel(chan, String(lastErr.message || cls.kind).slice(0, 120), settings);
            }
          }
        }
      }

    }

    if (done) {

      const usage = lastUsage || {
        prompt_tokens: util.estimateTokens(JSON.stringify(body.messages)),
        completion_tokens: util.estimateTokens(sink.aggregated().content),
        total_tokens: 0,
      };
      if (!usage.total_tokens) usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      sink.endOk(finishReason, usage);

      pool.noteSuccess(usageRow.accountId, usedTargetModel);
      if (!planLimitEnd) noteChannelSuccess(usageRow.channel);


      const creditUsed = Number(usage.credit ?? usage.total_credit ?? 0) || 0;
      if (usageRow.accountId && creditUsed > 0) {
        const cur = store.getAccount(usageRow.accountId);
        if (cur && typeof cur.credits === "number" && cur.credits > 0) {
          store.updateAccount(usageRow.accountId, { credits: Math.max(0, cur.credits - creditUsed), creditsAt: Date.now() });
        }
      }

      const errParts = [];
      if (actualModel !== requestedModel) errParts.push("alias→" + actualModel);
      if (failoverFrom) errParts.push(`failover:${failoverFrom}→${usageRow.channel}`);
      if (usedModel !== actualModel) errParts.push("fallback→" + usedModel);
      else if ((usedForwardModel || usedTargetModel) !== actualModel) errParts.push("rev→" + (usedForwardModel || usedTargetModel));


      if (streamErr) errParts.push(`notice:truncated:${String(streamErr.message || "流中错误").slice(0, 120)}`);


      if (Number(usage.completion_tokens) === 0) errParts.push("notice:empty-completion");

      if (/content[_-]?filter|refusal|safety/i.test(String(finishReason || ""))) {
        errParts.push(`notice:content-filter(${finishReason})`);
      }
      record({
        status: 200, ttftMs, promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens,

        cacheReadTokens: (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) ?? usage.cache_read_input_tokens ?? 0,
        cacheCreationTokens: usage.cache_creation_input_tokens ?? usage.cache_creation_tokens ?? 0,
        error: errParts.join(" "),
      });
      return;
    }

    const st = (lastErr && lastErr.status) || 503;


    const concMsg = concurrencyBlockedMessage(triedChannels, upstreamTries);
    const allConcBlocked = !!concMsg;
    let msg = st === 402 ? "该渠道号池积分全部耗尽" : (lastErr && lastErr.message) || "渠道暂不可用（号池无可用账号）";
    if (concMsg) msg = concMsg;
    const seenChan = new Map();
    for (const t of triedChannels) {
      if (!t) continue;
      const prev = seenChan.get(t.chan);
      if (prev) {


        for (const a of t.accounts || []) if (a && !prev.accounts.includes(a)) prev.accounts.push(a);
        if (!prev.note && t.note) prev.note = t.note;
        continue;
      }
      seenChan.set(t.chan, { chan: t.chan, accounts: [...(t.accounts || [])], note: t.note });
    }
    const triedUnique = [...seenChan.values()].map((t) => {
      const accs = t.accounts.filter(Boolean).map(maskAccountName);


      const label = accs.length ? accs.join(",") : t.note || "无可用账号";


      const tierLabel = routeOrderOf(key, settings) === "cost-first"
        ? COST_TIER_LABELS[store.listAgents().find((a) => a.id === t.chan)?.costTier || "normal"] || ""
        : "";
      const parts = [tierLabel, label].filter(Boolean);
      return `${t.chan}(${parts.join("·")})`;
    });

    if (!allConcBlocked && triedUnique.length) msg = `已尝试 ${triedUnique.length} 个渠道（${triedUnique.join(" → ")}）均不可用：${msg}`;

    if (!allConcBlocked && !upstreamTries) msg = `未发起任何上游请求（候选渠道号池为空或降级中）：${msg}`;


    if (/\b6004\b/.test(msg) && !msg.includes("6004 =")) {
      msg += "（6004 = 账号×模型的频率上限，不是积分耗尽；可按上游给的时间等待，或改用其它模型）";
    }


    msg = `[ah:${String(reqId).slice(0, 8)}] ${msg}`;
    if (!wantStream || !ttftMs) {

      if (wantStream && res.headersSent) sink.endErr(st, msg);
      else sink.endErr(st === 401 ? 502 : st, msg, st === 402 || st === 429 ? "rate_limit_exceeded" : "server_error");
    } else {
      sink.endErr(st, msg);
    }
    record({ status: st, ttftMs, error: [msg, upstreamRef(lastErr)].filter(Boolean).join(" · ").slice(0, 600) });
  } catch (e) {
    const msg = String((e && e.message) || e);
    sink.endErr(502, msg, "server_error");
    record({ status: 502, error: msg.slice(0, 200) });
  } finally {
    if (keepAliveTimer) clearInterval(keepAliveTimer);
    if (rt) rt.active -= 1;

    if (dedupeSlot) {
      try {
        dedupeSlot.release();
      } catch {

      }
    }
  }
}

function buildApp(settings) {
  const express = require("express");
  const app = express();

  app.use((req, res, next) => {
    if (runtime) return next();
    sendError(res, 503, "网关服务已停止", "server_error", "service_stopped");
  });
  app.use(express.json({ limit: "32mb" }));

  app.post("/v1/chat/completions", (req, res) => handleChat(req, res, settings(), OPENAI_SURFACE).catch((e) => {
    if (!res.headersSent) sendError(res, 500, String((e && e.message) || e), "server_error");
  }));

  app.post("/v1/messages", (req, res) => {
    if (settings().enableAnthropic === false) {
      res.status(404).json({ type: "error", error: { type: "not_found_error", message: "该网关未启用 /v1/messages" } });
      return undefined;
    }
    const r = anthropicIn.toInternal(req.body || {});
    if (!r.ok) {
      res.status(400).json({ type: "error", error: { type: "invalid_request_error", message: r.message } });
      return undefined;
    }
    if (r.notes && r.notes.length) {

      console.warn(`[gateway] /v1/messages 转换损失: ${r.notes.join(" | ")}`);
    }
    req.body = r.body;
    return handleChat(req, res, settings(), ANTHROPIC_SURFACE, r.notes).catch((e) => {
      if (!res.headersSent) res.status(500).json({ type: "error", error: { type: "api_error", message: String((e && e.message) || e) } });
    });
  });

  app.post("/v1/messages/count_tokens", (req, res) => {
    if (settings().enableAnthropic === false) {
      return res.status(404).json({ type: "error", error: { type: "not_found_error", message: "该网关未启用 /v1/messages" } });
    }
    const keyed = ANTHROPIC_SURFACE.readKey(req) || {};
    if (keyed.error) {
      return res.status(401).json({ type: "error", error: { type: "authentication_error", message: keyed.error } });
    }
    const key = keyed.key ? store.findKeyBySecret(keyed.key) : null;
    if (!key || !key.enabled) {
      return res.status(401).json({ type: "error", error: { type: "authentication_error", message: key ? "API Key 已停用" : "无效的 API Key" } });
    }
    return res.json(anthropicIn.countTokens(req.body || {}));
  });

  app.post("/v1/responses", (req, res) => {
    if (settings().enableResponses === false) {
      res.status(404).json({ error: { message: "该网关未启用 /v1/responses", type: "not_found_error", param: null, code: null } });
      return undefined;
    }
    const r = responsesIn.toInternal(req.body || {});
    if (!r.ok) {
      res.status(400).json({ error: { message: r.message, type: "invalid_request_error", param: null, code: null } });
      return undefined;
    }
    if (r.notes && r.notes.length) {

      console.warn(`[gateway] /v1/responses 转换损失: ${r.notes.join(" | ")}`);
    }
    req.body = r.body;
    return handleChat(req, res, settings(), RESPONSES_SURFACE, r.notes).catch((e) => {
      if (!res.headersSent) res.status(500).json({ error: { message: String((e && e.message) || e), type: "api_error", param: null, code: null } });
    });
  });

  app.get("/v1/models", (_req, res) => {
    const st = settings();
    const aliveCache = new Map();

    const channelHasAnyAccount = (c) => {
      if (!aliveCache.has(c)) {
        aliveCache.set(c, adapters.channelOn(c, st) && pool.poolAccounts(c).length > 0);
      }
      return aliveCache.get(c);
    };
    res.json({ object: "list", data: adapters.listableModels(st).filter((m) => (m.sources || []).some(channelHasAnyAccount)) });
  });


  app.get("/healthz", (_req, res) => {
    const chList = typeof store.channelList === "function" ? store.channelList() : store.CHANNELS;
    const healthy = chList.some((c) => adapters.channelOn(c.id) && pool.poolSummary(c.id).onlineCount > 0);
    res.status(healthy ? 200 : 503).json({ ok: healthy });
  });


  app.get("/status", (req, res) => {
    const cfg = settings();
    const ip = req.socket.remoteAddress || "";
    if (!cfg.debugStatus || !/^127\.0\.0\.1$|^::1$|^::ffff:127\.0\.0\.1$/.test(ip)) {
      return res.status(404).json(util.openaiError("not found", "invalid_request_error", "not_found"));
    }
    res.json({
      uptime: runtime ? Date.now() - runtime.startedAt : 0,
      active: runtime ? runtime.active : 0,
      channels: store.CHANNELS.map((c) => pool.poolSummary(c.id)),
      channelHealth: channelHealthSnapshot(),
      today: store.statsToday(),
    });
  });


  app.use((_req, res) => res.status(404).json(util.openaiError("not found", "invalid_request_error", "not_found")));

  app.use((err, _req, res, _next) => {
    const status = err.status || err.statusCode || 400;
    sendError(res, status, status === 413 ? "请求体超过 32MB 上限" : `请求体解析失败：${err.message}`, "invalid_request_error", status === 413 ? "payload_too_large" : "invalid_json");
  });
  return app;
}


function start(settingsGetter) {
  if (runtime) return { ok: true, already: true, port: runtime.port };
  store.open();
  const s = settingsGetter();
  const app = buildApp(settingsGetter);
  return new Promise((resolve) => {
    const server = app.listen(s.port, s.bind, () => {

      runtime = { server, startedAt: Date.now(), port: s.port, bind: s.bind, active: 0, activeByChannel: new Map() };
      resolve({ ok: true, port: s.port });
    });
    server.on("error", (e) => {
      resolve({ ok: false, message: `端口 ${s.port} 绑定失败：${e.code === "EADDRINUSE" ? "已被占用，请更换端口" : e.message}` });
    });
  });
}

function stop() {
  if (!runtime) return { ok: true };
  const r = runtime;
  runtime = null;
  try {
    r.server.closeAllConnections && r.server.closeAllConnections();
    r.server.close();
  } catch {   }
  return { ok: true };
}


function stopAsync() {
  if (!runtime) return Promise.resolve({ ok: true });
  const r = runtime;
  runtime = null;
  return new Promise((resolve) => {
    try {
      r.server.closeAllConnections && r.server.closeAllConnections();
      r.server.close(() => resolve({ ok: true }));
      setTimeout(() => resolve({ ok: true }), 1000).unref();
    } catch {
      resolve({ ok: true });
    }
  });
}

function drainAndStop(opts) {
  if (!runtime) return Promise.resolve({ ok: true, drained: true, active: 0 });
  const r = runtime;
  runtime = null;
  const timeoutMs = Math.max(0, Number(opts && opts.timeoutMs) || 15000);
  const POLL_MS = 100;
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try { r.server.closeAllConnections && r.server.closeAllConnections(); } catch {   }
      resolve({ ok: true, drained: r.active <= 0, active: r.active });
    };
    try {
      r.server.close(() => finish());
    } catch {
      return finish();
    }
    const tick = () => {
      if (settled) return;
      if (r.active <= 0 || Date.now() >= deadline) return finish();
      setTimeout(tick, POLL_MS).unref();
    };
    tick();
  });
}

function status() {
  return {
    running: !!runtime,
    port: runtime ? runtime.port : 0,
    bind: runtime ? runtime.bind : "",
    uptime: runtime ? Date.now() - runtime.startedAt : 0,
    active: runtime ? runtime.active : 0,
  };
}

module.exports = { start, stop, stopAsync, drainAndStop, status, channelHealthSnapshot, classifyUpstream,

  channelScore, costFirstScore, tierGroups, cmpByOrder, routeOrderOf, pickByOrder, routeUsable,

  normalizeChannelFailoverMax, perModelUpstreamBudget,

  concurrencyBlockedMessage,

  nearModelIds,

  retrySameAccountCount, retrySameAccountIntervalMs };
