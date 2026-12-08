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

function rootVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function isLightTheme(): boolean {
  return document.documentElement.getAttribute("data-theme") === "light";
}


export function glassTooltip(): Record<string, unknown> {
  const light = isLightTheme();
  return {
    trigger: "axis",
    backgroundColor: rootVar("--glass-b", light ? "rgba(246, 248, 251, 0.72)" : "rgba(13, 16, 21, 0.78)"),
    borderColor: rootVar("--glass-bd", "rgba(255, 255, 255, 0.08)"),
    borderWidth: 1,
    padding: [11, 13],
    textStyle: { color: rootVar("--text", light ? "#0f172a" : "#e8edf2"), fontSize: 12 },
    extraCssText: [
      "border-radius: var(--r-md, 12px)",
      "backdrop-filter: blur(18px) saturate(180%)",
      "-webkit-backdrop-filter: blur(18px) saturate(180%)",
      `box-shadow: inset 0 1px 0 ${rootVar("--glass-hi", "rgba(255, 255, 255, 0.06)")}, 0 18px 44px -14px rgba(0, 0, 0, ${light ? 0.22 : 0.62})`,
    ].join(";"),
  };
}


export interface TooltipRow {
  color?: string;
  label: string;
  value: string;
  unit?: string;
}

const MONO = 'font-family:var(--font-mono);font-variant-numeric:tabular-nums';


export function tooltipCard(date: string, rows: TooltipRow[]): string {
  const head =
    `<div style="display:flex;align-items:center;justify-content:space-between;gap:16px;font-size:11px;color:var(--text-3);margin-bottom:7px">` +
    `<span>日期</span><b style="${MONO};font-weight:600;color:var(--text)">${date}</b></div>` +
    `<div style="height:1px;background:var(--line);margin-bottom:7px"></div>`;
  const body = rows
    .map((r) => {
      const dot = r.color ? `<i style="width:7px;height:7px;border-radius:50%;flex:none;background:${r.color}"></i>` : "";
      const unit = r.unit ? `<span style="font-size:10.5px;color:var(--text-3)">${r.unit}</span>` : "";
      return (
        `<div style="display:flex;align-items:center;gap:8px;font-size:12px;line-height:1.9">${dot}` +
        `<span style="color:var(--text-2)">${r.label}</span>` +
        `<b style="${MONO};margin-left:auto;font-weight:700;color:var(--text)">${r.value}</b>${unit}</div>`
      );
    })
    .join("");
  return `<div style="min-width:164px">${head}${body}</div>`;
}


export interface TooltipParam {
  marker?: string;
  seriesName?: string;
  dataIndex: number;
  value?: number | string;
}


export function markerColor(marker?: string): string | undefined {
  if (!marker) return undefined;
  const m = marker.match(/(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i);
  return m ? m[1] : undefined;
}
