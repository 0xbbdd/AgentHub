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
const credentials = require("./credentials.cjs");
const modelsMod = require("./models.cjs");
const balanceMod = require("./balance.cjs");
const refreshMod = require("./refresh.cjs");
const headersMod = require("./headers.cjs");


const DEFAULT_REASONING_EFFORT = "high";

function contextWindowHeuristic(id) {
  const name = String(id || "").toLowerCase();
  if (name.includes("deepseek-v4.1") || name.includes("1m") || name.includes("minimax") || name.includes("mimo")) return 1000000;
  if (name.includes("kimi") || name.includes("qwen3.8") || name.includes("glm-5")) return 256000;
  if (name.includes("claude") || name.includes("gpt-6") || name.includes("grok")) return 200000;
  return 128000;
}


function reasoningHeuristic(id) {
  const name = String(id || "").toLowerCase();
  return !(name.includes("solar-pro4") || name.includes("flash-lite"));
}

function parseTryAgainMs(text) {
  const s = String(text || "");
  const marker = s.indexOf("Try again in");
  if (marker < 0) return 0;
  const rest = s.slice(marker + "Try again in".length);
  const end = rest.search(/["\n\r}]/);
  const seg = (end >= 0 ? rest.slice(0, end) : rest).trim();
  let total = 0;
  let num = 0;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (ch >= "0" && ch <= "9") { num = num * 10 + Number(ch); continue; }
    if (ch === "d") { total += num * 86400000; num = 0; continue; }
    if (ch === "h") { total += num * 3600000; num = 0; continue; }
    if (ch === "m" && seg[i + 1] === "s") { total += num; num = 0; i++; continue; }
    if (ch === "m") { total += num * 60000; num = 0; continue; }
    if (ch === "s") { total += num * 1000; num = 0; continue; }
    if (ch === " ") continue;
    num = 0;
  }
  return total > 0 ? total : 0;
}


function upstreamMessage(body) {
  const text = String(body || "");
  try {
    const d = JSON.parse(text);
    if (d && d.error) {
      if (typeof d.error === "string" && d.error.trim()) return d.error.trim();
      if (typeof d.error === "object") {
        const msg = String(d.error.message || "").trim();
        if (msg) return msg;
      }
    }
  } catch {   }
  return text.slice(0, 200);
}

function makeCline(channel, deps) {
  const { fetchStream, pumpSse, httpJson, rules, util, firstByteBudgetMs } = deps;
  const pool = channel === "cline_free" ? "free" : "pass";
  const cfg = () => (rules.get("headers.json") || {}).cline || {};

  let catalogCache = { at: -1, entries: [] };
  function catalogEntries() {
    const file = path.join(rules.rulesDir(), "catalog.json");
    let st = 0;
    try { st = fs.statSync(file).mtimeMs; } catch {   }
    if (catalogCache.at === st) return catalogCache.entries;
    const all = (() => {
      try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch {   }

      return rules.get("catalog.json") || {};
    })();
    const entry = all[channel];
    const entries = (entry && Array.isArray(entry.models) ? entry.models : []).filter((m) => m && m.id);
    catalogCache = { at: st, entries };
    return entries;
  }

  return {
    id: channel,
    cfg,

    modelsNeedAuth: false,

    refreshWindowSec: 600,

    zeroBalanceUsable: true,


    models() {
      return catalogEntries().map((m) => String(m.id));
    },

    async fetchModels() {
      const c = cfg();
      const base = String(c.apiBase || "https://api.cline.bot/api/v1").replace(/\/+$/, "");
      const r = await httpJson(`${base}${c.modelsPath || "/ai/cline/recommended-models"}`, {
        method: "GET",

        headers: headersMod.buildUpstreamHeaders(c, { accept: "application/json" }),
      }).catch((e) => ({ status: 0, ok: false, data: null, message: String((e && e.message) || e) }));
      if (!r.ok || !r.data) return { ok: false, message: `模型目录 HTTP ${r.status}${r.message ? `：${r.message}` : ""}` };
      const parsed = modelsMod.filterByPool(modelsMod.parseRecommended(r.data), pool);
      if (!parsed.length) return { ok: false, message: "模型目录为空（响应里没有本池可用模型）" };
      const models = parsed.map((m) => {

        const hit = catalogEntries().find((e) => String(e.id || "").toLowerCase() === m.id.toLowerCase());
        const caps = hit && hit.capabilities && typeof hit.capabilities === "object"
          ? { images: hit.capabilities.images !== false, reasoning: hit.capabilities.reasoning !== false, tools: hit.capabilities.tools !== false }
          : { images: true, reasoning: reasoningHeuristic(m.id), tools: true };
        const ctx = hit && Number(hit.contextLength) > 0 ? Number(hit.contextLength) : contextWindowHeuristic(m.id);
        return { id: m.id, name: m.name, rate: null, capabilities: caps, contextLength: ctx, maxOutputTokens: 0 };
      });
      return { ok: true, models };
    },


    headers() {
      const c = cfg();
      return headersMod.buildUpstreamHeaders(c, { "content-type": "application/json", accept: "text/event-stream" });
    },

    rewriteBody(model, body) {
      const out = structuredClone(body || {});
      out.model = modelsMod.resolveBodyModel(model, catalogEntries(), pool);

      const sessionId = `sess_${Date.now()}`;
      out.session_id = sessionId;


      const effort = [out.reasoning_effort, out.reasoningEffort]
        .map((v) => String(v == null ? "" : v).trim())
        .find((v) => v) || DEFAULT_REASONING_EFFORT;
      out.reasoning_effort = effort;
      delete out.reasoningEffort;


      if (Number(out.max_tokens) <= 0) delete out.max_tokens;
      return { body: out, sessionId };
    },


    async chat({ account, secrets, model, body, emit }) {
      const c = cfg();
      const token = credentials.ensureTokenPrefix(secrets && secrets.token);
      if (!token) throw Object.assign(new Error("该账号没有凭据"), { status: 401 });
      const base = String(c.apiBase || "https://api.cline.bot/api/v1").replace(/\/+$/, "");
      const { body: out, sessionId } = this.rewriteBody(model, body);
      const headers = headersMod.buildUpstreamHeaders(c, {
        "content-type": "application/json",
        accept: "text/event-stream",
        authorization: `Bearer ${token}`,

        "x-task-id": sessionId,
      });

      let resp = null;
      let cancelTimer = () => {};


      const result = { status: 200, model: out.model };
      let sentDelta = false;

      const payload = JSON.stringify({ ...out, stream: true });
      try {
        const r = await fetchStream(`${base}/chat/completions`, {
          method: "POST",
          headers,
          body: payload,
          firstByteMs: firstByteBudgetMs(payload),
        });
        resp = r.resp;
        cancelTimer = r.cancelTimer;
      } catch (e) {

        if (e && e.status === 404 && !/模型名不对/.test(String(e.message || ""))) {
          e.message = `${e.message}（Cline 的 404 多为模型 id 不对：请用带池前缀的完整 id，或选目录里的模型）`;
        }
        throw e;
      }
      let settled = false;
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
        throw e;
      } finally {
        cancelTimer();
      }
      return result;
    },


    async queryCredits(account, secrets) {
      const c = cfg();
      const token = credentials.ensureTokenPrefix(secrets && secrets.token);
      if (!token) return { authError: true, message: "该账号没有凭据" };
      try {
        return await balanceMod.queryBalance({
          cfg: c,
          token,
          httpJson,

          userId: String((account && account.uid) || ""),
          jwtAccountId: credentials.accountIdFromJwt(secrets && secrets.token),
          parseExpiresAt: credentials.parseExpiresAt,
        });
      } catch (e) {
        if (e && e.authError) return { authError: true, message: e.message };
        return { error: String((e && e.message) || e) };
      }
    },


    async refreshToken(account, secrets) {
      const c = cfg();
      const r = await refreshMod.refreshToken({
        cfg: c,
        token: credentials.ensureTokenPrefix(secrets && secrets.token),
        refreshToken: String((secrets && secrets.refreshToken) || ""),
        httpJson,
      });
      if (!r.ok) return r;
      return { ok: true, token: r.token, refreshToken: r.refreshToken, expiresAt: r.expiresAt || 0 };
    },


    async checkin() {
      return { ok: true, unavailable: true, checkedIn: false, message: "Cline 无签到活动，无需操作" };
    },
    async checkinStatus() {
      return { ok: true, unavailable: true, message: "Cline 无签到活动，无需操作" };
    },

    classifyError(e) {
      const status = Number(e && e.status) || 0;
      if (status === 403) {
        const msg = upstreamMessage(e.body || e.message);


        const channelLevel = /product surfaces|not a supported client|unapproved (channel|client)/i.test(msg);
        return {
          kind: "model_denied",
          switchable: false,
          status: 403,


          channelLevel,
          message: channelLevel
            ? `${msg}（疑似渠道级产品面校验失败：请检查 headers.json 的 X-CLIENT-TYPE 伪装头是否被删或改空——它是 Cline 免费池的硬门槛）`
            : msg,
        };
      }
      if (status === 404) {
        return { kind: "model_denied", switchable: false, status: 404, message: upstreamMessage(e.body || e.message) };
      }
      if (status === 429) {
        const ms = parseTryAgainMs(`${e.body || ""} ${e.message || ""}`);


        return { kind: "rate", switchable: true, status: 429, resetMs: ms > 0 ? Date.now() + ms : (Number(e.retryAfterMs) > 0 ? Date.now() + Number(e.retryAfterMs) : 0) };
      }
      return null;
    },
  };
}

module.exports = { makeCline, parseTryAgainMs, DEFAULT_REASONING_EFFORT };
