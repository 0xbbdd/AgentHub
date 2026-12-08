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

export function formatToken(n: number): string {
  if (!isFinite(n)) return "0";
  const abs = Math.abs(n);
  const units: [number, string][] = [
    [1e10, "百亿"],
    [1e8, "亿"],
    [1e7, "千万"],
    [1e6, "百万"],
    [1e4, "万"],
    [1e3, "千"],
  ];
  for (const [div, unit] of units) {
    if (abs >= div) {
      return (n / div).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }) + unit;
    }
  }
  return Math.round(n).toLocaleString("en-US");
}


export function formatInteger(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}


export function formatPercent(rate: number, digits = 1): string {
  if (!isFinite(rate)) return "0%";
  return (rate * 100).toFixed(digits) + "%";
}


export function formatCost(n: number | null | undefined, digits = 2, currency = "CNY"): string {
  const v = Number(n);
  if (!isFinite(v)) return "—";
  const symbol = currency === "USD" ? "$" : "¥";
  return symbol + v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}


export function timeAgo(ts: number | null): string {
  if (!ts) return "从未同步";
  const diff = Date.now() - ts;
  const m = Math.floor(diff / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  return `${d} 天前`;
}


export function timeUntil(ts: number | null): string {
  if (!ts) return "—";
  const diff = ts - Date.now();
  if (diff <= 0) return timeAgo(ts);
  const m = Math.ceil(diff / 60000);
  if (m < 1) return "马上";
  if (m < 60) return `${m} 分钟后`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时后`;
  const d = Math.floor(h / 24);
  return `${d} 天后`;
}


export function formatDateTime(ts: number | null | undefined, includeSeconds = false): string {
  if (!ts || !isFinite(Number(ts))) return "—";
  const d = new Date(Number(ts));
  if (isNaN(d.getTime())) return "—";
  const p = (x: number) => String(x).padStart(2, "0");
  const base = `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  return includeSeconds ? `${base}:${p(d.getSeconds())}` : base;
}


export function humanDate(s: string): string {
  const [, m, d] = s.split("-");
  return `${parseInt(m, 10)}月${parseInt(d, 10)}日`;
}
