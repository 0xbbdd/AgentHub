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
<!--
  AgentHub · 记忆中枢（Memory Hub）
  Copyright (c) 2026 沐晖 (HUIdada1)
  https://github.com/0xbbdd/AgentHub
  本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
-->

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { toast as ElMessage } from "../../utils/toast";
import { useAppStore } from "../../stores/app";
import { useMemoryStore } from "../../stores/memory";
import * as api from "../../api/ipc";
import type { MemoryRow } from "../../types";
import { formatInteger, timeAgo, formatDateTime } from "../../composables/useFormat";
import MemoryDetailDrawer from "../../components/memory/MemoryDetailDrawer.vue";
import MemoryHeatmap from "../../components/memory/MemoryHeatmap.vue";
import MemHelp from "../../components/memory/MemHelp.vue";
import MemSelect from "../../components/memory/MemSelect.vue";
import MemDialog from "../../components/memory/MemDialog.vue";
import MemProgressDialog from "../../components/memory/MemProgressDialog.vue";
import MemReviewPanel from "../../components/memory/MemReviewPanel.vue";
import { typeLabelZh, agentLabel, projectLabel } from "../../components/memory/labels";

const app = useAppStore();
const mem = useMemoryStore();
const active = computed(() => app.activeModule === "memory" && app.activePage === "browse");

type View = "list" | "heatmap" | "review" | "trash";
const view = ref<View>("list");

const dir = ref<"left" | "right">("right");
const viewOrder: Record<View, number> = { list: 0, heatmap: 1, review: 2, trash: 3 };
function setView(next: View) {
  if (next === view.value) return;
  dir.value = viewOrder[next] > viewOrder[view.value] ? "right" : "left";
  view.value = next;
  if (next === "trash") void loadTrash();
}
const viewCls = computed(() => (dir.value === "right" ? "from-right" : "from-left"));
const viewIndex = computed(() => viewOrder[view.value]);


const reviewTotal = computed(() => mem.pending.browse || 0);

const reviewVisited = ref(false);
watch(view, (v) => {
  if (v === "review") reviewVisited.value = true;
});


type Level = "all" | "l1" | "l2";
const level = ref<Level>("all");
const levelIndex = computed(() => ({ all: 0, l1: 1, l2: 2 })[level.value]);

watch(level, () => {
  page.value = 0;
  void load();
});

const query = ref("");

const filters = ref({ project: "", agent: "", type: "", tag: "", includeSuperseded: false, starred: false, pinned: false });

const moreFiltersOpen = ref(false);
const rows = ref<MemoryRow[]>([]);
const total = ref(0);
const page = ref(0);
const tookMs = ref(0);
const loading = ref(false);
const projects = ref<{ slug: string; name: string; remotes?: string[]; gitUrl?: string }[]>([]);
const tags = ref<{ name: string; count: number }[]>([]);
const heat = ref<{ day: string; count: number }[]>([]);
const dayPick = ref<string | null>(null);
const dayRows = ref<MemoryRow[]>([]);
const trash = ref<{ name: string; trashedAt: number; originPath: string; size: number }[]>([]);
const drawerOpen = ref(false);
const drawerId = ref("");

const createOpen = ref(false);
const draft = ref({ title: "", body: "", tags: "", importance: 3, project: "" });

const pageSize = computed(() => Number(mem.cfg("ui.pageSize", 50)));

function tagList(v: unknown): string[] {
  if (Array.isArray(v)) return v as string[];
  return String(v == null ? "" : v).split(/[,，]/).map((s) => s.trim()).filter(Boolean);
}

function projectGit(slug: string | null | undefined): string {
  if (!slug) return "";
  const segs = String(slug).split("--").filter(Boolean);
  const host = segs.length >= 3 && segs[0].includes(".") ? segs[0] : "";
  const want = String(slug).toLowerCase();
  const hit = projects.value.find((p) => String(p.slug).toLowerCase() === want);
  if (hit && hit.gitUrl) return hit.gitUrl;
  const first = hit && hit.remotes && hit.remotes[0] ? String(hit.remotes[0]) : "";
  if (first) return host ? `${host}/${first}` : first;
  return host ? `${host}/${segs.slice(1).join("/")}` : "";
}


function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const todayKey = ymd(new Date());
const heatTotal = computed(() => heat.value.reduce((s, d) => s + d.count, 0));
const heatActiveDays = computed(() => heat.value.filter((d) => d.count > 0).length);
const todayCount = computed(() => heat.value.find((d) => d.day === todayKey)?.count || 0);


const projectOptions = computed(() => [{ value: "", label: "全部项目" }, ...projects.value.map((p) => ({ value: p.slug, label: p.name }))]);
const agentOptions = [
  { value: "", label: "全部 Agent" },
  { value: "zcode", label: agentLabel("zcode") },
  { value: "codex", label: agentLabel("codex") },
  { value: "workbuddy", label: agentLabel("workbuddy") },
  { value: "claude", label: agentLabel("claude") },
  { value: "manual", label: agentLabel("manual") },
];
const typeOptions = [
  { value: "", label: "全部类型" },
  { value: "daily", label: typeLabelZh("daily") },
  { value: "session", label: typeLabelZh("session") },
  { value: "note", label: typeLabelZh("note") },
  { value: "decision", label: typeLabelZh("decision") },
  { value: "knowledge", label: typeLabelZh("knowledge") },
  { value: "insight", label: typeLabelZh("insight") },
];
const tagOptions = computed(() => [{ value: "", label: "全部标签" }, ...tags.value.map((t) => ({ value: t.name, label: `${t.name}（${t.count}）` }))]);

const createProjectOptions = computed(() => [
  { value: "", label: "（自动归类 / 通用 general）" },
  ...projects.value.map((p) => ({ value: p.slug, label: p.name })),
]);


const activeFilterCount = computed(() => {
  const f = filters.value;
  return [f.project, f.agent, f.type, f.tag].filter(Boolean).length
    + [f.includeSuperseded, f.starred, f.pinned].filter(Boolean).length
    + (level.value === "all" ? 0 : 1);
});
function resetFilters() {
  filters.value.project = "";
  filters.value.agent = "";
  filters.value.type = "";
  filters.value.tag = "";
  filters.value.includeSuperseded = false;
  filters.value.starred = false;
  filters.value.pinned = false;
  level.value = "all";
}


let loadSeq = 0;
async function load() {
  const my = ++loadSeq;
  loading.value = true;
  try {

    const layer = level.value === "all" ? undefined : level.value;

    if (query.value.trim()) {


      const r = await api.memorySearch(query.value.trim(), {
        project: filters.value.project || undefined,
        agent: filters.value.agent || undefined,
        layer,
        includeSuperseded: filters.value.includeSuperseded,
        limit: pageSize.value,
        offset: page.value * pageSize.value,
        type: filters.value.type || undefined,
        tag: filters.value.tag || undefined,
        starred: filters.value.starred,
        pinned: filters.value.pinned,
      });
      if (my !== loadSeq) return;
      rows.value = r.results;
      total.value = r.total;
      tookMs.value = r.tookMs;
    } else {
      const r = await api.memoryList({
        project: filters.value.project || undefined,
        agent: filters.value.agent || undefined,
        layer,
        type: filters.value.type || undefined,
        tag: filters.value.tag || undefined,
        includeSuperseded: filters.value.includeSuperseded,
        starred: filters.value.starred,
        pinned: filters.value.pinned,
        page: page.value,
        pageSize: pageSize.value,
      });
      if (my !== loadSeq) return;
      rows.value = r.rows;
      total.value = r.total;
      tookMs.value = 0;
    }
  } catch (e) {
    if (my !== loadSeq) return;
    ElMessage.error((e as Error).message || "加载失败");
  } finally {
    if (my === loadSeq) loading.value = false;
  }
}

async function loadMeta() {
  try {
    const p = await api.memoryProjects();

    projects.value = p.projects.map((x) => ({ slug: x.slug, name: x.name, remotes: x.remotes, gitUrl: x.gitUrl }));
  } catch {

  }
  try {
    const t = await api.memoryTags();
    tags.value = t.tags;
  } catch {

  }
  try {
    const h = await api.memoryHeatmap(365);
    heat.value = h.days;
  } catch {

  }
}


async function loadTrash() {
  try {
    const t = await api.memoryTrashList();
    trash.value = t.items;
  } catch {

  }
}

async function restoreTrash(item: { name: string; originPath: string }) {
  try {
    await api.memoryTrashRestore(item.name, item.originPath);
    ElMessage.success("已恢复到原路径");
    await loadTrash();
    await mem.loadStats();
  } catch (e) {
    ElMessage.error((e as Error).message || "恢复失败");
  }
}

async function purgeTrash() {
  try {
    await ElMessageBox.confirm("清理超过保留期的回收站文件？此操作不可恢复。", "清理回收站", { type: "warning" });
  } catch {
    return;
  }
  try {
    const r = await api.memoryTrashPurge();
    ElMessage.success(`已清理 ${r.removed} 个文件`);
    await loadTrash();
  } catch (e) {
    ElMessage.error((e as Error).message || "清理失败");
  }
}


const CLEANUP_FLAGS = [
  { key: "cleanup.autoDeleteSuperseded", label: "失效记忆", tip: "被新记忆取代、或有效期已过的记忆：移入回收站（保留期内可恢复）" },
  { key: "cleanup.autoDeleteMissing", label: "不存在记忆", tip: "索引里还有、磁盘上文件已丢失的记录：只清索引行（没有内容可入回收站）" },
  { key: "cleanup.autoDeleteError", label: "报错记忆", tip: "文件存在但读取失败（权限/损坏）的记忆：整份移入回收站" },
  { key: "cleanup.autoDeleteConflict", label: "冲突记忆", tip: "同步冲突未裁决的记忆：整份移入回收站并清掉冲突记录（每日记录类多节文件保守跳过）" },
  { key: "cleanup.autoDeleteInvalid", label: "无效记忆", tip: "内容为空壳、进不了索引的文件（迁移/删除后的残骸）：整份移入回收站" },
];
const cleanupRunning = ref(false);

const trashDays = ref(30);
watch(() => mem.cfg("storage.trashKeepDays", 30), (v) => { trashDays.value = Number(v) || 30; }, { immediate: true });

async function toggleCleanup(key: string, value: boolean) {
  try {
    await mem.save({ [key]: value });
    ElMessage.success(value ? "已开启：每天 04:00 自动清理，也可「立即清理一次」" : "已关闭自动清理");
  } catch (e) {
    ElMessage.error((e as Error).message || "保存失败");
  }
}

async function saveTrashDays() {
  const n = Math.max(7, Math.min(365, Math.round(Number(trashDays.value) || 30)));
  trashDays.value = n;
  try {
    await mem.save({ "storage.trashKeepDays": n });
    ElMessage.success(`回收站保留期已设为 ${n} 天`);
  } catch (e) {
    ElMessage.error((e as Error).message || "保存失败");
  }
}


async function runCleanupNow() {
  cleanupRunning.value = true;
  try {
    const r = await api.memoryAutoTaskRun("cleanup");
    ElMessage.success(r.detail || "清理任务已提交（结果见「自动化」页时间线）");
  } catch (e) {
    ElMessage.error((e as Error).message || "执行失败");
  } finally {
    window.setTimeout(() => { cleanupRunning.value = false; }, 3000);
  }
}

let pickDaySeq = 0;
async function pickDay(day: string) {

  if (dayPick.value === day) {
    pickDaySeq++;
    dayPick.value = null;
    return;
  }
  const seq = ++pickDaySeq;
  dayPick.value = day;
  try {
    const start = new Date(`${day}T00:00:00`).getTime();
    const r = await api.memoryList({ after: start, before: start + 86400000, pageSize: 200, includeSuperseded: true });
    if (seq !== pickDaySeq) return;
    dayRows.value = r.rows;
  } catch {
    if (seq !== pickDaySeq) return;
    dayRows.value = [];
  }
}

function openDrawer(id: string) {
  drawerId.value = id;
  drawerOpen.value = true;
}

async function togglePin(row: MemoryRow) {
  try {
    await api.memoryPin(row.id, !row.pinned);
    row.pinned = !row.pinned;
  } catch (e) {
    ElMessage.error((e as Error).message || "操作失败");
  }
}

async function toggleStar(row: MemoryRow) {
  try {
    await api.memoryStar(row.id, !row.starred);
    row.starred = !row.starred;
  } catch (e) {
    ElMessage.error((e as Error).message || "操作失败");
  }
}

async function removeRow(row: MemoryRow) {
  try {
    await ElMessageBox.confirm(`删除「${row.title}」？将移入回收站，可恢复。`, "删除记忆", { type: "warning" });
  } catch {
    return;
  }
  try {
    await api.memoryDelete(row.id);
    ElMessage.success("已移入回收站");
    await load();
    await loadMeta();
    await mem.loadStats();
  } catch (e) {
    ElMessage.error((e as Error).message || "删除失败");
  }
}

async function copyPath(row: MemoryRow) {
  const rel = row.anchor ? `${row.path}#${row.anchor}` : row.path;
  try {
    await navigator.clipboard.writeText(rel);
    ElMessage.success("路径已复制");
  } catch {
    ElMessage.warning("复制失败：" + rel);
  }
}


function rowAction(row: MemoryRow, cmd: string) {
  if (cmd === "star") void toggleStar(row);
  else if (cmd === "pin") void togglePin(row);
  else if (cmd === "path") void copyPath(row);
  else if (cmd === "delete") void removeRow(row);
}


function openCreate() {
  draft.value = { title: "", body: "", tags: "", importance: 3, project: "" };
  createOpen.value = true;
}


const writeOpen = ref(false);
const writeRunning = ref(false);
const writeStartedAt = ref(0);
const writeResult = ref<{ ok: boolean; message: string; extra?: string[] } | null>(null);

async function submitCreate() {
  if (!draft.value.body.trim() && !draft.value.title.trim()) {
    ElMessage.warning("请填写标题或正文");
    return;
  }
  createOpen.value = false;
  writeRunning.value = true;
  writeStartedAt.value = Date.now();
  writeResult.value = null;
  writeOpen.value = true;
  try {
    const r = await api.memoryWrite({
      title: draft.value.title.trim(),
      body: draft.value.body,
      type: "note",
      layer: "l1",
      project: draft.value.project || undefined,
      agent: "manual",
      tags: draft.value.tags.split(/[,，\s]+/).filter(Boolean),

      importance: (() => {
        const n = Number(draft.value.importance);
        return Number.isFinite(n) && n >= 1 && n <= 5 ? n : 3;
      })(),
    });
    const path = r.id ? `写入位置：${r.path || r.id}` : "";
    writeResult.value = {
      ok: true,
      message: r.noop ? "内容与已有记忆相同，未重复写入" : "已写入记忆库",
      extra: path ? [path] : undefined,
    };
    await load();
    await loadMeta();
    await mem.loadStats();
  } catch (e) {
    writeResult.value = { ok: false, message: (e as Error).message || "写入失败" };
  } finally {
    writeRunning.value = false;
  }
}


let searchTimer: number | undefined;

function searchNow() {
  if (searchTimer) {
    window.clearTimeout(searchTimer);
    searchTimer = undefined;
  }
  page.value = 0;
  void load();
}
watch(query, () => {
  if (searchTimer) window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    page.value = 0;
    void load();
  }, 300);
});

let offEvent: (() => void) | undefined;
onMounted(async () => {
  await Promise.all([mem.loadAll(), loadMeta()]);
  await load();
  offEvent = api.onUpdateEvent((e) => {
    const p = e as { event?: string; type?: string };
    if (p.event !== "memory") return;
    if (!mem.realtimeEnabled) return;
    if (!active.value) return;
    if (p.type === "memory-new" || p.type === "deleted" || p.type === "cleanup") {
      void load();
      void loadMeta();
      void mem.loadStats();

      if (view.value === "trash") void loadTrash();
    }
  });
});
onUnmounted(() => {
  if (offEvent) offEvent();
  if (searchTimer) window.clearTimeout(searchTimer);
});
watch(active, (v) => {
  if (v) {
    void loadMeta();
    void load();
    if (view.value === "trash") void loadTrash();
  }
});

watch(
  () => mem.browsePrefilter,
  (slug) => {
    if (!slug) return;
    mem.browsePrefilter = "";
    view.value = "list";
    filters.value.project = slug;
    page.value = 0;
    void load();
  },
  { immediate: true },
);

watch(
  () => mem.browseViewHint,
  (v) => {
    if (!v) return;
    mem.browseViewHint = "";
    if (v !== "list" && v !== "heatmap" && v !== "review" && v !== "trash") {
      console.warn("[memory] 未知视图落点: " + v + "，已自动回落至 list 列表视图");
      view.value = "list";
      return;
    }
    dir.value = viewOrder[v] > viewOrder[view.value] ? "right" : "left";
    view.value = v;
    if (v === "trash") void loadTrash();

    if (v === "review") void mem.refreshPending(true);
  },
  { immediate: true },
);
watch(filters, () => {
  page.value = 0;
  void load();
}, { deep: true });
</script>

<template>
  <div class="memory-scope">
    <div class="mem-head">
      <p class="mem-sub">
        实时记录 · 支持中文与代码符号检索
        <MemHelp text="搜索走本地全文索引：中文按二字切分（「记忆」也能命中），英文与代码符号按整词。搜不到时先换更短的关键词；还搜不到就是真没记过。" />
      </p>
      <div class="mem-head-actions">
        <button class="btn btn-cta" @click="openCreate">＋ 新增一条记忆</button>

        <div class="mem-switch is-4" :style="{ '--sw-i': viewIndex }" role="tablist">
          <span class="sw-thumb"></span>
          <button class="sw-item" :class="{ active: view === 'list' }" role="tab" :aria-selected="view === 'list'" @click="setView('list')">列表</button>
          <button class="sw-item" :class="{ active: view === 'heatmap' }" role="tab" :aria-selected="view === 'heatmap'" @click="setView('heatmap')">热力图</button>
          <button class="sw-item" :class="{ active: view === 'review' }" role="tab" :aria-selected="view === 'review'" @click="setView('review')">
            待确认<span v-if="reviewTotal" class="sw-n">{{ reviewTotal }}</span>
            <el-tooltip v-if="reviewTotal" content="有待处理项" placement="top">
              <span class="sw-dot"></span>
            </el-tooltip>
          </button>
          <button class="sw-item" :class="{ active: view === 'trash' }" role="tab" :aria-selected="view === 'trash'" @click="setView('trash')">回收站</button>
        </div>
      </div>
    </div>


    <template v-if="view === 'list'">
      <div class="mem-toolbar">

        <div class="mem-switch is-3" :style="{ '--sw-i': levelIndex }" role="tablist" aria-label="按层级筛选">
          <span class="sw-thumb"></span>
          <button class="sw-item" :class="{ active: level === 'all' }" role="tab" :aria-selected="level === 'all'" @click="level = 'all'">全部</button>
          <button class="sw-item" :class="{ active: level === 'l1' }" role="tab" :aria-selected="level === 'l1'" @click="level = 'l1'">
            普通<MemHelp text="L1：Agent 日常写入的流水与笔记（会话摘要、每日记录、手写笔记）。量大、粒度细，是记忆的主体。" />
          </button>
          <button class="sw-item" :class="{ active: level === 'l2' }" role="tab" :aria-selected="level === 'l2'" @click="level = 'l2'">
            深层<MemHelp text="L2：由自动化蒸馏出的知识、决策与术语表——把多条原始记忆压缩成的长期结论。条数少但信息密度高。" />
          </button>
        </div>
        <span class="mem-count">共 {{ formatInteger(total) }} 条{{ tookMs ? ` · ${tookMs}ms` : "" }}</span>
      </div>


      <div class="mem-toolbar mem-filter-bar">
        <input
          v-model="query"
          class="f-input"
          style="width: 180px"
          placeholder="搜索记忆"
          @keyup.enter="searchNow"
        />
        <MemSelect v-model="filters.project" :options="projectOptions" width="180px" />
        <MemSelect v-model="filters.agent" :options="agentOptions" placeholder="全部 Agent" width="150px" />
        <MemSelect v-model="filters.type" :options="typeOptions" placeholder="全部类型" width="140px" />
        <div style="flex: 1"></div>
        <button class="btn-ghost" :class="{ 'btn-outline': moreFiltersOpen }" @click="moreFiltersOpen = !moreFiltersOpen">
          更多筛选{{ (filters.tag || filters.includeSuperseded || filters.starred || filters.pinned) ? " ·" : "" }}
        </button>
        <button class="btn btn-ghost" :disabled="!activeFilterCount" @click="resetFilters">
          重置筛选{{ activeFilterCount ? ` · ${activeFilterCount}` : "" }}
        </button>
      </div>
      <div v-if="moreFiltersOpen" class="mem-toolbar mem-filter-bar">
        <MemSelect v-model="filters.tag" :options="tagOptions" placeholder="全部标签" width="180px" />
        <el-tooltip content="默认只看仍然有效的记忆" placement="top">
          <span class="mem-row" style="gap: 6px">
            <div class="switch" :class="{ on: filters.includeSuperseded }" role="switch" :aria-checked="!!filters.includeSuperseded" @click="filters.includeSuperseded = !filters.includeSuperseded"></div>
            <span class="mem-hint">显示已失效</span>
            <MemHelp text="记忆会被推翻（例如「改用 Vue3」推翻了「我在用 React」）。旧的那条会被标记失效并从默认结果里隐去，避免拿旧偏好当现在的偏好；打开这里可以连失效的一起看。" />
          </span>
        </el-tooltip>
        <span class="mem-row" style="gap: 6px">
          <div class="switch" :class="{ on: filters.starred }" role="switch" :aria-checked="!!filters.starred" @click="filters.starred = !filters.starred"></div>
          <span class="mem-hint">仅收藏</span>
        </span>
        <span class="mem-row" style="gap: 6px">
          <div class="switch" :class="{ on: filters.pinned }" role="switch" :aria-checked="!!filters.pinned" @click="filters.pinned = !filters.pinned"></div>
          <span class="mem-hint">仅置顶</span>
        </span>
      </div>
    </template>


    <div v-if="view === 'list'" class="mem-view" :class="viewCls">
      <div class="card">
        <div class="table-scroll">
          <table class="table table-bare browse-table">
            <thead>
              <tr>
                <th>时间</th><th>标题</th><th>层级</th><th>项目</th><th>Agent</th><th>标记</th><th>标签</th><th>操作</th>
              </tr>
            </thead>
            <tbody>

              <tr v-if="loading" v-for="n in 6" :key="'sk-' + n">
                <td><div class="skeleton" style="height: 18px; width: 110px"></div></td>
                <td><div class="skeleton" style="height: 18px; width: 220px"></div></td>
                <td><div class="skeleton" style="height: 18px; width: 44px"></div></td>
                <td><div class="skeleton" style="height: 18px; width: 80px"></div></td>
                <td><div class="skeleton" style="height: 18px; width: 60px"></div></td>
                <td><div class="skeleton" style="height: 18px; width: 50px"></div></td>
                <td><div class="skeleton" style="height: 18px; width: 90px"></div></td>
                <td style="text-align: right"><div class="skeleton" style="height: 18px; width: 28px; margin-left: auto"></div></td>
              </tr>

              <tr v-else-if="!rows.length">
                <td colspan="8" style="text-align: center; color: var(--text-3); padding: 28px 0">
                  {{ query ? "没有命中的记忆 —— 试试更短的关键词，或在「检索与索引」页看分词结果" : "当前条件下没有记忆" }}
                </td>
              </tr>

              <template v-else>
                <tr
                  v-for="(r, i) in rows"
                  :key="r.id + (r.anchor || '')"
                  :style="{ '--i': i }"
                  :class="{ 'is-new': r.id === mem.lastNewId, 'is-superseded': r.superseded }"
                  @click="openDrawer(r.id)"
                >
                  <td class="mono">
                    <span :title="timeAgo(r.created)">{{ formatDateTime(r.created) }}</span>
                  </td>
                  <td>
                    <span class="t-title" :title="r.title"><template v-if="r.pinned">📌 </template>{{ r.title }}</span>
                  </td>
                  <td><span class="pill" :class="r.layer === 'l2' ? 'blue' : ''">{{ r.layer === "l2" ? "深层" : "普通" }}</span></td>
                  <td class="t-link" @click.stop="filters.project = r.project || ''">

                    <span class="t-proj" :title="projectGit(r.project) || undefined">{{ r.project ? projectLabel(r.project, projects, r.projectName) : "通用（general）" }}</span>
                  </td>
                  <td class="t-link" @click.stop="filters.agent = r.agent">{{ agentLabel(r.agent) }}</td>

                  <td>
                    <span v-if="r.superseded" class="pill warn" title="已被更新的记忆取代">已失效</span>
                    <span v-if="r.importance >= 4" class="pill" title="重要度">{{ r.importance }}</span>
                    <span v-if="r.starred" class="pill ok">已收藏</span>
                    <span v-if="r.score && query" class="pill" title="检索相关度">{{ r.score }}</span>
                    <span v-if="!r.superseded && r.importance < 4 && !r.starred && !(r.score && query)" style="color: var(--text-3)">—</span>
                  </td>
                  <td>
                    <span class="t-tags" :title="tagList(r.tags).join(' · ') || undefined">{{ tagList(r.tags).slice(0, 3).join(" · ") || "—" }}</span>
                  </td>

                  <td class="actions" style="text-align: right" @click.stop>
                    <el-dropdown trigger="click" @command="(c: string) => rowAction(r, c)">

                      <button class="btn-link" title="更多操作">⋯</button>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item command="star">{{ r.starred ? "取消收藏" : "收藏" }}</el-dropdown-item>
                          <el-dropdown-item command="pin">{{ r.pinned ? "取消置顶" : "置顶" }}</el-dropdown-item>
                          <el-dropdown-item command="path">复制路径</el-dropdown-item>
                          <el-dropdown-item command="delete" divided>删除（移入回收站）</el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
        <div class="pager">
          <span class="pg-info">共 {{ formatInteger(total) }} 条 · 第 {{ page + 1 }} / {{ Math.max(1, Math.ceil(total / pageSize)) }} 页</span>
          <button class="btn-ghost" :disabled="page === 0" @click="() => { page -= 1; load(); }">上一页</button>
          <button class="btn-ghost" :disabled="(page + 1) * pageSize >= total" @click="() => { page += 1; load(); }">下一页</button>
        </div>
      </div>
    </div>


    <div v-else-if="view === 'heatmap'" class="mem-view" :class="viewCls">
      <div class="mem-card">
        <div class="mem-card-title">
          每日记录热力图（一年视图）
          <span class="mem-hint">今日 {{ todayCount }} 条 · 活跃 {{ heatActiveDays }} 天 · 近一年 {{ formatInteger(heatTotal) }} 条</span>
          <MemHelp text="每格一天，颜色越深当天记录越多。点任一天在下方展开当日清单（再点一次收起）——回答「某天记了多少条」最直接的方式。" />
        </div>
        <MemoryHeatmap :data="heat" :picked="dayPick" @pick="pickDay" />

        <div v-if="dayPick" class="mem-day-split">
          <div class="mem-card-title">
            {{ dayPick }} · 共 {{ dayRows.length }} 条
            <button class="btn btn-ghost" @click="dayPick = null">收起</button>
          </div>
          <div v-if="dayRows.length" class="mem-table-wrap mem-table-scroll is-short">
            <table class="mem-table mem-table-list">
              <thead><tr><th>时间</th><th>标题</th><th>层级</th><th>重要</th><th>Agent</th></tr></thead>
              <tbody>
                <tr v-for="r in dayRows" :key="r.id + (r.anchor || '')" :class="{ 'is-superseded': r.superseded }" @click="openDrawer(r.id)">

                  <td><span class="mem-mono">{{ formatDateTime(r.created).slice(6, 11) }}</span></td>
                  <td>
                    <span class="t-title" :title="r.title">{{ r.title }}</span>
                  </td>
                  <td><span class="mem-chip">{{ r.layer === "l2" ? "深层" : "普通" }}</span></td>
                  <td class="num">{{ r.importance }}</td>
                  <td>{{ agentLabel(r.agent) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="mem-empty">这一天没有记录</div>
        </div>
      </div>
    </div>

    <div v-else-if="view === 'trash'" class="mem-view mem-col" :class="viewCls" style="gap: 12px">
      <div class="mem-card">
        <div class="mem-card-title">
          自动清理
          <span class="mem-hint">按类删除异常记忆 —— 一律先进回收站，可恢复</span>
          <MemHelp text="每天 04:00 的「异常记忆清理」任务按这里的开关执行（也可「立即清理一次」）。删除先入回收站，超过保留期后由同一任务从磁盘彻底删除。注意：删除会随记忆同步传播到其他设备，开启前请确认。" />
          <span class="mem-inline-ctl">
            <span class="mem-row" style="gap: 6px; align-items: center">
              <span class="mem-hint">保留</span>
              <input v-model.number="trashDays" type="number" min="7" max="365" class="f-input" style="width: 72px" @keyup.enter="saveTrashDays" />
              <span class="mem-hint">天</span>
              <button class="btn-ghost" @click="saveTrashDays">保存</button>
            </span>
            <button class="btn-outline" :disabled="cleanupRunning" @click="runCleanupNow">{{ cleanupRunning ? "已提交…" : "立即清理一次" }}</button>
          </span>
        </div>
        <div class="mem-toolbar" style="flex-wrap: wrap; gap: 10px 20px; padding: 4px 2px 2px; background: none; backdrop-filter: none">
          <span v-for="f in CLEANUP_FLAGS" :key="f.key" class="mem-row" style="gap: 6px; align-items: center">
            <div class="switch" :class="{ on: !!mem.cfg(f.key, false) }" role="switch" :aria-checked="!!mem.cfg(f.key, false)" @click="toggleCleanup(f.key, !mem.cfg(f.key, false))"></div>
            <span class="mem-hint">{{ f.label }}<MemHelp :text="f.tip" /></span>
          </span>
        </div>
      </div>
      <div class="mem-card">
        <div class="mem-card-title">
          回收站
          <span class="mem-hint">{{ trash.length }} 个文件 · 保留 {{ formatInteger(trashDays) }} 天，到期自动彻底删除</span>
          <span class="mem-inline-ctl">
            <button class="btn-outline danger" @click="purgeTrash">清理超期文件</button>
            <MemHelp text="删除的记忆先整份进这里，保留期内可一键恢复回原路径；到期文件由每天的「异常记忆清理」任务自动从磁盘彻底删除，也可点「清理超期文件」立刻收口。" />
          </span>
        </div>
        <div v-if="trash.length" class="mem-table-wrap mem-table-scroll">
          <table class="mem-table">
            <thead><tr><th>删除时间</th><th>原路径</th><th>体积</th><th>操作</th></tr></thead>
            <tbody>
              <tr v-for="t in trash.slice(0, 200)" :key="t.name">
                <td>{{ formatDateTime(t.trashedAt) }}</td>
                <td><span class="mem-mono">{{ t.originPath }}</span></td>
                <td class="num">{{ formatInteger(Math.round(t.size / 1024)) }} KB</td>
                <td><button class="btn btn-ghost" @click="restoreTrash(t)">恢复</button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="mem-empty">回收站为空</div>
      </div>
    </div>


    <div v-if="reviewVisited" v-show="view === 'review'" class="mem-view" :class="viewCls">
      <MemReviewPanel />
    </div>

    <MemoryDetailDrawer
      :show="drawerOpen"
      :id="drawerId"
      @close="drawerOpen = false"
      @open="openDrawer"
      @changed="() => { load(); loadMeta(); }"
    />


    <MemDialog v-model:open="createOpen" title="新增一条记忆" sub="手写写入，不参与自动归类以外的处理；写盘后会立即重建该条索引">
      <div class="mem-col">
        <div class="mem-section">
          <div class="s-title">标题</div>
          <input v-model="draft.title" class="f-input" placeholder="留空则取正文首行" />
        </div>
        <div class="mem-section">
          <div class="s-title">正文</div>
          <textarea v-model="draft.body" class="el-textarea__inner" rows="7" placeholder="正文内容（支持 Markdown）"></textarea>
        </div>
        <div class="mem-section">
          <div class="s-title">项目归属</div>
          <MemSelect v-model="draft.project" :options="createProjectOptions" placeholder="（自动归类 / 通用 general）" />
        </div>
        <div class="mem-row" style="gap: 10px">
          <span class="mem-section" style="flex: 1 1 220px">
            <span class="s-title">标签（逗号分隔）</span>
            <input v-model="draft.tags" class="f-input" placeholder="如：索引, 性能" />
          </span>
          <span class="mem-section" style="flex: 0 0 auto">
            <span class="s-title">重要度 1~5</span>
            <input v-model.number="draft.importance" type="number" min="1" max="5" class="f-input" style="width: 96px" />
          </span>
        </div>
      </div>
      <template #foot>
        <button class="btn btn-cta" @click="submitCreate">写入</button>
        <button class="btn btn-ghost" @click="createOpen = false">取消</button>
      </template>
    </MemDialog>


    <MemProgressDialog
      v-model:open="writeOpen"
      title="写入记忆"
      sub="落盘并立即重建该条索引"
      :running="writeRunning"
      :phase="'写入记忆库'"
      :started-at="writeStartedAt"
      :result="writeResult"
    />
  </div>
</template>
