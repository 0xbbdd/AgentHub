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
const rules = require("../rules.cjs");
const CatPawError = require("./errors.cjs");
const { MODELS } = require("./models.cjs");
const catalog = require("./catalog.cjs");
const balance = require("./balance.cjs");
const { resolveCredentials } = require("./credentials.cjs");
const { postJson, requestHeaders, upstreamBaseUrl } = require("./upstreamHttp.cjs");
const { runConversation } = require("./conversation.cjs");


const STATIC_MODEL_IDS = MODELS.map((model) => model.id);

function withUpstreamModel(ctx) {
  const source = ctx || {};
  const body = source.body || {};
  const model = String(source.model || body.model || "").trim();
  if (!model) return source;
  return { ...source, body: { ...body, model } };
}

function makeCatPaw() {
  return {
    id: "catpaw",


    stateful: () => true,

    cfg() {
      return rules.get("headers.json").catpaw;
    },


    models() {
      const ids = catalog.list().map((item) => String(item.id || "")).filter(Boolean);
      const out = [];
      for (const id of [...ids, ...STATIC_MODEL_IDS]) {
        if (!out.some((x) => x.toLowerCase() === id.toLowerCase())) out.push(id);
      }
      return out;
    },

    headers() {
      return requestHeaders({}, "application/json");
    },

    async chat() {
      throw new CatPawError(503, "CatPaw 走会话式转发，不走单请求路径（内部错误：编排层未按 stateful 分流）", { fatal: true });
    },


    chatSession(ctx) {
      return runConversation(withUpstreamModel(ctx));
    },


    queryCredits(account, secrets) {
      return balance.queryCredits(account, secrets);
    },

    async fetchModels(account, secrets) {
      let credentials;
      try {
        credentials = resolveCredentials(account, secrets);
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) };
      }
      let payload;
      try {
        payload = await postJson(upstreamBaseUrl(), catalog.MODEL_TYPES_PATH, credentials, catalog.MODEL_TYPES_BODY);
      } catch (e) {
        if (e && e.status === 401) {
          return { ok: false, authError: true, message: "CatPaw 登录态已失效，请在账号页重新导入或重新登录" };
        }
        return { ok: false, message: String((e && e.message) || e) };
      }
      if (!Array.isArray(payload)) return { ok: false, message: "上游返回的模型目录不是数组" };
      const models = payload.map((item) => catalog.normalizeEntry(item)).filter(Boolean);
      if (!models.length) return { ok: false, message: "上游返回的模型目录为空" };
      return { ok: true, models };
    },

    async checkinStatus() {
      return { ok: true, unavailable: true, checkedIn: false, message: "CatPaw（美团）无签到活动，无需操作" };
    },

    async checkin() {
      return { ok: true, unavailable: true, message: "CatPaw（美团）无签到活动，无需操作" };
    },

    async refreshToken() {
      return { ok: false, message: "CatPaw 凭证不支持自动刷新：请在 CatPaw 客户端重新登录后重新导入登录态" };
    },
  };
}

module.exports = { makeCatPaw, withUpstreamModel };
