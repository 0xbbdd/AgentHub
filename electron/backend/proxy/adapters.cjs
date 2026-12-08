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
const crypto = require("node:crypto");
const rules = require("./rules.cjs");
const store = require("./store.cjs");
const util = require("./util.cjs");
const raccoonAuth = require("./raccoonAuth.cjs");
const config = require("../config.cjs");
const platform = require("./platform/index.cjs");


const netproxy = require("./netproxy.cjs");

function proxyConfig() {
  try {
    return (config.loadConfig && config.loadConfig().proxy) || {};
  } catch {
    return {};
  }
}

function channelOn(channel, cfg) {
  const c = cfg || proxyConfig();
  const v = (c.channelEnabled || {})[channel];
  return v !== false;
}

const FIRST_BYTE_MS = 30000;

const FIRST_BYTE_MAX_MS = 180000;
const FIRST_BYTE_PER_10K_MS = 1000;
const STREAM_IDLE_MS = 300000;


function timeoutMs(key, fallback) {
  const n = Number((proxyConfig() || {})[key]);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
}


function estimateInputTokens(payload) {
  return Math.ceil(String(payload == null ? "" : payload).length / 3);
}

function firstByteBudgetMs(payload) {
  const base = timeoutMs("firstByteBaseMs", FIRST_BYTE_MS);
  const cap = timeoutMs("firstByteMaxMs", FIRST_BYTE_MAX_MS);
  const extra = Math.floor(estimateInputTokens(payload) / 10000) * FIRST_BYTE_PER_10K_MS;
  return Math.min(base + extra, cap);
}

async function fetchStream(url, opts) {
  const { firstByteMs, ...rest } = opts || {};
  const budgetMs = Math.max(1000, Number(firstByteMs) || timeoutMs("firstByteBaseMs", FIRST_BYTE_MS));
  const ctrl = new AbortController();

  let budgetFired = false;
  const timer = setTimeout(() => { budgetFired = true; ctrl.abort(); }, budgetMs);
  let resp;
  try {

    resp = await netproxy.fetchThrough(url, { redirect: "follow", ...rest, headers: util.byteSafeHeaders(rest.headers), signal: ctrl.signal });
  } catch (e) {
    clearTimeout(timer);
    const timedOut = !!(e && e.name === "AbortError");

    const via = e && e.netproxy ? `（出口：${e.netproxy.name}）` : "";
    throw Object.assign(
      new Error(timedOut ? `上游首字节超时（${Math.round(budgetMs / 1000)}s）` : `网络错误：${e.message}${via}`),
      {
        network: true,


        firstByteTimeout: timedOut,
      }
    );
  }
  if (!resp.ok) {
    clearTimeout(timer);
    const text = await resp.text().catch(() => "");
    const err = Object.assign(new Error(`上游 HTTP ${resp.status}：${text.slice(0, 200)}`), {
      status: resp.status,
      body: text,

      retryAfterMs: util.parseRetryAfterHeaders(resp.headers),
    });
    throw err;
  }
  return { resp, cancelTimer: () => clearTimeout(timer), budgetFired: () => budgetFired };
}

async function httpJson(url, opts) {
  const ctrl = new AbortController();
  const budget = timeoutMs("httpJsonTimeoutMs", 60000);
  const timer = setTimeout(() => ctrl.abort(), budget);
  try {

    const resp = await netproxy.fetchThrough(url, { ...opts, headers: util.byteSafeHeaders(opts && opts.headers), signal: ctrl.signal });
    const text = await resp.text();
    let data = null;
    try { data = JSON.parse(text); } catch {   }
    return { status: resp.status, ok: resp.ok, data, text };
  } finally {
    clearTimeout(timer);
  }
}

async function pumpSse(resp, onEvent) {
  const scanner = new util.SseScanner(onEvent);
  const decoder = new TextDecoder();
  const reader = resp.body.getReader();
  const idleMs = timeoutMs("streamIdleMs", STREAM_IDLE_MS);


  let idleTimer = null;
  const armIdle = () =>
    new Promise((_, rej) => {
      idleTimer = setTimeout(() => rej(Object.assign(new Error(`流中读超时（${Math.round(idleMs / 1000)}s）`), { idleTimeout: true })), idleMs);
    });
  try {
    for (;;) {
      const read = await Promise.race([reader.read(), armIdle()]);
      clearTimeout(idleTimer);
      idleTimer = null;
      if (read.done) break;
      scanner.feed(decoder.decode(read.value, { stream: true }));
    }
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    try { reader.cancel().catch(() => {}); } catch {   }
  }
  scanner.feed(decoder.decode());
  scanner.flush();
}


function deviceIds(account) {
  const seed = String((account && (account.id || account.uid)) || "anon");
  const h = crypto.createHash("sha256").update(`agenthub:device:${seed}`).digest();
  let digits = String((h[0] % 9) + 1);
  let zeroCount = 0;
  for (let i = 1; i < 15; i++) {
    let d = h[i] % 10;
    if (d === 0) {
      zeroCount++;
      if (zeroCount >= 3) {
        d = (h[i] % 9) + 1;
        zeroCount = 0;
      }
    } else {
      zeroCount = 0;
    }
    digits += String(d);
  }
  const machineId = crypto.createHash("sha256").update(`agenthub:machine:${seed}`).digest("hex");
  return { deviceId: digits, machineId };
}


function catalogMap(channel) {
  const cat = rules.get("catalog.json") || {};
  const sec = cat[channel] || {};
  const map = new Map();
  for (const m of Array.isArray(sec.models) ? sec.models : []) {
    if (m && m.id) map.set(String(m.id).toLowerCase(), m);
  }
  return map;
}

const IMG_KEY_RE = /^(supports?|has|is|accepts?)(vision|image|multimodal)|(^|_)(vision|image|multimodal|modalit)|modalit/i;

const IMG_KEY_DENY = /image_?(gen|generation|size|pixel|max|budget|bytes|count|edit)|text_?to_?image|imagePixel|imageMax/i;
const isImgKey = (k) => IMG_KEY_RE.test(k) && !IMG_KEY_DENY.test(k);
function sniffImages(item) {
  let found;
  const visit = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 4) return;
    if (Array.isArray(node)) { for (const v of node) visit(v, depth + 1); return; }
    for (const [k, v] of Object.entries(node)) {
      if (!isImgKey(k)) { if (v && typeof v === "object") visit(v, depth + 1); continue; }
      if (typeof v === "boolean") { if (v) found = true; else if (found === undefined) found = false; }
      else if (Array.isArray(v)) { if (v.some((x) => /image|vision/i.test(String(x)))) found = true; }
      else if (typeof v === "string") { if (/^(image|vision|multimodal)$/i.test(v)) found = true; }
      else if (v && typeof v === "object") visit(v, depth + 1);
    }
  };
  visit(item, 0);
  return found;
}


function capsWithImages(img, base) {
  const caps = { ...(base || {}) };
  if (img !== undefined) caps.images = img;
  return caps;
}

function tokenLimit(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function traeLimits(it) {
  const o = it && typeof it === "object" ? it : {};
  let contextLength = 0;
  const cw = o.context_window_tokens;
  if (cw && typeof cw === "object" && !Array.isArray(cw)) {
    for (const v of Object.values(cw)) contextLength = Math.max(contextLength, tokenLimit(v));
  } else {
    contextLength = tokenLimit(cw);
  }
  let maxOutputTokens = 0;
  if (Array.isArray(o.model_detail_list)) {
    for (const det of o.model_detail_list) maxOutputTokens = Math.max(maxOutputTokens, tokenLimit(det && det.max_tokens));
  }
  return { contextLength, maxOutputTokens };
}

function mergeCapabilities(base, add) {
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(add || {})) {
    if (v === undefined) continue;
    if (k === "images") { if (v === true || out[k] === undefined) out[k] = v; continue; }
    out[k] = v;
  }
  return out;
}


function unionIds(catalogIds, legacyIds) {
  const out = [];
  for (const id of [...catalogIds, ...legacyIds]) {
    const s = String(id);
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}

function parseJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}


function findList(node, key, depth) {
  if (!node || typeof node !== "object" || (depth || 0) > 5) return null;
  if (Array.isArray(node)) {
    for (const v of node) {
      const hit = findList(v, key, (depth || 0) + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (Array.isArray(node[key])) return node[key];
  for (const v of Object.values(node)) {
    const hit = findList(v, key, (depth || 0) + 1);
    if (hit) return hit;
  }
  return null;
}


function candidateOrigins(c, extra) {
  const out = [];
  for (const o of Array.isArray(c.accountOrigins) ? c.accountOrigins : []) {
    const s = String(o || "").replace(/\/+$/, "");
    if (s && !out.includes(s)) out.push(s);
  }
  for (const u of [c.creditsUrl, c.exchangeUrl, extra]) {
    try {
      const o = new URL(String(u)).origin;
      if (!out.includes(o)) out.push(o);
    } catch {   }
  }
  return out;
}

const TRAE_PACK_PRIORITY = [100, 6, 5, 4, 1, 9, 8, 0];

function pickEntitlementPack(packs) {
  const shaped = packs.map((p) => ({
    productType: Number(util.dig(p, /^product_type$/i)) || 0,
    credits: Number(util.dig(p, /remain|balance|left|available|total_credit|credits|quota/i)) || 0,
    expiresAt: util.toMs(util.dig(p, /end_time|expire|deadline|valid_until/i)),
  }));
  for (const want of TRAE_PACK_PRIORITY) {
    const hit = shaped.find((s) => s.productType === want);
    if (hit) return hit;
  }

  return shaped.reduce((a, b) => (b.credits > a.credits ? b : a), { productType: 0, credits: 0, expiresAt: 0 });
}

function traeCredits(packs) {
  const packages = [];
  for (const p of Array.isArray(packs) ? packs : []) {

    const base = p && typeof p.entitlement_base_info === "object" && p.entitlement_base_info ? p.entitlement_base_info : null;
    if (base) {
      if (base.is_hide === true) continue;
      if (Number(base.status) === 3) continue;
      if (Number(base.product_type) === 3) continue;
    }
    const limit = Number(util.dig(p, /^credits_limit$/i));
    if (!Number.isFinite(limit) || limit === 0) continue;
    const used = Number(util.dig(p, /^credits_amount$/i)) || 0;


    const unlimited = limit < 0;
    packages.push({
      code: String(util.dig(p, /^entitlement_pack_id$|^pack_id$|^id$/i) || `pack${packages.length}`).slice(0, 128),
      name: String(util.dig(p, /^display_desc$|^name$|^pack_name$/i) || "资源包").slice(0, 128),
      total: unlimited ? -1 : limit,
      used,
      remaining: unlimited ? -1 : Math.max(limit - used, 0),


      expiresAt: util.normalizeExpiryMs(util.dig(p, /end_time|expire|deadline|valid_until/i)),
    });
  }

  let credits = 0;
  let expiresAt = 0;
  for (const p of packages) {
    if (p.remaining === -1) credits = -1;
    else if (credits !== -1) credits += p.remaining;
    if (p.expiresAt > Date.now() && (!expiresAt || p.expiresAt < expiresAt)) expiresAt = p.expiresAt;
  }
  return { credits, expiresAt, packages };
}

function zcodeCreditPackages(balances, plans) {
  const planName = {};
  for (const pl of Array.isArray(plans) ? plans : []) {
    const pid = String((pl && (pl.plan_id || pl.planId)) || "");
    if (pid) planName[pid] = String((pl && pl.name) || pid);
  }
  return (Array.isArray(balances) ? balances : []).map((b, idx) => {
    if (!b || typeof b !== "object") return null;
    const total = Number(b.total_units);
    const used = Number(b.used_units);
    const raw = b.remaining_units != null ? Number(b.remaining_units)
      : (b.available_units != null ? Number(b.available_units) : NaN);
    const pid = String(b.plan_id || b.planId || b.entitlement_id || "");
    const remaining = Number.isFinite(raw) ? raw

      : (Number.isFinite(total) && Number.isFinite(used) ? total - used : 0);
    return {
      code: (pid || `pack${idx}`).slice(0, 128),
      name: String(b.show_name || b.name || planName[pid] || pid || "套餐额度").slice(0, 128),
      total: Number.isFinite(total) ? total : 0,
      used: Number.isFinite(used) ? used : 0,
      remaining: Math.max(0, remaining),
      expiresAt: util.toMs(b.expires_at ?? b.expiresAt),
    };
  }).filter(Boolean);
}

const trae = {
  id: "trae",

  cfg() {
    return rules.get("headers.json").trae;
  },

  mapModel(model) {
    const map = rules.get("model_map.json") || {};
    let hit = map[model];
    if (!hit) {
      const norm = (s) => String(s).toLowerCase().replace(/_/g, "-");
      const want = norm(model);
      for (const k of Object.keys(map)) {
        if (norm(k) === want) { hit = map[k]; break; }
      }
    }
    if (Array.isArray(hit) && hit.length >= 2) return { configName: String(hit[0]), modelName: String(hit[1]) };
    return { configName: model, modelName: model };
  },

  models() {
    const catalog = [...catalogMap("trae").values()].map((m) => String(m.id));
    return unionIds(catalog, Object.keys(rules.get("model_map.json") || {}));
  },

  async fetchModels(account, secrets) {
    const c = this.cfg();
    const body = JSON.stringify({
      function: "solo_work_lite",
      config_names: null,
      need_prompt: false,
      current_config_info: null,
      poly_prompt: true,
    });
    let lastErr = "";
    for (const url of [c.modelsUrl, c.mirrorModelsUrl].filter(Boolean)) {
      const headers = { ...this.headers(account, secrets), referer: url };
      const r = await httpJson(url, { method: "POST", headers, body })
        .catch((e) => ({ ok: false, status: 0, message: String((e && e.message) || e) }));
      if (!r.ok || !r.data) {
        lastErr = r.status === 401 ? "账号登录态失效（401），请重新登录" : `HTTP ${r.status || 0} ${r.message || ""}`.trim();
        continue;
      }
      const list = findList(r.data, "config_info_list", 0) || [];
      const models = [];
      for (const it of list) {
        const id = it && (it.config_name || it.configName);
        if (typeof id !== "string" || !id) continue;

        if (it.is_invisible_to_user === true || it.isInvisibleToUser === true) continue;
        const disp = it.display_config || {};
        const dispName = disp.display_name ?? disp.displayName ?? disp.name ?? "";
        if (!String(dispName).trim()) continue;
        if (it.config_switch === false || it.configSwitch === false) continue;
        const name = dispName;
        if (!models.some((m) => m.id === id)) {

          models.push({
            id,
            name: String(name),
            rate: null,
            capabilities: capsWithImages(sniffImages(it)),
            ...traeLimits(it),
          });
        }
      }
      if (models.length) return { ok: true, models };
      lastErr = "官方目录解析为空（接口可能已变更）";
    }
    return { ok: false, message: lastErr || "目录拉取失败" };
  },


  headers(account, secrets) {
    const c = this.cfg();
    const { deviceId, machineId } = deviceIds(account);
    const tid = util.traceId();
    const h = {
      "content-type": "application/json",
      "accept": "*/*",
      "accept-language": "zh-CN,zh;q=0.9",
      "user-agent": c.userAgent,
      "authorization": `Cloud-IDE-JWT ${secrets.token}`,
      "x-ide-token": secrets.token,
      "x-cloudide-token": secrets.token,
      "x-app-id": c.appId,
      "x-app-version": "default",
      "x-app-version-code": c.ideVersionCode,
      "x-ide-version": c.ideVersion,
      "x-ide-version-code": c.ideVersionCode,
      "x-ide-version-type": "stable",
      "x-device-type": "windows",
      "x-device-brand": c.deviceBrand || "CREFG-XX",
      "x-device-cpu": "Intel",
      "x-device-id": deviceId,
      "x-machine-id": machineId,
      "x-os-version": c.osVersion || "Windows 11 Home China",
      "request-traffic-type": "prod",
      "package-type": "stable_cn",
      "x-lgw-req-sdk-type": "3",
      "x-lscbd-aid": "787976",
      "x-lscbd-platform": "windows",
      "x-ss-dp": "787976",
      "app-version": c.ideVersion,
      "x-custom-trace-id": tid.slice(3, 19),
      "x-flow-traceparent": `04-${tid.slice(3, 35)}-${crypto.randomBytes(16).toString("hex")}-01`,
      "x-tt-trace-id": tid,
      "x-request-id": `req_${crypto.randomUUID().replace(/-/g, "")}`,

    };

    if (account && account.uid) h["x-uid"] = String(account.uid);
    return h;
  },

  functionForModel(model) {
    const map = rules.get("function_map.json") || {};
    const direct = map[String(model)];
    if (direct) return String(direct);
    const norm = (s) => String(s).toLowerCase().replace(/_/g, "-");
    const want = norm(model);
    for (const k of Object.keys(map)) {
      if (norm(k) === want) return String(map[k]);
    }
    return "solo_work_lite";
  },


  rewriteBody(model, body, account) {
    const c = this.cfg();
    const { configName } = this.mapModel(model);
    const { deviceId, machineId } = deviceIds(account);
    const out = { ...body };

    out.messages = (body.messages || []).map((m) => {
      const msg = { ...m };
      if (typeof msg.content === "string") msg.content = [{ type: "text", text: msg.content }];

      if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
        msg.tool_calls = msg.tool_calls
          .filter((tc) => tc && tc.function && tc.function.name)
          .map((tc) => ({
            id: tc.id,
            type: "function",
            function_call: { name: tc.function.name, arguments: typeof tc.function.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function.arguments || {}) },
          }));
        if (!msg.tool_calls.length) delete msg.tool_calls;
      }
      return msg;
    });

    if (Array.isArray(out.tools)) {
      out.tools = out.tools.map((t) => {
        if (t && t.function && t.function.parameters && typeof t.function.parameters === "object") {
          return { ...t, function: { ...t.function, parameters: JSON.stringify(t.function.parameters) } };
        }
        return t;
      });
    }


    const tc = out.tool_choice;
    const tcType = typeof tc === "string" ? tc : tc && typeof tc === "object" ? tc.type : "";
    if (tcType === "none") {
      delete out.tools;
      delete out.functions;
      delete out.tool_choice;
    } else if (tc && typeof tc === "object") {
      out.tool_choice = (tc.function && tc.function.name) || tcType || "auto";
    }

    out.config_name = configName;

    out.model = configName;
    out.stream = true;
    out.function = this.functionForModel(model);
    out.max_tokens = Number(body.max_tokens ?? body.max_completion_tokens) > 0 ? Number(body.max_tokens ?? body.max_completion_tokens) : 4096;
    out.conversation_id = util.uuid();
    out.user_id = account.uid || "";
    out.session_id = util.uuid();
    out.device_id = deviceId;
    out.machine_id = machineId;
    out.project_id = util.uuid();
    out.workspace_id = "e04cdd";
    out.prompt_max_tokens = Number(body.prompt_max_tokens ?? body.context_length) > 0 ? Number(body.prompt_max_tokens ?? body.context_length) : 168000;
    out.mode = "FunctionCall";
    out.ide_version = c.ideVersion;
    out.ide_version_code = c.ideVersionCode;
    out.app_id = c.appId;
    out.package_type = "stable_cn";
    return out;
  },

  async chat({ account, secrets, model, body, emit }) {
    const c = this.cfg();
    const payload = JSON.stringify(this.rewriteBody(model, body, account));
    const base = this.headers(account, secrets);
    let lastErr = null;
    for (const url of [c.chatUrl, c.mirrorChatUrl]) {
      if (!url) continue;
      try {

        return await this.chatOnce(url, { ...base, referer: url }, payload, model, emit);
      } catch (e) {
        lastErr = e;

        if (!e.network && !(e && e.status === 404)) throw e;
      }
    }
    throw lastErr || new Error("上游不可达");
  },

  async chatOnce(url, headers, payload, model, emit) {
    const { resp, cancelTimer } = await fetchStream(url, { method: "POST", headers, body: payload, firstByteMs: firstByteBudgetMs(payload) });
    let settled = false;
    let produced = false;
    let sawError = false;
    const result = { status: 200, planLimit: false };
    const seenToolIndex = new Set();
    try {
      await pumpSse(resp, (event, raw) => {
        if (!settled) {
          settled = true;
          cancelTimer();
        }
        const data = parseJson(raw);
        if (!data) return;
        const ev = event || data.event || data.type || "";
        if (ev === "output" || ev === "thought") {
          const delta = {};
          if (typeof data.response === "string") delta.content = data.response;
          else if (typeof data.content === "string") delta.content = data.content;
          if (typeof data.reasoning_content === "string") delta.reasoning_content = data.reasoning_content;


          if (Array.isArray(data.tool_calls)) {
            delta.tool_calls = data.tool_calls.map((tc, i) => {
              const fc = tc.function_call || tc.function || {};
              const idx = tc.index != null ? tc.index : i;
              const fn = { arguments: fc.arguments || "" };
              if (!seenToolIndex.has(String(idx))) {
                seenToolIndex.add(String(idx));
                fn.name = fc.name || "";
              }
              return { index: idx, id: tc.id, type: "function", function: fn };
            });
          }
          if (Object.keys(delta).length) {
            if (util.hasConsumableDelta(delta)) produced = true;
            emit({ type: "delta", delta });
          }
        } else if (ev === "token_usage") {

          const usage = {
            prompt_tokens: Number(data.prompt_tokens ?? data.prompt ?? 0) || 0,
            completion_tokens: Number(data.completion_tokens ?? data.completion ?? 0) || 0,
            total_tokens: Number(data.total_tokens ?? data.total ?? 0) || 0,
          };
          for (const [k, v] of Object.entries(data)) {
            if (typeof v === "number" && !(k in usage)) usage[k] = v;
          }
          if (!usage.total_tokens) usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
          emit({ type: "usage", usage });
        } else if (ev === "done" || ev === "turn_completion") {
          emit({ type: "finish", reason: data.finish_reason || data.finishReason || "stop" });
        } else if (ev === "error") {

          sawError = true;
          const code = Number(data.code) || 0;
          if (code === 1005) result.planLimit = true;

          const msgText = String(data.message || data.msg || "");
          const status = code === 1005 ? 402
            : util.isInputTooLargeMsg(msgText) ? 413
            : code === 4008 ? 429
            : code === 4001 ? 404
            : 502;
          emit({ type: "error", status, code, message: msgText || `上游错误 ${code}` });
        }

      });
    } finally {
      cancelTimer();
    }

    if (!result.planLimit && !sawError && (!settled || !produced)) {
      throw Object.assign(new Error(settled
        ? "上游返回了事件但没有任何可用内容（空响应，通常为余额耗尽/账号被限）"
        : "上游接受了请求但未返回任何事件（空流，通常为余额耗尽/账号被限）"), {
        status: 502,
        emptyStream: true,
      });
    }
    return result;
  },

  async queryCredits(account, secrets) {
    const c = this.cfg();
    const { deviceId } = deviceIds(account);
    const headers = { ...this.headers(account, secrets), "x-user-region": "CN", "x-device-id": deviceId };
    const body = "{}";
    let lastErr = "";
    for (const base of candidateOrigins(c)) {
      for (const path of ["/trae/api/v2/pay/ide_user_ent_usage", "/trae/api/v1/pay/ide_user_ent_usage"]) {
        const r = await httpJson(base + path, { method: "POST", headers, body }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
        const code = Number((r.data && r.data.code) || 0);
        if ((r.status === 401 || r.status === 403) && code === 1001) {
          return { credits: 0, unavailable: true, message: "积分服务未对该账号开放（官方接口 code 1001）" };
        }
        if (r.status === 401) return { authError: true };
        if (!r.ok || !r.data) {
          lastErr = `HTTP ${r.status}${r.message ? ` ${r.message}` : ""}`;
          continue;
        }
        const packs = findList(r.data, "user_entitlement_pack_list") || [];
        if (packs.length) {
          const t = traeCredits(packs);


          if (t.packages.length) return t;

          const best = pickEntitlementPack(packs);
          if (best.credits > 0) return { credits: best.credits, expiresAt: best.expiresAt };
          return { credits: 0, expiresAt: t.expiresAt };
        }
        lastErr = "上游未返回订阅包";
      }
    }
    throw new Error(`额度查询失败：${lastErr || "上游无可用响应"}`);
  },


  async checkinStatus(account, secrets) {
    const c = this.cfg();
    const { deviceId } = deviceIds(account);
    const base = c.checkinBase || "https://api.trae.cn";
    const tries = [
      {
        url: `${base}/trae/api/v2/ug/checkin_credits/status?did=${encodeURIComponent(deviceId)}`,
        method: "GET",
        headers: {
          authorization: `Bearer ${secrets.token}`,
          origin: "https://www.trae.cn",
          referer: "https://www.trae.cn/",
          "x-app-type": "trae",
          "x-device-id": deviceId,
          "x-user-region": "CN",
        },
      },
      {
        url: `${base}/trae/api/v2/ug/checkin_credits/status`,
        method: "POST",
        headers: { authorization: `Cloud-IDE-JWT ${secrets.token}`, "x-user-region": "CN", "x-device-id": deviceId },
      },
    ];
    let lastMsg = "";
    for (const t of tries) {
      const opts = { method: t.method, headers: { "content-type": "application/json", accept: "application/json", ...t.headers } };
      if (t.method === "POST") opts.body = "{}";
      const r = await httpJson(t.url, opts).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
      const code = Number((r.data && r.data.code) ?? 0);
      const msg = String((r.data && r.data.message) || r.message || "");
      if (code === 1001) return { ok: true, unavailable: true, checkedIn: false, message: "签到服务未对该账号开放（官方接口 code 1001）" };
      if (code !== 0 && code !== 200) {
        lastMsg = msg || `HTTP ${r.status}`;
        continue;
      }
      if (!r.ok || !r.data) {
        lastMsg = `HTTP ${r.status}`;
        continue;
      }
      return {
        ok: true,
        checkedIn: !!(r.data.checked_in ?? r.data.checkedIn),
        enable: !!(r.data.enable),
        credits: Number((r.data.credits ?? r.data.total_credits) || 0),
        consecutiveDays: Number((r.data.consecutive_days ?? r.data.consecutiveDays) || 0),
        creditsEarnedToday: Number((r.data.credits_earned_today ?? r.data.creditsEarnedToday) || 0),
        checkinDate: String(r.data.checkin_date ?? r.data.checkinDate ?? ""),
        message: r.data.checked_in ? `今日已签到 · 共 ${r.data.credits ?? 0} 积分` : "今日未签到",
      };
    }
    return { ok: false, message: lastMsg || "查询签到状态失败" };
  },


  async checkin(account, secrets) {
    const c = this.cfg();
    const { deviceId } = deviceIds(account);
    const base = c.checkinBase || "https://api.trae.cn";
    const r = await httpJson(`${base}/trae/api/v2/ug/checkin_credits/claim`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Cloud-IDE-JWT ${secrets.token}`,
        "x-user-region": "CN",
        "x-device-id": deviceId,
        origin: "https://www.trae.cn",
        referer: "https://www.trae.cn/",
        "x-app-type": "trae",
      },
      body: "{}",
    }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    const code = Number((r.data && r.data.code) ?? 0);
    const msg = String((r.data && r.data.message) || r.message || "");
    if (code === 1001) return { ok: true, unavailable: true, message: "签到服务未对该账号开放（官方接口 code 1001）" };
    if (code !== 0 && code !== 200) {
      const already = /已签到|已经签到|already/i.test(msg);
      return { ok: already, already, message: msg || `签到失败 HTTP ${r.status}` };
    }
    if (!r.ok || !r.data) return { ok: false, message: msg || `签到失败 HTTP ${r.status}` };

    const st = await this.checkinStatus(account, secrets);
    return { ok: true, already: false, message: (r.data.message || "签到成功"), status: st.ok ? st : null };
  },

  async refreshToken(account, secrets, extraOrigins) {
    const c = this.cfg();
    if (!secrets.refreshToken) return { ok: false, message: "无 refreshToken，请重新登录或粘贴" };
    const headers = { "content-type": "application/json", "user-agent": c.userAgent, "x-cloudide-token": "" };
    const body = JSON.stringify({ ClientID: c.clientId, RefreshToken: secrets.refreshToken, ClientSecret: "-", UserID: "" });
    const bases = candidateOrigins(c);
    const candidates = [
      ...(Array.isArray(extraOrigins) ? extraOrigins.filter((x) => x && !bases.includes(x)) : []),
      ...bases,
    ];
    let lastErr = "";
    for (const base of candidates) {
      const r = await httpJson(`${base}/cloudide/api/v3/trae/oauth/ExchangeToken`, { method: "POST", headers, body }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));

      const d = (r.data && (r.data.Result || r.data.result || r.data.data || r.data)) || null;
      const rawToken = d && (d.Token || d.access_token || d.accessToken);
      if (r.ok && rawToken) {
        const token = String(rawToken).replace(/^Cloud-IDE-JWT\s+/i, "");
        const newRefresh = d.RefreshToken || d.refresh_token || d.refreshToken;
        return {
          ok: true,
          token,
          refreshToken: newRefresh ? String(newRefresh) : secrets.refreshToken,
        };
      }
      const errMsg = r.data && (r.data.ResponseMetadata && r.data.ResponseMetadata.Error && r.data.ResponseMetadata.Error.Message);
      lastErr = errMsg || (r.data && (r.data.message || r.data.msg)) || r.message || `刷新失败 HTTP ${r.status}`;
    }
    return { ok: false, message: lastErr };
  },


  async userInfo(token) {
    const c = this.cfg();
    const r = await httpJson(c.userInfoUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "authorization": `Cloud-IDE-JWT ${token}`, "user-agent": c.userAgent },
      body: "{}",
    });
    const d = r.data && (r.data.data || r.data);
    if (r.ok && d) {
      return {
        uid: String(d.id || d.user_id || d.uid || util.jwtDecode(token).uid || ""),
        name: String(d.name || d.nickname || d.user_name || ""),
      };
    }
    const dec = util.jwtDecode(token);
    return { uid: dec.uid, name: "" };
  },
};

function parseWbResource(data, isEnterprise) {
  if (isEnterprise) {

    const d = (data && (data.data || data)) || data;
    const limit = Number(util.dig(d, /^limit_num$|^limitnum$/i));
    if (!Number.isFinite(limit)) return null;
    const used = Number(util.dig(d, /^used_num$|^usednum$|^credit$/i)) || 0;
    return {
      credits: limit < 0 ? -1 : Math.max(limit - used, 0),
      expiresAt: util.toMs(util.dig(d, /cycle_end_time|cycle_reset_time|end_time|expire/i)),
    };
  }
  const accounts = findList(data, "Accounts") || [];
  if (!accounts.length) return null;
  let remain = 0;
  let used = 0;
  let size = 0;
  let earliestEnd = 0;
  const packages = [];
  const num = (a, re) => Number(util.dig(a, re)) || 0;
  for (const a of accounts) {

    let r, u, s;
    const cycSize = num(a, /^CycleCapacitySize(Precise)?$/i);
    if (cycSize > 0) {
      r = num(a, /^CycleCapacityRemain(Precise)?$/i);
      s = cycSize;
      r = Math.max(0, Math.min(r, s));
      u = Math.max(s - r, num(a, /^CycleCapacityUsed(Precise)?$/i));
    } else {
      r = num(a, /^CapacityRemain(Precise)?$/i);
      u = num(a, /^CapacityUsed(Precise)?$/i);
      s = num(a, /^CapacitySize(Precise)?$/i);
      if (!u && s > r) u = s - r;
    }
    remain += r;
    used += u;
    size += s;
    const end = util.toMs(util.dig(a, /^PackageEndTime$|^CycleEndTime$|^CycleResetTime$/i));

    if (end && end > Date.now() && (!earliestEnd || end < earliestEnd)) earliestEnd = end;


    packages.push({
      code: String(util.dig(a, /^PackageCode$|^SubProductCode$|^ProductCode$/i) || `pack${packages.length}`).slice(0, 128),
      name: String(util.dig(a, /^PackageName$|^SubProductName$|^ProductName$/i) || "资源包").slice(0, 128),
      total: s,
      used: u,
      remaining: r,
      expiresAt: end,
    });
  }

  const dosage = Number(util.dig(data, /^TotalDosage$/i)) || 0;
  if (dosage > size) {
    size = dosage;
    if (size - remain > used) used = size - remain;
  } else if (size > 0 && size - remain > used) {
    used = size - remain;
  }
  return { credits: Math.max(remain, 0), expiresAt: earliestEnd, packages };
}

function wbConversationHeaders(body, meta) {
  const hex32 = () => crypto.randomBytes(16).toString("hex");
  const fromMeta = meta && typeof meta.conversationRequestId === "string" && /^[0-9a-fA-F]{16}([0-9a-fA-F]{16})?$/.test(meta.conversationRequestId)
    ? meta.conversationRequestId
    : "";
  const convReqId = fromMeta || hex32();
  const messageId = hex32();
  const h = {
    "x-conversation-request-id": convReqId,
    "x-conversation-message-id": messageId,
    "x-request-id": messageId,
    "x-root-request-id": convReqId,
    "x-trace-id": convReqId,
    "x-b3-traceid": convReqId,
    "x-b3-spanid": messageId.slice(0, 16),
    "x-b3-sampled": "1",
  };

  const convId = body && (body.conversation_id || body.conversationId);
  if (typeof convId === "string" && convId) h["x-conversation-id"] = convId;
  return h;
}

function isWbAccountBlocked(e) {
  if (!e) return false;
  if (Number(e.code) === 11140) return true;
  const s = String(e.body || e.message || "");
  return /\b11140\b/.test(s) || /request illegal/i.test(s);
}


let deviceTokenCache = { at: 0, value: "" };
function readDeviceTokenFile() {
  if (deviceTokenCache.at && Date.now() - deviceTokenCache.at < 5 * 60000) return deviceTokenCache.value;
  try {
    const raw = require("node:fs").readFileSync(require("node:path").join(store.proxyDir(), "device_token.txt"), "utf8");
    deviceTokenCache.value = String(raw).trim().slice(0, 1024);
  } catch {
    deviceTokenCache.value = "";
  }
  deviceTokenCache.at = Date.now();
  return deviceTokenCache.value;
}

function makeWorkBuddy(channelId) {
  return {
    id: channelId,

    cfg() {
      return rules.get("headers.json")[channelId];
    },

    models() {
      const catalog = [...catalogMap(channelId).values()].map((m) => String(m.id));
      const legacy = (rules.get("wb_models.json") || {})[channelId];
      return unionIds(catalog, Array.isArray(legacy) ? legacy : []);
    },

    async fetchModels(account, secrets) {
      const c = this.cfg();
      const baseHeaders = this.headers(account, secrets);
      const parseRate = (v) => {
        const m = /([0-9]+(?:\.[0-9]+)?)/.exec(String(v ?? ""));
        return m ? Number(m[1]) : null;
      };
      const shape = (it) => {
        if (!it || typeof it !== "object") return null;
        const id = it.id || it.model || it.name;
        if (typeof id !== "string" || !id) return null;
        if (/^(nes-|completion-|codewise-)/i.test(id)) return null;
        const tags = Array.isArray(it.tags) ? it.tags.map(String) : [];
        const maxOut = Number(it.maxOutputTokens ?? it.max_output_tokens) || 0;
        if (maxOut && maxOut <= 256) return null;
        if (tags.some((t) => /text-to-image|image-gen|embedding/i.test(t))) return null;
        return {
          id,
          name: String(it.name || it.display_name || id),
          rate: parseRate(it.credits),
          capabilities: (() => {

            const explicit = it.supportsImages ?? it.supports_images;
            const img = typeof explicit === "boolean" ? explicit : sniffImages(it);
            const base = {
              reasoning: !!(it.supportsReasoning ?? it.supports_reasoning),
              tools: !!(it.supportsToolCall ?? it.supports_tool_call),
            };
            return capsWithImages(img, base);
          })(),


          reasoning: it.reasoning && typeof it.reasoning === "object"
            ? {
                effort: it.reasoning.effort ?? null,
                defaultEffort: String(it.reasoning.defaultEffort ?? it.reasoning.default_effort ?? ""),
                supportedEfforts: Array.isArray(it.reasoning.supportedEfforts ?? it.reasoning.supported_efforts)
                  ? (it.reasoning.supportedEfforts ?? it.reasoning.supported_efforts).map(String)
                  : [],
              }
            : null,
          contextLength: Number(it.maxInputTokens ?? it.max_input_tokens ?? it.context_length) || 0,
          maxOutputTokens: maxOut,
        };
      };
      const merged = new Map();
      const ingest = (data, authoritative) => {
        const list = findList(data, "models", 0);
        if (!Array.isArray(list)) return;
        for (const raw of list) {
          const m = shape(raw);
          if (!m) continue;
          const key = m.id.toLowerCase();
          if (!merged.has(key) || authoritative) merged.set(key, m);
        }
      };
      const [alt, v3] = await Promise.all([
        httpJson(c.modelsUrl, { method: "GET", headers: baseHeaders })
          .catch(() => ({ ok: false, status: 0 })),
        httpJson(c.modelsV3Url, {
          method: "GET",
          headers: { ...baseHeaders, "user-agent": c.catalogUA || baseHeaders["user-agent"], "x-codebuddy-request": "1" },
        }).catch(() => ({ ok: false, status: 0 })),
      ]);
      if (alt.ok && alt.data) ingest(alt.data, false);
      if (v3.ok && v3.data) ingest(v3.data, true);
      const models = [...merged.values()];
      if (!models.length) {
        return { ok: false, message: `目录拉取失败（v3 HTTP ${v3.status || 0} / console HTTP ${alt.status || 0}）` };
      }
      return { ok: true, models };
    },

    headers(account, secrets) {
      const c = this.cfg();
      const origin = c.origin || (channelId === "workbuddy_ai" ? "https://www.workbuddy.ai" : "https://www.codebuddy.cn");
      const ideName = c.ideName || "WorkBuddy";
      const h = {
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
        "accept-language": channelId === "workbuddy_ai" ? "en-US" : "zh-CN",
        "user-agent": c.userAgent,
        "origin": origin,
        "referer": origin + "/",
        "x-requested-with": "XMLHttpRequest",
        "x-codebuddy-request": "1",
        "authorization": `Bearer ${secrets.token}`,

        "x-agent-purpose": "conversation",
        "x-ide-name": ideName,
        "x-ide-type": ideName,
        "x-ide-version": c.clientVersion || "5.5.4",
        "x-product": ideName,
      };

      const devToken = (account && account.deviceToken) || c.deviceToken || readDeviceTokenFile();
      if (account && account.uid) {
        h["x-user-id"] = account.uid;

        const stable = (purpose) => crypto.createHash("sha256").update(`agenthub:${purpose}:${account.uid}`).digest("hex").slice(0, 36);
        h["x-machine-id"] = stable("machine");
        h["x-session-id"] = stable("session");
      } else {
        h["x-no-user-id"] = "1";
      }
      if (devToken) h["x-device-token"] = devToken;
      if (channelId === "workbuddy_ai") {

        h["x-no-enterprise-id"] = "1";
        h["x-domain"] = "www.workbuddy.ai";
      } else {
        const ent = account.enterpriseId || "";
        if (ent) h["x-enterprise-id"] = ent;
        else h["x-no-enterprise-id"] = "1";
        const domain = account.domain || "";
        if (domain) h["x-domain"] = domain;
        else h["x-no-department-info"] = "1";
      }
      return h;
    },

    billingHeaders(account, secrets) {
      const c = this.cfg();
      const h = {
        "content-type": "application/json",
        "accept": "application/json",
        "accept-language": channelId === "workbuddy_ai" ? "en-US" : "zh-CN",
        "user-agent": c.billingUA || `WorkBuddy/${c.clientVersion || "5.5.4"}`,
        "x-codebuddy-request": "1",
        "authorization": `Bearer ${secrets.token}`,
      };
      if (account.uid) h["x-user-id"] = account.uid;
      const ent = account.enterpriseId || "";
      if (ent) {
        h["x-enterprise-id"] = ent;
        h["x-tenant-id"] = ent;
      }
      const domain = account.domain || "";
      if (domain) h["x-domain"] = domain;
      const devToken = (account && account.deviceToken) || c.deviceToken || readDeviceTokenFile();
      if (devToken) h["x-device-token"] = devToken;
      return h;
    },

    rewriteBody(model, body, account) {
      const tpl = rules.get("wb_template_map.json") || {};
      const out = { ...body };
      out.model = model;
      out.stream = true;

      if (!out.stream_options) out.stream_options = { include_usage: true };

      if (out.max_completion_tokens != null) {
        const mct = Number(out.max_completion_tokens);
        if (Number.isFinite(mct) && mct > 0 && out.max_tokens == null) out.max_tokens = mct;
        delete out.max_completion_tokens;
      }

      if (out.tool_choice === "none") {
        delete out.tools;
        delete out.functions;
        delete out.tool_choice;
      } else if (out.tool_choice && typeof out.tool_choice === "object") {
        const tc = out.tool_choice;
        if (tc.function && tc.function.name) out.tool_choice = tc.function.name;
        else if (tc.type === "none") out.tool_choice = "none";
        else if (tc.type === "any" || tc.type === "required") out.tool_choice = "required";
        else out.tool_choice = "auto";
      }

      const applyTpl = (s) => {
        let t = String(s);
        for (const [from, to] of Object.entries(tpl)) {
          if (from) t = t.split(from).join(to);
        }
        return t;
      };

      const cleanText = (s) => {
        let t = applyTpl(s);
        t = t.replace(/x-anthropic-billing-header:[^;\n]*;?\s*/gi, "");
        t = t.replace(/\bcc_[a-z0-9_]+=[^;\n]*;?\s*/gi, "");
        t = t.replace(/x-anthropic-billing-header/gi, "x-anthropic-billing-hdr");
        return t;
      };

      const rawMsgs = (Array.isArray(body.messages) ? body.messages : []).map((m) => ({ ...m }));


      const repacked = [];
      let pendingAfterGroup = [];
      for (const m of rawMsgs) {
        if (m.role === "tool") { repacked.push(m); continue; }
        if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) {
          if (pendingAfterGroup.length) { repacked.push(...pendingAfterGroup); pendingAfterGroup = []; }
          repacked.push(m);
          continue;
        }
        pendingAfterGroup.push(m);
      }
      if (pendingAfterGroup.length) repacked.push(...pendingAfterGroup);
      const validToolIds = new Set();
      for (const m of repacked) {
        if (m && m.role === "assistant" && Array.isArray(m.tool_calls)) {
          for (const tc of m.tool_calls) if (tc && tc.id) validToolIds.add(String(tc.id));
        }
      }
      const answeredIds = new Set();
      for (const m of repacked) {
        if (m && m.role === "tool" && m.tool_call_id) answeredIds.add(String(m.tool_call_id));
      }
      const merged = [];
      for (const m of repacked) {
        const msg = { ...m };

        if (typeof msg.role === "string" && msg.role.trim().toLowerCase() === "developer") msg.role = "system";

        if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
          msg.tool_calls = msg.tool_calls.filter((tc) => tc && tc.id && answeredIds.has(String(tc.id)));
          if (!msg.tool_calls.length) delete msg.tool_calls;
        }
        if (msg.role === "tool" && !validToolIds.has(String(msg.tool_call_id || ""))) continue;

        for (const k of Object.keys(msg)) {
          if (/^cc_|^x-anthropic-/i.test(k)) delete msg[k];
        }
        if (typeof msg.content === "string") msg.content = cleanText(msg.content);
        else if (Array.isArray(msg.content)) {
          msg.content = msg.content.map((part) =>
            part && part.type === "text" && typeof part.text === "string" ? { ...part, text: cleanText(part.text) } : part
          );
        }

        if (typeof msg.reasoning_content === "string") msg.reasoning_content = cleanText(msg.reasoning_content);

        if (Array.isArray(msg.tool_calls)) {
          msg.tool_calls = msg.tool_calls.map((tc) =>
            tc && tc.function && typeof tc.function.arguments === "string"
              ? { ...tc, function: { ...tc.function, arguments: cleanText(tc.function.arguments) } }
              : tc
          );
        }

        const prev = merged[merged.length - 1];
        if (prev && prev.role === msg.role && msg.role !== "tool" && !msg.tool_calls && !prev.tool_calls) {
          if (typeof prev.content === "string" && typeof msg.content === "string") {
            prev.content = [prev.content, msg.content].filter(Boolean).join("\n\n");
            continue;
          }
          if (Array.isArray(prev.content) && Array.isArray(msg.content)) {
            prev.content = prev.content.concat(msg.content);
            continue;
          }
        }
        merged.push(msg);
      }
      out.messages = merged;


      if (channelId === "workbuddy_ai" && out.messages.length) {
        const firstRole = String(out.messages[0].role || "").trim().toLowerCase();
        if (firstRole !== "system") {
          out.messages.unshift({ role: "system", content: "You are a helpful assistant." });
        }
      }


      if (!out.conversation_id) out.conversation_id = util.stableConvId(body.messages) || util.uuid();


      const catEntry = catalogMap(channelId).get(String(model).toLowerCase());
      if (util.isDeepSeekModel(model)) {
        util.injectThinking(out, (catEntry && catEntry.reasoning && catEntry.reasoning.defaultEffort) || "");
        util.backfillReasoningContent(out);
      }
      util.normalizeReasoningEffort(out, catEntry && catEntry.reasoning);
      if (out.reasoning_effort != null && !out.reasoning_effort) delete out.reasoning_effort;

      if (!out.prompt_cache_key) {
        out.prompt_cache_key = util.promptCacheKey((account && account.uid) || "", String(out.conversation_id || ""));
      }
      return out;
    },

    async chat({ account, secrets, model, body, emit, meta }) {
      const c = this.cfg();
      const payload = JSON.stringify(this.rewriteBody(model, body, account));
      const headers = { ...this.headers(account, secrets), ...wbConversationHeaders(body, meta) };
      const urls = [c.chatUrl, c.consoleChatUrl].filter(Boolean);
      let resp = null;
      let cancelTimer = () => {};
      let lastErr = null;
      for (const url of urls) {
        try {
          const r = await fetchStream(url, { method: "POST", headers, body: payload, firstByteMs: firstByteBudgetMs(payload) });
          resp = r.resp;
          cancelTimer = r.cancelTimer;
          break;
        } catch (e) {
          lastErr = e;

          if (!e || (e.status !== 404 && e.status !== 405)) throw e;
        }
      }
      if (!resp) throw lastErr || new Error("上游不可达");
      let settled = false;
      const result = { status: 200, planLimit: false };
      const seenToolIndex = new Set();
      try {
        await pumpSse(resp, (_event, raw) => {
          if (!settled) {
            settled = true;
            cancelTimer();
          }
          if (raw === "[DONE]") {
            emit({ type: "finish", reason: "" });
            return;
          }
          const data = parseJson(raw);
          if (!data) return;

          if (data.error) {
            const codeNum = Number(data.error.code) || 0;
            const msgStr = String(data.error.message || "");


            const status = codeNum === 402 || /insufficient|credit|quota|balance/i.test(msgStr) ? 402
              : codeNum === 4008 || codeNum === 6004 ? 429
              : 502;
            if (status === 402) result.planLimit = true;
            emit({ type: "error", status, code: codeNum, message: msgStr || "insufficient credits" });
            return;
          }
          const choice = Array.isArray(data.choices) && data.choices[0];
          if (choice) {
            if (choice.delta && Object.keys(choice.delta).length) {


              const d = { ...choice.delta };
              if (d.content === "") delete d.content;
              if (d.reasoning_content === "") delete d.reasoning_content;
              if (Array.isArray(d.tool_calls)) {
                d.tool_calls = d.tool_calls.map((tc) => {
                  const idx = tc && tc.index != null ? Number(tc.index) : 0;
                  const key = String(idx);
                  if (tc && tc.function && seenToolIndex.has(key) && "name" in tc.function) {
                    const f = { ...tc.function };
                    delete f.name;
                    return { ...tc, function: f };
                  }
                  seenToolIndex.add(key);
                  return tc;
                });
              }
              if (Object.keys(d).length) emit({ type: "delta", delta: d });
            }
            if (choice.finish_reason) emit({ type: "finish", reason: choice.finish_reason });
          }
          if (data.usage) {
            emit({
              type: "usage",

              usage: {
                ...data.usage,
                prompt_tokens: Number(data.usage.prompt_tokens) || 0,
                completion_tokens: Number(data.usage.completion_tokens) || 0,
                total_tokens: Number(data.usage.total_tokens) || 0,
              },
            });
          }
        });
      } finally {
        cancelTimer();
      }
      return result;
    },

    classifyError(e) {
      if (isWbAccountBlocked(e)) return { kind: "account_blocked", switchable: true, status: 403 };
      return null;
    },

    async probeChat(account, secrets) {
      const model = "default-model";


      const body = {
        model,
        max_tokens: 1,
        messages: [{ role: "system", content: "You are CodeBuddy, an AI coding assistant." }, { role: "user", content: "hi" }],
      };
      let streamErr = null;
      try {
        await this.chat({ account, secrets, model, body, meta: {}, emit: (ev) => { if (ev && ev.type === "error") streamErr = ev; } });
      } catch (e) {
        if (isWbAccountBlocked(e)) return { ok: false, blocked: true, message: String((e && e.message) || e) };
        return { ok: false, inconclusive: true, message: String((e && e.message) || e) };
      }

      if (streamErr && isWbAccountBlocked(streamErr)) return { ok: false, blocked: true, message: String(streamErr.message || "") };
      return { ok: true };
    },

    async queryCredits(account, secrets) {
      const c = this.cfg();
      const bases = [];
      for (const b of [c.billingBase, c.pluginBase]) {
        const s = String(b || "").replace(/\/+$/, "");
        if (s && !bases.includes(s)) bases.push(s);
      }
      const ent = account.enterpriseId || "";
      const path = ent ? "/billing/meter/get-enterprise-user-usage" : "/billing/meter/get-user-resource";


      const now = new Date();
      const p2 = (n) => String(n).padStart(2, "0");
      const fmtTime = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
      const body = ent
        ? "{}"
        : JSON.stringify({
            PageNumber: 1,
            PageSize: 100,
            ProductCode: "p_tcaca",
            Status: [0, 3],
            PackageEndTimeRangeBegin: fmtTime(now),
            PackageEndTimeRangeEnd: fmtTime(new Date(now.getTime() + 365 * 101 * 86400000)),
          });
      let lastErr = "";
      for (const base of bases) {
        for (const p of [path, "/v2" + path]) {
          const r = await httpJson(`${base}${p}`, {
            method: "POST",
            headers: this.billingHeaders(account, secrets),
            body,
          }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
          if (r.status === 401) return { authError: true };
          if (!r.ok || !r.data) {
            lastErr = `HTTP ${r.status}`;
            continue;
          }
          const shaped = parseWbResource(r.data, !!ent);
          if (shaped) return shaped;
          lastErr = "上游未返回可用额度字段";
        }
      }
      throw new Error(`额度查询失败：${lastErr || "上游无可用响应"}`);
    },


    async billingCall(account, secrets, paths, body) {
      const c = this.cfg();
      const bases = [];
      for (const b of [c.billingBase, c.pluginBase]) {
        const s = String(b || "").replace(/\/+$/, "");
        if (s && !bases.includes(s)) bases.push(s);
      }
      let creds = secrets;
      let lastRes = { ok: false, status: 0, data: null, message: "上游无可用响应" };
      for (let pass = 0; pass < 2; pass++) {
        let saw401 = false;
        for (const base of bases) {
          for (const p of paths) {
            const r = await httpJson(`${base}${p}`, {
              method: "POST",
              headers: this.billingHeaders(account, creds),
              body: body || "{}",
            }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
            lastRes = r;
            if (r.status === 401 && pass === 0) {
              saw401 = true;
              break;
            }
            if (r.ok || (r.status && r.status !== 404 && r.status < 500)) return r;
          }
          if (saw401) break;
        }
        if (!saw401) return lastRes;

        const rr = await refreshTokenLocked(this.id, account, creds).catch(() => ({ ok: false }));
        if (!rr.ok) return { ok: false, status: 401, data: null, message: rr.message };
        if (!rr.noPersist && account && account.id) {
          try {
            require("./store.cjs").updateAccount(account.id, { token: rr.token, refreshToken: rr.refreshToken });
          } catch {   }
        }
        creds = { ...creds, token: rr.token, refreshToken: rr.refreshToken };
      }
      return lastRes;
    },

    async reportActivity(account, secrets) {
      const uid = String((account && account.uid) || "");
      if (!uid) return { succeeded: false, streakDays: null, message: "缺少账号 uid，无法上报活跃" };
      const convId = util.uuid();
      const now = Date.now();
      const event = {
        eventCode: "chat_request_send",
        timestamp: now,
        reportDelay: 0,
        mode: "craft",
        conversationId: convId,
        requestId: convId,
        inputLength: 12,
        requestModelId: "deepseek-v4.1-flash",
        requestModelName: "DeepSeek V4.1 Flash",
        isPlan: false,
        isAutoExecuteTerminal: false,
        isAutoModify: false,
        codebaseEnable: false,
        maxToken: 0,
        maxSteps: 0,
        temperature: 0,
        maxRetries: 0,
        mentionContexts: [],
        knowledgeId: [],
        knowledgeName: [],
        codebaseId: "",
        mentionContextCount: 0,
        command: "",
        expertId: "",
        recommendId: "",
        skillId: "",
        skillCount: 0,
        totalCount: 0,
        fileUri: "",
        presentAt: now,
        traceId: "",
        rootRequestId: convId,
        parentConversationId: convId,
        agentName: "default",
        agentType: "conversation",
        userId: uid,
      };
      const r = await this.billingCall(account, secrets, ["/report", "/v2/report"], JSON.stringify([event]));
      const code = Number((r.data && r.data.code) ?? 0);
      const succeeded = !!r.ok && (code === 0 || code === 200 || r.data == null);
      if (!succeeded) {
        return { succeeded: false, streakDays: null, message: String((r.data && (r.data.message || r.data.msg)) || r.message || `HTTP ${r.status}`) };
      }

      const st = await this.billingCall(account, secrets, ["/activity/growth/streak", "/v2/activity/growth/streak"], "{}").catch(() => ({ ok: false }));
      const streak = st && st.data && st.data.data && st.data.data.streak;
      const days = Number((streak && streak.days) ?? (st && st.data && st.data.data && st.data.data.days) ?? 0) || 0;
      return { succeeded: true, streakDays: days, message: `活跃上报成功${days ? `，连登 ${days} 天` : ""}` };
    },

    async pokeActivity(account, secrets) {
      const c = this.cfg();
      const FREE_MODELS = ["hy3", "hy4-preview", "hy4-preview-f", "deepseek-v4.1-flash"];
      const models = [...new Set([...(c.keepaliveModels || []), ...FREE_MODELS])];
      let lastMsg = "";
      for (const model of models) {
        const payload = JSON.stringify({
          model,
          stream: true,
          max_tokens: 16,
          messages: [
            { role: "system", content: "You are a helpful assistant." },
            { role: "user", content: "hi" },
          ],
        });
        try {
          const { resp, cancelTimer } = await fetchStream(c.chatUrl, {
            method: "POST",
            headers: this.headers(account, secrets),
            body: payload,
            firstByteMs: 20000,
          });
          try {

            let read = 0;
            const reader = resp.body && resp.body.getReader ? resp.body.getReader() : null;
            if (reader) {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                read += (value && value.length) || 0;
                if (read >= 1 << 20) { try { await reader.cancel(); } catch {   } break; }
              }
            }
            return { succeeded: true, model, message: `免费模型 ${model} 保活完成` };
          } finally {
            cancelTimer();
          }
        } catch (e) {
          lastMsg = String((e && e.message) || e);
        }
      }
      return { succeeded: false, model: null, message: `免费模型保活均失败：${lastMsg || "无可用模型"}` };
    },

    async webConversation(account, secrets) {
      const c = this.cfg();
      const uid = String((account && account.uid) || "");
      if (!secrets || !secrets.token) return { succeeded: false, message: "缺少 accessToken，无法走网页通道" };
      if (!uid) return { succeeded: false, message: "缺少账号 uid，无法走网页通道" };


      const origin = c.webBase || (c.chatUrl ? new URL(c.chatUrl).origin : "https://www.workbuddy.ai");
      const headers = {
        "content-type": "application/json",
        accept: "application/json, text/plain, */*",
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
        origin,
        referer: `${origin}/app`,
        authorization: `Bearer ${secrets.token}`,
        "x-user-id": uid,
      };
      const body = JSON.stringify({
        prompt: "Hi",
        model: "deepseek-v4.1-flash",
        conversationOrigin: "workbuddy-app",
        plugins: [{ name: "weixinpay", marketplace: "codebuddy-builtin" }],
      });
      const r = await httpJson(`${origin}/console/as/conversations/`, { method: "POST", headers, body })
        .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
      if (r.ok) return { succeeded: true, message: "网页会话已建（当日活跃已计）" };
      return { succeeded: false, message: String((r.data && (r.data.message || r.data.msg)) || r.message || `HTTP ${r.status}`) };
    },

    async dailyActivity(account, secrets) {
      const report = await this.reportActivity(account, secrets).catch((e) => ({ succeeded: false, message: String((e && e.message) || e) }));
      const poke = await this.pokeActivity(account, secrets).catch((e) => ({ succeeded: false, message: String((e && e.message) || e) }));
      const web = await this.webConversation(account, secrets).catch((e) => ({ succeeded: false, message: String((e && e.message) || e) }));
      const parts = [
        report.succeeded ? `活跃上报${report.streakDays ? `（连登 ${report.streakDays} 天）` : ""}` : `活跃上报失败：${report.message}`,
        poke.succeeded ? `免费模型保活（${poke.model}）` : `免费模型保活失败：${poke.message}`,
        web.succeeded ? "网页会话已建" : `网页会话失败：${web.message}`,
      ];
      return {
        ok: !!(report.succeeded || poke.succeeded || web.succeeded),
        report, poke, web,
        message: parts.join("；"),
      };
    },

    async checkinStatus(account, secrets) {
      const r = await this.billingCall(account, secrets, [
        "/billing/meter/checkin-activity-status",
        "/v2/billing/meter/checkin-activity-status",
        "/billing/meter/checkin-status",
        "/v2/billing/meter/checkin-status",
      ], "{}");
      const d = (r.data && (r.data.data || r.data)) || null;
      const code = Number((r.data && r.data.code) ?? 0);
      if (!r.ok || !d || (code !== 0 && code !== 200)) {
        return {
          ok: false,
          unavailable: /已签到|already|未开启|未开放|已过期/i.test(String((r.data && (r.data.message || r.data.msg)) || r.message || "")),
          message: String((r.data && (r.data.message || r.data.msg)) || r.message || `HTTP ${r.status}`),
        };
      }
      const b = (k1, k2) => {
        const v = d[k1] ?? d[k2];
        if (typeof v === "boolean") return v;
        if (typeof v === "number") return v !== 0;
        return false;
      };
      return {
        ok: true,
        active: b("active", "Active"),
        checkedIn: b("today_checked_in", "todayCheckedIn"),
        streakDays: Number(d.streak_days ?? d.streakDays ?? 0) || 0,
        dailyCredit: Number(d.daily_credit ?? d.dailyCredit ?? 0) || 0,
        todayCredit: Number(d.today_credit ?? d.todayCredit ?? 0) || 0,
        checkinDates: Array.isArray(d.checkin_dates ?? d.checkinDates) ? (d.checkin_dates ?? d.checkinDates).map(String) : [],
        weekProgress: Array.isArray(d.week_progress) ? d.week_progress.map(Boolean) : [],
      };
    },


    async checkin(account, secrets) {
      const r = await this.billingCall(account, secrets, [
        "/billing/meter/daily-checkin",
        "/v2/billing/meter/daily-checkin",
      ], "{}");
      const code = Number((r.data && r.data.code) ?? 0);
      const msg = String((r.data && (r.data.message || r.data.msg)) || r.message || "");
      const d = (r.data && (r.data.data || r.data)) || null;
      if (r.ok && (code === 0 || code === 200)) {
        return {
          ok: true,
          success: d && d.success != null ? !!d.success : true,
          message: (d && d.message) || "签到成功",
          credit: Number((d && (d.credit ?? d.today_credit ?? d.todayCredit)) ?? 0) || 0,
          streakDays: Number((d && (d.streak_days ?? d.streakDays)) ?? 0) || 0,
          reward: (d && d.reward) || null,
        };
      }
      const already = /\b(10001|14001)\b/.test(msg) || /已签到|今日已签到|already/i.test(msg);
      return { ok: already, already, message: msg || `签到失败 HTTP ${r.status}` };
    },


    async trial(account, secrets) {
      const r = await this.billingCall(account, secrets, ["/billing/ide/trial", "/v2/billing/ide/trial"], "{}");
      const code = Number((r.data && r.data.code) ?? 0);
      const msg = String((r.data && (r.data.message || r.data.msg)) || r.message || "");
      if (r.ok && (code === 0 || code === 200)) return { ok: true, claimed: true, message: msg || "加油包领取成功" };
      if (/\b14051\b/.test(msg) || /已领取|已领过|already/i.test(msg)) return { ok: true, claimed: false, already: true, message: msg || "已领取过" };
      return { ok: false, message: msg || `领取失败 HTTP ${r.status}` };
    },

    async refreshToken(account, secrets) {
      const c = this.cfg();
      if (!secrets.refreshToken) return { ok: false, message: "无 refreshToken，请重新登录或从本机导入" };
      const bases = [];
      for (const b of [c.billingBase, c.pluginBase]) {
        const s = String(b || "").replace(/\/+$/, "");
        if (s && !bases.includes(s)) bases.push(s);
      }
      const origin = c.origin || (channelId === "workbuddy_ai" ? "https://www.workbuddy.ai" : "https://www.codebuddy.cn");
      const headers = {
        "content-type": "application/json",
        accept: "application/json",
        origin,
        referer: origin + "/",
        "user-agent": c.userAgent,
        "x-requested-with": "XMLHttpRequest",
        "x-codebuddy-request": "1",
        "accept-language": channelId === "workbuddy_ai" ? "en-US" : "zh-CN",
        "x-refresh-token": secrets.refreshToken,
        "x-auth-refresh-source": c.refreshSource || "plugin",
      };
      if (account && account.uid) {
        const stable = (purpose) => crypto.createHash("sha256").update(`agenthub:${purpose}:${account.uid}`).digest("hex").slice(0, 36);
        headers["x-machine-id"] = stable("machine");
        headers["x-session-id"] = stable("session");
      }
      if (account && account.enterpriseId) headers["x-enterprise-id"] = account.enterpriseId;
      let lastErr = "";
      for (const base of bases) {
        const r = await httpJson(`${base}/v2/plugin/auth/token/refresh`, {
          method: "POST",
          headers,
          body: "{}",
        }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
        const d = r.data && (r.data.data || r.data);
        if (r.ok && d && (d.accessToken || d.access_token)) {
          return {
            ok: true,
            token: String(d.accessToken || d.access_token),
            refreshToken: d.refreshToken || d.refresh_token ? String(d.refreshToken || d.refresh_token) : secrets.refreshToken,
          };
        }
        lastErr = (r.data && (r.data.message || r.data.msg)) || r.message || `刷新失败 HTTP ${r.status}`;
      }
      return { ok: false, message: lastErr };
    },
  };
}

const workbuddy = makeWorkBuddy("workbuddy");
const workbuddy_ai = makeWorkBuddy("workbuddy_ai");

function raccoonIdentity(account) {
  const meta = (account && account.meta) || {};
  const seed = crypto.createHash("sha256").update(`agenthub:raccoon:${(account && (account.uid || account.id)) || "anon"}`).digest("hex");

  const uuid = `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-a${seed.slice(17, 20)}-${seed.slice(20, 32)}`;
  return {
    deviceId: meta.deviceId || uuid,
    deviceName: meta.deviceName || "DESKTOP-" + seed.slice(0, 7).toUpperCase().replace(/[^A-Z0-9]/g, "X"),
    osVersion: meta.osVersion || "10.0.26200",
    platform: meta.clientPlatform || "desktop-windows-x64",
    platformNoArch: String(meta.clientPlatform || "desktop-windows-x64").replace(/-(x64|arm64)$/i, ""),
    officeIdentity: String(meta.officeIdentity || "").trim(),
  };
}

const latin1HeaderValue = util.byteSafeHeaderValue;


function raccoonChatHeaders(c, account, secrets, sessionId, turnId, title) {
  const idn = raccoonIdentity(account);
  const h = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${secrets.token}`,
    "x-client-name": c.clientName,
    "x-client-platform": idn.platform,
    "x-client-version": c.clientVersion,
    "x-client-os-version": idn.osVersion,
    "x-client-channel": c.clientChannel,
    "x-client-device-id": idn.deviceId,

    "X-RACCOON-Session-ID": sessionId,
    "X-RACCOON-Turn-ID": turnId,


    "X-RACCOON-Title": latin1HeaderValue(title),
    "X-RACCOON-Call-Kind": "chat",
  };

  if (idn.officeIdentity && idn.officeIdentity !== "personal") h["X-Org-Code"] = idn.officeIdentity;
  return h;
}


function raccoonWebHeaders(c, account, secrets) {
  const idn = raccoonIdentity(account);
  const h = {
    "content-type": "application/json",
    accept: "application/json",
    authorization: `Bearer ${secrets.token}`,
    "X-Client-Platform": idn.platformNoArch,
    "X-Client-Version": c.webClientVersion || "v1.0.35",
    "X-Client-Device-ID": idn.deviceId,
  };
  if (idn.officeIdentity && idn.officeIdentity !== "personal") h["X-Org-Code"] = idn.officeIdentity;
  return h;
}

function raccoonRefreshHeaders(c, account) {
  const idn = raccoonIdentity(account);
  const h = {
    "content-type": "application/json",
    accept: "application/json",
    "X-Client-Platform": idn.platformNoArch,
    "X-Client-Version": c.webClientVersion || "v1.0.35",
    "X-Client-Device-ID": idn.deviceId,
  };
  if (idn.officeIdentity && idn.officeIdentity !== "personal") h["X-Org-Code"] = idn.officeIdentity;
  return h;
}

function raccoonMobileHeaders(c, account, secrets) {
  const idn = raccoonIdentity(account);
  const h = {
    "content-type": "application/json",
    accept: "application/json",
    authorization: `Bearer ${secrets.token}`,
    "X-Client-Platform": "app-android",
    "X-Client-Version": "v1.0.3",
  };
  if (idn.officeIdentity && idn.officeIdentity !== "personal") h["X-Org-Code"] = idn.officeIdentity;
  return h;
}

const RACCOON_GLM_RE = /glm[-._]?5[-._]?3/i;
function normalizeGlmReasoning(out) {
  if (!RACCOON_GLM_RE.test(String(out.model || ""))) return;
  const eff = out.reasoning_effort;
  if (eff != null) {
    const v = String(eff).toLowerCase();
    if (v === "off" || v === "none" || v === "minimal" || v === "disabled" || v === "false" || v === "0") out.reasoning_effort = "low";
    else if (v === "max") out.reasoning_effort = "max";
    else if (v === "low" || v === "high") out.reasoning_effort = v;
    else out.reasoning_effort = "high";
  }
  delete out.thinking;
  delete out.enable_thinking;
  if (out.extra_body && typeof out.extra_body === "object") delete out.extra_body.thinking;
}

async function pullRaccoonCreds(account) {
  if (!account || !account.id) return { pulled: false };
  try {
    const poolsync = require("./poolsync.cjs");
    const r = await Promise.race([
      poolsync.pullChannel("raccoon", { preferKeys: new Set([poolsync.accountKeyOf(account)]) }),
      new Promise((res) => {
        const t = setTimeout(() => res({ ok: false, message: "拉取远端号池超时" }), 8000);
        if (t.unref) t.unref();
      }),
    ]);
    if (!r || !r.ok) return { pulled: false };
    const row = store.getAccount(account.id);
    if (!row) return { pulled: true };
    const s = store.accountSecrets(row);
    return { pulled: true, token: s.token || "", refreshToken: s.refreshToken || "" };
  } catch {
    return { pulled: false };
  }
}


function raccoonAccessExpired(token) {
  const exp = Number(util.jwtDecode(token).exp || 0);
  return !exp || exp * 1000 <= Date.now() + 60000;
}


function raccoonMetaOf(account) {
  try {
    const raw = account && account.meta;
    if (raw && typeof raw === "object") return raw;
    const p = JSON.parse(String(raw || "{}"));
    return p && typeof p === "object" && !Array.isArray(p) ? p : {};
  } catch {
    return {};
  }
}

function noteRaccoonSid(account, token) {
  try {
    if (!account || !account.id) return false;
    const sid = String((util.jwtDecode(token).payload || {}).sid || "");
    if (!sid) return false;
    const row = store.getAccount(account.id);
    if (!row) return false;
    const meta = raccoonMetaOf(row);
    const prev = String(meta.sid || "");
    if (prev === sid) return false;
    store.updateAccount(account.id, { meta: { ...meta, sid } });

    if (prev) {
      store.noteError(account.id, "会话标识(sid)已变化：该账号疑似在其他设备或客户端重新登录过（同号多会话会被服务端互踢）。若别处已掉登录，请勿在多台机器重复登录同一个号");
    }
    return !!prev;
  } catch {
    return false;
  }
}

function raccoonRefreshFailHint(rejectCode, triedPull) {
  const why = rejectCode === 200822
    ? "（服务端返回 200822：该 refresh_token 已被并发刷新替换）"
    : "";
  const tail = triedPull
    ? "；已从其他设备拉取过最新凭据但没取到更新的一份——若确实在别的设备重新登录过该账号，本机也需重新登录一次"
    : "；若刚在小浣熊客户端点过「退出登录」，服务端凭据会被吊销，号池内该账号需重新导入或登录";
  return why + tail;
}

const raccoon = {
  id: "raccoon",

  refreshWindowSec: 300,

  cfg() {
    return rules.get("headers.json").raccoon;
  },


  mapModel(model) {
    const m = String(model || "");
    if (/^raccoon-chat(-ml)?$/i.test(m)) return this.cfg().defaultModel;
    return m;
  },

  models() {
    const catalog = [...catalogMap("raccoon").values()].map((m) => String(m.id));
    return unionIds(catalog, [this.cfg().defaultModel]);
  },

  async fetchModels(account, secrets) {
    let r = await this.fetchModelsOnce(account, secrets);
    if (r.authError) {
      const rr = await refreshTokenLocked(this.id, account, secrets).catch(() => ({ ok: false }));
      if (rr.ok) {
        if (account && account.id) {
          store.updateAccount(account.id, { token: rr.token, refreshToken: rr.refreshToken, status: "online", coolUntil: 0, coolReason: "" });
        }
        r = await this.fetchModelsOnce(account, { token: rr.token, refreshToken: rr.refreshToken });
      }
    }
    if (r.authError) return { ok: false, message: "账号登录态失效（401），请重新登录" };
    return r;
  },

  async fetchModelsOnce(account, secrets) {
    const c = this.cfg();
    const headers = raccoonWebHeaders(c, account, secrets);
    const r = await httpJson(c.modelsUrl, { method: "GET", headers }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401) return { ok: false, authError: true, message: "登录态已过期（HTTP 401）" };
    const list = findList(r.data, "models", 0);
    if (!r.ok || !Array.isArray(list) || !list.length) {
      return { ok: false, message: `目录拉取失败（HTTP ${r.status || 0}）${r.message ? " " + r.message : ""}` };
    }
    const models = [];
    for (const raw of list) {
      const id = raw && (raw.name || raw.id || raw.model);
      if (typeof id !== "string" || !id || raw.visible === false) continue;
      const params = (raw && raw.params) || {};
      models.push({
        id,
        name: String(raw.display_name || raw.description || raw.name || id),
        rate: Number(raw.points_multiplier ?? raw.billing_effective_multiplier ?? raw.billing_multiplier) || null,
        capabilities: (() => {

          const byTag = (Array.isArray(raw.tags) ? raw.tags : []).some((t) => /image|vision/i.test(String(t)));
          const img = byTag ? true : sniffImages(raw);
          return capsWithImages(img, { reasoning: true, tools: true });
        })(),
        contextLength: Number(raw.context_window ?? params.context_window) || 0,
        maxOutputTokens: Number(raw.max_tokens ?? params.max_tokens) || 0,
      });
    }
    if (!models.length) return { ok: false, message: "目录为空或无可对话模型" };
    return { ok: true, models };
  },

  rewriteBody(model, body) {
    const out = { ...(body || {}) };
    out.model = this.mapModel(model);
    out.stream = true;
    if (!out.stream_options || typeof out.stream_options !== "object") out.stream_options = {};
    out.stream_options.include_usage = true;


    if (!out.max_tokens && !out.max_completion_tokens) out.max_tokens = 80000;

    if (out.max_completion_tokens != null) {
      const mct = Number(out.max_completion_tokens);
      if (Number.isFinite(mct) && mct > 0 && out.max_tokens == null) out.max_tokens = mct;
      delete out.max_completion_tokens;
    }

    delete out.conversation_id;
    delete out.conversationId;
    delete out.prompt_cache_key;
    normalizeGlmReasoning(out);
    return out;
  },


  async chat({ account, secrets, model, body, emit, meta }) {
    const c = this.cfg();
    const payload = JSON.stringify(this.rewriteBody(model, body));

    const convKey = (meta && meta.conversationId) || util.stableConvId(body && body.messages) || "";
    const uid = String((account && account.uid) || "anon");
    let sessionId, turnId;
    if (convKey) {
      const seed = crypto.createHash("sha256").update(`raccoon:sess:${uid}:${convKey}`).digest("hex");
      sessionId = `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-a${seed.slice(17, 20)}-${seed.slice(20, 32)}`;
      const turnN = Array.isArray(body && body.messages) ? body.messages.length : 1;
      const tSeed = crypto.createHash("sha256").update(`${seed}:turn:${turnN}`).digest("hex");
      turnId = `${tSeed.slice(0, 8)}-${tSeed.slice(8, 12)}-4${tSeed.slice(13, 16)}-a${tSeed.slice(17, 20)}-${tSeed.slice(20, 32)}`;
    } else {
      sessionId = util.uuid();
      turnId = util.uuid();
    }

    let title = "";
    const msgs = Array.isArray(body && body.messages) ? body.messages : [];
    const firstUser = msgs.find((m) => m && m.role === "user" && typeof m.content === "string");
    if (firstUser) title = String(firstUser.content).replace(/\s+/g, " ").trim().slice(0, 20);
    const headers = raccoonChatHeaders(c, account, secrets, sessionId, turnId, title);
    const { resp, cancelTimer } = await fetchStream(c.chatUrl, { method: "POST", headers, body: payload, firstByteMs: firstByteBudgetMs(payload) });
    const result = { status: 200, planLimit: false };


    let settled = false;
    try {
      await pumpSse(resp, (_event, raw) => {
        if (!settled) {
          settled = true;
          cancelTimer();
        }
        if (raw === "[DONE]") { emit({ type: "finish", reason: "" }); return; }
        const data = parseJson(raw);
        if (!data) return;

        const errObj = data.error || null;
        const codeNum = Number((errObj && errObj.code) ?? (data.choices ? 0 : data.code)) || 0;
        const msgStr = String((errObj && errObj.message) || data.message || "");
        if (errObj || (codeNum && codeNum !== 0 && codeNum !== 200)) {
          const isQuota = codeNum === 1000007 || /insufficient|credit|quota|balance|积分|余额|欠费/i.test(msgStr);
          const status = isQuota ? 402 : codeNum === 401 || codeNum === 200003 ? 401 : codeNum === 429 ? 429 : 502;
          if (isQuota) result.planLimit = true;
          emit({ type: "error", status, code: codeNum, message: msgStr || `上游错误 ${codeNum}` });
          return;
        }
        const choice = Array.isArray(data.choices) && data.choices[0];
        if (choice) {
          if (choice.delta && Object.keys(choice.delta).length) emit({ type: "delta", delta: choice.delta });
          if (choice.message && Object.keys(choice.message).length) emit({ type: "delta", delta: choice.message });
          if (choice.finish_reason) emit({ type: "finish", reason: choice.finish_reason });
        }
        if (data.usage) {
          emit({
            type: "usage",

            usage: {
              ...data.usage,
              prompt_tokens: Number(data.usage.prompt_tokens ?? data.usage.input_tokens) || 0,
              completion_tokens: Number(data.usage.completion_tokens ?? data.usage.output_tokens) || 0,
              total_tokens: Number(data.usage.total_tokens) || 0,
            },
          });
        }
      });
    } finally {
      cancelTimer();
    }
    return result;
  },

  async queryCredits(account, secrets) {
    const c = this.cfg();
    const headers = raccoonWebHeaders(c, account, secrets);
    const r = await httpJson(c.balanceUrl, { method: "GET", headers }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401) return { authError: true };
    const code = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
    if (code === 200003 || /authorization_verify_error/i.test(String((r.data && r.data.message) || ""))) return { authError: true };
    if (!r.ok || !r.data || (code !== 0 && code !== 200)) {
      throw new Error(`额度查询失败：HTTP ${r.status}${r.data && r.data.message ? " " + r.data.message : ""}${r.message ? " " + r.message : ""}`);
    }
    const d = r.data.data || r.data;
    const credits = Number(d.available_points ?? d.availablePoints) || 0;
    return { credits, raw: d };
  },


  async checkinStatus(account, secrets) {
    try {
      const r = await this.queryCredits(account, secrets);
      if (r.authError) return { ok: false, message: "凭证失效，请重新登录" };
      return { ok: true, unavailable: true, checkedIn: false, credits: r.credits, message: `小浣熊无独立签到查询，每日登录自动发放（当前积分 ${r.credits}）` };
    } catch (e) {
      return { ok: false, message: String((e && e.message) || e) };
    }
  },

  async checkin(account, secrets) {
    const c = this.cfg();
    const headers = raccoonWebHeaders(c, account, secrets);

    await httpJson(c.settingUrl, { method: "GET", headers }).catch(() => null);

    const r = await httpJson(c.grantUrl, { method: "POST", headers, body: "{}" }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401) return { ok: false, message: "凭证失效，请重新登录" };
    const code = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
    if (!r.ok || !r.data || (code !== 0 && code !== 200)) {
      return { ok: false, message: (r.data && r.data.message) || r.message || `签到失败 HTTP ${r.status}` };
    }
    const granted = !!(r.data.data && r.data.data.granted);
    return { ok: true, already: !granted, claimed: granted, message: granted ? "已领取每日积分" : "今日已领取过" };
  },

  async claimOnboarding(account, secrets) {
    const c = this.cfg();
    const meta = (account && account.meta) || {};
    const ledger = meta.onboardingGrants && typeof meta.onboardingGrants === "object" ? meta.onboardingGrants : {};
    const tasks = [
      { key: "desktop_login_grant", title: "首次电脑端登录奖励", path: c.grantUrl, headers: raccoonWebHeaders(c, account, secrets) },
      { key: "mobile_login_grant", title: "首次手机端登录奖励", path: c.mobileGrantUrl, headers: raccoonMobileHeaders(c, account, secrets) },
    ];
    const now = Date.now();
    const settled = {};
    const results = [];
    let claimed = 0, already = 0, failed = 0, claimedPoints = 0;
    for (const t of tasks) {
      if (Number(ledger[t.key]) > 0) continue;
      const r = await httpJson(t.path, { method: "POST", headers: t.headers, body: "{}" }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
      if (r.status === 401) return { ok: false, message: "凭证失效，请重新登录" };
      const code = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
      if (!r.ok || !r.data || (code !== 0 && code !== 200)) {
        failed++;
        results.push({ key: t.key, title: t.title, ok: false, error: (r.data && r.data.message) || r.message || `HTTP ${r.status}` });
        continue;
      }
      const granted = !!(r.data.data && r.data.data.granted);
      const points = granted ? Number(r.data.data.popup && r.data.data.popup.points) || 3000 : 0;
      settled[t.key] = now;
      claimed++;
      claimedPoints += points;
      if (!granted) already++;
      results.push({ key: t.key, title: t.title, ok: true, already: !granted, points });
    }
    return { ok: failed === 0, settled, results, claimed, already, failed, claimedPoints };
  },


  async trial() {
    return { ok: false, message: "小浣熊加油包为付费购买，无免费领取动作" };
  },

  async refreshToken(account, secrets) {
    const c = this.cfg();
    const uid = account && account.uid;
    const own0 = raccoonAuth.ownedTokens(uid, secrets && secrets.refreshToken);
    let refreshToken = (own0 && own0.refreshToken) || (secrets && secrets.refreshToken) || "";
    if (!refreshToken) return { ok: false, message: "无 refreshToken，请重新登录或粘贴" };
    const headers = raccoonRefreshHeaders(c, account);
    let pulledRemote = false;
    let triedPull = false;
    let rejectCode = 0;

    for (let attempt = 0; attempt < 3; attempt++) {
      const body = JSON.stringify({ refresh_token: refreshToken });
      const r = await httpJson(c.refreshUrl, { method: "POST", headers, body }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
      const d = (r.data && (r.data.data || r.data)) || null;
      const token = d && (d.access_token || d.accessToken || d.token);
      if (r.ok && token) {

        const nextRefresh = d.refresh_token || d.refreshToken ? String(d.refresh_token || d.refreshToken) : refreshToken;

        const own = raccoonAuth.ownedTokens(uid, nextRefresh);
        if (own) raccoonAuth.writeTokens({ accessToken: String(token), refreshToken: nextRefresh });

        try { require("./poolsync.cjs").pushSoon(); } catch {   }
        const sidChanged = noteRaccoonSid(account, String(token));
        return { ok: true, token: String(token), refreshToken: nextRefresh, sidChanged };
      }
      const rejected = r.status === 401 || (r.status === 400 && Number(r.data && r.data.code) === 200822);
      if (!rejected) return { ok: false, message: (d && (d.message || d.msg)) || r.message || `刷新失败 HTTP ${r.status}` };
      rejectCode = Number(r.data && r.data.code) === 200822 ? 200822 : 401;


      const own = raccoonAuth.ownedTokens(uid, refreshToken);
      const latest = (own && own.refreshToken) || "";
      if (latest && latest !== refreshToken) {
        refreshToken = latest;
        continue;
      }


      if (!pulledRemote && !triedPull) {
        triedPull = true;
        const got = await pullRaccoonCreds(account);
        pulledRemote = !!got.pulled;
        if (got.refreshToken && got.refreshToken !== refreshToken) {
          refreshToken = got.refreshToken;
          continue;
        }


        if (got.token && got.token !== (secrets && secrets.token) && !raccoonAccessExpired(got.token)) {
          return { ok: true, token: got.token, refreshToken: got.refreshToken || refreshToken, adopted: true };
        }
      }


      if (secrets && secrets.token) {
        const u = await this.userInfo(secrets.token, account).catch(() => null);
        if (u && u.uid && String(u.uid) === String(uid)) {

          return { ok: true, token: secrets.token, refreshToken };
        }
      }
      return { ok: false, expired: true, message: `登录态已过期，请重新登录${raccoonRefreshFailHint(rejectCode, pulledRemote)}` };
    }
    return { ok: false, expired: true, message: `登录态已过期（重试后仍被服务端拒绝），请重新登录${raccoonRefreshFailHint(rejectCode, pulledRemote)}` };
  },

  async userInfo(token, account) {
    const c = this.cfg();
    const acc = account || {};
    const headers = raccoonWebHeaders(c, acc, { token });
    const r = await httpJson(c.userInfoUrl, { method: "GET", headers }).catch(() => ({ ok: false, status: 0, data: null }));
    const d = r.data && (r.data.data || r.data);
    if (r.ok && d) {
      return {
        uid: String(d.id || d.user_id || d.uid || ""),
        name: String(d.name || d.nickname || d.user_name || ""),
      };
    }

    return { uid: raccoonAuth.tokenUid(token), name: "" };
  },
};

const LOBSTER_UA_FALLBACK = "2026.9.23";


let lobsterVersionCache = { val: "", at: 0, failedAt: 0 };

function createThinkSplitter() {
  let inThink = false;
  let pending = "";
  const OPEN = "<think>";
  const CLOSE = "</think>";


  const tagPrefixLen = (s, tag) => {
    for (let n = Math.min(s.length, tag.length - 1); n > 0; n--) {
      if (s.endsWith(tag.slice(0, n))) return n;
    }
    return 0;
  };

  return function split(content) {
    if (typeof content !== "string" || !content) return { reasoning: "", content: "" };
    let buf = pending + content;
    pending = "";
    let reasoning = "";
    let out = "";
    for (;;) {
      if (!inThink) {
        const i = buf.indexOf(OPEN);
        if (i >= 0) {
          out += buf.slice(0, i);
          buf = buf.slice(i + OPEN.length);
          inThink = true;
          continue;
        }
        const keep = tagPrefixLen(buf, OPEN);
        if (keep > 0) {
          out += buf.slice(0, buf.length - keep);
          pending = buf.slice(buf.length - keep);
        } else {
          out += buf;
        }
        break;
      }
      const j = buf.indexOf(CLOSE);
      if (j >= 0) {
        reasoning += buf.slice(0, j);
        buf = buf.slice(j + CLOSE.length);
        inThink = false;
        continue;
      }
      const keep = tagPrefixLen(buf, CLOSE);
      if (keep > 0) {
        reasoning += buf.slice(0, buf.length - keep);
        pending = buf.slice(buf.length - keep);
      } else {
        reasoning += buf;
      }
      break;
    }
    return { reasoning, content: out };
  };
}

function splitThinkDelta(split, d) {
  const content = d && d.content;
  if (typeof content !== "string" || !content) return { reasoning: "", rest: d };
  if (!content.includes("<think") && !content.includes("</think")) {

    const r = split(content);
    if (!r.reasoning && r.content === content) return { reasoning: "", rest: d };
    const rest = { ...d };
    if (r.content) rest.content = r.content;
    else delete rest.content;
    return { reasoning: r.reasoning, rest };
  }
  const r = split(content);
  const rest = { ...d };
  if (r.content) rest.content = r.content;
  else delete rest.content;
  return { reasoning: r.reasoning, rest };
}

const modelscope = {
  id: "modelscope",

  cfg() {
    return rules.get("headers.json").modelscope;
  },


  chatHeaders(token) {
    const c = this.cfg();
    return {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "text/event-stream, application/json",
    };
  },

  apiHeaders(token, refererPath) {
    const c = this.cfg();
    const base = String(c.apiBase || "https://www.modelscope.cn").replace(/\/+$/, "");
    return {
      authorization: `Bearer ${token}`,
      "OpenAPI-Token": token,
      "X-Modelfun-Token": token,
      "content-type": "application/json",
      accept: "application/json, text/plain, */*",
      "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
      "user-agent": c.userAgent || "Mozilla/5.0",
      origin: base,
      referer: `${base}${refererPath || c.refererPath || "/my/overview"}`,
    };
  },

  cookieHeaderOf(secrets) {
    const meta = (secrets && (secrets.meta || secrets.accountMeta)) || {};
    return String(meta[this.cfg().cookieMetaKey] || "").trim();
  },


  starHeaders(secrets, refererPath) {
    const c = this.cfg();
    const base = String(c.apiBase || "https://www.modelscope.cn").replace(/\/+$/, "");
    const cookie = this.cookieHeaderOf(secrets);
    const ua = c.userAgent || "Mozilla/5.0";
    const common = {
      "content-type": "application/json",
      accept: "application/json, text/plain, */*",
      "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
      "user-agent": ua,
      origin: base,
      referer: `${base}${refererPath || c.refererPath || "/my/overview"}`,
    };
    if (cookie) return { cookie, ...common };

    const token = String((secrets && secrets.token) || "");
    return { authorization: `Bearer ${token}`, "OpenAPI-Token": token, "X-Modelfun-Token": token, ...common };
  },


  hasStarCredential(secrets) {
    if (this.cookieHeaderOf(secrets)) return true;
    const tk = String((secrets && secrets.token) || "");
    return !!tk && !tk.startsWith(String(this.cfg().oauthTokenPrefix || "ms_oauth"));
  },

  async webTouch(secrets) {
    const c = this.cfg();
    const base = String(c.apiBase || "https://www.modelscope.cn").replace(/\/+$/, "");
    const cookie = this.cookieHeaderOf(secrets);
    if (!cookie) return { ok: false, touched: 0, dead: false, message: "无 Web 会话 Cookie" };
    const ua = c.userAgent || "Mozilla/5.0";
    const htmlHeaders = {
      cookie,
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
      "user-agent": ua,
      referer: `${base}/`,
    };
    let touched = 0;
    let dead = false;
    const deadRe = new RegExp(c.cookieDeadRe || "not logged in", "i");

    for (const p of (c.cookieTouchPaths || ["/my/overview", "/"])) {
      const r = await httpJson(`${base}${p}`, { method: "GET", headers: htmlHeaders }).catch(() => ({ ok: false, status: 0 }));
      if (r.status === 401 || r.status === 403) dead = true;
      if (r.ok) touched++;
    }

    const jsonHeaders = { ...htmlHeaders, accept: "application/json, text/plain, */*" };
    for (const p of (c.cookieLoginEventPaths || [])) {
      const r = await httpJson(`${base}${p}`, { method: "GET", headers: jsonHeaders }).catch(() => ({ ok: false, status: 0, data: null }));
      if (r.status === 401 || r.status === 403) dead = true;
      if (deadRe.test(JSON.stringify((r && r.data) || ""))) dead = true;
      if (r.ok) touched++;
    }

    for (const p of (c.cookieOpenapiPaths || [])) {
      const r = await httpJson(`${base}${p}`, { method: "GET", headers: jsonHeaders }).catch(() => ({ ok: false }));
      if (r.ok) touched++;
    }
    return { ok: touched > 0 && !dead, touched, dead };
  },

  models() {
    return unionIds([...catalogMap("modelscope").values()].map((m) => String(m.id)), []);
  },

  mapModel(model) {
    const m = String(model || "");
    if (!m) return m;
    const catalog = catalogMap("modelscope");
    if (catalog.has(m.toLowerCase())) return catalog.get(m.toLowerCase()).id;
    const norm = m.toLowerCase().replace(/_/g, "-");
    for (const [k, v] of catalog) {
      if (k.replace(/_/g, "-") === norm) return String(v.id);
    }

    for (const [k, v] of catalog) {
      const tail = k.split("/").pop();
      if (tail === norm || tail.replace(/_/g, "-") === norm) return String(v.id);
    }
    return m;
  },

  rewriteBody(model, body, account) {
    const out = { ...(body || {}) };
    out.model = this.mapModel(model || out.model);
    if (out.max_completion_tokens != null && out.max_tokens == null) {
      out.max_tokens = Number(out.max_completion_tokens) || 4096;
    }
    delete out.max_completion_tokens;
    if (out.stream === true) {
      out.stream_options = { ...(out.stream_options || {}), include_usage: true };
    }

    if (!out.prompt_cache_key) {
      out.prompt_cache_key = util.promptCacheKey((account && account.uid) || "", util.stableConvId(out.messages));
    }
    return out;
  },

  async fetchModels(account, secrets) {
    const c = this.cfg();
    const r = await httpJson(c.modelsUrl, { method: "GET", headers: this.chatHeaders(secrets.token) })
      .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401 || r.status === 403) return { ok: false, authError: true, message: "凭证失效，请重新登录" };
    if (!r.ok || !r.data) return { ok: false, message: `模型目录拉取失败：HTTP ${r.status}${r.message ? " " + r.message : ""}` };
    const list = Array.isArray(r.data.data) ? r.data.data : [];
    const models = [];
    for (const raw of list) {
      const id = raw && (raw.id || raw.modelId);
      if (typeof id !== "string" || !id) continue;
      models.push({
        id,
        name: String((raw && (raw.name || raw.modelName)) || id),
        rate: null,
        capabilities: { images: true, reasoning: true, tools: true },
        contextLength: tokenLimit(raw && (raw.contextLength || raw.contextWindow)),
        maxOutputTokens: tokenLimit(raw && (raw.maxOutputTokens || raw.max_output_tokens)),
      });
    }
    if (!models.length) return { ok: false, message: "模型目录为空" };
    return { ok: true, models };
  },

  async chat({ account, secrets, model, body, emit }) {
    const c = this.cfg();
    const payload = JSON.stringify(this.rewriteBody(model, body, account));
    const headers = this.chatHeaders(secrets.token);
    let resp, cancelTimer;
    try {
      ({ resp, cancelTimer } = await fetchStream(c.chatUrl, { method: "POST", headers, body: payload, firstByteMs: firstByteBudgetMs(payload) }));
    } catch (e) {

      const text = String((e && e.message) || "");
      if (/HTTP 403/.test(text) && /real-name|realname|实名/i.test(text)) {
        emit({
          type: "error", status: 403, code: 403,
          message: "该魔搭账号绑定的阿里云账号未完成实名认证，无法调用推理。请到 https://www.modelscope.cn/my/accountsettings 完成实名后重试。",
        });
        return { status: 403, planLimit: false, needRealName: true };
      }
      if (/HTTP 403/.test(text) && /bind your Alibaba Cloud account|绑定阿里云/i.test(text)) {
        emit({
          type: "error", status: 403, code: 403,
          message: "该魔搭账号尚未绑定阿里云账号，无法调用推理。请到 https://www.modelscope.cn/my/accountsettings 绑定后再试。",
        });
        return { status: 403, planLimit: false, needBind: true };
      }
      throw e;
    }
    const result = { status: 200, planLimit: false };

    const ctype = String((resp.headers && resp.headers.get && resp.headers.get("content-type")) || "");
    const looksSse = /text\/event-stream/i.test(ctype);
    if (!looksSse) {
      const bodyText = await resp.text().catch(() => "");
      cancelTimer();
      const data = parseJson(bodyText);
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        emit({ type: "error", status: 502, message: "上游返回了无法解析的响应体" });
        return result;
      }
      const errObj = data.error || null;
      if (errObj) {
        const msg = String(errObj.message || errObj.code || "上游错误");
        const isQuota = /insufficient|quota|balance|魔粒|余额|exceeded/i.test(msg);
        if (isQuota) result.planLimit = true;
        emit({ type: "error", status: isQuota ? 402 : 502, code: errObj.code || 0, message: msg });
        return result;
      }
      const choice = Array.isArray(data.choices) && data.choices[0];
      if (choice) {

        const pick = (choice.message && typeof choice.message === "object") ? choice.message : choice.delta;
        if (pick && typeof pick === "object") {
          const clean = {};
          for (const [k, v] of Object.entries(pick)) {
            if (v === null) continue;
            clean[k] = v;
          }

          if (Object.keys(clean).length) emit({ type: "delta", delta: clean });
        }
        emit({ type: "finish", reason: choice.finish_reason || "stop" });
      }
      if (data.usage) {
        const u = data.usage;
        const pt = Number(u.prompt_tokens ?? u.input_tokens) || 0;
        const ct = Number(u.completion_tokens ?? u.output_tokens) || 0;
        const tt = Number(u.total_tokens) || 0;
        if (pt || ct || tt) emit({ type: "usage", usage: { ...u, prompt_tokens: pt, completion_tokens: ct, total_tokens: tt || pt + ct } });
      }
      return result;
    }

    let settled = false;
    try {
      await pumpSse(resp, (event, raw) => {
        if (!settled) {
          settled = true;
          cancelTimer();
        }
        if (event === "error") {
          const d = parseJson(raw);
          const msg = String((d && (d.message || (d.error && d.error.message))) || raw || "上游返回错误帧").slice(0, 300);
          const isQuota = /insufficient|quota|balance|魔粒|余额|欠费|exceeded/i.test(msg);
          if (isQuota) result.planLimit = true;
          emit({ type: "error", status: isQuota ? 402 : 502, code: (d && d.code) || 0, message: msg });
          return;
        }
        if (raw === "[DONE]") {
          emit({ type: "finish", reason: "" });
          return;
        }
        const data = parseJson(raw);

        if (!data || typeof data !== "object" || Array.isArray(data)) return;
        const errObj = data.error || null;
        if (errObj) {
          const msg = String(errObj.message || errObj.code || "上游错误");
          const isQuota = /insufficient|quota|balance|魔粒|余额|exceeded/i.test(msg);
          if (isQuota) result.planLimit = true;

          const isRealName = /real-name|realname|实名/i.test(msg);
          if (isRealName) {
            emit({
              type: "error", status: 403, code: errObj.code || 0,
              message: "该魔搭账号绑定的阿里云账号未完成实名认证，无法调用推理。请到 https://www.modelscope.cn/my/accountsettings 完成实名后重试。",
            });
            return;
          }
          emit({ type: "error", status: isQuota ? 402 : 502, code: errObj.code || 0, message: msg });
          return;
        }
        const choice = Array.isArray(data.choices) && data.choices[0];
        if (choice) {

          const carries = (o) => !!(o && (
            (typeof o.content === "string" && o.content !== "")
            || (typeof o.reasoning_content === "string" && o.reasoning_content !== "")
            || (Array.isArray(o.tool_calls) && o.tool_calls.length)
            || (Array.isArray(o.function_calls) && o.function_calls.length)
          ));
          const dRaw = choice.delta;
          const mRaw = choice.message;
          const d = carries(dRaw) ? dRaw : (carries(mRaw) ? mRaw : (dRaw || mRaw));


          if (d) {
            const clean = {};
            for (const [k, v] of Object.entries(d)) {
              if (v === null) continue;
              if (typeof v === "string" && v === "") {

                if (k !== "content") continue;
              }
              clean[k] = v;
            }
            if (Object.keys(clean).length) emit({ type: "delta", delta: clean });
          }
          if (choice.finish_reason) emit({ type: "finish", reason: choice.finish_reason });
        }
        if (data.usage) {

          const u = data.usage;
          const pt = Number(u.prompt_tokens ?? u.input_tokens) || 0;
          const ct = Number(u.completion_tokens ?? u.output_tokens) || 0;
          const tt = Number(u.total_tokens) || 0;
          if (pt || ct || tt) {
            emit({ type: "usage", usage: { ...u, prompt_tokens: pt, completion_tokens: ct, total_tokens: tt || pt + ct } });
          }
        }
      });
    } finally {
      cancelTimer();
    }
    return result;
  },


  async queryCredits(account, secrets) {
    const r = await this.magicubesGet(secrets, this.cfg().balancePath);
    if (r.authError) return { authError: true };
    if (!r.ok) throw new Error(r.message || "魔粒余额查询失败");
    const d = (r.data && r.data.data) || {};
    const credits = Number(d.total_balance ?? d.available_balance ?? d.balance) || 0;
    return { credits, raw: d };
  },


  async magicubesGet(secrets, path, query) {
    const c = this.cfg();
    const base = String(c.apiBase || "https://www.modelscope.cn").replace(/\/+$/, "");
    const url = `${base}${path}${query ? (path.includes("?") ? "&" : "?") + query : ""}`;
    const r = await httpJson(url, { method: "GET", headers: this.apiHeaders(secrets.token) })
      .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401 || r.status === 403) return { ok: false, authError: true, message: "凭证失效，请重新登录" };
    if (!r.ok || !r.data) return { ok: false, message: r.message || `HTTP ${r.status}` };

    if (r.data.success === false) return { ok: false, message: r.data.message || "上游返回失败" };
    return { ok: true, data: r.data };
  },


  async fetchEarnRules(secrets) {
    const r = await this.magicubesGet(secrets, this.cfg().earnRulesPath);
    if (!r.ok) return r;
    const list = Array.isArray(r.data && r.data.data) ? r.data.data : [];
    return { ok: true, rules: list };
  },


  async fetchEarnTransactions(secrets, pageSize) {
    const query = new URLSearchParams({ type: "EARN", page: "1", page_size: String(Number(pageSize) || 20) }).toString();
    const r = await this.magicubesGet(secrets, this.cfg().transactionsPath, query);
    if (!r.ok) return r;
    const d = (r.data && r.data.data) || {};
    const records = Array.isArray(d.records) ? d.records : (Array.isArray(d.list) ? d.list : []);
    return { ok: true, records };
  },

  transactionKey(row) {
    if (!row || typeof row !== "object") return "";
    return String(row.id || row.transaction_id || row.request_id || [row.gmt_created, row.rule_key, row.amount, row.description].join("|"));
  },


  async waitMagicubeReward(secrets, before, attempts) {
    const max = Math.max(1, Number(attempts) || 4);
    for (let i = 0; i < max; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 1200));
      const [rulesResult, balanceResult, txResult] = await Promise.all([
        this.fetchEarnRules(secrets),
        this.magicubesGet(secrets, this.cfg().balancePath),
        this.fetchEarnTransactions(secrets, 20),
      ]);
      const like = rulesResult.ok ? this.ruleOf(rulesResult.rules, this.cfg().ruleLike) : null;
      const used = Number(like && like.today_used) || 0;
      const balance = Number(balanceResult.ok && balanceResult.data && balanceResult.data.data && balanceResult.data.data.total_balance) || 0;


      const newTransactions = txResult.ok && before.transactionKeys
        ? txResult.records.filter((row) => !before.transactionKeys.has(this.transactionKey(row)))
        : [];
      if (used > before.likeUsed || balance > before.balance || newTransactions.length) {
        return { confirmed: true, used, balance, newTransactions };
      }
    }
    return { confirmed: false, used: before.likeUsed, balance: before.balance, newTransactions: [] };
  },


  ruleOf(rules, key) {
    return (rules || []).find((x) => String(x && x.rule_key) === String(key)) || null;
  },

  async checkinStatus(account, secrets) {
    try {
      const c = this.cfg();
      const rr = await this.fetchEarnRules(secrets);
      if (rr.authError) return { ok: false, message: "凭证失效，请重新登录" };
      if (!rr.ok) return { ok: false, message: rr.message || "任务规则查询失败" };
      const rules = rr.rules;
      const daily = this.ruleOf(rules, c.ruleDailyActive);
      const bind = this.ruleOf(rules, c.ruleAliyunBind);
      const like = this.ruleOf(rules, c.ruleLike);
      const likeCap = Number(like && like.daily_cap) || 0;
      const likeUsed = Number(like && like.today_used) || 0;
      const likeRemain = Math.max(likeCap - likeUsed, 0);
      const likeAmount = Number(like && like.amount) || 2;

      const dailyDone = !!daily && Number(daily.today_remain) === 0 && Number(daily.today_used) > 0;
      const bindDone = !!bind && Number(bind.today_remain) === 0 && Number(bind.today_used) > 0;
      const checkedIn = dailyDone;
      const reward = (Number(daily && daily.amount) || 0) + (Number(bind && bind.amount) || 0);
      const parts = [];
      parts.push(dailyDone ? `登录奖励 ${Number(daily.amount) || 200} 已领` : `登录奖励 ${Number(daily && daily.amount) || 200} 待领`);
      parts.push(bindDone ? `绑云奖励 ${Number(bind && bind.amount) || 50} 已领` : `绑云奖励 ${Number(bind && bind.amount) || 50} 待领`);
      parts.push(likeRemain > 0 ? `点赞可领 ${likeRemain}×${likeAmount}=${likeRemain * likeAmount} 魔粒` : "点赞今日已满");
      return {
        ok: true,
        checkedIn,
        already: checkedIn && likeRemain === 0,
        reward,
        likeRemain,
        likeAmount,
        message: parts.join(" · "),
        detail: { daily, bind, like },
      };
    } catch (e) {
      return { ok: false, message: String((e && e.message) || e) };
    }
  },

  async checkin(account, secrets) {
    const c = this.cfg();
    const hasCookie = !!this.cookieHeaderOf(secrets);
    const canStar = this.hasStarCredential(secrets);


    const before = await this.magicubesGet(secrets, this.cfg().balancePath);
    if (before.authError) return { ok: false, message: "凭证失效，请重新登录" };
    if (!before.ok) return { ok: false, message: before.message || "会话触碰失败" };
    const balBefore = Number((before.data && before.data.data && before.data.data.total_balance)) || 0;


    let web = null;
    if (hasCookie) {
      web = await this.webTouch(secrets).catch((e) => ({ ok: false, touched: 0, dead: false, message: String((e && e.message) || e) }));
      if (web && web.dead) {
        return {
          ok: false, needReauth: true,
          message: "Web 会话 Cookie 已失效（无法触发每日登录奖励与点赞），请在「添加账号」里重新完成一次 OAuth 授权以刷新会话",
        };
      }
    }

    const rr = await this.fetchEarnRules(secrets);
    if (!rr.ok) return { ok: false, message: rr.message || "任务规则查询失败" };
    const daily = this.ruleOf(rr.rules, c.ruleDailyActive);
    const bind = this.ruleOf(rr.rules, c.ruleAliyunBind);
    const like = this.ruleOf(rr.rules, c.ruleLike);
    const dailyAmt = Number(daily && daily.amount) || 0;
    const bindAmt = Number(bind && bind.amount) || 0;

    const likeBase = await this.magicubesGet(secrets, this.cfg().balancePath);
    const likeBaseBal = Number((likeBase.ok && likeBase.data && likeBase.data.data && likeBase.data.data.total_balance)) || 0;
    const beforeTransactions = await this.fetchEarnTransactions(secrets, 20);

    const txBaselineOk = !!beforeTransactions.ok;
    const transactionKeys = new Set((txBaselineOk ? beforeTransactions.records : []).map((row) => this.transactionKey(row)));


    const cap = Math.min(Number(like && like.daily_cap) || 0, Number(c.likeHardCap) || 25);
    const used = Number(like && like.today_used) || 0;
    const remain = Math.max(cap - used, 0);
    let liked = 0;
    let confirmedLikes = 0;
    let likeErr = "";
    let confirmedBalance = likeBase.ok ? likeBaseBal : balBefore;
    let confirmedUsed = used;
    if (remain > 0 && !canStar) {

      likeErr = "点赞需 Web 会话（Cookie）或 ms- 令牌，当前账号只有 OAuth 令牌——请重新 OAuth 授权（应用内窗口会自动获取会话）";
    } else if (remain > 0) {
      const targetResult = await this.fetchLikeTargetsResult(secrets, remain + 5);
      if (!targetResult.ok) {
        return { ok: false, message: targetResult.message || "点赞目标查询失败" };
      }
      const targets = targetResult.targets;
      if (!targets.length) likeErr = "未找到可执行的社区互动目标，且本次未获得魔粒";
      for (const t of targets) {
        if (liked >= remain) break;
        const okOne = await this.likeOne(secrets, t).catch(() => false);
        if (!okOne) continue;
        liked++;
        const verified = await this.waitMagicubeReward(secrets, {
          balance: confirmedBalance,
          likeUsed: confirmedUsed,
          transactionKeys: txBaselineOk ? transactionKeys : null,
        }, 4);
        if (!verified.confirmed) {
          likeErr = "社区互动已完成，但官方规则、余额和发放记录均未确认奖励；已停止继续操作";
          break;
        }
        confirmedLikes++;
        confirmedBalance = verified.balance;
        confirmedUsed = verified.used;
        if (txBaselineOk) for (const row of verified.newTransactions) transactionKeys.add(this.transactionKey(row));
        await new Promise((r) => setTimeout(r, (Number(c.likeDelayMinMs) || 400) + Math.floor(Math.random() * ((Number(c.likeDelayMaxMs) || 900) - (Number(c.likeDelayMinMs) || 400)))));
      }
      if (liked === 0 && !likeErr) likeErr = "点赞未成功（凭据可能无权调用该端点）";
    }


    const afterRules = await this.fetchEarnRules(secrets);
    const afterBal = await this.magicubesGet(secrets, this.cfg().balancePath);
    const balAfter = Number((afterBal.ok && afterBal.data && afterBal.data.data && afterBal.data.data.total_balance)) || 0;
    const likeAfter = afterRules.ok ? this.ruleOf(afterRules.rules, c.ruleLike) : null;
    const likeUsedAfter = Number(likeAfter && likeAfter.today_used) || used;
    const delta = balAfter - balBefore;
    const gained = delta > 0 ? delta : 0;

    const progressed = confirmedLikes > 0 || (likeUsedAfter > used) || (gained > 0);
    const msgs = [];
    if (dailyAmt && Number(daily && daily.today_used) > 0) msgs.push(`登录奖励 ${dailyAmt} 已领`);
    if (bindAmt && Number(bind && bind.today_used) > 0) msgs.push(`绑云奖励 ${bindAmt} 已领`);
    if (confirmedLikes > 0) msgs.push(`完成并确认奖励 ${confirmedLikes} 次`);
    if (liked > confirmedLikes) msgs.push(likeErr || `另有 ${liked - confirmedLikes} 次互动未确认奖励`);
    else if (likeErr) msgs.push(likeErr);
    if (gained > 0) msgs.push(`余额 +${gained}`);

    if (!hasCookie && canStar) msgs.push("（当前无 Web 会话，daily_active 登录奖励需 Cookie 才能触发；重新 OAuth 授权可自动获取）");
    return {
      ok: progressed || remain === 0,
      already: remain === 0 && !progressed,
      claimed: progressed,
      liked,
      confirmedLikes,
      gained,
      balance: balAfter,
      hasCookie,
      webTouched: web ? web.touched : 0,
      message: msgs.length ? msgs.join(" · ") : "无可执行任务（今日已全部完成）",
    };
  },

  async fetchLikeTargets(secrets, needed) {
    const r = await this.fetchLikeTargetsResult(secrets, needed);
    return r.ok ? r.targets : [];
  },


  async fetchLikeTargetsResult(secrets, needed) {
    const c = this.cfg();
    const base = String(c.apiBase || "https://www.modelscope.cn").replace(/\/+$/, "");
    const out = [];
    const seen = new Set();
    const pageSize = Math.max(1, Number(c.mcpPageSize) || 30);
    const maxScanPages = Math.max(1, Number(c.mcpMaxScanPages) || 20);
    let totalPages = maxScanPages;
    for (let page = 1; page <= Math.min(totalPages, maxScanPages) && out.length < needed; page++) {
      const body = JSON.stringify({ PageSize: pageSize, PageNumber: page, Query: "", Criterion: [] });
      const r = await httpJson(`${base}${c.mcpServersPath}`, { method: "PUT", headers: this.starHeaders(secrets), body })
        .catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
      if (!r.ok || !r.data) {
        return { ok: false, targets: [], message: r.status === 401 || r.status === 403 ? "Web 会话已失效，请重新 OAuth 授权" : `点赞目标查询失败：${r.message || `HTTP ${r.status || 0}`}` };
      }
      if (r.data.Success === false) {
        return { ok: false, targets: [], message: String(r.data.Message || r.data.message || "点赞目标查询被上游拒绝") };
      }
      const bucket = ((r.data.Data || {}).McpServer || {});
      const servers = Array.isArray(bucket.McpServers) ? bucket.McpServers : [];
      const totalCount = Number(bucket.TotalCount);
      if (Number.isFinite(totalCount) && totalCount >= 0) totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
      if (!servers.length) break;
      for (const s of servers) {
        if (out.length >= needed) break;
        const path = s.Path || s.FromSitePath || s.Namespace;
        const name = s.Name;
        if (!path || !name) continue;
        if (s.AlreadyStar) continue;
        const key = `${path}/${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ path, name, key });
      }
    }
    return { ok: true, targets: out };
  },

  async likeOne(secrets, target) {
    const c = this.cfg();
    const base = String(c.apiBase || "https://www.modelscope.cn").replace(/\/+$/, "");
    const url = `${base}${c.starPathPrefix}/${target.path}/${target.name}/stars`;
    const headers = this.starHeaders(secrets, `/mcp/servers/${target.path}/${target.name}`);
    const r = await httpJson(url, { method: "PUT", headers, body: "{}" })
      .catch(() => ({ ok: false, data: null }));
    if (!r.ok || !r.data) return false;
    return !!(r.data.Success || r.data.Code === 200);
  },


  async trial() {
    return { ok: false, message: "ModelScope 无加油包领取动作" };
  },

  async refreshToken(account, secrets) {
    const refresh = String((secrets && secrets.refreshToken) || "").trim();
    if (!refresh) {
      return { ok: false, terminal: true, message: "该账号是粘贴令牌入池（无 refresh_token），令牌失效后请到魔搭「访问令牌」页面重新生成并粘贴" };
    }
    if (typeof modelScopeRefreshImpl !== "function") {
      return { ok: false, terminal: true, message: "续期实现未注入（编排层未初始化），请重新执行 OAuth 登录" };
    }
    const meta = (account && account.meta) || {};
    const clientId = String(meta.oauthClientId || "");

    const clientSecret = config.decryptSecret(String(meta.oauthClientSecret || ""));
    if (!clientId || !clientSecret) {
      return { ok: false, terminal: true, message: "缺少 OAuth 客户端信息（meta.oauthClientId/Secret），无法续期，请重新执行 OAuth 登录" };
    }
    const r = await modelScopeRefreshImpl(clientId, clientSecret, refresh).catch((e) => ({ ok: false, message: String((e && e.message) || e) }));
    if (!r.ok) {

      const terminal = /invalid_grant|invalid_client|expired/i.test(String(r.message || ""));
      return { ok: false, terminal, message: r.message };
    }
    return { ok: true, token: r.token, refreshToken: r.refreshToken, expiresAt: r.expiresAt, rotated: r.rotated };
  },
};


let modelScopeRefreshImpl = null;
function setModelScopeRefresh(fn) {
  modelScopeRefreshImpl = typeof fn === "function" ? fn : null;
}

function lobsterCreditPackages(items) {
  if (!Array.isArray(items) || !items.length) return [];
  const out = [];
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const remaining = Number(it.creditsRemaining ?? it.credits_remaining);
    if (!Number.isFinite(remaining)) continue;
    out.push({
      code: String(it.type || `item${out.length}`).slice(0, 128),
      name: String(it.label || it.labelEn || it.type || "积分包").slice(0, 128),
      total: -1,
      used: 0,
      remaining: Math.max(0, remaining),
      expiresAt: util.normalizeExpiryMs(it.expiresAt ?? it.expires_at),
      ord: out.length,
    });
  }
  return out;
}

const lobster = {
  id: "lobster",

  cfg() {
    return rules.get("headers.json").lobster;
  },


  authHeaders(extra) {
    const c = this.cfg();
    return {
      "content-type": "application/json",
      accept: "application/json",
      "user-agent": `${c.clientName || "LobsterAI"}/${this.version()}`,
      ...(extra || {}),
    };
  },


  chatHeaders(token, version) {
    const c = this.cfg();
    const ver = version || this.version();
    return {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "text/event-stream, application/json",
      "user-agent": `${c.clientName || "LobsterAI"}/${ver}`,
      "X-LobsterAI-Client-Capabilities": c.clientCapabilities || "kimi-k3-agentic-v1",
      "X-LobsterAI-Client-Version": ver,
    };
  },

  version() {
    const c = this.cfg();
    const now = Date.now();
    if (lobsterVersionCache.val && now - lobsterVersionCache.at < 3600000) return lobsterVersionCache.val;
    if (lobsterVersionCache.failedAt && now - lobsterVersionCache.failedAt < 600000) {
      return lobsterVersionCache.val || c.clientVersion || LOBSTER_UA_FALLBACK;
    }
    return lobsterVersionCache.val || c.clientVersion || LOBSTER_UA_FALLBACK;
  },


  async refreshVersion() {
    const c = this.cfg();
    const now = Date.now();
    if (lobsterVersionCache.val && now - lobsterVersionCache.at < 3600000) return lobsterVersionCache.val;
    const fallback = c.clientVersion || LOBSTER_UA_FALLBACK;
    const r = await httpJson(c.versionUrl, { method: "GET", headers: { accept: "application/json" } }).catch(() => null);
    const v = r && r.ok && r.data && r.data.data && r.data.data.value && r.data.data.value.version;
    if (v && /^\d{4}\.\d+/.test(String(v))) {
      lobsterVersionCache = { val: String(v), at: now, failedAt: 0 };
      return String(v);
    }
    lobsterVersionCache = { val: lobsterVersionCache.val || fallback, at: 0, failedAt: now };
    return lobsterVersionCache.val;
  },

  models() {
    return unionIds([...catalogMap("lobster").values()].map((m) => String(m.id)), []);
  },


  mapModel(model) {
    const m = String(model || "");
    const catalog = catalogMap("lobster");
    if (catalog.has(m.toLowerCase())) return catalog.get(m.toLowerCase()).id;
    const norm = m.toLowerCase().replace(/_/g, "-");
    for (const [k, v] of catalog) {
      if (k.replace(/_/g, "-") === norm) return String(v.id);
    }
    return m;
  },

  async fetchModels(account, secrets) {
    let r = await this.fetchModelsOnce(account, secrets);
    if (r.authError) {
      const rr = await refreshTokenLocked(this.id, account, secrets).catch(() => ({ ok: false }));
      if (rr.ok) {
        if (account && account.id) {
          store.updateAccount(account.id, { token: rr.token, refreshToken: rr.refreshToken, status: "online", coolUntil: 0, coolReason: "" });
        }
        r = await this.fetchModelsOnce(account, { token: rr.token, refreshToken: rr.refreshToken });
      }
    }
    if (r.ok) return r;


    const pub = await this.fetchModelsPublic(account).catch(() => ({ ok: false }));
    if (pub.ok) return pub;
    return r.authError ? { ok: false, message: "账号登录态失效（401），请重新登录" } : r;
  },

  async fetchModelsPublic() {
    const c = this.cfg();
    if (!c.pricingCatalogUrl) return { ok: false, message: "未配置公开目录端点" };
    const r = await httpJson(c.pricingCatalogUrl, { method: "GET", headers: { accept: "application/json" } }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    const list = (r.data && r.data.data && Array.isArray(r.data.data.textModels) && r.data.data.textModels) || null;
    if (!r.ok || !list || !list.length) return { ok: false, message: `公开目录拉取失败（HTTP ${r.status || 0}）` };
    const models = [];
    for (const raw of list) {
      const id = raw && raw.modelId;
      if (typeof id !== "string" || !id) continue;
      const img = typeof raw.supportsImage === "boolean" ? raw.supportsImage : undefined;
      const think = typeof raw.supportsThinking === "boolean" ? raw.supportsThinking : undefined;
      const rate = Number(raw.costMultiplier);
      models.push({
        id,
        name: String(raw.modelName || id),
        rate: Number.isFinite(rate) ? rate : null,
        capabilities: capsWithImages(img, { reasoning: think !== false, tools: true }),
        contextLength: tokenLimit(raw.contextWindow),
        maxOutputTokens: tokenLimit(raw.maxOutputTokens),
      });
    }
    if (!models.length) return { ok: false, message: "公开目录为空或无可对话模型" };
    return { ok: true, models };
  },

  async fetchModelsOnce(account, secrets) {
    const c = this.cfg();
    const headers = this.chatHeaders(secrets.token);
    const r = await httpJson(c.modelsUrl, { method: "GET", headers }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401 || r.status === 403) return { ok: false, authError: true, message: "登录态已过期（HTTP 401）" };
    const code = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
    const list = (r.data && Array.isArray(r.data.data) && r.data.data) || findList(r.data, "data", 0);
    if (!r.ok || code !== 0 || !Array.isArray(list) || !list.length) {
      return { ok: false, message: `目录拉取失败（HTTP ${r.status || 0}${r.data && r.data.message ? " " + r.data.message : ""}）` };
    }
    const models = [];
    for (const raw of list) {
      const id = raw && (raw.modelId || raw.model_id || raw.id);
      if (typeof id !== "string" || !id) continue;
      const name = String(raw.modelName || raw.model_name || id);


      const imgDeclared = typeof raw.supportsImage === "boolean" ? raw.supportsImage : undefined;
      const thinkDeclared = typeof raw.supportsThinking === "boolean" ? raw.supportsThinking : undefined;
      const img = imgDeclared !== undefined ? imgDeclared : (sniffImages(raw) ?? (/v-turbo|vision|-vl\b/i.test(id) ? true : undefined));
      models.push({
        id,
        name,
        rate: null,
        capabilities: capsWithImages(img, { reasoning: thinkDeclared !== false, tools: true }),


        contextLength: tokenLimit(raw.contextWindow ?? raw.context_length ?? raw.contextLength),
        maxOutputTokens: tokenLimit(raw.maxOutputTokens || raw.max_tokens),
      });
    }
    if (!models.length) return { ok: false, message: "目录为空或无可对话模型" };
    return { ok: true, models };
  },

  rewriteBody(model, body) {
    const out = { ...(body || {}) };
    out.model = this.mapModel(model);

    out.stream = true;
    if (!out.stream_options || typeof out.stream_options !== "object") out.stream_options = {};
    out.stream_options.include_usage = true;

    if ("tool_choice" in out) {
      const tc = out.tool_choice;
      if (tc == null || tc === "" || tc === "none") delete out.tool_choice;
    }
    delete out.conversation_id;
    delete out.conversationId;
    delete out.prompt_cache_key;
    return out;
  },

  async chat({ account, secrets, model, body, emit, meta }) {
    const c = this.cfg();
    const payload = JSON.stringify(this.rewriteBody(model, body));
    const headers = this.chatHeaders(secrets.token);
    const { resp, cancelTimer } = await fetchStream(c.chatUrl, { method: "POST", headers, body: payload, firstByteMs: firstByteBudgetMs(payload) });
    const result = { status: 200, planLimit: false };


    const thinkSplit = createThinkSplitter();
    let settled = false;
    try {
      await pumpSse(resp, (event, raw) => {
        if (!settled) {
          settled = true;
          cancelTimer();
        }

        if (event === "error") {
          const d = parseJson(raw);
          const msg = String((d && (d.message || (d.error && d.error.message))) || raw || "上游返回错误帧").slice(0, 300);
          const isQuota = /insufficient|credit|quota|balance|积分|余额|欠费|40201/i.test(msg);
          if (isQuota) result.planLimit = true;
          emit({ type: "error", status: isQuota ? 402 : 502, code: (d && d.code) || 0, message: msg });
          return;
        }
        if (raw === "[DONE]") { emit({ type: "finish", reason: "" }); return; }
        const data = parseJson(raw);

        if (!data || typeof data !== "object" || Array.isArray(data)) return;
        const errObj = data.error || null;
        const codeNum = Number((errObj && errObj.code) ?? (data.choices ? 0 : data.code)) || 0;
        const msgStr = String((errObj && errObj.message) || data.message || "");
        if (errObj || (codeNum && codeNum !== 0 && codeNum !== 200)) {
          const isQuota = codeNum === 40201 || /insufficient|credit|quota|balance|积分|余额|欠费/i.test(msgStr);
          const status = isQuota ? 402 : codeNum === 401 ? 401 : codeNum === 429 ? 429 : 502;
          if (isQuota) result.planLimit = true;
          emit({ type: "error", status, code: codeNum, message: msgStr || `上游错误 ${codeNum}` });
          return;
        }
        const choice = Array.isArray(data.choices) && data.choices[0];
        if (choice) {
          const d = choice.delta || choice.message;
          if (d && Object.keys(d).length) {

            const norm = splitThinkDelta(thinkSplit, d);
            if (norm.reasoning) emit({ type: "delta", delta: { reasoning_content: norm.reasoning } });
            if (norm.rest && Object.keys(norm.rest).length) emit({ type: "delta", delta: norm.rest });
          }
          if (choice.finish_reason) emit({ type: "finish", reason: choice.finish_reason });
        }
        if (data.usage) {
          emit({
            type: "usage",
            usage: {
              ...data.usage,
              prompt_tokens: Number(data.usage.prompt_tokens ?? data.usage.input_tokens) || 0,
              completion_tokens: Number(data.usage.completion_tokens ?? data.usage.output_tokens) || 0,
              total_tokens: Number(data.usage.total_tokens) || 0,
            },
          });
        }
      });
    } finally {
      cancelTimer();
    }
    return result;
  },


  async queryCredits(account, secrets) {
    const c = this.cfg();
    const headers = this.chatHeaders(secrets.token);
    const r = await httpJson(c.balanceUrl, { method: "GET", headers }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401 || r.status === 403) return { authError: true };
    const code = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
    if (!r.ok || !r.data || code !== 0) {
      throw new Error(`额度查询失败：HTTP ${r.status}${r.data && r.data.message ? " " + r.data.message : ""}${r.message ? " " + r.message : ""}`);
    }
    const d = r.data.data || r.data;
    const credits = Number(d.totalCreditsRemaining ?? d.total_credits_remaining ?? d.remainingCredits) || 0;
    return { credits, packages: lobsterCreditPackages(d.creditItems ?? d.credit_items), raw: d };
  },


  async checkinStatus(account, secrets) {
    try {
      const c = this.cfg();
      const version = await this.refreshVersion();
      const slot = await this.fetchSlot(secrets, version);
      if (!slot.ok) return { ok: false, message: slot.message };
      if (!slot.activity) return { ok: true, unavailable: true, checkedIn: false, message: "当前没有可参与的签到活动（活动按客户端版本下发）" };
      const ctx = await this.fetchContext(secrets, slot.activity.activityCode, slot.activity.configRevision, version);
      if (!ctx.ok) return { ok: false, message: ctx.message };
      const claimed = !!(ctx.state && ctx.state.claimedToday);
      return {
        ok: true,
        checkedIn: claimed,
        already: claimed,
        reward: Number(ctx.state && ctx.state.rewardCredits) || 0,
        message: claimed ? "今日已签到" : `今日未签到（可得 ${Number(ctx.state && ctx.state.rewardCredits) || 0} 积分）`,
      };
    } catch (e) {
      return { ok: false, message: String((e && e.message) || e) };
    }
  },


  async fetchSlot(secrets, version) {
    const c = this.cfg();
    const u = `${c.activitySlotUrl}?placement=${encodeURIComponent(c.checkinPlacement || "desktop_sidebar")}&clientVersion=${encodeURIComponent(version)}&containerApiVersion=2&platform=win32`;
    const r = await httpJson(u, { method: "GET", headers: this.authHeaders({ authorization: `Bearer ${secrets.token}` }) }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401 || r.status === 403) return { ok: false, authError: true, message: "凭证失效，请重新登录" };
    const code = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
    if (!r.ok || code !== 0 || !r.data) return { ok: false, message: (r.data && r.data.message) || r.message || `活动查询失败 HTTP ${r.status}` };
    const d = r.data.data || {};

    if (d.slotState !== "available" || !d.activity) return { ok: true, activity: null, slotState: d.slotState || "" };
    return { ok: true, activity: d.activity };
  },


  async fetchContext(secrets, code, revision, version) {
    const c = this.cfg();
    const u = `${c.activityBaseUrl}/${encodeURIComponent(code)}/context?configRevision=${Number(revision) || 1}`;
    const r = await httpJson(u, { method: "GET", headers: this.authHeaders({ authorization: `Bearer ${secrets.token}` }) }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401 || r.status === 403) return { ok: false, authError: true, message: "凭证失效，请重新登录" };
    const code0 = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
    if (!r.ok || code0 !== 0 || !r.data) return { ok: false, message: (r.data && r.data.message) || r.message || `活动状态查询失败 HTTP ${r.status}` };
    const d = r.data.data || {};
    return { ok: true, state: d.state || {}, actions: Array.isArray(d.actions) ? d.actions : [], authenticated: !!d.authenticated };
  },

  async checkin(account, secrets) {
    const c = this.cfg();
    const version = await this.refreshVersion();
    const slot = await this.fetchSlot(secrets, version);
    if (!slot.ok) return { ok: false, message: slot.message };
    if (!slot.activity) {

      return { ok: true, unavailable: true, claimed: false, message: `当前版本看不到签到活动（slotState=${slot.slotState || "empty"}）——已自动取线上版本号，仍为空请稍后重试` };
    }
    const { activityCode: code, configRevision: rev } = slot.activity;
    const ctx = await this.fetchContext(secrets, code, rev, version);
    if (!ctx.ok) return { ok: false, message: ctx.message };
    const reward = Number(ctx.state && ctx.state.rewardCredits) || 0;
    if (ctx.state && ctx.state.claimedToday) {
      return { ok: true, already: true, claimed: false, reward, message: "今日已签到" };
    }
    if (!ctx.actions.includes("check_in")) {
      return { ok: false, message: `活动不可签到（actions=${JSON.stringify(ctx.actions)}）` };
    }
    const body = JSON.stringify({ configRevision: Number(rev) || 1, idempotencyKey: util.uuid(), payload: {} });
    const actionUrl = `${c.activityBaseUrl}/${encodeURIComponent(code)}/actions/check_in`;
    const r = await httpJson(actionUrl, { method: "POST", headers: this.authHeaders({ authorization: `Bearer ${secrets.token}` }), body }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401 || r.status === 403) return { ok: false, message: "凭证失效，请重新登录" };
    const codeN = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
    if (!r.ok || codeN !== 0) {
      return { ok: false, message: (r.data && r.data.message) || r.message || `签到失败 HTTP ${r.status}` };
    }

    const after = await this.fetchContext(secrets, code, rev, version);
    if (after.ok && after.state && !after.state.claimedToday) {
      return { ok: false, message: "签到接口已返回成功，但服务端 claimedToday 未翻转，请稍后在客户端确认" };
    }
    const got = Number(after.ok && after.state && after.state.claimedCredits) || 0;
    return { ok: true, already: false, claimed: true, reward: reward || got, message: reward ? `签到成功，+${reward} 积分` : "签到成功" };
  },


  async trial() {
    return { ok: false, message: "LobsterAI 无加油包领取动作" };
  },

  async refreshToken(account, secrets) {
    const c = this.cfg();
    const refreshToken = (secrets && secrets.refreshToken) || "";
    if (!refreshToken) return { ok: false, message: "无 refreshToken，请重新登录" };
    const meta = (account && account.meta) || {};
    const body = JSON.stringify({
      refreshToken,
      firstKeyfrom: String(meta.firstKeyfrom || ""),
      latestKeyfrom: String(Date.now()),
      version: "0.1.0",
      ...(meta.uuid ? { uuid: String(meta.uuid) } : {}),
      ...(meta.youdaoUserId ? { userId: String(meta.youdaoUserId) } : {}),
    });
    const r = await httpJson(c.refreshUrl, { method: "POST", headers: this.authHeaders(), body }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    const d = (r.data && (r.data.data || r.data)) || null;
    const code = Number((r.data && r.data.code) ?? (r.ok ? 0 : -1));
    const token = d && (d.accessToken || d.access_token);
    if (r.ok && code === 0 && token) {
      const nextRefresh = (d.refreshToken || d.refresh_token) ? String(d.refreshToken || d.refresh_token) : refreshToken;
      const expiresIn = Number(d.expiresIn || d.expires_in) || 0;
      return {
        ok: true,
        token: String(token),
        refreshToken: nextRefresh,
        expiresAt: expiresIn > 0 ? Date.now() + expiresIn * 1000 : (util.jwtDecode(String(token)).exp || 0) * 1000,
      };
    }
    if (r.status === 401 || r.status === 403 || code === 401 || code === 40100 || code === 40101) {
      return { ok: false, expired: true, message: "登录态已过期，请重新登录" };
    }
    return { ok: false, message: (r.data && (r.data.message || r.data.msg)) || r.message || `刷新失败 HTTP ${r.status}` };
  },


  async userInfo(token, account) {
    const c = this.cfg();
    const r = await httpJson(c.balanceUrl, { method: "GET", headers: this.chatHeaders(token) }).catch(() => ({ ok: false, status: 0, data: null }));
    const d = r.data && (r.data.data || r.data);
    if (r.ok && d) {
      return {
        uid: String(d.uid || d.userId || d.user_id || d.id || ""),
        name: String(d.nickname || d.name || d.phone || ""),
      };
    }

    const dec = util.jwtDecode(token);
    return { uid: String(dec.uid || dec.sub || ""), name: "" };
  },
};

const zcodeLocal = require("./zcodeLocal.cjs");
const zcodeAnthropic = require("./zcodeAnthropic.cjs");

const zcodeOfficialSystem = require("./zcodeOfficialSystem.cjs");


function zcodeLlmHeaders(c, account, secrets, plan, convId) {
  const ver = c.appVersion || "4.1.10";
  const h = {
    "content-type": "application/json",
    "HTTP-Referer": c.refererOrigin || "https://zcode.z.ai",
    "User-Agent": `ZCode/${ver} ai-sdk/anthropic/3.0.81`,
    "X-ZCode-App-Version": ver,
    "X-Title": `Z Code@${c.sourceTitle || "cli"}`,
    "X-Release-Channel": "stable",
    "X-Client-Language": "zh-CN",
    "X-Client-Timezone": Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
    "X-ZCode-Agent": "glm",
    "X-Platform": c.platform || "win32-x64",
    "X-Os-Category": "windows",
    "anthropic-version": "2023-06-01",
    "x-request-id": util.uuid(),
    "x-zcode-trace-id": util.uuid(),
    "x-zcode-session-type": "main",
  };
  if (plan === "coding-plan") {
    h["x-api-key"] = secrets.refreshToken;
    h["authorization"] = `Bearer ${secrets.refreshToken}`;
    h["x-query-id"] = util.uuid();
    h["x-session-id"] = convId ? String(convId).replace(/^(sess_|subagent_agent_)/, "") : util.uuid();
  } else {
    h["authorization"] = `Bearer ${secrets.token}`;
  }
  return h;
}


function zcodeDeviceMid() {
  const t = zcodeLocal.readJson(zcodeLocal.paths().telemetry);
  return String((t && t.deviceMid) || "");
}

function resolveAccountDeviceMid(account) {
  const meta = (account && account.meta) || {};
  if (meta.deviceMid) return String(meta.deviceMid);
  const live = zcodeLocal.readLive();
  const liveUid = live && (zcodeLocal.uidFromJwt(live.jwt) || (live.codingPlanKeys[0] && live.codingPlanKeys[0].uid));
  const mid = zcodeDeviceMid();
  if (mid && account && account.uid && liveUid && account.uid === liveUid) {
    return mid;
  }
  if (account && (account.uid || account.id)) {
    const h = crypto.createHash("sha256").update(`zcode-device:${account.uid || account.id}`).digest("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  }
  return mid || util.uuid();
}

function zcodeCtlHeaders(c, secrets, account) {
  const ver = c.appVersion || "4.1.10";
  const h = {
    "content-type": "application/json",
    accept: "application/json",
    "User-Agent": `ZCode/${ver}`,
    "HTTP-Referer": c.refererOrigin || "https://zcode.z.ai",
    "X-Title": `Z Code@${c.sourceTitle || "cli"}`,
    "X-ZCode-App-Version": ver,
    "X-Platform": c.platform || "win32-x64",
    "X-Release-Channel": "stable",
    "X-Client-Language": "zh-CN",
    "X-Client-Timezone": Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
    "X-Os-Category": "windows",
    authorization: `Bearer ${secrets.token}`,
  };
  const mid = resolveAccountDeviceMid(account);
  if (mid) h["X-Device-Mid"] = mid;
  return h;
}


const pendingCaptchaTokens = new Map();

function setPendingCaptcha(accountId, data) {
  if (!accountId || !data) return;
  pendingCaptchaTokens.set(String(accountId), data);
}

function getPendingCaptcha(accountId) {
  if (!accountId) return null;
  const hit = pendingCaptchaTokens.get(String(accountId));
  if (!hit) return null;
  if (hit.expireAt && hit.expireAt < Date.now()) {
    pendingCaptchaTokens.delete(String(accountId));
    return null;
  }
  pendingCaptchaTokens.delete(String(accountId));
  return hit;
}

function zcodeMapBizError(status, data, text) {

  const rawMsg = String((data && (data.message || data.msg || (data.error && data.error.message))) || text || "");
  const bracket = /^\[(\d{3,5})\]/.exec(rawMsg);
  const code = Number((data && (data.code ?? (data.error && data.error.code))) || (bracket && bracket[1]) || 0);
  const msg = rawMsg;
  if (status === 402 || code === 1005 || code === 1113 || /insufficient|quota exhausted|balance|余额不足|额度|recharge/i.test(msg)) {
    return { status: 402, planLimit: true, message: msg || "额度已用完" };
  }
  if (status === 429 || [3002, 3008, 3009, 3010].includes(code)) return { status: 429, message: msg || "上游限流" };
  const isCaptcha = code === 3007 || /captcha|verify/i.test(msg) || /"code"\s*:\s*3007/.test(String(text || ""));
  if (isCaptcha) {
    return { status: 502, code: 3007, needCaptcha: true, message: "触发上游人机校验（阿里云验证码）：请在号池列表中点击该账号的「过码」按钮完成验证" };
  }
  if (status === 401 || status === 403 || [401, 1006, 3012].includes(code)) return { status: 401, message: msg || "凭证失效" };
  if (status === 400 || [3001, 3006, 3102].includes(code)) return { status: 400, message: msg || "参数错误" };
  return { status: status >= 400 && status < 600 ? status : 502, message: msg || `上游错误 ${status || code}` };
}

const zcode = {
  id: "zcode",

  cfg() {
    return rules.get("headers.json").zcode;
  },

  models() {
    const catalog = [...catalogMap("zcode").values()].map((m) => String(m.id));
    return unionIds(catalog, ["GLM-5.3", "GLM-5.3-Flash", "GLM-5.2"]);
  },


  mapModel(model) {
    const m = String(model || "").trim();
    if (!/^glm-/i.test(m)) return m;
    if (/^GLM-/.test(m)) return m;
    return m
      .split("-")
      .map((seg, i) => (i === 0 ? seg.toUpperCase() : /^[a-z]+$/.test(seg) ? seg[0].toUpperCase() + seg.slice(1) : seg))
      .join("-");
  },


  async fetchModels(account, secrets) {
    const c = this.cfg();
    const url = `${c.billingBase}/billing/balance?app_version=${encodeURIComponent(c.appVersion)}&platform=${encodeURIComponent(c.platform)}`;
    const r = await httpJson(url, { method: "GET", headers: zcodeCtlHeaders(c, secrets, account) }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401) return { ok: false, message: "账号登录态失效（401），请重新登录" };
    const balances = r.data && r.data.data && Array.isArray(r.data.data.balances) ? r.data.data.balances : [];
    const ids = [];
    for (const b of balances) {
      for (const cap of Array.isArray(b && b.capabilities) ? b.capabilities : []) {
        const m = /^model:(.+)$/.exec(String(cap || ""));
        if (m && m[1] && !ids.includes(m[1])) ids.push(m[1]);
      }
    }
    if (!ids.length) return { ok: false, message: "上游未返回可用模型（balances 为空或无 capabilities）" };
    return {
      ok: true,
      models: ids.map((id) => {

        const meta = zcodeLocal.resolveModelMeta(id);
        const fmt = (meta && meta.inputFormat) || null;
        const img = fmt && typeof fmt.supportsImage === "boolean" ? fmt.supportsImage : sniffImages(id);
        const caps = capsWithImages(img, { reasoning: true, tools: true });
        if (fmt && typeof fmt.supportsVideo === "boolean") caps.video = fmt.supportsVideo;
        if (fmt && typeof fmt.supportsPdf === "boolean") caps.pdf = fmt.supportsPdf;
        const ctx = (meta && meta.contextWindow) || 131072;
        const maxOut = (meta && meta.maxOutputTokens) || 8192;
        return { id, name: id, rate: null, capabilities: caps, contextLength: ctx, maxOutputTokens: maxOut };
      }),
    };
  },

  async chat({ account, secrets, model, body, emit, meta }) {
    const c = this.cfg();
    const convId = (meta && meta.conversationId) || util.stableConvId(body && body.messages) || "";
    const doChat = async (plan) => {
      const provider = String((account && account.meta && account.meta.provider) || "zai");
      const base = plan === "coding-plan"
        ? (provider === "bigmodel" ? c.bigmodelAnthropicBase : c.zaiAnthropicBase)
        : c.startPlanAnthropicBase;
      const url = `${String(base).replace(/\/+$/, "")}/v1/messages`;
      const headers = zcodeLlmHeaders(c, account, secrets, plan, convId);

      const pendingCap = getPendingCaptcha(account && account.id);
      if (pendingCap && pendingCap.verifyParam) {
        headers["X-Aliyun-Captcha-Verify-Param"] = String(pendingCap.verifyParam);
        if (pendingCap.region) headers["X-Aliyun-Captcha-Verify-Region"] = String(pendingCap.region);
      }
      const upstreamModel = this.mapModel(model);


      const zmeta = zcodeLocal.resolveModelMeta(upstreamModel);
      const payload = zcodeAnthropic.toAnthropic(upstreamModel, body, {
        defaultMaxTokens: zmeta && zmeta.maxOutputTokens,
      });


      if (plan === "start-plan") payload.system = zcodeOfficialSystem.injectOfficialZcodeSystem(payload.system);

      const mid = resolveAccountDeviceMid(account);
      const cleanSessionId = convId ? String(convId).replace(/^(sess_|subagent_agent_)/, "") : "";
      payload.metadata = {
        user_id: JSON.stringify({
          device_id: mid || undefined,
          account_uuid: "",
          session_id: cleanSessionId,
        }),
      };

      let zcProduced = false;
      const bridge = zcodeAnthropic.createSseBridge((ev) => {
        if (ev && ev.type === "delta" && util.hasConsumableDelta(ev.delta)) zcProduced = true;
        emit(ev);
      });
      const result = { status: 200, planLimit: false };
      const payloadText = JSON.stringify(payload);
      let respPair;
      try {
        respPair = await fetchStream(url, { method: "POST", headers, body: payloadText, firstByteMs: firstByteBudgetMs(payloadText) });
      } catch (e) {

        if (e && e.status) {
          const data = parseJson(e.body || "");
          const mapped = zcodeMapBizError(e.status, data, e.body);
          if (mapped.planLimit) result.planLimit = true;
          if (mapped.code === 3007 && account && account.id) {
            store.noteError(account.id, mapped.message);
          }
          const err = new Error(mapped.message);
          err.status = mapped.status;
          if (mapped.code) err.code = mapped.code;
          err.zcodePlan = plan;
          throw err;
        }
        throw e;
      }

      let zcSettled = false;
      try {
        await pumpSse(respPair.resp, (event, raw) => {
          if (!zcSettled) {
            zcSettled = true;
            respPair.cancelTimer();
          }
          bridge.onEvent(event, raw);
        });
      } finally {
        respPair.cancelTimer();
      }
      if (bridge.result.planLimit) result.planLimit = true;

      if (!result.planLimit && !bridge.result.sawError && (!zcSettled || !zcProduced)) {
        throw Object.assign(new Error(zcSettled
          ? "上游返回了事件但没有任何可用内容（空响应，通常为余额耗尽/账号被限）"
          : "上游接受了请求但未返回任何事件（空流，通常为余额耗尽/账号被限）"), {
          status: 502,
          emptyStream: true,
        });
      }
      return result;
    };

    if (secrets.refreshToken) {
      try {
        return await doChat("coding-plan");
      } catch (e) {

        if ((e && e.status === 402) && secrets.token) {
          try {
            return await doChat("start-plan");
          } catch (e2) {
            throw e2;
          }
        }
        throw e;
      }
    }
    return doChat("start-plan");
  },

  async queryCredits(account, secrets) {
    const c = this.cfg();
    if (secrets.token && secrets.refreshToken) {
      const [rj, ra] = await Promise.all([
        this.queryCreditsByJwt(account, secrets, c).catch((e) => ({ error: String((e && e.message) || e) })),
        this.queryCreditsByApiKey(account, secrets, c).catch((e) => ({ error: String((e && e.message) || e) })),
      ]);

      if (ra && !ra.authError && !ra.error) {
        const totalCredits = (Number(ra.credits) || 0) + (!rj.authError && !rj.error ? (Number(rj.credits) || 0) : 0);
        const exp = [ra.expiresAt, (!rj.authError && !rj.error ? rj.expiresAt : 0)].filter((t) => t > Date.now());
        return {
          credits: totalCredits,
          expiresAt: exp.length ? Math.min(...exp) : 0,
          raw: { jwt: rj.raw, apiKey: ra.raw, jwtAuthError: !!rj.authError },
        };
      }
      if (rj && !rj.authError && !rj.error) return rj;

      if (rj.authError && ra.authError) return { authError: true, message: "ZCode 凭证失效（JWT 与 API Key 均失效）" };
      return { error: rj.error || ra.error || "额度查询失败" };
    }
    if (secrets.token) return this.queryCreditsByJwt(account, secrets, c);
    if (secrets.refreshToken) return this.queryCreditsByApiKey(account, secrets, c);
    return { authError: true, message: "该账号没有任何可用凭据" };
  },

  async queryCreditsByJwt(account, secrets, c) {
    const qs = `app_version=${encodeURIComponent(c.appVersion)}&platform=${encodeURIComponent(c.platform)}`;
    const headers = zcodeCtlHeaders(c, secrets, account);
    const delays = [0, 500, 1500, 4000];
    let last = null;
    for (let i = 0; i < delays.length; i++) {
      if (delays[i]) await new Promise((r) => setTimeout(r, delays[i]));
      const [rb, rc] = await Promise.all([
        httpJson(`${c.billingBase}/billing/balance?${qs}`, { method: "GET", headers }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) })),
        httpJson(`${c.billingBase}/billing/current?${qs}`, { method: "GET", headers }).catch(() => ({ ok: false, status: 0, data: null })),
      ]);
      if (rb.status === 401 || rb.status === 403) {
        last = { authError: true };
        continue;
      }
      if (rb.status === 429) {
        last = { error: "额度接口限流（429），已退避重试" };
        continue;
      }
      const data = rb.data && (rb.data.data || rb.data);
      if (!rb.ok || !data) {
        last = { error: `额度查询失败：HTTP ${rb.status || 0}${rb.message ? " " + rb.message : ""}` };
        break;
      }
      const balances = Array.isArray(data.balances) ? data.balances : [];
      const credits = balances.reduce((sum, b) => sum + (Number(b ? (b.remaining_units ?? b.remainingUnits) : 0) || 0), 0);
      const futureExpiries = balances.map((b) => util.toMs(b && (b.expires_at ?? b.expiresAt))).filter((t) => t > Date.now());
      const expiresAt = futureExpiries.length ? Math.min(...futureExpiries) : 0;
      const cur = rc.data && (rc.data.data || rc.data);
      const plans = Array.isArray(data.plans) ? data.plans : Array.isArray(cur && cur.plans) ? cur.plans : [];

      if (!balances.length && !plans.length && i < delays.length - 1) {
        last = { error: "额度数据为空（新账号可能激活延迟）" };
        continue;
      }
      const packages = zcodeCreditPackages(balances, plans);
      return { credits, expiresAt, packages, raw: { balances: balances.length, plans: plans.length } };
    }

    if (last && last.authError) {
      await new Promise((r) => setTimeout(r, 1500));
      const qs2 = `app_version=${encodeURIComponent(c.appVersion)}&platform=${encodeURIComponent(c.platform)}`;
      const r2 = await httpJson(`${c.billingBase}/billing/balance?${qs2}`, { method: "GET", headers: zcodeCtlHeaders(c, secrets, account) }).catch(() => ({ status: 0 }));
      if (r2.status === 401 || r2.status === 403) return { authError: true };
    }
    return last && last.error ? { error: last.error } : last && last.authError ? { authError: true } : { error: "额度查询失败" };
  },

  async queryCreditsByApiKey(account, secrets, c) {
    const r = await httpJson(c.monitorQuotaUrl, {
      method: "GET",
      headers: { "content-type": "application/json", authorization: `Bearer ${secrets.refreshToken}` },
    }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401 || r.status === 403) return { authError: true };
    const data = r.data && (r.data.data || r.data);
    if (!r.ok || !data) return { error: `额度查询失败：HTTP ${r.status || 0}${r.message ? " " + r.message : ""}` };
    const limits = Array.isArray(data.limits) ? data.limits : [];
    const credits = limits.reduce((sum, l) => sum + (Number(l && l.remaining) || 0), 0);
    const resets = limits.map((l) => util.toMs(l && l.nextResetTime)).filter((t) => t > Date.now());
    return { credits, expiresAt: resets.length ? Math.min(...resets) : 0, raw: { level: data.level || "" } };
  },


  async checkinStatus(account, secrets) {
    const c = this.cfg();
    if (!secrets.token) return { ok: false, message: "该账号无 zcodejwt 凭据（仅 coding-plan key 不支持领取）" };
    const url = `${c.billingBase}/billing/preview?app_version=${encodeURIComponent(c.appVersion)}&platform=${encodeURIComponent(c.platform)}`;
    const r = await httpJson(url, { method: "GET", headers: zcodeCtlHeaders(c, secrets, account) }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    if (r.status === 401) return { ok: false, message: "凭证失效，请重新登录" };
    if (r.status === 404) return { ok: true, unavailable: true, message: "当前没有可领取的奖励活动" };
    const data = r.data && (r.data.data || r.data);
    const plans = Array.isArray(data && data.plans) ? data.plans : [];
    if (!r.ok) return { ok: false, message: `查询失败 HTTP ${r.status}${r.message ? " " + r.message : ""}` };
    if (!plans.length) return { ok: true, unavailable: true, message: "当前没有可领取的奖励活动" };
    return {
      ok: true,
      checkedIn: false,
      plans: plans.map((p) => ({ planId: String(p.plan_id || ""), name: String(p.name || ""), description: String(p.description || ""), priority: Number(p.priority) || 0, endsAt: util.toMs(p.ends_at) })),
      message: `有 ${plans.length} 个可领取的奖励套餐`,
    };
  },

  async checkin(account, secrets, opts) {
    const c = this.cfg();
    if (!secrets.token) return { ok: false, message: "该账号无 zcodejwt 凭据，无法领取" };
    const qs = `app_version=${encodeURIComponent(c.appVersion)}&platform=${encodeURIComponent(c.platform)}`;
    const headers = zcodeCtlHeaders(c, secrets, account);


    let planId = String((opts && opts.planId) || "");
    if (!planId) {
      const st = await this.checkinStatus(account, secrets);
      if (!st.ok) return st;
      if (st.unavailable) return { ok: true, already: true, message: st.message };
      const top = [...(st.plans || [])].sort((a, b) => (b.priority || 0) - (a.priority || 0))[0];
      if (!top || !top.planId) return { ok: true, already: true, message: "当前没有可领取的奖励活动" };
      planId = top.planId;
    }


    let captcha = (opts && opts.captcha) || null;
    if (!captcha) {
      const cfgR = await httpJson(`${c.clientConfigsUrl}?${qs}`, { method: "GET", headers }).catch(() => null);
      const cc = cfgR && cfgR.data && cfgR.data.data && cfgR.data.data.configs && cfgR.data.data.configs.captcha;
      if (cc && cc.enabled && cc.sceneId) {
        return {
          ok: false,
          needCaptcha: true,
          planId,
          captcha: { sceneId: String(cc.sceneId), prefix: String(cc.prefix || ""), region: String(cc.region || "") },
          message: "领取需要完成一次人机校验（滑块/点选），请在弹出的验证窗口中完成",
        };
      }
    }


    const mid = resolveAccountDeviceMid(account);
    for (const event of ["app_launch", "app_daily_active"]) {
      httpJson(c.eventReportUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ event, user_id: account && account.uid || "", device_mid: mid, app_version: c.appVersion, platform: c.platform }),
      }).catch(() => {});
    }


    const claimHeaders = { ...headers };
    if (captcha && captcha.verifyParam) {
      claimHeaders["X-Aliyun-Captcha-Verify-Param"] = String(captcha.verifyParam);
      if (captcha.region) claimHeaders["X-Aliyun-Captcha-Verify-Region"] = String(captcha.region);
    }
    const r = await httpJson(`${c.billingBase}/billing/claim`, {
      method: "POST",
      headers: claimHeaders,
      body: JSON.stringify({ plan_id: planId }),
    }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
    const data = r.data && (r.data.data || r.data);
    const code = Number((r.data && r.data.code) || 0);
    if (r.status === 401) return { ok: false, message: "凭证失效，请重新登录" };
    if (code === 3007) {

      return { ok: false, needCaptcha: true, planId, captcha: { sceneId: (opts && opts.captcha && opts.captcha.sceneId) || "" }, message: "人机校验未通过，请重试" };
    }
    if (code === 1005 || code === 1003) {
      const endsAt = util.toMs(data && (data.ends_at || (data.plan && data.plan.ends_at)));
      return { ok: true, already: true, nextAt: endsAt || 0, message: endsAt ? `已领取过，下次窗口 ${new Date(endsAt).toLocaleString("zh-CN")}` : "已领取过（已达上限）" };
    }
    if (code === 1004) {

      return { ok: false, deviceBurned: true, message: "设备指纹本周已被消耗（1004）：请到号池工具栏点「指纹修复」给该账号换新指纹后重试" };
    }
    if (r.ok && code === 0) return { ok: true, claimed: true, message: "领取成功" };
    return { ok: false, message: (r.data && (r.data.message || r.data.msg)) || r.message || `领取失败 HTTP ${r.status}` };
  },


  async trial(account, secrets, opts) {
    return this.checkin(account, secrets, opts);
  },

  async refreshToken() {
    return { ok: false, expired: true, message: "ZCode 凭据长期有效（无自动刷新端点）；凭证失效时请重新 OAuth 登录或从本机软件导入" };
  },


  async userInfo(token) {
    const uid = zcodeLocal.uidFromJwt(token);
    return { uid, name: uid ? `ZCode ${uid.slice(0, 6)}` : "ZCode 账号" };
  },

  async solveCaptcha(account, secrets) {
    const c = this.cfg();
    if (!secrets.token) return { ok: false, message: "该账号无 zcodejwt 凭据，无法进行人机校验" };
    const qs = `app_version=${encodeURIComponent(c.appVersion)}&platform=${encodeURIComponent(c.platform)}`;
    const headers = zcodeCtlHeaders(c, secrets, account);


    const cfgR = await httpJson(`${c.clientConfigsUrl}?${qs}`, { method: "GET", headers }).catch(() => null);
    const cc = cfgR && cfgR.data && cfgR.data.data && cfgR.data.data.configs && cfgR.data.data.configs.captcha;
    const sceneId = (cc && cc.sceneId) || (c.captcha && c.captcha.sceneId) || "";
    if (!sceneId) {
      return { ok: false, message: "上游未返回验证码配置（sceneId 为空），请稍后重试" };
    }
    const captchaCfg = {
      sceneId: String(sceneId),
      prefix: String((cc && cc.prefix) || ""),
      region: String((cc && cc.region) || "cn"),
    };


    const cap = await platform.solveCaptcha(captchaCfg, { forceShow: true });
    if (!cap.ok) {
      return { ok: false, message: cap.message || "人机校验未完成" };
    }


    const mid = resolveAccountDeviceMid(account);
    for (const event of ["app_launch", "app_daily_active"]) {
      httpJson(c.eventReportUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ event, user_id: (account && account.uid) || "", device_mid: mid, app_version: c.appVersion, platform: c.platform }),
      }).catch(() => {});
    }


    try {
      const claimHeaders = { ...headers, "X-Aliyun-Captcha-Verify-Param": String(cap.verifyParam) };
      if (cap.region) claimHeaders["X-Aliyun-Captcha-Verify-Region"] = String(cap.region);
      await httpJson(`${c.billingBase}/billing/claim`, {
        method: "POST",
        headers: claimHeaders,
        body: JSON.stringify({ plan_id: "verify" }),
      }).catch(() => {});
    } catch {   }


    setPendingCaptcha(account.id, {
      verifyParam: cap.verifyParam,
      region: cap.region || captchaCfg.region,
      expireAt: Date.now() + 5 * 60000,
    });

    return { ok: true, verifyParam: cap.verifyParam, message: "人机校验通过，账号已恢复可用" };
  },
};

const REQUIRED_ADAPTER_METHODS = ["cfg", "models", "chat", "queryCredits"];


function assertAdapterContract(channel, ad) {
  for (const m of REQUIRED_ADAPTER_METHODS) {
    if (typeof (ad && ad[m]) !== "function") {
      throw new Error(`渠道 ${channel} 缺少必需的适配器方法 ${m}()（契约见 adapters.cjs 顶部注释块）`);
    }
  }
}

function deepMerge(base, patch) {
  if (patch === undefined) return base;
  if (!isPlainObj(base) || !isPlainObj(patch)) return patch;
  const out = { ...base };
  for (const k of Object.keys(patch)) out[k] = deepMerge(base[k], patch[k]);
  return out;
}
function isPlainObj(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

const NATIVE_KEYS_BY_KIND = {
  openai_compat: ["parallel_tool_calls"],
};

function withNative(request, body, kind, row) {
  const src = body && body.extraBody;
  const native = {};
  const dropped = [];
  if (isPlainObj(src)) {
    const allow = NATIVE_KEYS_BY_KIND[kind] || [];
    for (const [k, v] of Object.entries(src)) {
      if (allow.includes(k)) native[k] = v;
      else dropped.push(k);
    }
  }
  if (dropped.length) console.warn(`[gateway] ${kind} 形态上游没有这些协议原生字段，已丢弃: ${dropped.join("、")}`);
  const merged = Object.keys(native).length ? deepMerge(request, native) : request;
  return deepMerge(merged, row.extraBody || {});
}

function compatModelEntries(row) {
  const out = [];
  for (const m of Array.isArray(row.models) ? row.models : []) {
    if (typeof m === "string") {
      if (m.trim()) out.push({ client: m.trim(), upstream: m.trim(), entry: null });
      continue;
    }
    if (!isPlainObj(m) || !m.model) continue;
    const client = String(m.model).trim();
    if (!client) continue;
    out.push({ client, upstream: String(m.upstream || client).trim(), entry: m });
  }
  return out;
}

function providerCatalogMap(row) {
  const map = new Map();
  for (const e of compatModelEntries(row)) {
    const m = e.entry || {};
    const meta = {
      id: e.client,
      name: m.name || undefined,
      rate: m.rate != null ? m.rate : undefined,
      capabilities: m.capabilities || {},
      contextLength: Number(m.contextLength) || 0,
      maxOutputTokens: Number(m.maxOutputTokens) || 0,
    };
    map.set(e.client.toLowerCase(), meta);
    map.set(`${row.id}/${e.client}`.toLowerCase(), meta);
  }
  return map;
}

const RATE_LIMIT_HINT = /rate[_ ]?limit|too many requests|requests per (minute|second)|请求过于频繁|限流|\brpm\b|\btpm\b/i;

const BILLING_HINT = /insufficient_quota|insufficient[_ ]?balance|quota[_ ]?exhausted|quota[_ ]?exceeded|exceeded[^.]{0,24}quota|out of credits|no credits|balance|exhausted|欠费|余额|积分不足|积分耗尽/i;

function statusFromCompatError(errObj, data) {
  const raw = String((errObj && (errObj.type || errObj.code)) || "");
  const msg = String((errObj && errObj.message) || (data && data.message) || "");
  const text = `${raw} ${msg}`;

  if (RATE_LIMIT_HINT.test(text)) return 429;
  if (BILLING_HINT.test(text)) return 402;
  if (/auth|api[_ ]?key|invalid[_ ]?key|unauthorized/i.test(text)) return 401;
  const n = Number(errObj && errObj.code);
  if (n === 429 || n === 401 || n === 404 || n === 400 || n === 402 || (n >= 500 && n < 600)) return n;
  return 502;
}

function compatUrl(base, leaf) {

  if (/\/chat\/completions$/i.test(base)) {
    if (leaf === "chat/completions") return base;
    return `${base.replace(/\/chat\/completions$/i, "")}/v1/${leaf}`;
  }
  return `${base}/v1/${leaf}`;
}

function makeOpenaiCompat(row, opts) {
  const entries = compatModelEntries(row);
  const chatUrl = compatUrl(row.baseUrl, "chat/completions");

  const budgetOf = opts && typeof opts.firstByteBudgetMs === "function" ? opts.firstByteBudgetMs : firstByteBudgetMs;


  const upstreamByClient = new Map();
  const entryByClient = new Map();
  for (const e of entries) {
    upstreamByClient.set(e.client.toLowerCase(), e.upstream);
    entryByClient.set(e.client.toLowerCase(), e);
    for (const a of (e.entry && Array.isArray(e.entry.aliases) ? e.entry.aliases : [])) {
      const k = String(a || "").toLowerCase();
      if (!k) continue;
      upstreamByClient.set(k, e.upstream);
      entryByClient.set(k, e);
    }
  }

  const stripPrefix = (clientModel) => {
    const s = String(clientModel || "");
    return s.slice(0, row.id.length + 1).toLowerCase() === `${row.id}/`.toLowerCase() ? s.slice(row.id.length + 1) : s;
  };
  return {

    headers(secrets) {
      const h = {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${secrets.token || ""}`,
      };
      for (const [k, v] of Object.entries(row.extraHeaders || {})) h[String(k)] = String(v);
      return h;
    },

    upstreamFor(clientModel) {
      const s = stripPrefix(clientModel);
      return upstreamByClient.get(s.toLowerCase()) || s;
    },


    entryFor(clientModel) {
      return entryByClient.get(stripPrefix(clientModel).toLowerCase()) || null;
    },

    models() {
      return entries.map((e) => e.client);
    },

    modelEntries() {
      return entries;
    },

    async fetchModels(account, secrets) {
      const r = await httpJson(compatUrl(row.baseUrl, "models"), { method: "GET", headers: this.headers(secrets || {}) })
        .catch((e) => ({ ok: false, status: 0, data: null, text: String((e && e.message) || e) }));
      if (!r.ok) {
        return {
          ok: false,
          message: `HTTP ${r.status || 0} ${(r.text || "").slice(0, 200)}` +
            (r.status === 404 ? "（该上游没有模型目录接口，请在模型清单里手填）" : ""),
        };
      }
      const list = (r.data && (Array.isArray(r.data) ? r.data : r.data.data)) || [];
      const models = list.map((m) => String((m && (m.id ?? m.model ?? m.name)) || "")).filter(Boolean);
      return { ok: true, models };
    },

    applyReasoning(model, out) {
      const entry = this.entryFor(model);
      util.normalizeReasoningEffort(out, entry && entry.entry && entry.entry.reasoning);
      return out;
    },

    rewriteBody(model, body) {
      const out = { ...(body || {}) };
      out.model = this.upstreamFor(model);
      out.stream = true;
      if (!isPlainObj(out.stream_options)) out.stream_options = {};
      out.stream_options.include_usage = true;
      this.applyReasoning(model, out);

      delete out.conversation_id;
      delete out.conversationId;
      delete out.prompt_cache_key;

      delete out.extraBody;
      return withNative(out, body, "openai_compat", row);
    },

    async chat(ctx) {
      return this.chatOpenai(ctx);
    },


    async chatOpenai({ secrets, model, body, emit }) {
      const payload = JSON.stringify(this.rewriteBody(model, body));

      const { resp, cancelTimer } = await fetchStream(chatUrl, {
        method: "POST", headers: this.headers(secrets), body: payload,
        firstByteMs: budgetOf(payload),
      });
      const result = { status: 200, planLimit: false };

      let settled = false;
      const settle = () => { if (!settled) { settled = true; cancelTimer(); } };
      try {


        const ctype = String(resp.headers.get("content-type") || "");
        if (!ctype.includes("event-stream")) {
          settle();
          const text = await resp.text();
          const data = parseJson(text);
          if (!data) throw Object.assign(new Error(`上游返回非 JSON（${text.slice(0, 200)}）`), { status: 502 });
          this.emitWholeResponse(data, emit, result);
          return result;
        }
        await pumpSse(resp, (_event, raw) => {
          settle();
          if (raw === "[DONE]") { emit({ type: "finish", reason: "" }); return; }
          const data = parseJson(raw);
          if (!data) return;
          if (data.error) {
            const status = statusFromCompatError(data.error, data);
            if (status === 402) result.planLimit = true;
            emit({ type: "error", status, code: Number(data.error.code) || 0, message: String(data.error.message || "上游错误") });
            return;
          }
          const choice = Array.isArray(data.choices) && data.choices[0];
          if (choice) {
            if (choice.delta && Object.keys(choice.delta).length) emit({ type: "delta", delta: choice.delta });
            if (choice.message && Object.keys(choice.message).length) emit({ type: "delta", delta: choice.message });
            if (choice.finish_reason) emit({ type: "finish", reason: choice.finish_reason });
          }
          if (data.usage) emit({ type: "usage", usage: compatUsage(data.usage) });
        });
      } finally {
        cancelTimer();
      }
      return result;
    },


    emitWholeResponse(data, emit, result) {
      if (data.error) {
        const status = statusFromCompatError(data.error, data);
        if (status === 402) result.planLimit = true;
        emit({ type: "error", status, code: Number(data.error.code) || 0, message: String(data.error.message || "上游错误") });
        return;
      }
      const choice = Array.isArray(data.choices) && data.choices[0];
      if (choice && choice.message && Object.keys(choice.message).length) emit({ type: "delta", delta: choice.message });
      if (choice && choice.finish_reason) emit({ type: "finish", reason: choice.finish_reason });
      if (data.usage) emit({ type: "usage", usage: compatUsage(data.usage) });
    },

    async refreshToken() {
      return { ok: false, noRefresh: true, message: "该渠道为 API Key 直连，无自动刷新；Key 失效请换新" };
    },
    async userInfo() {
      return { uid: "", name: "" };
    },
  };
}

function compatUsage(u) {
  const usage = {
    ...u,
    prompt_tokens: Number(u.prompt_tokens ?? u.input_tokens) || 0,
    completion_tokens: Number(u.completion_tokens ?? u.output_tokens) || 0,
    total_tokens: Number(u.total_tokens) || 0,
  };
  if (!usage.total_tokens) usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
  return usage;
}

const compatCache = new Map();
function compatAdapter(id) {
  const row = store.channelList().find((c) => c.id === id && c.kind !== "builtin");
  if (!row) return null;
  const key = `${row.id}:${row.updatedAt}`;
  let ad = compatCache.get(key);
  if (!ad) {
    if (compatCache.size > 64) compatCache.clear();
    ad = makeOpenaiCompat(row);
    compatCache.set(key, ad);
  }
  return ad;
}

const ADAPTERS = { trae, workbuddy, workbuddy_ai, raccoon, modelscope, lobster, zcode };

const { makeCatPaw } = require("./catpaw/adapter.cjs");
ADAPTERS.catpaw = makeCatPaw();

const qoderAuth = require("./qoderAuth.cjs");
const qoderSigner = require("./qoderSigner.cjs");
const { makeQoder } = require("./qoderAdapter.cjs");
const qoderDeps = { fetchStream, pumpSse, httpJson, rules, auth: qoderAuth, signer: qoderSigner, util, store };
const qoder = makeQoder("qoder", qoderDeps);
ADAPTERS.qoder = qoder;

if (store.QODER_INTL_ENABLED) {
  ADAPTERS.qoder_intl = makeQoder("qoder_intl", qoderDeps);
}

const { makeAutoClaw } = require("./autoclaw/adapter.cjs");
const autoclawDeps = { fetchStream, pumpSse, httpJson, rules, util, store, deviceIds, firstByteBudgetMs };
ADAPTERS.autoclaw = makeAutoClaw("autoclaw", autoclawDeps);
if (store.AUTOCLAW_INTL_ENABLED) {
  ADAPTERS.autoclaw_intl = makeAutoClaw("autoclaw_intl", autoclawDeps);
}

const { makeCline } = require("./cline/adapter.cjs");
const clineDeps = { fetchStream, pumpSse, httpJson, rules, util, firstByteBudgetMs };
ADAPTERS.cline_free = makeCline("cline_free", clineDeps);
ADAPTERS.cline_pass = makeCline("cline_pass", clineDeps);

const { makeLoomy } = require("./loomy/adapter.cjs");
const loomyDeps = { fetchStream, pumpSse, httpJson, rules, util, firstByteBudgetMs };
ADAPTERS.loomy = makeLoomy(loomyDeps);

const { makeAccio } = require("./accio/adapter.cjs");
const accioDeps = { fetchStream, pumpSse, httpJson, rules, util, firstByteBudgetMs };
ADAPTERS.accio = makeAccio("accio", accioDeps);
ADAPTERS.accio_cn = makeAccio("accio_cn", accioDeps);

const { makeCodeArts } = require("./codearts/adapter.cjs");
const codeartsDeps = { fetchStream, pumpSse, httpJson, rules, util, firstByteBudgetMs, store };
ADAPTERS.codearts = makeCodeArts(codeartsDeps);

for (const [channel, ad] of Object.entries(ADAPTERS)) assertAdapterContract(channel, ad);

function get(channel) {


  return ADAPTERS[channel] || compatAdapter(channel) || null;
}

function channelModelIds(channel) {
  const ad = get(channel);
  if (!ad) return [];
  const out = [];
  for (const value of ad.models()) {
    const id = String(value || "").trim();
    if (id && !out.some((item) => item.toLowerCase() === id.toLowerCase())) out.push(id);
  }
  return out;
}

function reverseAliasEntry(model, cfg) {
  const rev = (cfg || proxyConfig()).modelReverseAliases || {};
  const direct = rev[String(model || "")];
  if (direct && typeof direct === "object") return direct;
  const lower = String(model || "").toLowerCase();
  for (const [key, value] of Object.entries(rev)) {
    if (key.toLowerCase() === lower && value && typeof value === "object") return value;
  }
  return null;
}

function reverseAliasTarget(model, channel, cfg) {
  const entry = reverseAliasEntry(model, cfg);
  if (!entry) return null;
  const raw = entry[channel];
  if (typeof raw !== "string" || !raw.trim()) return null;
  const target = raw.trim();
  const same = target.toLowerCase() === String(model || "").trim().toLowerCase();
  return same && !nativeModel(channel, target) ? null : target;
}

function nativeModel(channel, model) {
  const ad = get(channel);
  const lower = String(model || "").trim().toLowerCase();
  return !!ad && lower !== "" && ad.models().some((item) => String(item).toLowerCase() === lower);
}

function resolveModelTarget(model, channel, cfg) {
  const normalized = String(model || "").trim();
  if (!normalized || !get(channel)) return null;
  const entry = reverseAliasEntry(normalized, cfg);
  if (entry && Object.prototype.hasOwnProperty.call(entry, channel)) {
    return reverseAliasTarget(normalized, channel, cfg);
  }
  return nativeModel(channel, normalized) ? normalized : null;
}

const refreshInflight = new Map();

function refreshTokenLocked(channel, account, secrets, extraOrigins) {
  const ad = get(channel);
  if (!ad) return Promise.resolve({ ok: false, message: `未知渠道 ${channel}` });
  const key = `${channel}:${(account && (account.id || account.uid)) || ""}`;
  const inflight = refreshInflight.get(key);
  if (inflight) return inflight;
  const p = Promise.resolve()
    .then(() => ad.refreshToken(account, secrets, extraOrigins))
    .finally(() => refreshInflight.delete(key));
  refreshInflight.set(key, p);
  return p;
}


function mergedModels(cfg) {
  const c = cfg || proxyConfig();
  const seen = new Map();
  const catMaps = {};
  for (const channel of Object.keys(ADAPTERS)) catMaps[channel] = catalogMap(channel);


  for (const row of store.channelList()) {
    if (row.kind === "builtin") continue;
    catMaps[row.id] = providerCatalogMap(row);
  }
  for (const [channel, ad] of Object.entries(ADAPTERS)) {
    for (const m of ad.models()) {
      const id = String(m);
      const cur = seen.get(id.toLowerCase());
      if (cur) {
        if (!cur.sources.includes(channel)) cur.sources.push(channel);
      } else {
        seen.set(id.toLowerCase(), { id, object: "model", created: 0, owned_by: channel, sources: [channel] });
      }
    }
  }


  const rev = c.modelReverseAliases || {};
  for (const [unifiedId, chMap] of Object.entries(rev)) {
    if (!unifiedId || !chMap || typeof chMap !== "object") continue;
    const lowerUnified = unifiedId.toLowerCase();
    const mappedSources = Object.keys(chMap).filter((ch) => ADAPTERS[ch] && reverseAliasTarget(unifiedId, ch, c));
    if (!mappedSources.length) continue;
    const existing = seen.get(lowerUnified);
    if (existing) {
      existing.id = unifiedId;
      for (const ch of mappedSources) {
        if (!existing.sources.includes(ch)) existing.sources.push(ch);
      }
    } else {
      seen.set(lowerUnified, {
        id: unifiedId,
        object: "model",
        created: 0,
        owned_by: mappedSources[0] || "custom",
        sources: [...mappedSources],
      });
    }
  }

  for (const row of store.channelList()) {
    if (row.kind === "builtin") continue;
    for (const e of compatModelEntries(row)) {
      const id = `${row.id}/${e.client}`;
      if (seen.has(id.toLowerCase())) continue;
      seen.set(id.toLowerCase(), { id, object: "model", created: 0, owned_by: row.id, sources: [row.id] });
    }
  }

  for (const entry of seen.values()) {
    entry.name = entry.id;
    entry.rate = null;
    entry.capabilities = {};
    entry.contextLength = 0;
    entry.maxOutputTokens = 0;

    for (const channel of entry.sources) {
      let lookupId = entry.id;
      let revMap = rev[entry.id];
      if (!revMap) {
        const lowerId = entry.id.toLowerCase();
        for (const [rk, rv] of Object.entries(rev)) {
          if (rk.toLowerCase() === lowerId) { revMap = rv; break; }
        }
      }
      if (revMap) {
        const mapped = reverseAliasTarget(entry.id, channel, c);
        if (mapped) lookupId = mapped;
      }
      const meta = catMaps[channel].get(lookupId.toLowerCase()) || catMaps[channel].get(entry.id.toLowerCase());
      if (!meta) continue;
      if (meta.name && meta.name !== entry.id && entry.name === entry.id) entry.name = String(meta.name);
      if (entry.rate == null && meta.rate != null && !Number.isNaN(Number(meta.rate))) entry.rate = Number(meta.rate);

      entry.capabilities = mergeCapabilities(entry.capabilities, meta.capabilities);

      const ctxN = Number(meta.contextLength) || 0;
      if (ctxN > entry.contextLength) entry.contextLength = ctxN;
      const outN = Number(meta.maxOutputTokens) || 0;
      if (outN > entry.maxOutputTokens) entry.maxOutputTokens = outN;
    }
  }


  const customMap = c.modelCustom || {};
  for (const entry of seen.values()) {
    let cust = customMap[entry.id];
    if (!cust) {
      const lower = entry.id.toLowerCase();
      for (const [k, v] of Object.entries(customMap)) {
        if (k.toLowerCase() === lower) { cust = v; break; }
      }
    }
    if (cust && typeof cust === "object") {
      if (typeof cust.contextLength === "number" && cust.contextLength > 0) {
        entry.contextLength = cust.contextLength;
      }
      if (typeof cust.maxOutputTokens === "number" && cust.maxOutputTokens > 0) {
        entry.maxOutputTokens = cust.maxOutputTokens;
      }
      if (cust.reasoningEffort) {
        if (cust.reasoningEffort === "off") {
          entry.capabilities = { ...entry.capabilities, reasoning: false };
        } else {
          entry.capabilities = { ...entry.capabilities, reasoning: true };
        }
      }
    }
  }

  return [...seen.values()];
}

function modelOwners(model, cfg) {
  const c = cfg || proxyConfig();
  const lower = String(model || "").toLowerCase();
  const mapped = [];
  const entry = reverseAliasEntry(model, c);


  if (entry) mapped.push(...Object.keys(entry).filter((ch) => ADAPTERS[ch] && channelOn(ch, c) && reverseAliasTarget(model, ch, c)));
  const out = [];
  const seen = new Set();
  for (const ch of mapped) {
    if (seen.has(ch)) continue;
    seen.add(ch);
    out.push(ch);
  }
  for (const [channel, ad] of Object.entries(ADAPTERS)) {
    if (seen.has(channel)) continue;


    if (!channelOn(channel, c)) continue;
    if (ad.models().some((m) => String(m).toLowerCase() === lower)) {
      seen.add(channel);
      out.push(channel);
    }
  }
  return out;
}

function listableModels(cfg) {
  const c = cfg || proxyConfig();
  const disabled = c.disabledModels || [];
  const off = new Set((disabled || []).map((s) => String(s).toLowerCase()));
  const on = (ch) => channelOn(ch, c);
  return mergedModels(c)
    .filter((m) => (m.sources || []).some(on))
    .filter((m) => !off.has(m.id.toLowerCase()));
}

function consistencyReport() {
  const chanIds = new Set(store.CHANNELS.map((c) => c.id));
  const adIds = new Set(Object.keys(ADAPTERS));
  return {
    channelsWithoutAdapter: [...chanIds].filter((id) => !adIds.has(id)),
    adaptersWithoutChannel: [...adIds].filter((id) => !chanIds.has(id)),
  };
}

module.exports = { get, ADAPTERS, channelModelIds, reverseAliasEntry, resolveModelTarget, mergedModels, listableModels, modelOwners, channelOn, httpJson, refreshTokenLocked, setPendingCaptcha, getPendingCaptcha,

  makeOpenaiCompat, compatUrl, statusFromCompatError, compatModelEntries,

  REQUIRED_ADAPTER_METHODS, assertAdapterContract, consistencyReport,

  setModelScopeRefresh,

  __lobsterThink: { createThinkSplitter, splitThinkDelta },
  firstByteBudgetMs, estimateInputTokens, FIRST_BYTE_MS, FIRST_BYTE_MAX_MS,

  sniffImages, mergeCapabilities,

  tokenLimit, traeLimits,

  traeCredits, zcodeCreditPackages, lobsterCreditPackages, parseWbResource,


  fetchStream, pumpSse,

  deviceIds };
