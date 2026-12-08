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

import type { ProxyAccount, ProxyCreditPackage } from "../../types";

export interface ExpiryRow {
  key: string;
  channelId: string;
  channelDisplay: string;
  accountName: string;
  pkg: ProxyCreditPackage;

  aggregate?: boolean;
}


export type ExpiryStatusFilter = "usable" | "all" | "ok" | "soon" | "expired" | "used";
export type ExpirySortKey = "expiryAsc" | "expiryDesc" | "remainDesc" | "remainAsc";

export const STATUS_OPTIONS: { value: ExpiryStatusFilter; label: string }[] = [
  { value: "usable", label: "有余额" },
  { value: "all", label: "全部" },
  { value: "ok", label: "生效中" },
  { value: "soon", label: "即将到期" },
  { value: "expired", label: "已过期" },
  { value: "used", label: "已用完" },
];

export const SORT_OPTIONS: { value: ExpirySortKey; label: string }[] = [
  { value: "expiryAsc", label: "到期时间 升序" },
  { value: "expiryDesc", label: "到期时间 降序" },
  { value: "remainDesc", label: "剩余额度 降序" },
  { value: "remainAsc", label: "剩余额度 升序" },
];

export type ExpiryState = "expired" | "soon" | "used" | "ok";


export const isUsedUp = (pkg: ProxyCreditPackage) => pkg.remaining === 0;


export function statusOf(pkg: ProxyCreditPackage): ExpiryState {
  if (pkg.expired) return "expired";
  if (pkg.expiringSoon) return "soon";
  if (isUsedUp(pkg)) return "used";
  return "ok";
}


export function expiredDays(pkg: ProxyCreditPackage, now: number): number {
  if (!pkg.expiresAt || pkg.expiresAt > now) return -1;
  return Math.floor((now - pkg.expiresAt) / 86400000);
}

export const STALE_EXPIRED_DAYS = 2;
const STALE_EXPIRED_MS = STALE_EXPIRED_DAYS * 86400000;

export function isStaleExpired(pkg: ProxyCreditPackage, now: number): boolean {
  return !!pkg.expiresAt && now - pkg.expiresAt >= STALE_EXPIRED_MS;
}


export function isExpiredPkg(pkg: ProxyCreditPackage, now: number): boolean {
  return !!pkg.expiresAt && pkg.expiresAt <= now;
}


const remainKey = (pkg: ProxyCreditPackage) => (pkg.remaining === -1 ? Number.POSITIVE_INFINITY : pkg.remaining);

const expiryKey = (pkg: ProxyCreditPackage) => pkg.expiresAt || Number.POSITIVE_INFINITY;

function byExpiry(a: ExpiryRow, b: ExpiryRow, dir: 1 | -1): number {
  const ea = expiryKey(a.pkg);
  const eb = expiryKey(b.pkg);

  if (ea !== eb) return dir * (ea - eb);

  return remainKey(b.pkg) - remainKey(a.pkg);
}

export interface ExpiryFilter {
  status: ExpiryStatusFilter;

  channelId: string;
  sort: ExpirySortKey;

  history?: boolean;
}

export function applyExpiryFilter(rows: ExpiryRow[], f: ExpiryFilter, now: number = Date.now()): ExpiryRow[] {
  const out = rows.filter((r) => {
    if (f.channelId !== "all" && r.channelId !== f.channelId) return false;
    if (f.history) return isExpiredPkg(r.pkg, now);

    if (isStaleExpired(r.pkg, now)) return false;
    if (f.status === "all") return true;
    if (f.status === "usable") return !isUsedUp(r.pkg);
    return statusOf(r.pkg) === f.status;
  });
  out.sort((a, b) => {
    switch (f.sort) {
      case "expiryDesc":
        return byExpiry(a, b, -1);
      case "remainDesc":
        return remainKey(b.pkg) - remainKey(a.pkg) || byExpiry(a, b, 1);
      case "remainAsc":
        return remainKey(a.pkg) - remainKey(b.pkg) || byExpiry(a, b, 1);
      default:
        return byExpiry(a, b, 1);
    }
  });
  return out;
}

export function countByState(rows: ExpiryRow[]): Record<ExpiryState, number> & { total: number } {
  const out = { expired: 0, soon: 0, used: 0, ok: 0, total: rows.length };
  for (const r of rows) out[statusOf(r.pkg)]++;
  return out;
}


export const AGGREGATE_PKG_NAME = "账号额度汇总";

export function aggregateRow(
  channelId: string,
  channelDisplay: string,
  acc: Pick<ProxyAccount, "id" | "name" | "credits" | "creditsAt" | "expiresAt">,
): ExpiryRow | null {
  if (!acc.creditsAt) return null;
  const remaining = Number(acc.credits);
  if (!Number.isFinite(remaining)) return null;
  return {
    key: `${acc.id}:agg`,
    channelId,
    channelDisplay,
    accountName: acc.name || "（未命名）",
    aggregate: true,
    pkg: { code: "", name: AGGREGATE_PKG_NAME, total: -1, used: 0, remaining, expiresAt: Number(acc.expiresAt) || 0 },
  };
}
