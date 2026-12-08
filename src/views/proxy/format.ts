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


export const fmtInt = (n: number) => Math.round(n || 0).toLocaleString("en-US");


export function fmtK(n: number): string {
  const v = n || 0;
  if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
  return String(Math.round(v));
}


export function fmtMs(ms: number): string {
  if (!ms) return "-";
  return ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : Math.round(ms) + "ms";
}


export function fmtTime(ts: number): string {
  if (!ts) return "-";
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}


export function fmtDate(ts: number): string {
  if (!ts) return "-";
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}


export function fmtAgo(ts: number): string {
  const t = Number(ts);
  if (!t || !Number.isFinite(t)) return "从未";
  const diff = Date.now() - t;
  if (diff < 60000) return "刚刚";
  if (diff < 3600000) return Math.floor(diff / 60000) + " 分钟前";
  if (diff < 86400000) return Math.floor(diff / 3600000) + " 小时前";
  return Math.floor(diff / 86400000) + " 天前";
}

export function fmtCnAmount(n: number): string {
  const v = Number(n) || 0;
  if (v <= 0) return "0";
  if (v >= 1e10) return (v / 1e10).toFixed(2) + " 百亿";
  if (v >= 1e8) return (v / 1e8).toFixed(2) + " 亿";
  if (v >= 1e7) return (v / 1e7).toFixed(2) + " 千万";
  if (v >= 1e6) return (v / 1e6).toFixed(2) + " 百万";
  if (v >= 1e4) return (v / 1e4).toFixed(2) + " 万";
  return fmtInt(v);
}

export function fmtCredits(n: number): string {
  const v = Number(n) || 0;
  if (!Number.isFinite(v)) return "0";
  if (Number.isInteger(v)) return fmtInt(v);
  const s = v.toFixed(2).replace(/\.?0+$/, "");
  return s === "" || s === "-" ? "0" : s;
}


export const isQoderChannel = (id?: string): boolean => id === "qoder" || id === "qoder_intl";


export const isClineChannel = (id?: string): boolean => id === "cline_free" || id === "cline_pass";


export function fmtBalance(val: number, channel?: string): string {
  if (val === -1) return "不限";

  if (channel === "accio" || channel === "accio_cn") return String(Math.round(val * 10) / 10);

  if (isQoderChannel(channel) || isClineChannel(channel)) return fmtCredits(val);
  return fmtCnAmount(val);
}


export function balanceUnit(channel?: string): string {
  if (channel === "accio" || channel === "accio_cn") return "%";
  if (channel === "zcode") return "Tokens";
  if (isQoderChannel(channel) || isClineChannel(channel)) return "Credits";
  return "积分";
}

export function fmtBalancePair(remaining: number, total: number, channel?: string): string {
  const right = total === -1 && remaining !== -1 ? "—" : fmtBalance(total, channel);
  const unit = remaining === -1 && total === -1 ? "" : ` ${balanceUnit(channel)}`;
  return `${fmtBalance(remaining, channel)} / ${right}${unit}`;
}

export function pkgFallbackName(channel?: string): string {
  const u = balanceUnit(channel);
  return u === "Tokens" ? "套餐额度" : u === "积分" ? "积分包" : "额度包";
}

export function fmtPkgTotal(total: number, remaining: number, channel?: string): string {
  return total === -1 ? (remaining === -1 ? "不限" : "—") : fmtBalance(total, channel);
}
export const fmtPkgUsed = (used: number, total: number, channel?: string) => (total === -1 ? "—" : fmtBalance(used, channel));


export function todayStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function checkinLabels(channel?: string): {

  auto: string;

  run: string;

  shortRun: string;

  done: string;

  shortDone: string;

  shortFail: string;

  detail: string;
} {
  if (channel === "workbuddy_ai") {
    return { auto: "自动领加油包", run: "领加油包", shortRun: "领加油包", done: "领取成功", shortDone: "已领取", shortFail: "领取失败", detail: "领取详情" };
  }
  if (isQoderChannel(channel)) {
    return { auto: "自动领 Credits", run: "领 Credits", shortRun: "领 Credits", done: "领取成功", shortDone: "已领取", shortFail: "领取失败", detail: "领取详情" };
  }
  if (channel === "zcode") {
    return { auto: "自动领取", run: "一键领取", shortRun: "领取", done: "领取成功", shortDone: "已领取", shortFail: "领取失败", detail: "领取详情" };
  }

  if (channel === "codearts") {
    return { auto: "自动领福利", run: "一键领福利", shortRun: "领福利", done: "领取成功", shortDone: "已领取", shortFail: "领取失败", detail: "福利领取详情" };
  }
  return { auto: "自动签到", run: "一键签到", shortRun: "签到", done: "签到成功", shortDone: "已签到", shortFail: "签到失败", detail: "签到详情" };
}


export const COST_TIER_NAMES: Record<string, string> = {
  free: "免费",
  low: "低成本",
  normal: "普通",
};
export const costTierName = (tier?: string) => COST_TIER_NAMES[tier || "normal"] || "普通";


export const CHANNEL_NAMES: Record<string, string> = {
  trae: "Trae SOLO CN",
  workbuddy: "WorkBuddy CN",
  workbuddy_ai: "WorkBuddy AI",
  raccoon: "商汤小浣熊",
  modelscope: "ModelScope（魔搭）",
  lobster: "LobsterAI（有道）",
  zcode: "ZCode（智谱）",
  catpaw: "CatPaw（美团）",
  qoder: "Qoder CN",
  qoder_intl: "Qoder International",
  autoclaw: "AutoClaw 国内版",
  autoclaw_intl: "AutoClaw 国际版",
  cline_free: "Cline Free",
  cline_pass: "Cline Pass",
  accio: "Accio",
  accio_cn: "Accio 国内版",
  codearts: "CodeArts（华为云）",
  loomy: "Loomy（讯飞）",
};
export const channelName = (id: string) => CHANNEL_NAMES[id] || id || "-";


export const ACCOUNT_STATUS: Record<string, { text: string; cls: string }> = {
  online: { text: "在线", cls: "tag-ok" },
  cooling: { text: "冷却中", cls: "tag-warn" },
  exhausted: { text: "已耗尽", cls: "tag-err" },
  relogin: { text: "需重登", cls: "tag-err" },
  disabled: { text: "已停用", cls: "tag-dim" },
};


export const SOURCE_NAMES: Record<string, string> = {
  scan: "本机导入",
  oauth: "OAuth 登录",
  paste: "手动粘贴",
  json: "文件导入",
};


export const statusCls = (s: number) => (s >= 200 && s < 300 ? "tag-ok" : s >= 500 ? "tag-err" : s >= 400 ? "tag-warn" : "tag-dim");


export const fmtRate = (r: number | null | undefined) => (r == null || Number.isNaN(Number(r)) ? "—" : `×${Number(r)}`);


export function capabilityTags(m: { capabilities?: { images?: boolean; reasoning?: boolean; tools?: boolean }; contextLength?: number }): string[] {
  const out: string[] = [];
  const c = m.capabilities || {};
  if (c.images) out.push("图");
  if (c.reasoning) out.push("思");
  if (c.tools) out.push("工");
  if (m.contextLength) out.push(fmtK(m.contextLength));
  return out;
}


export function capabilityNames(m: { capabilities?: { images?: boolean; reasoning?: boolean; tools?: boolean } }): string[] {
  const out: string[] = [];
  const c = m.capabilities || {};
  if (c.images) out.push("图片输入");
  if (c.reasoning) out.push("思考链");
  if (c.tools) out.push("工具调用");
  return out;
}

export { fmtCtx } from "../../utils/format";

export function parseCtxInput(raw: string): number | undefined {
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  const m = /^([0-9]*\.?[0-9]+)\s*([kmb]?)$/i.exec(s);
  if (!m) return undefined;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const unit = m[2].toLowerCase();
  const mult = unit === "k" ? 1e3 : unit === "m" ? 1e6 : unit === "b" ? 1e9 : 1;
  const out = Math.round(num * mult);
  return out > 0 ? out : undefined;
}
