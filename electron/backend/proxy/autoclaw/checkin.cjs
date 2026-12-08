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

const DAILY_SIGNIN_TASK_ID = "daily_signin";


const USER_INFO_PATH = "/userapi/v1/user-info";

async function checkin(env) {
  const { cfg, headers, httpJson } = env;
  const base = String(cfg.userapiBase || "").replace(/\/+$/, "");
  const completeUrl = `${base}${cfg.taskCompletePath || "/autoclaw-proxy/proxy/autoclaw-task-complete"}`;
  const r = await httpJson(completeUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ task_id: DAILY_SIGNIN_TASK_ID }),
  }).catch((e) => {
    throw new Error(`签到请求失败：${String((e && e.message) || e).slice(0, 120)}`);
  });
  if (r.status === 401) return { ok: false, authError: true, message: "登录态已过期，无法签到" };
  const data = r.data;
  if (!r.ok || !data || typeof data !== "object") {
    return { ok: false, message: `签到接口 HTTP ${r.status}` };
  }


  const hasCode = data.code !== undefined && data.code !== null;
  const code = Number(data.code);
  if (hasCode && (code === 410000 || code === 400000)) return { ok: false, authError: true, message: "登录态已过期，无法签到" };
  if (hasCode && code !== 0) {
    return { ok: false, message: String(data.msg || data.message || "签到失败") };
  }
  const d = data.data && typeof data.data === "object" ? data.data : {};
  const rewardPoints = Number(d.reward_points) || 0;
  const alreadyCompleted = d.already_completed === true;
  const success = d.success === true;

  const claimed = rewardPoints > 0 || (success && !alreadyCompleted);
  if (claimed) {
    const message = rewardPoints > 0 ? `签到成功，获得 ${rewardPoints} 积分` : "签到成功";
    return { ok: true, message, credit: rewardPoints, reward: rewardPoints };
  }
  if (alreadyCompleted) {
    return { ok: true, already: true, message: "今天已签到", credit: rewardPoints, reward: rewardPoints };
  }

  const hint = await taskListHint(env);
  return { ok: false, message: hint ? `签到未领取（${hint}）` : "签到未领取" };
}


async function taskListHint(env) {
  const { cfg, headers, httpJson } = env;
  try {
    const base = String(cfg.userapiBase || "").replace(/\/+$/, "");
    const r = await httpJson(`${base}${cfg.taskListPath || "/autoclaw-proxy/proxy/autoclaw-task-list"}`, {
      method: "GET",
      headers,
    });
    const data = r.data;
    if (!r.ok || !data || Number(data.code) !== 0 || !Array.isArray(data.data)) return "";
    const hit = data.data.find((t) => t && t.task_id === DAILY_SIGNIN_TASK_ID);
    if (hit && hit.completed === true) return "任务列表显示今天已完成";
  } catch {   }
  return "";
}

async function triggerLoginActive(env) {
  const { cfg, headers, httpJson, deviceId } = env;
  const base = String(cfg.userapiBase || "").replace(/\/+$/, "");
  const r = await httpJson(`${base}${cfg.userInfoPath || USER_INFO_PATH}`, {
    method: "POST",
    headers,

    body: JSON.stringify({ source_id: "autoclaw", device_id: deviceId || "" }),
  });
  return !!(r && r.ok);
}

async function checkinStatus(env) {
  const { cfg, headers, httpJson } = env;
  try {
    const base = String(cfg.userapiBase || "").replace(/\/+$/, "");
    const r = await httpJson(`${base}${cfg.taskListPath || "/autoclaw-proxy/proxy/autoclaw-task-list"}`, {
      method: "GET",
      headers,
    });
    if (r.status === 401) return { authError: true, message: "登录态已过期" };
    const data = r.data;
    if (!r.ok || !data || Number(data.code) !== 0 || !Array.isArray(data.data)) {
      return { ok: false, unavailable: true, message: `任务列表 HTTP ${r.status}` };
    }
    const hit = data.data.find((t) => t && t.task_id === DAILY_SIGNIN_TASK_ID);
    if (!hit) return { ok: false, unavailable: true, message: "任务列表无每日签到项" };
    if (hit.completed === true) return { ok: true, already: true, message: "今天已签到" };
    return { ok: true, claimable: true, message: "今日可签到" };
  } catch (e) {
    return { ok: false, unavailable: true, message: `任务列表请求失败：${String((e && e.message) || e).slice(0, 120)}` };
  }
}

module.exports = { DAILY_SIGNIN_TASK_ID, USER_INFO_PATH, checkin, checkinStatus, taskListHint, triggerLoginActive };
