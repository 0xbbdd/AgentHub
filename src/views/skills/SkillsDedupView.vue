<!--
  ============================================================
   作者：沐晖
   日期：2026-10-22
   版权声明：本代码归沐晖所有。
     · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
     · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
     此注释为版权与授权声明，禁止删除。
  ============================================================
-->
<script setup lang="ts">

import { computed, ref, nextTick, onMounted } from "vue";
import { ElMessageBox } from "element-plus";
import {
  syncPlan, syncExecute, listConflicts, getConflictDiff, resolveConflict, dismissConflict, loadConfig,
  type SyncPlan, type ConflictItem, type ConflictDiff, type AppConfig,
} from "../../api/ipc";
import { sideBySideDiff, type DiffLine } from "../../utils/diff";
import { useAppStore } from "../../stores/app";

const app = useAppStore();
const plan = ref<SyncPlan | null>(null);
const conflicts = ref<ConflictItem[]>([]);
const active = ref<ConflictItem | null>(null);
const diff = ref<ConflictDiff | null>(null);
const cfg = ref<AppConfig | null>(null);
const actionMsg = ref("");
const detailRef = ref<HTMLElement | null>(null);

const diffLines = ref<{ left: DiffLine[]; right: DiffLine[] } | null>(null);
const diffStatsRow = ref({ del: 0, add: 0 });
const batchBusy = ref(false);

const pendingActionCount = computed(() =>
  (plan.value?.actions || []).filter((a) => a.type === "import" || a.type === "mount").length
);
const batchTotal = computed(() => pendingActionCount.value + conflicts.value.length);
const conflictKindCounts = computed(() => {
  const counts = { content: 0, "diff-link": 0, norm: 0, remote: 0 };
  for (const c of conflicts.value) counts[c.kind]++;
  return counts;
});

const link = computed(() => diff.value?.link ?? null);
const linkTargetText = computed(() => {
  const l = link.value;
  if (!l) return "—";
  if (!l.target) return "（读不到链接目标）";
  return l.resolves ? l.target : `${l.target}（目标已不存在）`;
});

const canRelink = computed(() => link.value?.centralExists === true);
const canAdopt = computed(() => {
  const l = link.value;
  return !!l && l.resolves && l.hasSkillMd && !l.targetInsideHub;
});
const linkBlockReason = computed(() => {
  const l = link.value;
  if (!l) return "读不到这条链接的现状（可能主进程读取失败），点「刷新」重试。";
  if (!canRelink.value && !canAdopt.value) return "中央没有这份真身，链接指向的位置也读不到技能内容：先在工具目录里修好这个链接，或直接忽略这条冲突。";
  const reasons: string[] = [];
  if (!canRelink.value) reasons.push(`中央还没有这份真身（${l.centralPath}），「重建链接指向中央」无从挂起`);
  if (!l.resolves) reasons.push("链接悬空（指向的目标不存在），没有内容可收纳");
  else if (!l.hasSkillMd) reasons.push("链接指向的位置没有 SKILL.md，不认为是技能目录");
  else if (l.targetInsideHub) reasons.push("链接指向中央仓库内部，收下它会覆盖另一份真身");
  return reasons.join("；");
});

async function load() {
  try {
    [plan.value, conflicts.value, cfg.value] = await Promise.all([syncPlan(), listConflicts(), loadConfig()]);
    if (conflicts.value?.length) await pick(conflicts.value[0]);
    else { active.value = null; diff.value = null; diffLines.value = null; }
  } catch (e) {
    actionMsg.value = String((e as Error).message || e);
  }
}


async function refresh() {
  actionMsg.value = "";
  await load();
}


function rowIcon(c: ConflictItem): string {
  if (c.kind === "remote") return "ph-cloud";
  if (c.kind === "diff-link") return "ph-link-break";
  return "ph-git-merge";
}

async function pick(c: ConflictItem, reveal = false) {
  active.value = c;
  diff.value = null;
  diffLines.value = null;
  diffStatsRow.value = { del: 0, add: 0 };


  if (c.kind === "content" || c.kind === "remote" || c.kind === "diff-link") {
    const d = await getConflictDiff(c.id).catch(() => null);
    diff.value = d;
    if (d) {
      const lines = sideBySideDiff(d.left.md, d.right.md);
      diffLines.value = lines;
      diffStatsRow.value = {
        del: lines.left.filter((l) => l.kind === "del").length,
        add: lines.right.filter((l) => l.kind === "add").length,
      };
    }
  }


  if (reveal) {
    await nextTick();
    detailRef.value?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}


function confirmText(c: ConflictItem, choice: string): string {
  if (c.kind !== "diff-link") return `确认裁决：${c.title}\n落选版本将移入回收站（保留 ${cfg.value?.trashDays ?? 7} 天）。`;
  if (choice === "relink") return `确认重建链接？\n${c.title}\n只替换工具目录里的那个链接，它当前指向的内容不会被删除。`;
  return `确认收下链接指向的那份内容？\n${c.title}\n它会成为中央真身，中央现有版本先进回收站；链接指向的那份内容原地保留，随后重挂为指向中央的链接。`;
}

async function resolve(choice: string) {
  if (!active.value || batchBusy.value) return;
  const c = active.value;
  if (!confirm(confirmText(c, choice))) return;


  const r = await resolveConflict(c.id, choice).catch((e: unknown) => ({ ok: false, message: String((e as Error).message || e) }));
  actionMsg.value = r?.message || (r?.ok ? "已裁决" : "裁决失败");
  await load();
  void app.refreshSkillsStats();
}

async function dismiss() {
  if (!active.value || batchBusy.value) return;
  await dismissConflict(active.value.id).catch(() => {});
  actionMsg.value = "已忽略该冲突（下次同步若仍存在会重新出现）";
  await load();
  void app.refreshSkillsStats();
}

async function batchChoice(c: ConflictItem): Promise<string | null> {
  if (c.kind === "content" || c.kind === "remote") return "keepBoth";
  if (c.kind === "norm") return "different";
  if (c.kind === "diff-link") {
    const d = await getConflictDiff(c.id).catch(() => null);
    const l = d?.link;
    if (l?.centralExists) return "relink";
    if (l?.resolves && l.hasSkillMd && !l.targetInsideHub) return "adopt";
  }
  return null;
}

function batchConfirmText(): string {
  const counts = conflictKindCounts.value;
  const lines = [
    `将先执行当前 ${pendingActionCount.value} 个收纳/挂载动作（含 L1 完全相同副本去重），再处理 ${conflicts.value.length} 条冲突：`,
    counts.content ? `• 内容冲突（${counts.content} 条）：两边都保留，工具版改名收进中央` : "",
    counts.remote ? `• 跨设备冲突（${counts.remote} 条）：两边都保留，远端版改名收下` : "",
    counts["diff-link"] ? `• 链接异常（${counts["diff-link"]} 条）：优先重建到中央真身；中央缺失时收下链接内容；无法判定的跳过` : "",
    counts.norm ? `• 疑似同名（${counts.norm} 条）：按不同技能保留，不自动合并` : "",
    "L3 文本相似提示不自动处理，仍需人工确认。",
    `所有落选副本先进入回收站，保留 ${cfg.value?.trashDays ?? 7} 天。`,
    "确定立即执行？",
  ];
  return lines.filter(Boolean).join("\n");
}

async function processAll() {
  if (batchBusy.value || !batchTotal.value) return;
  try {
    await ElMessageBox.confirm(batchConfirmText(), "一键处理去重与冲突", {
      confirmButtonText: "全部处理",
      cancelButtonText: "取消",
      type: "warning",
    });
  } catch {
    return;
  }

  batchBusy.value = true;
  actionMsg.value = "正在处理…";
  let success = 0;
  let failed = 0;
  let skipped = 0;
  const failures: string[] = [];
  let syncText = "";

  try {
    if (pendingActionCount.value && plan.value) {
      const r = await syncExecute(plan.value);
      if (r?.conflicts?.some((c) => c.title === "未执行")) {
        throw new Error(r.conflicts.find((c) => c.title === "未执行")?.detail || "同步未执行");
      }
      syncText = `收纳 ${r?.summary?.imported ?? 0} 个、合并 ${r?.summary?.merged ?? 0} 份、挂载 ${r?.summary?.mounted ?? 0} 处；`;
    }

    const queue = (await listConflicts()).filter((c) => !c.resolved);
    for (const c of queue) {
      const choice = await batchChoice(c);
      if (!choice) {
        skipped++;
        failures.push(`${c.title}：读不到可安全处理的现场，已跳过`);
        continue;
      }
      const r = await resolveConflict(c.id, choice).catch((e: unknown) => ({ ok: false, message: String((e as Error).message || e) }));
      if (r?.ok) success++;
      else {
        failed++;
        failures.push(`${c.title}：${r?.message || "处理失败"}`);
      }
    }

    await load();
    void app.refreshSkillsStats();
    const firstError = failures.length ? `；首个问题：${failures[0]}` : "";
    actionMsg.value = `一键处理完成：${syncText}冲突成功 ${success} 条${skipped ? `，跳过 ${skipped} 条` : ""}${failed ? `，失败 ${failed} 条` : ""}${firstError}`;
  } catch (e) {
    actionMsg.value = `一键处理失败：${String((e as Error).message || e)}`;
  } finally {
    batchBusy.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="page sk-page">
    <div class="sk-page-head">
      <p class="sk-scan-summary" v-if="plan"><i class="ph ph-funnel"></i>本轮扫描自动合并了 {{ plan?.dedup?.duplicates?.length ?? 0 }} 组重复副本；剩下 {{ conflicts.length }} 条冲突，可逐条查看或一键保守处理。</p>
      <div class="sk-head-actions">
        <button class="btn btn-ghost" @click="app.openModuleConfig()"><i class="ph ph-gear-six"></i>去重策略</button>
        <button class="btn btn-ghost" :disabled="batchBusy" @click="refresh"><i class="ph ph-arrows-counter-clockwise"></i>刷新</button>
        <button class="btn btn-cta" :disabled="batchBusy || !batchTotal" @click="processAll" title="先执行待同步动作，再按保守策略处理全部冲突">
          <i class="ph ph-lightning"></i>{{ batchBusy ? "处理中…" : `一键处理（${batchTotal}）` }}
        </button>
      </div>
    </div>

    <div class="sk-note sk-mt-8" v-if="actionMsg"><i class="ph ph-info"></i><div>{{ actionMsg }}</div></div>

    <div class="sk-section">
      <h2>需要你决定的冲突（{{ conflicts.length }}）</h2>
      <p class="desc">同名但内容不一样的选保留哪边；工具目录里的链接指向别处时，决定这个链接该指向谁。落选的会先进回收站，可还原。</p>
      <div class="sk-panel" style="padding: 6px 18px; max-height: 380px; overflow-y: auto" v-if="conflicts.length">
        <div class="sk-tool-row" :class="{ 'is-active': active?.id === c.id }" v-for="c in conflicts" :key="c.id">
          <div class="sk-tool-icon" :style="{ color: c.kind === 'norm' ? 'var(--info)' : 'var(--warn)' }"><i class="ph" :class="rowIcon(c)"></i></div>
          <div class="t-main">
            <div class="t-name">{{ c.title }}</div>
            <div class="t-path">{{ c.detail }}</div>
          </div>
          <button class="btn btn-ghost btn-sm" :class="{ 'btn-cta': active?.id !== c.id }" @click="pick(c, true)">查看 / 裁决</button>
        </div>
      </div>
      <div class="sk-panel" v-else>
        <div class="sk-empty-state">
          <i class="ph ph-check-circle" style="color:var(--accent)"></i>
          <div class="es-title">没有待裁决的冲突</div>
          <div class="es-desc">同步引擎发现的同名异容冲突会出现在这里。</div>
        </div>
      </div>
    </div>

    <div ref="detailRef">
      <div class="sk-section" v-if="active && active.kind === 'content'">
        <h2>裁决：{{ active.title }}</h2>
        <p class="desc">{{ active.detail }}</p>
        <div class="sk-diff-wrap" v-if="diffLines">
          <div class="sk-diff-col">
            <div class="d-head"><span>{{ diff?.left.label }} · {{ app.toolName(active.toolId || "") }}</span><span class="sk-mono" style="color:var(--text-3)">{{ diffStatsRow.del }} 处差异</span></div>
            <div class="d-body">
              <span v-for="(l, i) in diffLines.left" :key="i" :class="l.kind" style="display:block">{{ l.text || " " }}</span>
            </div>
          </div>
          <div class="sk-diff-col">
            <div class="d-head"><span>{{ diff?.right.label }} · 中央版</span><span class="sk-mono" style="color:var(--text-3)">{{ diffStatsRow.add }} 处差异</span></div>
            <div class="d-body">
              <span v-for="(l, i) in diffLines.right" :key="i" :class="l.kind" style="display:block">{{ l.text || " " }}</span>
            </div>
          </div>
        </div>
        <div class="sk-note sk-mt-8" v-else><i class="ph ph-info"></i><div>无法读取 SKILL.md 内容（目录可能已变更），重新扫描后再试。</div></div>

        <div class="sk-row sk-mt-16" style="gap:10px">
          <button class="btn btn-cta" @click="resolve('keepHub')"><i class="ph ph-shield-check"></i>保留中央版</button>
          <button class="btn btn-ghost" @click="resolve('keepTool')"><i class="ph ph-arrow-u-up-left"></i>保留{{ app.toolName(active.toolId || "") }}版</button>
          <button class="btn btn-ghost" @click="resolve('keepBoth')"><i class="ph ph-copy"></i>双保留改名</button>
          <button class="btn btn-ghost" @click="dismiss"><i class="ph ph-x"></i>忽略</button>
          <span class="sk-muted sk-small" style="margin-left:auto">落选版本将移入 <span class="sk-mono">.trash\</span>，保留 {{ cfg?.trashDays ?? 7 }} 天可还原</span>
        </div>
      </div>

      <div class="sk-section" v-if="active && active.kind === 'norm'">
        <h2>疑似同一个技能</h2>
        <p class="desc">{{ active.detail }}</p>
        <div class="sk-row" style="gap:10px">
          <button class="btn btn-cta" @click="resolve('same')"><i class="ph ph-git-merge"></i>确认同一，合并为一个</button>
          <button class="btn btn-ghost" @click="resolve('different')"><i class="ph ph-x"></i>是不同技能，忽略</button>
        </div>
      </div>


      <div class="sk-section" v-if="active && active.kind === 'remote'">
        <h2>跨设备冲突：{{ active.skill }}</h2>
        <p class="desc">{{ active.detail }}。本机版哈希 <span class="sk-mono">{{ (active.localHash || "").slice(0, 12) }}</span>，远端版哈希 <span class="sk-mono">{{ (active.remoteHash || "").slice(0, 12) }}</span>。</p>
        <div class="sk-diff-wrap" v-if="diffLines">
          <div class="sk-diff-col">
            <div class="d-head"><span>{{ diff?.left.label }}</span><span class="sk-mono" style="color:var(--text-3)">{{ diffStatsRow.del }} 处差异</span></div>
            <div class="d-body">
              <span v-for="(l, i) in diffLines.left" :key="i" :class="l.kind" style="display:block">{{ l.text || " " }}</span>
            </div>
          </div>
          <div class="sk-diff-col">
            <div class="d-head"><span>{{ diff?.right.label }}</span><span class="sk-mono" style="color:var(--text-3)">{{ diffStatsRow.add }} 处差异</span></div>
            <div class="d-body">
              <span v-for="(l, i) in diffLines.right" :key="i" :class="l.kind" style="display:block">{{ l.text || " " }}</span>
            </div>
          </div>
        </div>
        <div class="sk-note sk-mt-8" v-else><i class="ph ph-info"></i><div>远端版暂存缺失（可能同步被中断），回到「WebDAV 同步」页重新同步一次再裁决。</div></div>

        <div class="sk-row sk-mt-16" style="gap:10px">
          <button class="btn btn-cta" @click="resolve('keepLocal')"><i class="ph ph-desktop"></i>保留本机版</button>
          <button class="btn btn-ghost" @click="resolve('keepRemote')"><i class="ph ph-cloud-arrow-down"></i>采用远端版</button>
          <button class="btn btn-ghost" @click="resolve('keepBoth')"><i class="ph ph-copy"></i>双保留（远端版改名收下）</button>
          <button class="btn btn-ghost" @click="dismiss"><i class="ph ph-x"></i>忽略</button>
          <span class="sk-muted sk-small" style="margin-left:auto">落选版本将移入 <span class="sk-mono">.trash\</span>，保留 {{ cfg?.trashDays ?? 7 }} 天</span>
        </div>
      </div>

      <div class="sk-section" v-if="active && active.kind === 'diff-link'">
        <h2>链接指向异常：{{ active.skill || active.title }}</h2>
        <p class="desc">{{ active.detail }}。</p>
        <div class="sk-panel" style="padding: 12px 16px">
          <div class="sk-row" style="gap: 10px">
            <span class="sk-muted sk-small" style="flex: none; width: 60px">现有链接</span>
            <span class="sk-mono sk-small" style="overflow-wrap: anywhere">{{ link?.linkPath || "—" }}</span>
          </div>
          <div class="sk-row sk-mt-8" style="gap: 10px">
            <span class="sk-muted sk-small" style="flex: none; width: 60px">指向</span>
            <span class="sk-mono sk-small" style="overflow-wrap: anywhere">{{ linkTargetText }}</span>
          </div>
          <div class="sk-row sk-mt-8" style="gap: 10px">
            <span class="sk-muted sk-small" style="flex: none; width: 60px">中央真身</span>
            <span class="sk-mono sk-small" style="overflow-wrap: anywhere">{{ link?.centralPath || "—" }}</span>
            <span class="sk-badge" :class="link?.centralExists ? 'ok' : 'warn'">{{ link?.centralExists ? "已存在" : "还没有" }}</span>
          </div>
        </div>

        <div class="sk-note sk-mt-8" v-if="!link"><i class="ph ph-warning"></i><div>读不到这条链接的现状（可能主进程读取失败），点「刷新」重试。</div></div>
        <div class="sk-diff-wrap" v-else-if="diffLines && diff?.left.md && diff?.right.md">
          <div class="sk-diff-col">
            <div class="d-head"><span>{{ diff?.left.label }}</span><span class="sk-mono" style="color:var(--text-3)">{{ diffStatsRow.del }} 处差异</span></div>
            <div class="d-body">
              <span v-for="(l, i) in diffLines.left" :key="i" :class="l.kind" style="display:block">{{ l.text || " " }}</span>
            </div>
          </div>
          <div class="sk-diff-col">
            <div class="d-head"><span>{{ diff?.right.label }}</span><span class="sk-mono" style="color:var(--text-3)">{{ diffStatsRow.add }} 处差异</span></div>
            <div class="d-body">
              <span v-for="(l, i) in diffLines.right" :key="i" :class="l.kind" style="display:block">{{ l.text || " " }}</span>
            </div>
          </div>
        </div>
        <div class="sk-note sk-mt-8" v-else-if="!link?.resolves"><i class="ph ph-link-break"></i><div>链接悬空：它指向的位置已经不存在，没有内容可对比。</div></div>
        <div class="sk-note sk-mt-8" v-else-if="!link?.centralExists"><i class="ph ph-info"></i><div>中央还没有这份技能，没有可对比的中央版。</div></div>
        <div class="sk-note sk-mt-8" v-else><i class="ph ph-info"></i><div>两侧读不到 SKILL.md，无法逐行对比，可按上面的路径自行核对。</div></div>

        <div class="sk-row sk-mt-16" style="gap:10px; flex-wrap: wrap">
          <button class="btn btn-cta" :disabled="!canRelink" @click="resolve('relink')"><i class="ph ph-link"></i>重建链接指向中央</button>
          <button class="btn btn-ghost" :disabled="!canAdopt" @click="resolve('adopt')"><i class="ph ph-download-simple"></i>把链接那份收进中央</button>
          <button class="btn btn-ghost" @click="dismiss"><i class="ph ph-x"></i>忽略</button>
          <span class="sk-muted sk-small" style="margin-left:auto">重建只换链接本身，不动它指向的内容；内容先进 <span class="sk-mono">.trash\</span>，保留 {{ cfg?.trashDays ?? 7 }} 天</span>
        </div>
        <p class="desc sk-mt-8" v-if="linkBlockReason">{{ linkBlockReason }}</p>
      </div>
    </div>

    <details class="sk-fold" v-if="plan?.dedup?.duplicates?.length">
      <summary>已自动合并的重复组（{{ plan.dedup.duplicates.length }}）</summary>
      <p class="desc">扫描中自动合并的组，来源工具均保留记录，可随时从回收站还原。</p>
      <div class="sk-panel" style="padding: 6px 8px; overflow-x:auto">
        <table class="sk-table">
          <thead>
            <tr><th>保留</th><th>合并掉</th><th>判定</th><th>依据</th></tr>
          </thead>
          <tbody>
            <tr v-for="(d, i) in plan.dedup.duplicates" :key="i">
              <td class="strong sk-mono">{{ d.kept.name }}</td>
              <td class="sk-mono">{{ app.toolName(d.removed.tool) }}:{{ d.removed.name }}</td>
              <td><span class="sk-badge ok">{{ d.rule }}</span></td>
              <td class="sk-muted sk-small">{{ d.basis }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>

    <details class="sk-fold" v-if="plan?.dedup?.hints?.length">
      <summary>疑似同一技能提示（{{ plan.dedup.hints.length }}）</summary>
      <p class="desc">名字和描述很相似，但内容不同，不自动合并。可在设置页开关此提示。</p>
      <div class="sk-panel" style="padding: 6px 18px;">
        <div class="sk-tool-row" v-for="(h, i) in plan.dedup.hints" :key="i">
          <div class="sk-tool-icon" style="color:var(--info)"><i class="ph ph-sparkle"></i></div>
          <div class="t-main">
            <div class="t-name"><span class="sk-mono">{{ h.a }}</span> 与 <span class="sk-mono">{{ h.b }}</span></div>
            <div class="t-path">相似度 {{ h.sim }}，请人工确认是否同一技能</div>
          </div>
        </div>
      </div>
    </details>
  </section>
</template>
