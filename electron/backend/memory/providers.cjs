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

const { API_FORMATS } = require("./config-schema.cjs");
const { LlmClient, gwProvider, DEFAULT_TASK_TAGS, normalizeSourceOrder } = require("./llm/client.cjs");
const frameworkConfig = require("../config.cjs");

const KEY_MASK = "••••••••";

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
}

function guessTags(modelId) {
  const id = String(modelId || "").toLowerCase();
  const tags = [];
  const lightish = /(mini|flash|haiku|small|lite|turbo|8b|7b|instant)/.test(id);
  const heavyish = /(opus|sonnet|pro|max|70b|72b|large|gpt-5|gpt-4o(?!-mini)|claude-3\.5)/.test(id);
  if (lightish) tags.push("light", "dedup", "classify", "tag", "extract");

  if (heavyish || !lightish) tags.push("heavy", "summarize", "distill", "profile", "supersede", "consolidate");
  return [...new Set(tags)];
}

function guessReasoning(modelId) {
  const id = String(modelId || "").toLowerCase();


  const deepseekThinking = /(^|[-_/])deepseek-(flash|v4(?:[.-]|$))/.test(id);
  const thinking = deepseekThinking || /(^|[^a-z0-9])(o1|o3|o4|r1|r2|reason|reasoning|thinking|qwq)($|[^a-z0-9])/.test(id);
  return { enabled: thinking, effort: thinking ? "medium" : "minimal", customBudget: null, visible: false };
}

function guessCaps(modelId) {
  const id = String(modelId || "").toLowerCase();


  const deepseekV4 = /(^|[-_/])deepseek-(flash|v4(?:[.-]|$))/.test(id);
  const deepseekVision = /(^|[-_/])deepseek-(flash|v4\.1-flash)/.test(id);
  return {
    vision: deepseekVision || /(vision|vl|gpt-4o|gemini|claude-3|claude-4|qwen-vl)/.test(id),
    tools: !/(embedding|tts|whisper|dall)/.test(id),
    stream: true,
    jsonMode: !/(claude|anthropic)/.test(id),
    contextWindow: deepseekV4 || /(gemini|1m|200k)/.test(id) ? 1000000 : 128000,
  };
}

function validateBaseUrl(url) {
  const u = String(url || "").trim();
  if (/^https?:\/\//i.test(u)) {
    try {
      new URL(u);
      return "";
    } catch {   }
  }
  return "Base URL 需以 http:// 或 https:// 开头";
}

class ProviderStore {
  constructor(opts) {
    this.memCfg = opts.memCfg;
    this.service = opts.service;
    this.emit = opts.emit || (() => {});
    this.client = new LlmClient({
      service: this.service,
      getConfig: () => this.flat(),
      emit: this.emit,
      gatewayResolver: opts.gatewayResolver,
    });
    this.gatewayResolver = opts.gatewayResolver || (() => null);

    this.quirkLog = [];

    this.secretMigrationError = "";
    try {
      this.migratePlaintextKeys();
    } catch (e) {
      this.secretMigrationError = String((e && e.message) || e);
    }
  }

  flat() {
    return this.service.flat();
  }


  _sealProviderKeys(list) {
    return (Array.isArray(list) ? list : []).map((provider) => {
      const ref = provider && provider.apiKeyRef;
      if (!ref || frameworkConfig.isEncrypted(ref)) return provider;
      return { ...provider, apiKeyRef: frameworkConfig.encryptSecret(ref) };
    });
  }


  migratePlaintextKeys() {
    const list = this.flat()["models.providers"] || [];
    if (!list.some((p) => p && p.apiKeyRef && !frameworkConfig.isEncrypted(p.apiKeyRef))) return false;
    const status = frameworkConfig.secureStorageStatus();
    if (!status.encrypted && status.policy && status.policy.failClosed) {
      this._saveProviders(list.map((provider) => ({ ...provider, apiKeyRef: "" })));
      this.secretMigrationError = status.reason || "安全存储不可用，历史明文 API Key 已清除";
      return "dropped";
    }
    this._saveProviders(list);
    return "migrated";
  }


  _saveProviders(list) {
    const sealed = this._sealProviderKeys(list);
    const r = this.memCfg.set({ "models.providers": sealed }, { local: true });
    if (r && r.ok === false) throw new Error((r.errors || []).join("；") || "供应商配置写入失败");
    this.emit({ type: "provider-status", detail: "供应商配置已更新" });
  }

  _saveModels(list) {
    const r = this.memCfg.set({ "models.models": list }, { local: true });
    if (r && r.ok === false) throw new Error((r.errors || []).join("；") || "模型配置写入失败");
    this.emit({ type: "model-changed" });
  }

  list() {
    const cfg = this.flat();
    const providers = cfg["models.providers"] || [];
    const models = cfg["models.models"] || [];
    return providers.map((p) => {
      const mine = models.filter((m) => m.providerId === p.id);
      return {
        id: p.id,
        name: p.name,
        kind: p.kind || "custom",
        baseUrl: p.baseUrl,
        apiFormat: p.apiFormat || "chat_completions",
        apiKeyMasked: p.apiKeyRef ? KEY_MASK + this._keyTail(p) : "",
        hasKey: !!p.apiKeyRef,
        enabled: p.enabled !== false,
        headers: p.headers || {},
        quirks: p.quirks || {},
        note: p.note || "",
        status: p.status || "unknown",
        lastCheck: p.lastCheck || null,
        modelCount: mine.length,
        enabledModelCount: mine.filter((m) => m.enabled !== false).length,
        isGateway: p.kind === "gateway",
      };
    });
  }


  save(input) {
    if (!input || !input.name || !input.baseUrl) return { ok: false, message: "名称与 Base URL 必填" };
    if (input.apiFormat && !API_FORMATS.includes(input.apiFormat)) return { ok: false, message: "API 格式非法" };
    const urlErr = validateBaseUrl(input.baseUrl);
    if (urlErr) return { ok: false, message: urlErr };
    const list = [...(this.flat()["models.providers"] || [])];
    const idx = input.id ? list.findIndex((p) => p.id === input.id) : -1;
    const prev = idx >= 0 ? list[idx] : null;
    const newBase = String(input.baseUrl).trim().replace(/\/+$/, "");
    const hasNewKey = !!(input.apiKey && input.apiKey !== KEY_MASK && !String(input.apiKey).includes(KEY_MASK));


    if (prev && prev.apiKeyRef && prev.baseUrl !== newBase && !hasNewKey) {
      return { ok: false, message: "修改 Base URL 后必须重新填写 API Key（防止旧 Key 被发往新地址）" };
    }
    let apiKeyRef = prev ? prev.apiKeyRef : "";
    if (hasNewKey) {

      apiKeyRef = frameworkConfig.encryptSecret(String(input.apiKey));
    }
    const entry = {
      id: prev ? prev.id : newId("prov"),
      name: String(input.name).trim(),
      kind: input.kind || "custom",
      baseUrl: newBase,
      apiFormat: input.apiFormat || "chat_completions",
      apiKeyRef,
      headers: input.headers && typeof input.headers === "object" ? input.headers : (prev ? prev.headers : {}),
      quirks: { dropUnsupportedParams: false, maxTokensField: "max_tokens", supportsSystemRole: true, streamUsage: true, ...(prev ? prev.quirks : {}), ...(input.quirks || {}) },
      enabled: input.enabled !== false,
      status: prev ? prev.status : "unknown",
      lastCheck: prev ? prev.lastCheck : null,
      note: input.note || "",
      createdAt: prev ? prev.createdAt : Date.now(),
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    this._saveProviders(list);
    return { ok: true, id: entry.id };
  }

  remove(id) {
    const all = this.flat()["models.models"] || [];
    const models = all.filter((m) => m.providerId !== id);
    this._saveModels(models);
    this._saveProviders((this.flat()["models.providers"] || []).filter((p) => p.id !== id));

    return { ok: true, removedModels: all.length - models.length };
  }

  toggleProvider(id, enabled) {
    const list = [...(this.flat()["models.providers"] || [])];
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) return { ok: false, message: "供应商不存在" };
    list[idx] = { ...list[idx], enabled: enabled !== false };
    this._saveProviders(list);
    return { ok: true, enabled: list[idx].enabled };
  }


  _keyTail(provider) {
    const key = this._apiKeyOf(provider);
    return key ? String(key).slice(-4) : "";
  }


  _apiKeyOf(provider) {
    if (!provider.apiKeyRef) return "";
    return frameworkConfig.decryptSecret(provider.apiKeyRef) || "";
  }

  listModels(providerId) {
    const all = this.flat()["models.models"] || [];
    return (providerId ? all.filter((m) => m.providerId === providerId) : all).map((m) => ({
      ...m,
      reasoning: m.reasoning || { enabled: false, effort: "minimal", customBudget: null },
      tags: m.tags || [],
      enabled: m.enabled !== false,
    }));
  }

  saveModel(input) {
    if (!input || !input.modelId) return { ok: false, message: "modelId 必填" };
    const list = [...(this.flat()["models.models"] || [])];
    const idx = input.id ? list.findIndex((m) => m.id === input.id) : -1;
    if (!input.providerId && idx < 0) return { ok: false, message: "缺少供应商" };
    const prev = idx >= 0 ? list[idx] : null;
    const entry = {
      id: prev ? prev.id : newId("mod"),
      providerId: input.providerId || prev.providerId,
      modelId: String(input.modelId).trim(),
      displayName: (input.displayName || input.modelId).toString().trim(),
      enabled: input.enabled !== false,

      reasoning: input.reasoning
        ? {
            enabled: !!input.reasoning.enabled,
            effort: input.reasoning.effort || "minimal",
            customBudget: input.reasoning.customBudget != null ? Number(input.reasoning.customBudget) : null,
            visible: !!input.reasoning.visible,
          }
        : (prev && prev.reasoning) || guessReasoning(input.modelId),
      caps: input.caps || guessCaps(input.modelId),


      tags: Array.isArray(input.tags) ? input.tags : guessTags(input.modelId),
      priority: Number.isFinite(Number(input.priority)) ? Number(input.priority) : 10,
      temperature: Number.isFinite(Number(input.temperature)) ? Number(input.temperature) : 0.2,
      maxTokens: Number.isFinite(Number(input.maxTokens)) ? Number(input.maxTokens) : 2048,
      note: input.note || "",
      enabledAt: Date.now(),
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    this._saveModels(list);
    return { ok: true, id: entry.id };
  }

  deleteModel(id) {
    this._saveModels((this.flat()["models.models"] || []).filter((m) => m.id !== id));
    return { ok: true };
  }

  toggleModel(id, enabled) {
    const list = [...(this.flat()["models.models"] || [])];
    const idx = list.findIndex((m) => m.id === id);
    if (idx < 0) return { ok: false, message: "模型不存在" };
    list[idx] = { ...list[idx], enabled: enabled !== false };
    this._saveModels(list);
    return { ok: true, enabled: list[idx].enabled };
  }


  batchModel(ids, op, value) {
    const list = [...(this.flat()["models.models"] || [])];
    let changed = 0;
    for (let i = 0; i < list.length; i++) {
      if (!ids.includes(list[i].id)) continue;
      if (op === "enable") list[i] = { ...list[i], enabled: true };
      else if (op === "disable") list[i] = { ...list[i], enabled: false };
      else if (op === "setTags") list[i] = { ...list[i], tags: Array.isArray(value) ? value : list[i].tags };
      else if (op === "setEffort") {
        list[i] = { ...list[i], reasoning: { ...(list[i].reasoning || {}), enabled: value !== "off", effort: value } };
      } else continue;
      changed++;
    }
    this._saveModels(list);
    return { ok: true, changed };
  }


  async probeModel(id) {
    const model = this.listModels().find((m) => m.id === id);
    if (!model) return { ok: false, message: "模型不存在" };
    const provider = this._providerWithKey(model.providerId);
    if (!provider) return { ok: false, message: "供应商不存在" };
    const caps = { ...(model.caps || {}), ...guessCaps(model.modelId) };
    try {
      const r = await this.client.call({
        task: "classify",
        system: "只回答一个字符。",
        messages: [{ role: "user", content: "回答 ok" }],
        effort: "off",
        maxTokens: 8,
        timeoutSec: 20,
        preferModelId: model.modelId,
        pinProviderId: model.providerId,
        noFallback: true,
      });
      caps.stream = true;
      caps.tools = (model.caps && model.caps.tools) !== false;


      caps.lastProbe = { at: Date.now(), ok: true };
    } catch (e) {
      caps.lastProbe = { at: Date.now(), ok: false, message: String(e.message || e) };
    }
    const list = [...(this.flat()["models.models"] || [])];
    const idx = list.findIndex((m) => m.id === id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], caps };
      this._saveModels(list);
    }
    return { ok: true, caps };
  }

  _providerWithKey(id) {

    if (id === "gw-local") {
      const gw = this.gatewayResolver() || {};
      if (!gw.available) return null;
      return { ...gwProvider(this.flat(), gw), apiKeyRef: "" };
    }
    const p = (this.flat()["models.providers"] || []).find((x) => x.id === id);
    if (!p) return null;
    return { ...p, apiKeyRef: this._apiKeyOf(p) };
  }


  gateways() {
    const cfg = this.flat();
    const gw = this.gatewayResolver() || {};
    const base = gwProvider(cfg, gw.available ? gw : { baseUrl: "", fallbackModel: "" });
    const models = (cfg["models.models"] || []).filter((m) => m.providerId === "gw-local");
    return [
      {
        id: base.id,
        name: base.name,
        baseUrl: base.baseUrl,
        available: !!gw.available,
        urlOverride: cfg["models.gatewayUrl"] || "",
        modelCount: models.length,
        enabledModelCount: models.filter((m) => m.enabled !== false).length,
        fallbackModel: gw.fallbackModel || "",
      },
    ];
  }

  async test(providerId, modelId) {
    const provider = this._providerWithKey(providerId);
    if (!provider) return { ok: false, message: "供应商不存在" };
    const result = await this.client.testProvider(provider, modelId);
    const list = [...(this.flat()["models.providers"] || [])];
    const idx = list.findIndex((p) => p.id === providerId);
    if (idx >= 0) {
      const status = result.l1.ok && result.l2.ok && result.l3.ok ? "online" : result.l3.ok || result.l2.ok ? "rate_limited" : "offline";
      list[idx] = { ...list[idx], status, lastCheck: { at: Date.now(), ok: !!result.l3.ok, latencyMs: result.l1.latencyMs, models: result.l2.models || 0 } };
      this._saveProviders(list);
    }
    this.emit({ type: "provider-status", providerId, status: result.l3.ok ? "online" : "offline" });
    return { ok: true, ...result };
  }

  async fetchModels(providerId) {
    const provider = this._providerWithKey(providerId);
    if (!provider) return { ok: false, message: "供应商不存在" };
    const list = await this.client.fetchModels(provider);
    return { ok: true, models: list.map((m) => ({ id: m.id, tags: guessTags(m.id), reasoning: guessReasoning(m.id), caps: guessCaps(m.id) })) };
  }

  async testCall(providerId, modelId, effort) {
    const provider = this._providerWithKey(providerId);
    if (!provider) return { ok: false, message: "供应商不存在" };
    if (!modelId) return { ok: false, message: "请指定模型" };
    const t0 = Date.now();
    try {
      const r = await this.client.call({
        task: "classify",
        system: "你是连通性测试探针，只回一个词。",
        messages: [{ role: "user", content: "ping" }],
        effort: effort || "off",
        maxTokens: 24,
        timeoutSec: 30,
        preferModelId: modelId,
        pinProviderId: providerId,
        noFallback: true,
      });
      return { ok: true, latencyMs: Date.now() - t0, text: r.text.slice(0, 200), modelId: r.modelId, providerId: r.providerId, effort: r.effort, usage: r.usage };
    } catch (e) {
      return { ok: false, message: String(e.message || e), tried: e.tried || [] };
    }
  }

  quirks(providerId) {
    const memo = providerId ? this.client.quirksMemo[providerId] : this.client.quirksMemo;
    return { memo: memo || {}, log: this.quirkLog.slice(-100) };
  }

  sources() {
    const cfg = this.flat();


    const order = normalizeSourceOrder(cfg["models.sourceOrder"]);
    const providers = (cfg["models.providers"] || []).filter((p) => p.enabled !== false);
    const degrade = cfg["models.degrade"] || {};
    const degradeBound = !!(degrade.providerId && degrade.modelId);
    return {
      order,
      tagDefs: cfg["models.tagDefs"] || [],
      sources: order.map((key) => {
        if (key === "gateway") {
          return { key, available: false, detail: "本机网关状态由 proxy 模块提供（见「反代网关」页）" };
        }
        if (key === "custom") {
          return { key, available: providers.length > 0, detail: `${providers.length} 个已启用供应商` };
        }

        return {
          key,
          available: !!degrade.enabled && degradeBound,
          detail: degradeBound ? "全部失败时的兜底" : "未绑定兜底模型（到「路由与降级链」配置后生效）",
        };
      }),
      routing: cfg["models.routing"] || [],
      taskEffort: cfg["models.taskEffort"] || {},
      degrade,
    };
  }

  saveSources(payload) {
    const entries = {};
    if (Array.isArray(payload.order)) entries["models.sourceOrder"] = payload.order;
    if (Array.isArray(payload.routing)) entries["models.routing"] = payload.routing;
    if (payload.taskEffort && typeof payload.taskEffort === "object") entries["models.taskEffort"] = payload.taskEffort;
    if (Array.isArray(payload.tagDefs)) entries["models.tagDefs"] = payload.tagDefs;
    if (payload.degrade && typeof payload.degrade === "object") entries["models.degrade"] = payload.degrade;
    if (!Object.keys(entries).length) return { ok: false, message: "没有要保存的内容" };
    const r = this.memCfg.set(entries, { local: true });
    if (r && r.ok === false) return { ok: false, message: (r.errors || []).join("；") || "配置写入失败" };
    this.emit({ type: "model-changed", detail: "路由与来源配置已更新" });
    return { ok: true };
  }


  routingPreview() {
    const cfg = this.flat();
    const routes = cfg["models.routing"] || [];
    const tagDefs = cfg["models.tagDefs"] || [];
    const providers = cfg["models.providers"] || [];
    const models = cfg["models.models"] || [];
    const tasks = ["extract", "summarize", "tag", "classify", "supersede", "distill", "consolidate", "profile", "dedup"];

    const modelStateOf = (route) => {
      if (!route || !route.modelId) return "";
      const m = models.find((x) => x.modelId === route.modelId && (!route.providerId || x.providerId === route.providerId));
      if (!m) return "missing";
      if (m.enabled === false) return "disabled";
      if (m.providerId !== "gw-local" && !providers.some((p) => p.id === m.providerId && p.enabled !== false)) return "provider-off";
      return "ok";
    };
    return tasks.map((task) => {
      const route = routes.find((r) => r.task === task);
      const tags = route && Array.isArray(route.tags) && route.tags.length ? route.tags : DEFAULT_TASK_TAGS[task] || [task];
      const chain = this.client.resolveCandidates(task, {}).map((c) => ({
        providerId: c.provider.id,
        providerName: c.provider.name || c.provider.id,
        modelId: c.model.modelId,
        priority: c.model.priority || 10,
        source: c.source,
        fallback: !!c.model.fallback,
      }));
      return {
        task,
        tags,
        effort: (cfg["models.taskEffort"] || {})[task] || "",
        providerId: (route && route.providerId) || "",
        modelId: (route && route.modelId) || "",
        modelState: modelStateOf(route),
        chain,
        tagFallback: chain.some((c) => c.fallback),
        tagDefs,
      };
    });
  }

  usage(days) {
    return this.service.index.llmUsageByProvider(days || 30);
  }
}

module.exports = { ProviderStore, KEY_MASK, guessTags, guessReasoning, guessCaps };
