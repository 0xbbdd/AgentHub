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

const headersMod = require("./headers.cjs");
const promptMod = require("./prompt.cjs");
const modelsMod = require("./models.cjs");
const balanceMod = require("./balance.cjs");
const checkinMod = require("./checkin.cjs");
const refreshMod = require("./refresh.cjs");


const UPSTREAM_406_HINT =
  "；上游拒收（406）且未给出原因，实测过的方向：① 请求体 max_tokens 取小值（如 1024 / 2048 / 4096）会被上游预校验拦截" +
  "—— 网关已把小值归一到 10000，若仍复现请把客户端请求体发到项目 issue；" +
  "② system 首句命中逐字指纹拦截 —— 请把漏网的 system 首句发到项目 issue 以便补进指纹表；" +
  "③ 请求形态被上游风控拦截（①②都排除时）—— 请把现象发到项目 issue";

function makeAutoClaw(channel, deps) {
  const { fetchStream, pumpSse, httpJson, rules, util, deviceIds, firstByteBudgetMs } = deps;
  const cfg = () => (rules.get("headers.json") || {})[channel] || {};

  const credCache = new Map();

  function credentialsOf(account, secrets) {
    const hit = account && account.id ? credCache.get(account.id) : null;
    if (hit && hit.token && (secrets.token === hit.baseToken || secrets.token === hit.token)) {
      return { token: hit.token, refreshToken: hit.refreshToken || secrets.refreshToken || "" };
    }
    if (hit && secrets.token !== hit.baseToken && secrets.token !== hit.token) credCache.delete(account.id);
    return { token: secrets.token || "", refreshToken: secrets.refreshToken || "" };
  }


  function deviceIdOf(account) {
    const meta = (account && account.meta) || {};
    if (meta.deviceId) return String(meta.deviceId);
    if (typeof deviceIds === "function") return deviceIds(account).machineId;
    return crypto.createHash("sha256").update(`agenthub:machine:${(account && account.id) || "anon"}`).digest("hex");
  }


  function userapiEnv(cfgv, token, account) {
    return {
      cfg: cfgv,
      token,
      headers: headersMod.signedAuthHeaders(cfgv, token),
      deviceId: deviceIdOf(account),
      httpJson,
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
    const entry = all[channel];
    const byKey = new Map();
    for (const m of (entry && Array.isArray(entry.models) ? entry.models : [])) {
      if (m && m.id) byKey.set(String(m.id).toLowerCase(), m);
    }
    catalogCache = { at: st, byKey, raw: entry || null };
    return catalogCache;
  }


  function catalogEntries() {
    const byKey = catalogIndex().byKey;
    if (byKey.size) return [...byKey.values()];
    return modelsMod.STATIC_MODELS;
  }

  return {
    id: channel,
    cfg,

    models() {
      const byKey = catalogIndex().byKey;
      if (byKey.size) return [...byKey.keys()];
      return modelsMod.STATIC_MODELS.map((m) => m.id);
    },


    async fetchModels(account, secrets) {
      const c = cfg();
      const { token } = credentialsOf(account, secrets);
      if (!token) return { ok: false, message: "该账号没有凭据" };
      const base = String(c.userapiBase || "").replace(/\/+$/, "");
      const r = await httpJson(`${base}${c.catalogPath || "/autoclaw-proxy/proxy/autoclaw-model-config"}`, {
        method: "GET",
        headers: headersMod.signedAuthHeaders(c, token),
      }).catch((e) => ({ ok: false, status: 0, data: null, message: String((e && e.message) || e) }));
      if (r.status === 401) return { ok: false, authError: true, message: "登录态已失效，请重新登录或刷新凭证" };


      const authCode = Number(r.data && (r.data.code ?? r.data.errorCode)) || 0;
      if (authCode === 410000 || authCode === 400000) {
        return { ok: false, authError: true, message: "登录态已失效，请重新登录或刷新凭证" };
      }
      const list = r.data && Array.isArray(r.data.models) ? r.data.models : null;
      if (!list) {
        return { ok: false, message: `模型目录 HTTP ${r.status}${r.data && r.data.message ? `：${r.data.message}` : "（无 models 数组，结构可能已变更）"}` };
      }
      if (!list.length) return { ok: false, message: "模型目录为空" };
      const models = list.map(modelsMod.normalizeCatalogEntry).filter(Boolean);
      if (!models.length) return { ok: false, message: "模型目录条目全部无法归一" };
      return { ok: true, models };
    },


    headers() {
      const c = cfg();
      return {
        "content-type": "application/json",
        accept: "*/*",
        "x-product": "autoclaw",
        "x-client-type": "pc",
        "x-version": c.llmVersion || "1.17.8",
      };
    },

    rewriteBody(model, body, account, meta) {
      const { routeModelId, bodyModelId } = modelsMod.resolveRoute(model, catalogEntries());
      const out = structuredClone(body || {});
      out.model = bodyModelId;
      promptMod.normalizeSystemMessages(out);
      promptMod.normalizeMaxTokens(out);
      return { body: out, routeModelId, bodyModelId };
    },


    async chat({ account, secrets, model, body, emit, meta }) {
      const c = cfg();
      const base = String(c.userapiBase || "").replace(/\/+$/, "");
      const { token } = credentialsOf(account, secrets);
      if (!token) throw Object.assign(new Error("该账号没有凭据"), { status: 401 });

      const { body: out, routeModelId } = this.rewriteBody(model, body, account, meta);
      const url = `${base}${c.llmProxyPath || "/autoclaw-proxy/proxy/autoclaw"}/chat/completions`;
      const sessionHeaders = headersMod.sessionPassthroughHeaders(meta && meta.clientHeaders);

      const payload = JSON.stringify({ ...out, stream: true });
      const firstByteMs = firstByteBudgetMs(payload);

      let resp = null;
      let cancelTimer = () => {};
      let budgetFired = () => false;
      const result = { status: 200, planLimit: false };
      let sentDelta = false;

      let settled = false;
      try {
        const r = await fetchStream(url, {
          method: "POST",
          headers: headersMod.llmHeaders(c, token, routeModelId, sessionHeaders),
          body: payload,
          firstByteMs,
        });
        resp = r.resp;
        cancelTimer = r.cancelTimer;
        budgetFired = r.budgetFired || budgetFired;
      } catch (e) {

        if (e && e.status === 406 && !String(e.body || "").trim()) {
          e.message = `上游 HTTP 406：${UPSTREAM_406_HINT}`;
        }
        throw e;
      }
      try {
        await pumpSse(resp, (_event, raw) => {

          if (!settled) { settled = true; cancelTimer(); }
          if (!raw) return;
          if (raw === "[DONE]") { emit({ type: "finish", reason: "" }); return; }
          let chunk = null;
          try { chunk = JSON.parse(raw); } catch { return; }
          if (!chunk || typeof chunk !== "object") return;
          if (chunk.error) {
            const msg = String((chunk.error && (chunk.error.message || chunk.error.code)) || "上游返回错误");
            emit({ type: "error", status: 502, code: chunk.error.code, message: msg });
            return;
          }
          const choice = Array.isArray(chunk.choices) && chunk.choices[0];
          if (choice) {
            if (choice.delta && Object.keys(choice.delta).length) {
              if (util.hasConsumableDelta(choice.delta)) sentDelta = true;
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

        if (budgetFired()) {
          throw Object.assign(new Error(`上游首字节超时（${Math.round(firstByteMs / 1000)}s）`), {
            network: true,
            firstByteTimeout: true,
          });
        }
        throw e;
      } finally {
        cancelTimer();
      }
      return result;
    },


    async queryCredits(account, secrets) {
      const c = cfg();
      const { token } = credentialsOf(account, secrets);
      if (!token) return { authError: true, message: "该账号没有凭据" };
      try {
        return await balanceMod.queryBalance(userapiEnv(c, token, account));
      } catch (e) {
        if (e && e.authError) return { authError: true, message: e.message };
        return { error: String((e && e.message) || e) };
      }
    },


    async checkin(account, secrets) {
      const c = cfg();
      const { token } = credentialsOf(account, secrets);
      if (!token) return { ok: false, authError: true, message: "该账号没有凭据" };
      const env = userapiEnv(c, token, account);
      const r = await checkinMod.checkin(env);

      if (r && r.ok) {
        try { await checkinMod.triggerLoginActive(env); } catch {   }
      }
      return r;
    },


    async checkinStatus(account, secrets) {
      const c = cfg();
      const { token } = credentialsOf(account, secrets);
      if (!token) return { authError: true, message: "该账号没有凭据" };
      return checkinMod.checkinStatus(userapiEnv(c, token, account));
    },

    async refreshToken(account, secrets) {
      const c = cfg();
      const cur = credentialsOf(account, secrets);
      if (!cur.refreshToken) return { ok: false, message: "无 refreshToken，请重新导入或登录" };
      const r = await refreshMod.refreshToken({ ...userapiEnv(c, cur.token, account), refreshToken: cur.refreshToken });
      if (!r.ok) return r;
      if (account && account.id) {
        credCache.set(account.id, { token: r.token, refreshToken: r.refreshToken, expiresAt: r.expiresAt || 0, baseToken: secrets.token || "" });
      }
      return r;
    },
  };
}

module.exports = { makeAutoClaw, UPSTREAM_406_HINT };
