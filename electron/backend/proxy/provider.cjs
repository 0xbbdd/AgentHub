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
const config = require("../config.cjs");
const store = require("./store.cjs");
const adapters = require("./adapters.cjs");
const pool = require("./pool.cjs");
const util = require("./util.cjs");

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;

const RESERVED = new Set(["auto", "all", "v1", "models", "healthz", "status", "readyz"]);

const KINDS = new Set(["openai_compat"]);
const KIND_DEFAULT = "openai_compat";

const KIND_LABEL = {
  openai_compat: "不是 OpenAI Chat 兼容端点",
};

function normalizeBaseUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return { ok: false, message: "base_url 不能为空" };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, message: "base_url 不是合法 URL（需含 http:// 或 https://）" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, message: "base_url 只支持 http(s)" };
  if (u.username || u.password) return { ok: false, message: "base_url 不要带账号信息，Key 请填在 Key 栏" };
  if (u.search || u.hash) return { ok: false, message: "base_url 不要带查询串或锚点" };
  let p = u.pathname.replace(/\/+$/, "");

  const TRAILING = ["/v1/chat/completions", "/v1"];
  for (let changed = true; changed; ) {
    changed = false;
    for (const suffix of TRAILING) {
      if (p.toLowerCase().endsWith(suffix)) {
        p = p.slice(0, -suffix.length);
        changed = true;
        break;
      }
    }
  }
  p = p.replace(/\/+$/, "");
  u.pathname = p + (p ? "/" : "");
  return { ok: true, url: u.toString().replace(/\/$/, ""), domain: u.hostname };
}

function normalizeModels(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || "").split(/[\n,]/);
  const out = [];

  const seenModels = new Set();
  const seenAliases = new Set();
  for (const item of list) {
    const e = typeof item === "string" ? { model: item } : item;
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    const model = String(e.model || "").trim();
    if (!model) continue;
    if (model.includes("/")) return { ok: false, message: `模型名 "${model}" 含 /：斜杠是 provider/model 的分隔符，模型本身不能有` };
    const key = model.toLowerCase();
    if (seenModels.has(key)) continue;

    if (seenAliases.has(key)) return { ok: false, message: `模型名 "${model}" 与本提供商的另一个模型的别名重复` };
    seenModels.add(key);
    const aliases = normalizeAliases(e.aliases, model, seenModels, seenAliases);
    if (aliases.error) return { ok: false, message: aliases.error };
    const reasoning = normalizeReasoning(e.reasoning);
    out.push({
      model,
      upstream: String(e.upstream || model).trim() || model,
      ...(aliases.list.length ? { aliases: aliases.list } : {}),
      ...(reasoning ? { reasoning } : {}),
      name: e.name ? String(e.name).slice(0, 64) : undefined,
      rate: e.rate != null && !Number.isNaN(Number(e.rate)) ? Number(e.rate) : undefined,
      capabilities: e.capabilities && typeof e.capabilities === "object" ? e.capabilities : undefined,
      contextLength: Number(e.contextLength) || undefined,
      maxOutputTokens: Number(e.maxOutputTokens) || undefined,
    });
  }
  return { ok: true, models: out };
}

const ALIAS_MAX = 8;

function normalizeAliases(raw, model, seenModels, seenAliases) {
  const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\n,]/) : [];
  const out = [];
  for (const a of arr) {
    const s = String(a || "").trim();
    if (!s || s.toLowerCase() === model.toLowerCase()) continue;
    if (s.includes("/")) return { error: `别名 "${s}" 含 /，不能用作别名` };
    if (out.length >= ALIAS_MAX) return { error: `模型 "${model}" 的别名超过 ${ALIAS_MAX} 个` };
    const k = s.toLowerCase();
    if (seenAliases.has(k)) return { error: `别名 "${s}" 与本提供商的另一个别名重复` };
    if (seenModels.has(k)) return { error: `别名 "${s}" 与本提供商的另一个模型名重复` };
    seenAliases.add(k);
    out.push(s.slice(0, 128));
  }
  return { list: out };
}

function normalizeReasoning(raw) {
  const o = raw && typeof raw === "object" ? raw : null;
  if (!o) return undefined;
  const supported = (Array.isArray(o.supportedEfforts) ? o.supportedEfforts : [])
    .map((x) => String(x || "").toLowerCase())
    .filter((x) => util.EFFORT_LEVELS.includes(x));
  const uniq = [...new Set(supported)];
  const dft = String(o.defaultEffort || "").toLowerCase();
  const out = {};
  if (uniq.length) out.supportedEfforts = uniq;
  if (dft && util.EFFORT_LEVELS.includes(dft) && (!uniq.length || uniq.includes(dft))) out.defaultEffort = dft;
  return Object.keys(out).length ? out : undefined;
}

function normalizeHeaders(raw) {
  const o = typeof raw === "string" ? safeJson(raw) : raw;
  if (!o || typeof o !== "object" || Array.isArray(o)) return { ok: true, headers: {} };
  const headers = {};
  for (const [k, v] of Object.entries(o)) {
    const key = String(k).trim();

    if (/^(authorization|proxy-connection|host|content-length|connection)$/i.test(key)) {
      return { ok: false, message: `不允许自定义请求头 "${key}"（鉴权头由网关按 Key 栏生成）` };
    }
    headers[key] = String(v);
  }
  return { ok: true, headers };
}

function normalizeBody(raw) {
  const o = typeof raw === "string" ? safeJson(raw) : raw;
  if (!o || typeof o !== "object" || Array.isArray(o)) return { ok: true, body: {} };
  for (const k of ["model", "messages", "prompt", "stream"]) {
    if (k in o) return { ok: false, message: `extra_body 不允许覆盖 "${k}"（由网关与调度层决定）` };
  }
  return { ok: true, body: o };
}

function safeJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}


function validate(input, existing) {
  const id = String(input.id ?? (existing && existing.id) ?? "").trim();
  if (!SLUG_RE.test(id)) {
    return { ok: false, message: "标识需为 2~32 位小写字母、数字、- 或 _，且不能含 /" };
  }
  if (store.isBuiltinChannel(id)) return { ok: false, message: `标识 "${id}" 是内置渠道，不能占用` };
  if (RESERVED.has(id)) return { ok: false, message: `标识 "${id}" 是保留名` };
  const base = normalizeBaseUrl(input.baseUrl ?? (existing && existing.baseUrl));
  if (!base.ok) return base;
  const models = normalizeModels(input.models ?? (existing && existing.models));
  if (!models.ok) return models;
  const headers = normalizeHeaders(input.extraHeaders ?? (existing && existing.extraHeaders));
  if (!headers.ok) return headers;
  const body = normalizeBody(input.extraBody ?? (existing && existing.extraBody));
  if (!body.ok) return body;
  const kind = input.kind != null ? String(input.kind) : (existing && existing.kind) || KIND_DEFAULT;
  if (!KINDS.has(kind)) return { ok: false, message: `上游协议形态只支持 ${[...KINDS].join("、")}` };
  const enabled = input.enabled != null ? !!input.enabled : !existing || existing.enabled !== false;
  return {
    ok: true,
    row: {
      id,
      display: String(input.display ?? (existing && existing.display) ?? "").trim().slice(0, 64) || id,
      domain: base.domain,
      kind,
      baseUrl: base.url,
      models: models.models,
      extraHeaders: headers.headers,
      extraBody: body.body,
      enabled,


      poolStrategy: input.poolStrategy ?? (existing && existing.poolStrategy) ?? "round_robin",
    },
  };
}

function assertNoCatalogCollision(slug) {
  const prefix = `${slug}/`;
  const hit = adapters.mergedModels().map((m) => m.id).find((id) => id.toLowerCase().startsWith(prefix.toLowerCase()));
  if (hit) return { ok: false, message: `标识 "${slug}" 与模型目录里的 "${hit}" 冲突，换一个（否则该提供商的模型无法出现在 /v1/models）` };
  return { ok: true };
}

function list() {
  return store.listProviders().map((p) => {


    const keys = pool.poolAccounts(p.id);
    return {
      ...p,
      keyCount: keys.length,
      onlineCount: keys.filter((a) => a.status === "online" && a.hasToken).length,
      keys,
    };
  });
}

function create(input) {
  const v = validate(input, null);
  if (!v.ok) return v;
  if (store.getProvider(v.row.id)) return { ok: false, message: `标识 "${v.row.id}" 已存在` };
  const clash = assertNoCatalogCollision(v.row.id);
  if (!clash.ok) return clash;
  return { ok: true, provider: store.saveProvider(v.row) };
}

function update(id, input) {
  const existing = store.getProvider(id);
  if (!existing) return { ok: false, message: `提供商 "${id}" 不存在` };


  if (input.id && String(input.id) !== String(id)) return { ok: false, message: "标识创建后不可修改，请新建一个并删除旧的" };
  const v = validate({ ...input, id }, existing);
  if (!v.ok) return v;
  return { ok: true, provider: store.saveProvider(v.row) };
}

function remove(id) {
  return store.deleteProvider(id) ? { ok: true } : { ok: false, message: `提供商 "${id}" 不存在` };
}


function addKey(id, { name, key }) {
  if (!store.getProvider(id)) return { ok: false, message: `提供商 "${id}" 不存在` };
  const secret = String(key || "").trim();
  if (!secret) return { ok: false, message: "API Key 不能为空" };
  const hash = crypto.createHash("sha256").update(secret).digest("hex");
  for (const row of store.accountRows(id)) {
    if (crypto.createHash("sha256").update(config.decryptSecret(row.token_enc) || "").digest("hex") === hash) {
      return { ok: false, message: "这把 Key 已经在本提供商的号池里了" };
    }
  }
  const accId = store.addAccount({
    channel: id,
    uid: "",
    name: String(name || "").trim().slice(0, 64) || `Key ${store.listAccounts(id).length + 1}`,
    token: secret,
    refreshToken: "",
    source: "paste",
    expiresAt: 0,
  });
  return { ok: true, id: accId };
}

function removeKey(accountId) {
  const acc = store.getAccount(accountId);
  if (!acc) return { ok: false, message: "账号不存在" };
  if (!store.getProvider(acc.channel)) return { ok: false, message: "该账号不属于任何自定义提供商" };
  return store.removeAccount(accountId) ? { ok: true } : { ok: false, message: "删除失败" };
}

function parseModelRef(model) {
  const s = String(model || "");
  const i = s.indexOf("/");
  if (i <= 0 || i === s.length - 1) return null;
  const slug = s.slice(0, i);
  const row = store.channelList().find((c) => c.id === slug && c.kind !== "builtin");
  return row ? slug : null;
}

function findUniqueByBareModel(model) {
  const target = String(model || "").toLowerCase();
  if (!target || target.includes("/")) return null;

  if (adapters.modelOwners(model).length) return null;
  const hits = [];
  for (const row of store.channelList()) {
    if (row.kind === "builtin") continue;
    const names = [];
    for (const m of row.models || []) {
      if (typeof m === "string") names.push(m);
      else if (m && m.model) {
        names.push(m.model);
        if (Array.isArray(m.aliases)) names.push(...m.aliases);
      }
    }
    if (names.some((n) => String(n).toLowerCase() === target)) hits.push(row.id);
  }
  return hits.length === 1 ? hits[0] : null;
}

async function probe({ id, accountId, baseUrl, key, model, kind, extraHeaders, extraBody }) {
  let secret = String(key || "").trim();
  if (!secret && accountId && id) {
    const acc = store.getAccount(String(accountId));

    if (acc && acc.channel === String(id)) secret = config.decryptSecret(acc.token_enc) || "";
  }
  if (!secret) return { ok: false, message: "请先填 API Key（或从号池里选一把已有的 Key）" };
  const base = normalizeBaseUrl(baseUrl);
  if (!base.ok) return base;
  const target = String(model || "").trim();
  if (!target) return { ok: false, message: "请先填要试的模型名" };
  const headers = normalizeHeaders(extraHeaders || {});
  if (!headers.ok) return headers;


  const resolvedKind = KINDS.has(kind) ? kind : KIND_DEFAULT;

  const saved = id ? store.getProvider(String(id)) : null;


  const probeModels = (saved && Array.isArray(saved.models) && saved.models.length ? saved.models : []).some((m) => {
    const name = typeof m === "string" ? m : m.model;
    if (String(name || "").toLowerCase() === target.toLowerCase()) return true;
    return !!(m && typeof m === "object" && Array.isArray(m.aliases) &&
      m.aliases.some((a) => String(a || "").toLowerCase() === target.toLowerCase()));
  })
    ? saved.models
    : [{ model: target, upstream: target }];

  const adapter = adapters.makeOpenaiCompat({
    id: id || "__probe__",
    kind: resolvedKind,
    baseUrl: base.url,
    models: probeModels,
    extraHeaders: headers.headers,
    extraBody: normalizeBody(extraBody).body,
  });
  const started = Date.now();
  let sample = "";
  let finishReason = "";
  let usage = null;
  let streamErr = null;
  const emit = (ev) => {
    if (ev.type === "delta") sample += String((ev.delta && ev.delta.content) || "").slice(0, 200);
    else if (ev.type === "usage") usage = ev.usage;
    else if (ev.type === "finish") finishReason = ev.reason || finishReason;
    else if (ev.type === "error") streamErr = ev;
  };
  try {
    await adapter.chat({
      secrets: { token: secret, refreshToken: "" },
      model: target,
      body: { model: target, messages: [{ role: "user", content: "ping" }], max_tokens: 16, stream: true },
      emit,
    });
  } catch (e) {
    return { ok: false, status: Number(e && e.status) || 0, ms: Date.now() - started, message: String((e && e.message) || e) };
  }
  const ms = Date.now() - started;
  if (streamErr) return { ok: false, status: streamErr.status || 502, ms, message: `流内错误：${streamErr.message}` };
  if (!sample && !finishReason) return { ok: false, status: 502, ms, message: `上游没有任何内容返回（可能不支持该模型，或该地址${KIND_LABEL[resolvedKind]}）` };
  return { ok: true, ms, model: target, sample: sample.slice(0, 200), finishReason, usage };
}

function fetchModels(id) {
  const provider = store.getProvider(id);
  if (!provider) return Promise.resolve({ ok: false, message: `提供商 "${id}" 不存在` });
  const row = store.accountRows(id).find((r) => r.status !== "disabled" && r.token_enc);
  if (!row) return Promise.resolve({ ok: false, message: "该提供商还没有可用 Key，先添加一把" });
  const adapter = adapters.makeOpenaiCompat({ ...provider, models: [] });
  return adapter.fetchModels(row, { token: config.decryptSecret(row.token_enc) || "", refreshToken: "" });
}

module.exports = {
  KINDS: [...KINDS],
  normalizeBaseUrl,
  normalizeModels,
  parseModelRef,
  findUniqueByBareModel,
  list,
  create,
  update,
  remove,
  addKey,
  removeKey,
  probe,
  fetchModels,
};
