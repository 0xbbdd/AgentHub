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

import type { ExpiryRow } from "./expiryRows";
import { statusOf, type ExpiryState } from "./expiryRows";
import { pkgFallbackName } from "./format";

const DAY = 86400000;


export const LANE_X_MIN = -20;

export const LANE_X_MAX = 45;

export const LANE_FAR_X = 52;

export const LANE_X_END = 58;

export const LANE_DOT_MIN = 6;
export const LANE_DOT_MAX = 20;

export const LANE_TICKS: { x: number; label: string; today?: boolean }[] = [
  { x: LANE_X_MIN, label: `−${-LANE_X_MIN}` },
  { x: -10, label: "−10" },
  { x: 0, label: "今天", today: true },
  { x: 10, label: "10" },
  { x: 20, label: "20" },
  { x: 30, label: "30" },
  { x: 40, label: "40" },
  { x: LANE_FAR_X, label: "远期" },
];

function dayIndex(ts: number): number {
  const d = new Date(ts);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

export function laneDayOffset(expiresAt: number, now: number): number | null {
  if (!expiresAt) return null;
  return (dayIndex(expiresAt) - dayIndex(now)) / DAY;
}


export function laneX(day: number | null): { x: number; far: boolean } {
  if (day === null || day > LANE_X_MAX) return { x: LANE_FAR_X, far: true };

  return { x: Math.max(day, LANE_X_MIN), far: false };
}


export function laneNormX(x: number): number {
  return (x - LANE_X_MIN) / (LANE_X_END - LANE_X_MIN);
}


export function lanePct(x: number): number {
  return laneNormX(x) * 100;
}


const STATE_RANK: Record<ExpiryState, number> = { expired: 0, soon: 1, used: 2, ok: 3 };

export interface LaneDot {

  x: number;

  far: boolean;

  rows: ExpiryRow[];

  count: number;

  sum: number | null;
  size: number;
  state: ExpiryState;

  unlimited: boolean;
}

export interface ExpiryLane {
  key: string;
  channelId: string;
  channelDisplay: string;

  pkgName: string;

  total: number;

  pkgCount: number;
  dots: LaneDot[];

  sum: number | null;

  nearestX: number;

  maxCount: number;
}


function laneKeyOf(r: ExpiryRow): string {
  return `${r.channelId}|${r.pkg.name || ""}|${r.pkg.total}`;
}

export function buildExpiryLanes(rows: ExpiryRow[], now: number = Date.now()): ExpiryLane[] {
  const lanes = new Map<string, { lane: ExpiryLane; byX: Map<number, LaneDot> }>();
  for (const r of rows) {
    const key = laneKeyOf(r);
    const pos = laneX(laneDayOffset(r.pkg.expiresAt, now));
    let entry = lanes.get(key);
    if (!entry) {
      entry = {
        lane: { key, channelId: r.channelId, channelDisplay: r.channelDisplay, pkgName: r.pkg.name || pkgFallbackName(r.channelId), total: r.pkg.total, pkgCount: 0, dots: [], sum: 0, nearestX: pos.x, maxCount: 0 },
        byX: new Map(),
      };
      lanes.set(key, entry);
    }
    entry.lane.pkgCount++;
    const dot = entry.byX.get(pos.x);
    if (dot) {
      dot.rows.push(r);
      dot.count++;
      if (r.pkg.remaining === -1) dot.unlimited = true;
      if (dot.sum !== null && r.pkg.remaining >= 0) dot.sum += r.pkg.remaining;
      if (statusOf(r.pkg) !== dot.state && STATE_RANK[statusOf(r.pkg)] < STATE_RANK[dot.state]) dot.state = statusOf(r.pkg);
    } else {
      entry.byX.set(pos.x, {
        x: pos.x, far: pos.far, rows: [r], count: 1,
        sum: r.pkg.remaining === -1 ? null : Math.max(0, r.pkg.remaining),
        size: 0, state: statusOf(r.pkg), unlimited: r.pkg.remaining === -1,
      });
    }
    if (pos.x < entry.lane.nearestX) entry.lane.nearestX = pos.x;
  }

  const chMax = new Map<string, number>();
  for (const { lane, byX } of lanes.values()) {
    for (const d of byX.values()) {
      if (d.unlimited || d.sum === null) continue;
      chMax.set(lane.channelId, Math.max(chMax.get(lane.channelId) || 0, d.sum));
    }
  }

  const out: ExpiryLane[] = [];
  for (const { lane, byX } of lanes.values()) {
    const max = chMax.get(lane.channelId) || 1;
    lane.dots = [...byX.values()]
      .map((d) => {

        const v = d.unlimited || d.sum === null ? max : d.sum;
        const size = LANE_DOT_MIN + (LANE_DOT_MAX - LANE_DOT_MIN) * Math.sqrt(Math.max(0, v) / max);
        return { ...d, size: Math.round(size * 10) / 10 };
      })
      .sort((a, b) => a.x - b.x);
    let sum: number | null = 0;
    for (const d of lane.dots) {
      if (d.unlimited || d.sum === null) sum = null;
      else if (sum !== null) sum += d.sum;
    }
    lane.sum = sum;
    lane.maxCount = lane.dots.reduce((m, d) => (d.count > m ? d.count : m), 0);
    out.push(lane);
  }

  out.sort((a, b) => b.pkgCount - a.pkgCount || a.nearestX - b.nearestX);
  return out;
}

export interface DecayPoint {

  x: number;

  y: number;

  px: number;
  py: number;

  dropped: number;
}

export interface DecaySeries {
  channelId: string;
  display: string;

  total: number | null;
  count: number;

  unlimited: boolean;

  floor: number;
  pts: DecayPoint[];

  atToday: number | null;

  halfAt: number | null;

  zeroAt: number | null;
}

export function buildDecaySeries(rows: ExpiryRow[], now: number = Date.now()): DecaySeries[] {
  const byCh = new Map<string, ExpiryRow[]>();
  for (const r of rows) {
    if (!byCh.has(r.channelId)) byCh.set(r.channelId, []);
    byCh.get(r.channelId)!.push(r);
  }
  const out: DecaySeries[] = [];
  for (const [channelId, rs] of byCh) {
    const display = rs[0].channelDisplay;
    const count = rs.length;
    if (rs.some((r) => r.pkg.remaining === -1)) {
      out.push({ channelId, display, total: null, count, unlimited: true, floor: 0, pts: [], atToday: null, halfAt: null, zeroAt: null });
      continue;
    }
    const total = rs.reduce((s, r) => s + Math.max(0, r.pkg.remaining), 0);
    const floor = rs.filter((r) => !r.pkg.expiresAt).reduce((s, r) => s + Math.max(0, r.pkg.remaining), 0);

    const byX = new Map<number, number>();
    for (const r of rs) {
      if (!r.pkg.expiresAt) continue;
      const { x } = laneX(laneDayOffset(r.pkg.expiresAt, now));
      byX.set(x, (byX.get(x) || 0) + Math.max(0, r.pkg.remaining));
    }
    const xs = [...byX.keys()].sort((a, b) => a - b);
    const raw: Omit<DecayPoint, "px" | "py">[] = [{ x: LANE_X_MIN, y: total, dropped: 0 }];
    let acc = total;
    for (const x of xs) {
      const d = byX.get(x) || 0;
      acc = Math.max(0, acc - d);
      raw.push({ x, y: acc, dropped: d });
    }

    if (raw[raw.length - 1].x < LANE_X_END) raw.push({ x: LANE_X_END, y: acc, dropped: 0 });
    const maxY = total || 1;


    const atToday = rs.reduce((s, r) => (r.pkg.expiresAt && r.pkg.expiresAt <= now ? s : s + Math.max(0, r.pkg.remaining)), 0);
    let halfAt: number | null = null;
    let zeroAt: number | null = null;
    for (const p of raw) {
      if (!p.dropped) continue;
      if (halfAt === null && total > 0 && p.y <= total / 2) halfAt = p.x;
      if (zeroAt === null && p.y === 0 && floor === 0) zeroAt = p.x;
    }
    out.push({
      channelId, display, total, count, unlimited: false, floor, atToday, halfAt, zeroAt,
      pts: raw.map((p) => ({ ...p, px: lanePct(p.x), py: (1 - p.y / maxY) * 100 })),
    });
  }

  out.sort((a, b) => Number(a.unlimited) - Number(b.unlimited) || (b.total || 0) - (a.total || 0) || b.count - a.count);
  return out;
}

export function decayPath(s: DecaySeries): string {
  if (s.pts.length < 2) return "";
  const n = (v: number) => Math.round(v * 100) / 100;
  let d = `M${n(s.pts[0].px)} ${n(s.pts[0].py)}`;
  for (let i = 1; i < s.pts.length; i++) d += ` L${n(s.pts[i].px)} ${n(s.pts[i - 1].py)} L${n(s.pts[i].px)} ${n(s.pts[i].py)}`;
  return d;
}


export function decayAreaPath(s: DecaySeries): string {
  const line = decayPath(s);
  if (!line) return "";
  const first = s.pts[0];
  const last = s.pts[s.pts.length - 1];
  const n = (v: number) => Math.round(v * 100) / 100;
  return `${line} L${n(last.px)} 100 L${n(first.px)} 100 Z`;
}
