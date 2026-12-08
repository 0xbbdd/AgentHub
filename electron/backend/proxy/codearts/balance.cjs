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

const models = require("./models.cjs");


async function benefitBalance(base, credential) {
  const resp = await models.signedJson(credential, base, "GET", "/api/v1/user/tokens/balance");
  const data = resp.data;
  const ok = resp.ok && data && String(data.error_code || "") === "0000";
  if (!ok) return null;
  const tokens = data.data && typeof data.data === "object" ? data.data : {};
  return {
    type: "benefit_tokens",
    displayName: "福利 Token 池",
    balance: Number(tokens.balance ?? tokens.remain ?? 0) || 0,
    unit: "Tokens",
  };
}

async function queryBalance(base, credential) {
  const wallets = [];
  let available = 0;
  let sawAuthError = false;


  try {
    const resp = await models.signedJson(credential, base, "GET", "/snap-manager/v1/statistics/plugin");
    if (resp.status === 401 || resp.status === 403) sawAuthError = true;
    if (resp.ok && resp.data && typeof resp.data === "object") {
      const meters = Array.isArray(resp.data.meters) ? resp.data.meters
        : Array.isArray(resp.data.statistics) ? resp.data.statistics : [];
      for (const m of meters) {
        if (m && m.show === false) continue;
        const limit = Number(m.limit ?? m.total ?? 0) || 0;
        const used = Number(m.used ?? m.consumed ?? 0) || 0;
        let remain;
        let percent;
        if (limit <= 0) {
          remain = -1;
          percent = -1;
        } else {
          remain = limit - used;
          percent = Math.round((used / limit) * 100);
        }
        wallets.push({
          type: "subscription",
          displayName: String(m.name || m.metric || "套餐计量"),
          balance: remain,
          usedPercent: percent,
          unit: String(m.unit || "次"),
        });
      }
    }
  } catch {   }


  try {
    const benefit = await benefitBalance(base, credential);
    if (benefit) wallets.push(benefit);
  } catch {   }

  if (sawAuthError && !wallets.length) {
    return { authError: true, message: "CodeArts 凭证已失效，请重新登录" };
  }
  for (const w of wallets) {
    if (typeof w.balance === "number" && w.balance >= 0) available += w.balance;
  }
  return { credits: available, available, unit: "", wallets };
}

module.exports = { queryBalance };
