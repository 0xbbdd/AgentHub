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
const endpoints = require("./endpoints.cjs");
const protocol = require("./protocol.cjs");
const stream = require("./stream.cjs");
const models = require("./models.cjs");
const auth = require("./auth.cjs");
const oauth = require("./oauth.cjs");
const refreshMod = require("./refresh.cjs");
const balance = require("./balance.cjs");

function makeAccio(channel, deps) {
  const { fetchStream, pumpSse, rules, firstByteBudgetMs } = deps;
  const cfg = () => (rules.get("headers.json") || {})[channel] || {};
  const region = endpoints.regionOf(channel);

  function tokenOf(secrets) {
    return String((secrets && secrets.token) || "").trim();
  }

  return {
    id: channel,
    cfg,


    stateful: () => true,


    models() {
      return models.list(channel).map((m) => m.id);
    },

    modelEntries() {
      return models.list(channel);
    },


    async fetchModels(account, secrets, opts) {
      const token = tokenOf(secrets);
      if (!token) return { ok: false, message: "该账号没有凭据" };
      return models.refresh(channel, { token }, !!(opts && opts.force));
    },

    async chatSession({ account, secrets, model, body, emit, meta }) {
      const token = tokenOf(secrets);
      if (!token) throw Object.assign(new Error("Accio 账号缺少 accessToken，无法转发（请重新登录）"), { status: 401 });


      const entry = models.resolve(channel, model);
      if (!entry) {
        throw Object.assign(new Error(`Accio 目录里没有模型「${model}」`), { status: 404 });
      }
      const upstreamKey = entry.upstreamKey || entry.id;


      let effort = null;
      const clientLevel = body && (body.reasoning_effort || (body.properties && body.properties.reasoning_effort));
      if (clientLevel && String(clientLevel).toLowerCase() !== "off") {
        effort = protocol.resolveEffort(clientLevel, entry.reasoningEfforts);
      } else {
        const bound = meta && meta.account && meta.account.reasoningEffort;
        if (bound) effort = protocol.resolveEffort(bound, entry.reasoningEfforts);
      }
      const placement = entry.protocolKind === "properties" ? "properties" : "top";

      const { body: upstreamBody, thinking } = protocol.buildUpstreamBody(body || {}, upstreamKey, token, effort, placement);
      const llmBase = String(cfg().llmBase || endpoints.llmBase()).replace(/\/+$/, "");
      const url = protocol.generateContentUrl(llmBase, upstreamBody.request_id);

      const headers = {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "x-package-region": region.packageRegion,
        appKey: endpoints.appKey(),
        utdid: "",
        version: endpoints.DEFAULT_APP_VERSION,
        "Accept-Language": endpoints.ACCEPT_LANGUAGE,
      };
      const payload = JSON.stringify(upstreamBody);
      const firstByteMs = firstByteBudgetMs(payload);

      const { resp, cancelTimer } = await fetchStream(url, {
        method: "POST",
        headers,
        body: payload,
        firstByteMs,
      });

      const translator = new stream.Translator(`chatcmpl-${crypto.randomBytes(8).toString("hex")}`, String(model || upstreamKey));
      const result = { status: 200 };
      let settled = false;


      let firstFrameHandled = false;
      try {
        await pumpSse(resp, (_event, raw) => {
          if (!settled) { settled = true; cancelTimer(); }
          if (!raw) return;
          if (raw === "[DONE]") {
            emit({ type: "finish", reason: translator.finalFinishReason() });
            return;
          }
          const frame = stream.parseFrame(raw);
          if (!frame) return;


          if (!firstFrameHandled) {
            firstFrameHandled = true;
            if (stream.frameIsError(frame)) {
              const text = stream.frameErrorText(frame);
              const kind = protocol.classifyUpstreamError(200, text);
              const status = kind === "auth" ? 401 : kind === "quota" ? 429 : 502;
              throw Object.assign(new Error(`Accio 上游错误：${text}`), { status, body: text });
            }
          }


          if (stream.frameIsError(frame)) {
            const text = stream.frameErrorText(frame);
            const kind = protocol.classifyUpstreamError(200, text);
            const status = kind === "auth" ? 401 : kind === "quota" ? 429 : 502;
            emit({ type: "error", status, message: text });
            return;
          }

          if (frame.usage) emit({ type: "usage", usage: frame.usage });

          const deltas = translator.consume(frame);
          for (const delta of deltas) {
            if (translator.takeRoleFrame()) {
              emit({ type: "delta", delta: { role: "assistant" } });
            }
            if (delta.kind === "content") {
              emit({ type: "delta", delta: { content: delta.text } });
            } else if (delta.kind === "reasoning") {
              emit({ type: "delta", delta: { reasoning_content: delta.text } });
            } else if (delta.kind === "tool_call") {
              const d = {};
              if (delta.id !== undefined) d.tool_calls = [{ index: delta.index, id: delta.id, type: "function", function: { name: delta.name || "", arguments: delta.arguments || "" } }];
              else if (delta.name !== undefined) d.tool_calls = [{ index: delta.index, type: "function", function: { name: delta.name, arguments: delta.arguments || "" } }];
              else d.tool_calls = [{ index: delta.index, function: { arguments: delta.arguments || "" } }];
              emit({ type: "delta", delta: d });
            }
          }
          if (frame.turnComplete) {
            emit({ type: "finish", reason: translator.finalFinishReason() });
          }
        });
      } finally {
        cancelTimer();
      }
      return result;
    },


    async chat() {
      throw Object.assign(new Error("Accio 走会话式转发，不走单请求路径（内部错误：编排层未按 stateful 分流）"), { status: 503 });
    },


    classifyError(e) {
      const status = Number(e && e.status) || 0;
      if (status === 401 || status === 403) return { kind: "relogin", switchable: true, status: 401 };
      if (status === 429) return { kind: "rate", switchable: true, status: 429 };
      const kind = protocol.classifyUpstreamError(status, (e && e.message) || "");
      if (kind === "quota") return { kind: "credit", switchable: true, status: 402 };
      return null;
    },


    async queryCredits(account, secrets) {
      const token = tokenOf(secrets);
      if (!token) return { authError: true, message: "Accio 账号缺少 accessToken" };
      try {
        return await balance.queryBalance(channel, { token });
      } catch (e) {
        if (e && e.authError) return { authError: true, message: e.message };
        return { error: String((e && e.message) || e) };
      }
    },


    async refreshToken(account, secrets) {
      return refreshMod.refreshToken(channel, secrets);
    },


    async checkin() {
      return { ok: true, unavailable: true, checkedIn: false, message: "Accio 无签到活动，无需操作" };
    },
    async checkinStatus() {
      return { ok: true, unavailable: true, message: "Accio 无签到活动，无需操作" };
    },


    async beginOAuth(returnUrl) {
      return oauth.beginLogin(channel, returnUrl);
    },
    async exchangeOAuthCode(code, state) {
      const pending = oauth.takePending(state);
      if (!pending) throw Object.assign(new Error("该回调不属于本应用发起的登录（state 不认识或已过期）"), { status: 400 });
      const creds = await oauth.exchangeCode(channel, code, pending.verifier, pending.redirectUri);
      let identity = { userId: "", name: "", email: "", deviceId: "" };
      try {
        identity = auth.profileIdentity(await auth.fetchProfile(channel, creds.accessToken));
      } catch {   }
      return {
        token: creds.accessToken,
        refreshToken: creds.refreshToken,
        expiresAt: creds.expiresAt,
        uid: identity.userId || creds.accessToken.slice(0, 12),
        name: identity.name || identity.email || "",
        edition: region.edition,
      };
    },
    async submitCallbackUrl(input) {
      const q = typeof input === "string" ? new URLSearchParams(input.split("?")[1] || "") : new URLSearchParams(input || {});
      const { code, state } = oauth.parseCallback(Object.fromEntries(q.entries()));
      return this.exchangeOAuthCode(code, state);
    },
  };
}

module.exports = { makeAccio };
