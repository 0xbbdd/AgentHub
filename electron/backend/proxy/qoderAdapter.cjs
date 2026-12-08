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
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const hostPlatform = require("../platform/index.cjs");

function campaignHeaders(c, account, secrets, risk, U) {
  return {
    Authorization: `Bearer ${secrets.token}`,
    Accept: "application/json",
    "User-Agent": c.userAgent || "Qoder",
    "Cosy-ClientType": "10",
    "Cosy-Version": c.cosyVersion || "0.4.3",
    "Cosy-MachineId": (account.meta && account.meta.machineId) || account.machineId || "",
    "Cosy-MachineOS": osVersion(),
    "Cosy-MachineHostname": U.byteSafeHeaderValue(os.hostname()),
    "Cosy-MachineToken": risk.machineToken,
    "Cosy-MachineType": risk.machineType,
    "Cosy-MachineCode": risk.machineCode,
  };
}

function osVersion() {
  try {
    return hostPlatform.hostFingerprint();
  } catch {
    return "";
  }
}

function parseQueueAdvice(inner, msg) {
  let secs = 0;
  let queueType = "";
  let current = inner;
  let text = String(msg || "");
  for (let depth = 0; depth < 5; depth++) {
    let node = current;
    if (node == null && text) {
      try { node = JSON.parse(text); } catch { break; }
    }
    if (!node || typeof node !== "object") break;
    const raw = node.retryAfterSeconds ?? node.retry_after_seconds ?? node.waitTime ?? node.wait_time;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0 && !secs) secs = n;
    if (!queueType && typeof node.queueType === "string") queueType = node.queueType;

    const next = node.message ?? node.body ?? node.data;
    if (typeof next === "string" && next.trim()) { text = next; current = null; continue; }
    if (next && typeof next === "object") { current = next; continue; }
    break;
  }
  return {
    ...(secs ? { retryAfterSecs: secs, retryAfterMs: secs * 1000 } : {}),
    ...(queueType ? { queueType } : {}),
  };
}

const STATIC_MODELS_BY_PRODUCT = {
  qoder: [
    { id: "auto", name: "Auto" },
    { id: "qfmodel", name: "Qwen3.8-Flash" },
    { id: "qmodel_38max", name: "Qwen3.8-Max" },
    { id: "qmodel", name: "Qwen3.7-Plus" },
    { id: "q37fmodel", name: "Qwen3.7-Flash" },
    { id: "qmodel_latest", name: "Qwen3.7-Max" },
    { id: "dfmodel", name: "DeepSeek-Flash" },
    { id: "dmodel", name: "DeepSeek-V4-Pro" },
    { id: "gfmodel", name: "GLM-5.3-Flash" },
    { id: "gmodel", name: "GLM-5.3" },
    { id: "gm51model", name: "GLM-5.2" },
    { id: "kmodel", name: "Kimi-K2.8-Preview" },
    { id: "kmodel_latest", name: "Kimi-K3" },
    { id: "mmodel", name: "MiniMax-M2.7" },
  ],

};


const STATIC_MODELS = STATIC_MODELS_BY_PRODUCT.qoder;


function staticModelsOf(product) {
  return STATIC_MODELS_BY_PRODUCT[product] || [];
}


const DEFAULT_SCENE = "assistant";


const newId = () => crypto.randomUUID();


function toQoderMessages(messages) {
  const out = [];
  const systemHeads = [];


  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== "object") continue;
    let role = String(m.role || "user");
    if (role === "developer") role = "system";
    if (!["system", "user", "assistant", "tool"].includes(role)) continue;
    let content = m.content;
    if (typeof content === "string") {
      content = [{ type: "text", text: content }];
    } else if (Array.isArray(content)) {
      content = content
        .map((part) => {
          if (!part || typeof part !== "object") return null;
          if (part.type === "text" && typeof part.text === "string") return { type: "text", text: part.text };

          if (part.type === "image_url") return { type: "image_url", image_url: part.image_url };
          return null;
        })
        .filter(Boolean);
    } else {
      content = [];
    }
    const item = { role, content };
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) item.tool_calls = m.tool_calls;
    if (m.tool_call_id) item.tool_call_id = m.tool_call_id;
    if (m.name) item.name = m.name;


    const hasContent = Array.isArray(content) && content.length > 0;
    const hasTools = Array.isArray(item.tool_calls) && item.tool_calls.length > 0;
    if (!hasContent && !hasTools) continue;
    if (role === "system") systemHeads.push(item);
    else out.push(item);
  }

  return [...systemHeads, ...out];
}


function toQoderTools(tools) {
  if (!Array.isArray(tools)) return [];
  return tools
    .filter((t) => t && typeof t === "object" && t.type === "function" && t.function && t.function.name)
    .map((t) => ({ type: "function", function: t.function }));
}

function makeQoder(product, deps) {
  const { fetchStream, pumpSse, httpJson, rules, auth, signer, store, util } = deps;


  const U = util || require("./util.cjs");
  const cfg = () => (rules.get("headers.json") || {})[product] || {};

  function creditPackagesOf(d, planExpiresAt, num) {
    const out = [];
    const push = (code, name, q, expiresAt) => {
      if (!q || typeof q !== "object") return;
      const hasTotal = Number.isFinite(Number(q.total)) || Number.isFinite(Number(q.cap));
      const total = !hasTotal ? -1 : (Number.isFinite(Number(q.total)) ? Number(q.total) : Number(q.cap));
      const r2 = (v) => Math.round(v * 100) / 100;
      out.push({
        code: String(code).slice(0, 128),
        name: String(name).slice(0, 128),

        total: r2(total),
        used: r2(num(q.used)),


        remaining: r2(Math.max(0, num(q.remaining))),
        expiresAt: expiresAt || 0,
        ord: out.length,
      });
    };
    push("user", "套餐额度", d.userQuota, planExpiresAt);
    push("addon", "资源包", d.addOnQuota, 0);
    push("org", "组织资源包", d.orgResourcePackage, 0);
    for (const p of Array.isArray(d.dedicatedResourcePackages) ? d.dedicatedResourcePackages : []) {
      if (!p || typeof p !== "object") continue;

      if (p.available === false) continue;
      const label = (Array.isArray(p.displayLabels) && p.displayLabels[0] && p.displayLabels[0].title) || "专用资源包";
      push(p.id || `dedicated${out.length}`, label, p, U.normalizeExpiryMs(p.expiresAt));
    }
    return out;
  }

  const sessionPool = new Map();
  const SESSION_POOL_MAX = 12;

  async function acquireSession(account, secrets) {
    const uid = (account && account.uid) || "";
    const machineId = (account && account.meta && account.meta.machineId) || account.machineId || "";
    const token = (secrets && secrets.token) || "";
    const k = `${uid}|${machineId}|${token}`;
    let entry = sessionPool.get(k);
    if (!entry) {
      let session;
      try {
        session = await signer.createSession({ product, token, uid, machineId });
      } catch (e) {

        throw Object.assign(new Error(`Qoder 签名器不可用：${String((e && e.message) || e).slice(0, 240)}`), {
          status: 503,
          qoderSignerDown: true,
        });
      }


      const existing = sessionPool.get(k);
      if (existing) {
        try { session.free && session.free(); } catch {   }
        entry = existing;
      } else {
        entry = { session, at: Date.now(), inUse: 0 };
        sessionPool.set(k, entry);
      }
      while (sessionPool.size > SESSION_POOL_MAX) {
        let evictKey = null;
        let oldest = Infinity;
        for (const [ek, ev] of sessionPool) {
          if (ev.inUse > 0) continue;
          if (ev.at < oldest) { oldest = ev.at; evictKey = ek; }
        }
        if (!evictKey) break;
        const ev = sessionPool.get(evictKey);
        sessionPool.delete(evictKey);
        try { ev.session.free && ev.session.free(); } catch {   }
      }
    }
    entry.inUse += 1;
    entry.at = Date.now();
    return {
      session: entry.session,
      release() {
        entry.inUse = Math.max(0, entry.inUse - 1);
        entry.at = Date.now();
      },
    };
  }


  let catalogCache = { at: 0, byKey: new Map(), raw: null };
  function catalogIndex() {
    const file = path.join(rules.rulesDir(), "catalog.json");
    let st = 0;
    try { st = fs.statSync(file).mtimeMs; } catch {   }
    if (catalogCache.raw && catalogCache.at === st) return catalogCache;
    const all = (() => {
      try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
    })();
    const entry = all[product];
    const byKey = new Map();
    for (const m of (entry && Array.isArray(entry.models) ? entry.models : [])) {
      if (m && m.id) byKey.set(String(m.id).toLowerCase(), m);
    }
    catalogCache = { at: st, byKey, raw: entry || null };
    return catalogCache;
  }


  function modelMeta(key) {
    const hit = catalogIndex().byKey.get(String(key || "").toLowerCase());
    return hit || { id: key, name: key, capabilities: { reasoning: false, tools: true }, contextLength: 0, maxOutputTokens: 0 };
  }

  return {

    __creditPackagesForTest: creditPackagesOf,
    id: product,
    refreshWindowSec: 86400,

    cfg,

    models() {


      const byKey = catalogIndex().byKey;
      if (byKey.size) return [...byKey.keys()];
      return staticModelsOf(product).map((m) => m.id);
    },

    async fetchModels(account, secrets) {
      const uid = (account && account.uid) || "";
      if (!uid) return { ok: false, message: "缺少 uid，无法定位模型目录缓存" };
      const blob = auth.readCatalogBlob(product, uid);
      if (!blob) return { ok: false, message: "本机无模型目录缓存（该客户端尚未登录使用过）" };
      let entry;
      try {
        entry = await acquireSession(account, secrets);
      } catch (e) {
        return { ok: false, message: `签名器不可用：${String((e && e.message) || e).slice(0, 120)}` };
      }
      let json;
      try {
        json = JSON.parse(entry.session.modelCacheDecrypt(blob, uid));
      } catch (e) {
        return { ok: false, message: `目录解密失败：${String((e && e.message) || e).slice(0, 120)}` };
      } finally {
        entry.release();
      }
      const scene = json[DEFAULT_SCENE] || json.chat || [];
      const seen = new Map();

      const order = [DEFAULT_SCENE, "chat", "quest", "developer", ...Object.keys(json)];
      for (const sc of order) {
        const arr = json[sc];
        if (!Array.isArray(arr)) continue;
        for (const m of arr) {
          if (!m || !m.key || seen.has(m.key)) continue;
          if (m.enable === false) continue;
          const ctxTiers = m.context_config && typeof m.context_config === "object" ? Object.values(m.context_config) : [];
          const ctxMax = ctxTiers.reduce((n, t) => Math.max(n, Number((t && t.token_count) || 0)), 0);
          const efforts = (() => {
            const e = m.thinking_config && m.thinking_config.enabled && m.thinking_config.enabled.efforts;
            return e && typeof e === "object" ? Object.keys(e) : [];
          })();
          seen.set(m.key, {
            id: String(m.key),
            name: String(m.display_name || m.key),
            rate: m.price_factor != null ? Number(m.price_factor) : null,
            capabilities: { reasoning: !!m.is_reasoning, tools: true, images: !!m.is_vl },
            reasoning: efforts.length
              ? { effort: null, defaultEffort: "", supportedEfforts: efforts }
              : null,
            contextLength: ctxMax || Number(m.max_input_tokens) || 0,
            maxOutputTokens: 0,

            isFree: m.is_free === true || Number(m.price_factor) === 0,
            scene: sc,
          });
        }
      }
      const models = [...seen.values()];
      if (!models.length) return { ok: false, message: "目录为空（结构可能已变更）" };
      return { ok: true, models, scene: DEFAULT_SCENE, modelCount: seen.size };
    },


    headers() {
      const c = cfg();
      return {
        "content-type": "application/json",
        accept: "text/event-stream",
        "user-agent": c.userAgent || "qoder/0.4.3",
      };
    },


    rewriteBody(model, body, account, meta) {
      const key = String(model || "").toLowerCase();
      const m = modelMeta(key);
      const requestId = (meta && meta.requestId) || newId();
      const sessionId = (meta && meta.sessionId) || newId();
      return {
        session_id: sessionId,
        source_session_id: "",
        request_id: requestId,
        request_set_id: requestId,
        model_config: {
          key,
          display_name: m.name || key,
          model: "",
          format: "openai",
          is_vl: !!(m.capabilities && m.capabilities.images),
          is_reasoning: !!(m.capabilities && m.capabilities.reasoning),
          api_key: "",
          url: "",
          source: "system",
          max_input_tokens: m.contextLength || 180000,
        },
        messages: toQoderMessages(body && body.messages),
        tools: toQoderTools(body && body.tools),
        business: {},

        ...(body && body.temperature != null ? { temperature: body.temperature } : {}),
        ...(body && body.max_tokens != null ? { max_tokens: body.max_tokens } : {}),
        ...(body && body.stop != null ? { stop: body.stop } : {}),
        ...(body && body.reasoning_effort ? { reasoning_effort: body.reasoning_effort } : {}),
      };
    },

    async chat({ account, secrets, model, body, emit, meta }) {
      const c = cfg();
      const gateway = c.gateway || auth.PRODUCTS[product].gateway;
      const machineId = (account.meta && account.meta.machineId) || account.machineId || "";
      const uid = account.uid || "";
      const key = String(model || "").toLowerCase();


      const req = this.rewriteBody(key, body, account, meta);


      const entry = await acquireSession(account, secrets);
      const session = entry.session;

      let signed;
      try {
        signed = session.prepareInferRequest(gateway, JSON.stringify(req), key, "system");
      } catch (e) {
        entry.release();
        throw e;
      }
      const headers = { ...signed.headers };
      const payloadLen = signed.body.length;

      let resp = null;
      let cancelTimer = () => {};
      const result = { status: 200, planLimit: false };
      let settled = false;
      let sentDelta = false;
      try {
        const r = await fetchStream(signed.url, {
          method: "POST",
          headers,
          body: signed.body,

          redirect: "error",
          firstByteMs: c.firstByteMs || 30000,
        });
        resp = r.resp;
        cancelTimer = r.cancelTimer;
      } finally {


        entry.release();
      }
      try {
        await pumpSse(resp, (_event, raw) => {
          if (!settled) { settled = true; cancelTimer(); }
          if (!raw) return;
          let env = null;
          try { env = JSON.parse(raw); } catch { return; }

          const code = String(env.statusCode || "");
          if (code && code !== "OK") {
            const inner = (() => { try { return JSON.parse(env.body); } catch { return null; } })();
            const innerCode = inner && (inner.code || inner.errorCode);
            const msg = (inner && (inner.message || inner.error)) || code;
            if (String(innerCode) === "101" || /Signature invalid/i.test(String(msg))) {

              emit({ type: "error", status: 403, code: "signature_invalid", message: "Qoder 签名被拒（客户端版本可能已变更，请更新适配器）" });
              return;
            }
            if (String(innerCode) === "116" || /quota exceeded/i.test(String(msg))) {
              result.planLimit = true;
              emit({ type: "error", status: 402, code: 116, message: msg });
              return;
            }

            if (String(innerCode) === "10605" || /排队/.test(String(msg))) {
              const queue = parseQueueAdvice(inner, msg);
              emit({
                type: "error",
                status: 429,
                code: 10605,
                message: `Qoder 模型排队中${queue.retryAfterSecs ? `（上游建议 ${queue.retryAfterSecs}s 后重试）` : ""}：${String(msg)}`,
                ...(queue.retryAfterMs ? { retryAfterMs: queue.retryAfterMs } : {}),
              });
              return;
            }
            const st = code === "UNAUTHORIZED" || /token|unauthor/i.test(String(msg)) ? 401 : 502;
            emit({ type: "error", status: st, code: innerCode || code, message: String(msg) });
            return;
          }
          const text = env.body;
          if (typeof text !== "string") return;
          if (text === "[DONE]") { emit({ type: "finish", reason: "" }); return; }
          let chunk = null;
          try { chunk = JSON.parse(text); } catch { return; }

          if (!chunk || typeof chunk !== "object") return;
          const choice = Array.isArray(chunk.choices) && chunk.choices[0];
          if (choice) {
            if (choice.delta && Object.keys(choice.delta).length) {

              if (U.hasConsumableDelta(choice.delta)) sentDelta = true;
              emit({ type: "delta", delta: choice.delta });
            }
            if (choice.finish_reason) emit({ type: "finish", reason: choice.finish_reason });
          }
          if (chunk.usage) {
            emit({
              type: "usage",
              usage: {
                ...chunk.usage,
                prompt_tokens: Number(chunk.usage.prompt_tokens) || 0,
                completion_tokens: Number(chunk.usage.completion_tokens) || 0,
                total_tokens: Number(chunk.usage.total_tokens) || 0,
              },
            });
          }
        });
      } catch (e) {

        if (sentDelta) {
          emit({ type: "error", status: 502, message: `流中断：${String((e && e.message) || e).slice(0, 120)}` });
          return result;
        }
        throw e;
      } finally {
        cancelTimer();

      }
      return result;
    },

    async queryCredits(account, secrets) {
      const c = cfg();
      const bases = [c.quotaBase, c.gateway, c.openApi].filter(Boolean).filter((b, i, arr) => arr.indexOf(b) === i);
      let last = null;
      for (const base of bases) {
        const url = `${String(base).replace(/\/+$/, "")}${c.quotaPath || "/api/v2/quota/usage"}?requestId=${newId()}`;
        const r = await httpJson(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${secrets.token}`, Accept: "application/json", "user-agent": c.userAgent || "qoder/0.4.3" },
        }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
        if (r.status === 401) return { authError: true, message: "凭证失效（token is not active）" };
        if (r.ok && r.data) {
          const d = r.data;
          const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
          const remaining = num(d.userQuota && d.userQuota.remaining) + num(d.addOnQuota && d.addOnQuota.remaining);
          const expiresAt = num(d.expiresAt);
          if (d.userQuota || d.addOnQuota) {
            return {
              credits: Math.round(remaining * 100) / 100,
              expiresAt,
              packages: creditPackagesOf(d, expiresAt, num),
              userType: d.userType || "",
              detail: { userQuota: d.userQuota || null, addOnQuota: d.addOnQuota || null },
            };
          }
          if (Number.isFinite(Number(d.credits))) return { credits: Number(d.credits), expiresAt };
          return { unavailable: true, message: "额度结构未识别（接口可能已变更）" };
        }
        last = r;
      }
      return { error: `额度查询失败 HTTP ${(last && last.status) || 0}（已试 ${bases.length} 个域）` };
    },

    async checkin(account, secrets) {
      const c = this.cfg();

      const base = c.openApi || c.quotaBase || auth.PRODUCTS[product].openApi || "https://openapi.qoder.com.cn";
      const uid = (account && account.uid) || "";
      const risk = auth.readRiskIdentity ? auth.readRiskIdentity(product, uid) : null;
      if (!risk) {

        return { ok: false, unavailable: true, message: "需安装 Qoder 客户端（领取接口要求其风控身份 runtime-info.exe）" };
      }
      const hdrs = campaignHeaders(c, account, secrets, risk, U);
      const listUrl = `${String(base).replace(/\/+$/, "")}/sash/api/v1/me/campaigns?forceRefresh=true`;
      let list;
      try {
        list = await httpJson(listUrl, { method: "GET", headers: hdrs });
      } catch (e) {
        return { ok: false, message: `活动列表请求失败：${(e && e.message) || e}` };
      }
      if (list.status === 401 || list.status === 403) return { authError: true, message: "凭证失效（活动接口不接受该 token）" };
      if (!list.ok || !list.data) return { ok: false, message: `活动列表 HTTP ${list.status}` };
      const campaigns = Array.isArray(list.data.campaigns) ? list.data.campaigns : [];
      const claimable = campaigns.filter((x) => x && x.actionType === "CLAIM_BENEFIT" && x.claimStatus === "CLAIMABLE" && x.campaignId);
      if (!claimable.length) {

        const claimed = campaigns.filter((x) => x && x.claimStatus === "CLAIMED");
        const nowSec = Math.floor(Date.now() / 1000);
        let nextWindowSec = Infinity;
        for (const x of campaigns) {
          if (!x || x.claimStatus !== "CLAIMED" || x.actionType !== "CLAIM_BENEFIT") continue;
          const end = Number(x.endAt);
          if (end > nowSec && end < nextWindowSec) nextWindowSec = end;
        }
        if (Number.isFinite(nextWindowSec)) {
          const retryAt = nextWindowSec * 1000 + 5 * 60000;
          return {
            ok: true,
            already: true,
            deferred: true,
            retryAt,
            message: `当前窗口已领取；下一窗口开放后（每日 10:00 UTC+8）自动重试`,
          };
        }
        return {
          ok: true,
          already: true,
          message: claimed.length ? "今日已领取" : "当前没有可领取的活动",
        };
      }
      let claimedAny = 0;
      let replayedAny = 0;
      let lastMsg = "";
      for (const cmp of claimable) {
        const url = `${String(base).replace(/\/+$/, "")}/sash/api/v1/me/campaigns/${encodeURIComponent(cmp.campaignId)}/claim`;
        let r;
        try {
          r = await httpJson(url, { method: "POST", headers: { ...hdrs, "Content-Type": "application/json" }, body: "{}" });
        } catch (e) {
          lastMsg = `领取请求失败：${(e && e.message) || e}`;
          continue;
        }
        if (r.status === 401 || r.status === 403) return { authError: true, message: "凭证失效" };


        if (r.status === 409 && r.data && r.data.result === "ALREADY_CLAIMED") {
          replayedAny += 1;
          lastMsg = "今日已领取";
          continue;
        }
        if (!r.ok || !r.data) {
          const code = r.data && r.data.errorCode;

          lastMsg = code === "GRANT_NOT_FOUND" ? "活动尚未就绪（GRANT_NOT_FOUND），请稍后重试" : `领取失败 HTTP ${r.status}${code ? ` ${code}` : ""}`;
          continue;
        }
        if (r.data.replayed === true) {


          replayedAny += 1;
          lastMsg = "今日已领取";
          continue;
        }
        if (r.data.status === "CLAIMED") {
          claimedAny += 1;
          const amt = r.data.benefit && Number(r.data.benefit.amount);
          lastMsg = Number.isFinite(amt) ? `领取成功 +${amt} Credits` : "领取成功";
        } else {
          lastMsg = `领取未生效（status=${r.data.status || "unknown"}）`;
        }
      }
      if (claimedAny > 0) return { ok: true, message: lastMsg || "领取成功" };

      if (replayedAny > 0) return { ok: true, already: true, message: lastMsg || "今日已领取" };
      return { ok: false, message: lastMsg || "领取失败" };
    },

    async checkinStatus(account, secrets) {
      const c = this.cfg();
      const base = c.openApi || auth.PRODUCTS[product].openApi || "https://openapi.qoder.com.cn";
      const uid = (account && account.uid) || "";
      const risk = auth.readRiskIdentity ? auth.readRiskIdentity(product, uid) : null;
      if (!risk) return { unavailable: true, message: "需安装 Qoder 客户端（风控身份不可用）" };
      const hdrs = campaignHeaders(c, account, secrets, risk, U);
      try {
        const list = await httpJson(`${String(base).replace(/\/+$/, "")}/sash/api/v1/me/campaigns?forceRefresh=true`, { method: "GET", headers: hdrs });
        if (list.status === 401 || list.status === 403) return { authError: true, message: "凭证失效" };
        if (!list.ok || !list.data) return { unavailable: true, message: `活动列表 HTTP ${list.status}` };
        const campaigns = Array.isArray(list.data.campaigns) ? list.data.campaigns : [];
        const n = campaigns.filter((x) => x && x.actionType === "CLAIM_BENEFIT" && x.claimStatus === "CLAIMABLE").length;
        if (n > 0) return { ok: true, claimable: n, message: `有 ${n} 个活动可领取` };
        const claimed = campaigns.filter((x) => x && x.claimStatus === "CLAIMED").length;
        return { ok: true, already: true, message: claimed ? "今日已领取" : "当前无可领取活动" };
      } catch (e) {
        return { unavailable: true, message: `活动列表请求失败：${(e && e.message) || e}` };
      }
    },

    async refreshToken(account, secrets) {
      if (!secrets.refreshToken) return { ok: false, message: "无 refreshToken，请从本机重新导入" };
      const machineId = (account.meta && account.meta.machineId) || account.machineId || "";
      const r = await auth.refreshDeviceToken(product, secrets.refreshToken, machineId);
      if (!r.ok) return { ok: false, message: r.message || `刷新失败 HTTP ${r.status}` };
      return { ok: true, token: r.token, refreshToken: r.refreshToken, expiresAt: r.expiresAt, refreshTokenExpiresAt: r.refreshTokenExpiresAt };
    },
  };
}

module.exports = { makeQoder, STATIC_MODELS, DEFAULT_SCENE, toQoderMessages, toQoderTools };
