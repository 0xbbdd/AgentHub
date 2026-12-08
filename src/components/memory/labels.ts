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
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */


const LABELS: Record<string, string> = {
  extract: "提取",
  summarize: "摘要",
  tag: "打标",
  classify: "分类",
  supersede: "失效判定",
  distill: "蒸馏",
  consolidate: "合并",
  profile: "画像",
  dedup: "去重",
  cleanup: "清理",
  light: "轻量",
  heavy: "重型",
};

export function taskLabel(key: string): string {
  const zh = LABELS[key];
  return zh ? `${zh}（${key}）` : key;
}


export function taskLabelZh(key: string): string {
  return LABELS[key] || key;
}

const EFFORT_LABELS: Record<string, string> = {
  off: "关闭",
  minimal: "最小",
  low: "低",
  medium: "中",
  high: "高",
  custom: "自定义",
};

export function effortLabel(key: string): string {
  const zh = EFFORT_LABELS[key];
  return zh ? `${zh}（${key}）` : key;
}


const TYPE_LABELS: Record<string, string> = {
  daily: "日常",
  session: "会话",
  note: "笔记",
  decision: "决策",
  knowledge: "知识",
  insight: "洞察",
};

export function typeLabelZh(key: string): string {
  return TYPE_LABELS[key] || key;
}


const AGENT_LABELS: Record<string, string> = {
  zcode: "ZCode",
  codex: "Codex",
  workbuddy: "WorkBuddy",
  claude: "Claude",
  qoder: "Qoder",
  "qoder-cn": "Qoder CN",
  manual: "手动",
};

export function agentLabel(key: string): string {
  return AGENT_LABELS[key] || key;
}

export function projectLabel(
  slug: string | null | undefined,
  projects?: { slug: string; name: string }[],
  preResolved?: string | null,
): string {
  if (!slug) return "";
  if (preResolved) return preResolved;
  const want = String(slug).toLowerCase();
  const hit = (projects || []).find((p) => String(p.slug).toLowerCase() === want);
  return hit ? hit.name || slug : slug;
}
