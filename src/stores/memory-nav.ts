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

export type MemPage = "dashboard" | "browse" | "projects" | "profile" | "agents" | "index" | "auto" | "import" | "sync";
export type BrowseView = "list" | "heatmap" | "review" | "trash";
export type ReviewKind = "supersede" | "classify" | "dedup";

export interface ReviewCounts {
  supersede: number;
  classify: number;
  dedup: number;
}

export function pickReviewTab(counts: ReviewCounts): ReviewKind {
  const s = counts.supersede || 0;
  const c = counts.classify || 0;
  const d = counts.dedup || 0;

  if (s === 0 && c === 0 && d === 0) return "supersede";

  const max = Math.max(s, c, d);
  if (s === max) return "supersede";
  if (c === max) return "classify";
  return "dedup";
}

export interface NavTarget {
  page: MemPage;
  view?: BrowseView;
  kind?: ReviewKind;
  prefilter?: string;
  project?: string;
  counts?: ReviewCounts;
}

export interface NavResolution {
  page: MemPage;
  view?: BrowseView;
  tab?: ReviewKind;
  prefilter?: string;
  project?: string;
}

export function resolveMemNav(target: NavTarget): NavResolution {
  const result: NavResolution = { page: target.page };

  if (target.page === "browse") {
    result.view = target.view || "list";
    if (result.view === "review") {
      result.tab = target.kind || (target.counts ? pickReviewTab(target.counts) : "supersede");
    }
    if (target.prefilter) {
      result.prefilter = target.prefilter;
    }
  }

  if (target.page === "projects" && target.project) {
    result.project = target.project;
  }

  return result;
}
