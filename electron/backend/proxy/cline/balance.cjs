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
const headersMod = require("./headers.cjs");


const CREDITS_PER_MICRO = 1e6;


async function resolveUserId(env, token) {
  const { httpJson, cfg } = env;
  const base = String(cfg.apiBase || "https://api.cline.bot/api/v1").replace(/\/+$/, "");
  if (String(env.userId || "").startsWith("usr-")) return env.userId;
  const fromJwt = env.jwtAccountId || "";
  if (fromJwt.startsWith("usr-")) return fromJwt;

  const r = await httpJson(`${base}/users/me`, { method: "GET", headers: authHeaders(env.cfg, token) }).catch(() => null);
  const id = String((r && r.data && r.data.data && r.data.data.id) || "").trim();
  return id;
}

function authHeaders(cfg, token) {


  return { ...headersMod.buildUpstreamHeaders(cfg, { accept: "application/json" }), authorization: `Bearer ${token}` };
}


async function getJson(base, path, token, httpJson, cfg, allowed) {
  const r = await httpJson(`${base}${path}`, { method: "GET", headers: authHeaders(cfg, token) }).catch((e) => {
    throw new Error(`Cline 接口请求失败：${String((e && e.message) || e).slice(0, 120)}`);
  });
  if (allowed && allowed.includes(r.status)) return null;
  if (r.status === 401) {

    throw Object.assign(new Error("Cline 登录态已失效，请刷新凭证后重试"), { authError: true });
  }
  if (!r.ok) {
    const detail = (r.data && (r.data.error && (r.data.error.message || r.data.error))) || `HTTP ${r.status}`;
    throw new Error(`Cline 接口返回 ${r.status}：${String(detail).slice(0, 120)}`);
  }
  return r.data;
}

function normalizeSubscription(plan, parseExpiresAt) {
  if (!plan || typeof plan !== "object") return null;
  const out = {};
  for (const key of ["displayName", "name"]) {
    const name = String(plan[key] || "").trim();
    if (name) { out.planName = name; break; }
  }
  if (!out.planName && plan.plan && typeof plan.plan === "object") {
    const name = String(plan.plan.displayName || plan.plan.name || "").trim();
    if (name) out.planName = name;
  }
  for (const key of ["currentPeriodEnd", "cancelAt"]) {
    const ms = parseExpiresAt(plan[key]);
    if (ms > 0) { out.expireAt = ms; break; }
  }
  const status = String(plan.status || "").trim();
  if (status) out.status = status;
  return Object.keys(out).length ? out : null;
}

async function queryBalance(env) {
  const { cfg, token, httpJson } = env;
  const base = String(cfg.apiBase || "https://api.cline.bot/api/v1").replace(/\/+$/, "");
  const userId = await resolveUserId(env, token);
  if (!userId) throw new Error("Cline 余额查询失败：拿不到账号 id（上游 /users/me 未返回 id）");
  const balancePayload = await getJson(base, `/users/${encodeURIComponent(userId)}/balance`, token, httpJson, cfg);
  const data = (balancePayload && balancePayload.data) || balancePayload || {};
  const rawBalance = Number(data.balance);


  if (!Number.isFinite(rawBalance)) throw new Error("Cline 余额响应缺少 balance 字段（上游结构可能已变）");
  const credits = rawBalance / CREDITS_PER_MICRO;
  const wallets = [
    {
      type: "cline_credit",
      displayName: credits < 0 ? "Cline Credits（已欠费）" : "Cline Credits",
      balance: Math.round(credits * 100) / 100,
    },
  ];

  let subscription = null;
  let subscriptionError = "";
  try {
    const planPayload = await getJson(base, "/users/me/plan", token, httpJson, cfg, [404]);
    subscription = planPayload ? normalizeSubscription(planPayload.data, env.parseExpiresAt) : null;
  } catch (e) {
    subscriptionError = String((e && e.message) || e).slice(0, 120);
  }
  return {
    credits: Math.round(credits * 100) / 100,

    expiresAt: 0,
    unit: "credit",
    wallets,
    subscription,
    detail: {
      userId,
      balanceMicrocredits: rawBalance,
      ...(subscriptionError ? { subscriptionError } : {}),
    },
  };
}

module.exports = { queryBalance, CREDITS_PER_MICRO, normalizeSubscription };
