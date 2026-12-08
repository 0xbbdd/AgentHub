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

const endpoints = require("./endpoints.cjs");
const client = require("./client.cjs");
const images = require("./images.cjs");
const balance = require("./balance.cjs");
const checkin = require("./checkin.cjs");
const models = require("./models.cjs");

function makeLoomy(deps) {
  const { fetchStream, pumpSse, httpJson, rules, util, firstByteBudgetMs } = deps;
  const cfg = () => (rules.get("headers.json") || {}).loomy || {};
  const channel = "loomy";


  function sessionOf(secrets) {
    return String((secrets && secrets.token) || "").trim();
  }

  return {
    id: channel,
    cfg,

    models() {
      return models.list(rules.rulesDir(), channel);
    },


    modelEntries() {
      return models.entries(rules.rulesDir(), channel);
    },


    async fetchModels(account, secrets, opts) {
      const session = sessionOf(secrets);
      if (!session) return { ok: false, message: "该账号没有凭据" };
      const r = await models.refresh({ session }, rules.rulesDir(), channel, !!(opts && opts.force));
      if (r && r.ok && !r.unchanged && typeof rules.reload === "function") rules.reload("catalog.json");
      return r;
    },

    async chat({ account, secrets, model, body, emit, meta }) {
      const session = sessionOf(secrets);
      if (!session) throw Object.assign(new Error("Loomy 账号缺少 session，无法转发（请重新登录）"), { status: 401 });

      const requestedModel = String(model || (body && body.model) || "");
      let payload = body;
      if (images.prefersTagFormat(requestedModel)) {
        const rewritten = images.rewriteToTag(body);
        if (rewritten.converted > 0 && util && typeof util.verbose === "function") {
          util.verbose(`[Loomy] 模型 ${requestedModel} 只认 <image_base64> 标记：已转换 ${rewritten.converted} 个图片块`);
        }
        payload = rewritten.body;
      }

      const c = cfg();
      const base = String(c.modelBase || endpoints.modelBaseUrl()).replace(/\/+$/, "");
      const url = `${base}/chat/completions`;
      const bodyText = JSON.stringify({ ...payload, model: requestedModel, stream: true });
      const firstByteMs = firstByteBudgetMs(bodyText);

      const { resp, cancelTimer } = await fetchStream(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          token: session,
          Authorization: `Bearer ${session}`,
          Accept: "text/event-stream",
        },
        body: bodyText,
        firstByteMs,
      });

      const result = { status: 200 };
      let settled = false;
      try {
        await pumpSse(resp, (_event, raw) => {

          if (!settled) { settled = true; cancelTimer(); }
          if (!raw) return;
          if (raw === "[DONE]") { emit({ type: "finish", reason: "" }); return; }
          let chunk = null;
          try { chunk = JSON.parse(raw); } catch { return; }
          if (!chunk || typeof chunk !== "object") return;
          const errBody = chunk.error || chunk;
          const errCode = errBody && (errBody.code || errBody.error_code);
          const errMsg = errBody && (errBody.message || errBody.error_msg || errBody.msg);
          const bodyCode = chunk && chunk.code;

          if ((errCode && errMsg) || client.isAuthErrorCode(String(bodyCode || ""))) {
            const text = String(errMsg || errCode || bodyCode || "上游返回错误");
            const status = client.isAuthErrorCode(String(bodyCode || "")) ? 401 : 502;
            emit({ type: "error", status, code: errCode || bodyCode, message: text });
            return;
          }
          const choice = Array.isArray(chunk.choices) && chunk.choices[0];
          if (choice) {
            if (choice.delta && Object.keys(choice.delta).length) {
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
      } finally {
        cancelTimer();
      }
      return result;
    },


    classifyError(e) {
      const status = Number(e && e.status) || 0;
      const bodyCode = e && e.code;
      if (status === 401 || status === 403 || client.isAuthErrorCode(String(bodyCode || ""))) {
        return { kind: "relogin", switchable: true, status: 401 };
      }
      if (status === 429) return { kind: "rate", switchable: true, status: 429 };
      return null;
    },


    async queryCredits(account, secrets) {
      const session = sessionOf(secrets);
      if (!session) return { authError: true, message: "Loomy 账号缺少 session" };
      try {
        return await balance.queryBalance({ session });
      } catch (e) {
        if (e && e.authError) return { authError: true, message: e.message };
        return { error: String((e && e.message) || e) };
      }
    },


    async checkin(account, secrets) {
      const session = sessionOf(secrets);
      if (!session) return { ok: false, authError: true, message: "Loomy 账号缺少 session" };
      return checkin.checkin({ session });
    },

    async checkinStatus() {
      return { ok: true, checkedIn: false, message: "Loomy 无独立签到查询接口：签到即每日首次登录积分刷新" };
    },


    async refreshToken() {
      return { ok: false, message: "Loomy 登录态 14 天有效、上游没有续期接口，请重新短信登录" };
    },
  };
}

module.exports = { makeLoomy };
