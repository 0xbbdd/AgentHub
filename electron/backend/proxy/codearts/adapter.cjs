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

const signer = require("./signer.cjs");
const credentials = require("./credentials.cjs");
const session = require("./session.cjs");
const streamFault = require("./stream_fault.cjs");
const models = require("./models.cjs");
const balance = require("./balance.cjs");
const welfare = require("./welfare.cjs");
const redact = require("./redact.cjs");
const oauth = require("./oauth.cjs");

const CHAT_PATH = "/api/v2/chat/completions";
const DEFAULT_PLUGIN_NAME = "snap_vscode";
const DEFAULT_PLUGIN_VERSION = "26.9.101";
const DEFAULT_LANGUAGE = "en-us";

function makeCodeArts(deps) {
  const { fetchStream, pumpSse, httpJson, rules, util, firstByteBudgetMs, store } = deps;
  const cfg = () => (rules.get("headers.json") || {}).codearts || {};
  const channel = "codearts";


  function chatHeaders(c, upstreamModel, benefit) {
    const headers = [
      ["Content-Type", "application/json"],
      ["Accept", "text/event-stream"],
      ["X-Plugin-Version", `Vscode_${c.pluginVersion || DEFAULT_PLUGIN_VERSION}`],
      ["X-Language", c.language || DEFAULT_LANGUAGE],
      ["plugin-name", c.pluginName || DEFAULT_PLUGIN_NAME],
      ["plugin-version", c.pluginVersion || DEFAULT_PLUGIN_VERSION],
      ["model-id", upstreamModel],
      ["model-name", upstreamModel],
      ["x-model-id", upstreamModel],
    ];
    if (benefit) headers.push(["maas_type", "benefit"]);
    return headers;
  }


  function catalogEntries() {
    try {
      const file = `${rules.rulesDir()}/catalog.json`;
      const all = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
      const entry = all && all[channel];
      return entry && Array.isArray(entry.models) ? entry.models : [];
    } catch {
      return [];
    }
  }


  const baseOf = () => String(cfg().base || "https://snap-access.cn-north-4.myhuaweicloud.com").replace(/\/+$/, "");

  function persist(account, fresh) {
    if (!fresh || !fresh.refreshed || !fresh.fields || !account || !account.id) return;
    try {
      store.updateAccount(account.id, fresh.fields);
    } catch {   }
  }


  async function credentialOf(account, secrets, force) {
    const fresh = await credentials.ensureFresh(account, secrets, !!force);
    if (fresh.ok) persist(account, fresh);
    return fresh;
  }

  return {
    id: channel,
    cfg,


    stateful: () => true,

    models() {
      return catalogEntries().map((m) => m.id);
    },
    modelEntries() {
      return catalogEntries();
    },


    async chat() {
      throw Object.assign(new Error("CodeArts 走会话式转发，不走单请求路径（内部错误：编排层未按 stateful 分流）"), { status: 503 });
    },

    async chatSession({ account, secrets, model, body, emit, meta }) {
      const c = cfg();
      const base = baseOf();


      const fresh = await credentialOf(account, secrets, false);
      if (!fresh.ok) {
        throw Object.assign(new Error(fresh.message), { status: fresh.status || 503 });
      }
      const credential = fresh.credential;
      if (!credentials.valid(credential)) {
        throw Object.assign(new Error("CodeArts 账号缺少可用的临时凭据，请重新登录"), { status: 503 });
      }


      const catalog = catalogEntries();
      if (!catalog.length) {
        throw Object.assign(new Error("CodeArts 模型目录还没拉取过：请先在模型页对该账号执行一次「获取模型」"), { status: 503 });
      }
      const upstreamModel = models.resolveModelId(catalog, model);
      if (!upstreamModel) {
        throw Object.assign(new Error(`CodeArts 目录里没有模型「${model}」（大小写已归一，仍匹配不到）`), { status: 404 });
      }
      const benefit = models.isBenefitId(catalog, upstreamModel);


      const identity = session.identityOf(credential, account && account.id);
      const gateOverride = account && account.maxConcurrent;
      const permit = session.acquire(identity, gateOverride);
      if (!permit.acquired) {
        throw Object.assign(new Error(permit.message), { status: 409, switchable: false });
      }

      const headers = chatHeaders(c, upstreamModel, benefit);
      const payload = Buffer.from(JSON.stringify({ ...body, model: upstreamModel, stream: true }), "utf8");
      const url = `${base}${c.chatPath || CHAT_PATH}`;
      const firstByteMs = firstByteBudgetMs(payload.toString("utf8"));


      const signedHeaders = signer.sign("POST", url, headers, payload, credential, false);

      let resp = null;
      let cancelTimer = () => {};
      let settled = false;
      let sawAnyAnswer = false;
      let reasoningBuf = "";
      let contentBuf = "";
      const toolAccum = [];
      const result = { status: 200 };
      let streamErr = null;

      try {
        const r = await fetchStream(url, {
          method: "POST",
          headers: Object.fromEntries(signedHeaders),
          body: payload,
          firstByteMs,
        });
        resp = r.resp;
        cancelTimer = r.cancelTimer;
      } catch (e) {
        permit.release();
        throw e;
      }

      let emittedFinish = false;
      try {
        await pumpSse(resp, (_event, raw) => {
          if (!settled) { settled = true; cancelTimer(); }
          if (!raw) return;
          if (raw === streamFault.DONE_SENTINEL) {
            if (!emittedFinish) {
              emittedFinish = true;
              emit({ type: "finish", reason: toolAccum.length ? "tool_calls" : "stop" });
            }
            return;
          }

          const fault = streamFault.streamFrameFault(raw);
          if (fault) {
            streamErr = streamFault.faultToError(fault);
            emit({ type: "error", status: streamErr.status, code: streamErr.code, message: redact.redactValues(streamErr.message, redact.secretMaterial(credential)) });
            return;
          }
          let chunk = null;
          try { chunk = JSON.parse(raw); } catch { return; }
          if (!chunk || typeof chunk !== "object") return;
          const choice = Array.isArray(chunk.choices) && chunk.choices[0];
          const delta = (choice && choice.delta) || {};
          if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
            reasoningBuf += delta.reasoning_content;
            sawAnyAnswer = true;
            emit({ type: "delta", delta: { reasoning_content: delta.reasoning_content } });
          }
          if (typeof delta.content === "string" && delta.content) {
            contentBuf += delta.content;
            sawAnyAnswer = true;
            emit({ type: "delta", delta: { content: delta.content } });
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const call of delta.tool_calls) {
              const rawIdx = call.index != null && Number.isFinite(Number(call.index)) ? Number(call.index) : toolAccum.length;
              toolAccum[rawIdx] = toolAccum[rawIdx] || { id: "", name: "", arguments: "" };
              const slot = toolAccum[rawIdx];
              if (call.id) slot.id = call.id;
              if (call.function && call.function.name) slot.name = call.function.name;
              if (call.function && typeof call.function.arguments === "string") slot.arguments += call.function.arguments;
            }
            if (delta.tool_calls.length) {
              sawAnyAnswer = true;
              emit({ type: "delta", delta: { tool_calls: delta.tool_calls } });
            }
          }
          if (choice && choice.finish_reason) {
            emittedFinish = true;
            emit({ type: "finish", reason: choice.finish_reason });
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
      } finally {
        cancelTimer();
        permit.release();
      }

      if (!sawAnyAnswer && !streamErr) {
        throw Object.assign(new Error("CodeArts 上游返回了空回答（流结束但没有任何内容）"), { status: 502 });
      }
      return result;
    },


    classifyError(e) {
      const status = Number(e && e.status) || 0;
      if (status === 403 || (e && e.code === "insufficient_quota")) return { kind: "credit", switchable: true, status: 402 };
      if (status === 429) return { kind: "rate", switchable: true, status: 429 };
      if (status === 401) return { kind: "relogin", switchable: true, status: 401 };
      return null;
    },


    async fetchModels(account, secrets, opts) {
      const c = cfg();
      const base = String(c.base || "https://snap-access.cn-north-4.myhuaweicloud.com").replace(/\/+$/, "");
      const fresh = await credentialOf(account, secrets, false);
      if (!fresh.ok) return { ok: false, message: fresh.message };
      const credential = fresh.credential;
      if (!credentials.valid(credential)) return { ok: false, message: "CodeArts 账号缺少可用的临时凭据，请重新登录" };


      const agentModels = [];
      try {
        const list = await models.signedJson(credential, base, "GET",
          "/v1/agent-center/agents/useragents?offset=0&limit=100&is_primary_agent=true&supported_client=VSCODE&min_compatible_plugin_version=26.9.101");
        const agents = list.data && Array.isArray(list.data.agents) ? list.data.agents : [];
        for (const agent of agents) {
          const id = agent && agent.agent_id;
          if (!id) continue;
          const detail = await models.signedJson(credential, base, "GET", `/v1/agent-center/agents/detail?agent_id=${encodeURIComponent(id)}`);
          const gpts = detail.data && detail.data.gpts;
          if (gpts && Array.isArray(gpts.models)) {
            for (const m of gpts.models) agentModels.push({ id: m.model_id || m.modelId || m.id, name: m.model_name || m.name });
          }
        }
      } catch {   }


      const builtinModels = [];
      try {
        const url = `${base}/v1/model/builtin`;
        const payload = null;
        const signed = signer.sign("GET", url, [["Content-Type", "application/json"], ["Agent-Type", "PromptCenter"]], Buffer.alloc(0), credential, false);
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 15000);
        try {
          const resp = await (globalThis.fetch)(url, { method: "GET", headers: Object.fromEntries(signed), signal: ac.signal });
          if (resp.ok) {
            const data = await resp.json().catch(() => null);
            const list = data && Array.isArray(data.models) ? data.models : (Array.isArray(data) ? data : []);
            for (const m of list) builtinModels.push({ id: m.model_id || m.id, name: m.model_name || m.name, images: m.multimodal === true });
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {   }


      const benefitModels = [];
      try {
        const sw = await models.signedJson(credential, base, "GET", "/v1/benefit-gateway-config");
        if (sw.ok && sw.data && sw.data.enabled !== false) {
          const bg = await models.signedJson(credential, base, "GET", "/api/v1/gateway/config");
          const list = bg.data && Array.isArray(bg.data.models) ? bg.data.models : [];
          for (const m of list) benefitModels.push({ id: m.model_id || m.id, name: m.model_name || m.name });
        }
      } catch {   }

      const merged = models.mergeCatalog(agentModels, builtinModels, benefitModels);
      if (!merged.length) return { ok: false, message: "CodeArts 三个目录源都为空（trial 账号可能无模型，不兜底）" };


      try {
        const fs = require("node:fs");
        const file = `${rules.rulesDir()}/catalog.json`;
        let all = {};
        try { all = JSON.parse(fs.readFileSync(file, "utf8")); } catch {   }
        all[channel] = { syncedAt: Date.now(), models: merged };
        fs.writeFileSync(file, JSON.stringify(all, null, 2), "utf8");
        if (typeof rules.reload === "function") rules.reload("catalog.json");
      } catch {   }

      return { ok: true, models: merged, added: merged.length, count: merged.length };
    },


    async queryCredits(account, secrets) {
      const fresh = await credentialOf(account, secrets, false);
      if (!fresh.ok) return { authError: true, message: fresh.message };
      const credential = fresh.credential;
      if (!credentials.valid(credential)) return { authError: true, message: "CodeArts 账号缺少可用的临时凭据，请重新登录" };
      try {
        return await balance.queryBalance(baseOf(), credential);
      } catch (e) {
        if (e && e.authError) return { authError: true, message: e.message };
        return { error: String((e && e.message) || e) };
      }
    },

    async claimWelfare(account, secrets) {
      const fresh = await credentialOf(account, secrets, false);
      if (!fresh.ok) return { ok: false, message: fresh.message };
      const credential = fresh.credential;
      if (!credentials.valid(credential)) return { ok: false, message: "CodeArts 账号缺少可用的临时凭据，请重新登录" };
      return welfare.claimWelfare(baseOf(), credential, store, account);
    },
    async checkin(account, secrets) {
      return this.claimWelfare(account, secrets);
    },
    async checkinStatus(account, secrets) {


      const ledger = (account && account.meta && account.meta.welfareLedger) || null;
      const attempts = ledger && ledger.day === welfare.todayKey() ? ledger.attempts : 0;
      return {
        ok: true,
        checkedIn: false,
        message: attempts
          ? `CodeArts 无独立签到查询：今日已发起过福利领取（${attempts} 次）`
          : "CodeArts 无独立签到查询：签到即领取每日福利（领取入口在号池页）",
      };
    },


    async previewWelfare(account, secrets) {
      const fresh = await credentialOf(account, secrets, false);
      if (!fresh.ok) return { ok: false, message: fresh.message };
      if (!credentials.valid(fresh.credential)) return { ok: false, message: "CodeArts 账号缺少可用的临时凭据，请重新登录" };
      return welfare.previewWelfare(baseOf(), fresh.credential, account);
    },

    async refreshToken(account, secrets) {
      const fresh = await credentialOf(account, secrets, true);
      if (!fresh.ok) return { ok: false, message: fresh.message };
      return { ok: true, ...fresh.fields };
    },
  };
}

module.exports = { makeCodeArts };
