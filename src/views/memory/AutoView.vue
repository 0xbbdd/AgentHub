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
import { toast as ElMessage } from "../../utils/toast";
import { useAppStore } from "../../stores/app";
import { useMemoryStore } from "../../stores/memory";
import * as api from "../../api/ipc";
import { formatInteger, timeAgo, timeUntil, formatDateTime } from "../../composables/useFormat";
import { taskLabelZh } from "../../components/memory/labels";
import MemHelp from "../../components/memory/MemHelp.vue";
import MemSelect from "../../components/memory/MemSelect.vue";
import MemDialog from "../../components/memory/MemDialog.vue";
import MemProgressDialog from "../../components/memory/MemProgressDialog.vue";

const app = useAppStore();
const mem = useMemoryStore();
const active = computed(() => app.activeModule === "memory" && app.activePage === "auto");

type TaskRhythm = { intervalMin: number | null; daily: string | null; weekly: number | null; weeklyTime: string | null };
type TaskRow = {
  id: string; name: string; needsModel: boolean; estimate: string;
  enabled: boolean; intervalMin: number | null; daily: string | null; weekly: number | null; weeklyTime: string | null;
  batchSize: number | null; thresholdCount: number | null;
  lastAt: number; nextAt: number; successRate: number | null; runs: number; tokens: number;

  default: TaskRhythm;
};
type StatusShape = {
  enabled: boolean; paused: boolean; pausedUntil: number;
  running: { id: string; name?: string; startedAt: number; phase: string; percent?: number } | null;
  queue: string[]; todayTokens: number; todayCalls: number; dailyTokenLimit: number; overBudget: boolean;
  pending: { unprocessed: number; classified: number; review: number; dedup: number };
  tasks: TaskRow[];
};

const status = ref<StatusShape | null>(null);
const timeline = ref<{ task: string; name?: string; at: number; ok: boolean; ms: number; tokens: number; detail: string; processed?: number; updated?: number; report?: string }[]>([]);
const timelineAll = ref(false);
const limitInput = ref(0);
const limitEl = ref<HTMLInputElement | null>(null);

function taskNameOf(id: string): string {
  return status.value?.tasks.find((t) => t.id === id)?.name || taskLabelZh(id);
}

async function refreshStatus(silent = false) {
  try {
    status.value = (await api.memoryAutoStatus()) as unknown as StatusShape;
  } catch (e) {
    if (!silent) ElMessage.error((e as Error).message || "读取自动化状态失败");
  }
  try {
    const t = await api.memoryAutoTimeline(50);
    timeline.value = t.entries as unknown as typeof timeline.value;
  } catch {

  }
}

async function refresh() {
  await mem.loadAll();
  await refreshStatus();
}

let statusTimer: number | undefined;
function scheduleStatusRefresh() {
  if (statusTimer) return;
  statusTimer = window.setTimeout(() => {
    statusTimer = undefined;
    void refreshStatus(true);
  }, 800);
}

let offEvent: (() => void) | undefined;
function onAutoEvent(p: { type?: string; phase?: string }) {
  if (p.type === "task" || p.type === "task-progress") scheduleStatusRefresh();
}


let finishTimer: number | undefined;

const runOpen = ref(false);
const trackId = ref("");
const trackName = ref("");
const trackStartedAt = ref(0);
const runPhase = ref("");
const runResult = ref<{ ok: boolean; message: string; extra?: string[] } | null>(null);

const runTracking = computed(() => !!trackId.value && !runResult.value);
let trackResolving = false;

async function runTask(id: string) {

  const startedAt = Date.now();
  try {
    const r = await api.memoryAutoTaskRun(id);
    if (!r.ok) {

      if (trackId.value && runOpen.value) {
        ElMessage.error(r.message || "任务失败");
        return;
      }
      trackId.value = "";
      runPhase.value = "";
      runResult.value = { ok: false, message: r.message || "任务失败" };
      runOpen.value = true;
      return;
    }
    if (trackId.value && runOpen.value) {
      ElMessage.success(r.detail || "已加入队列");
      return;
    }
    trackId.value = id;
    trackName.value = taskNameOf(id);
    trackStartedAt.value = startedAt;
    runPhase.value = r.queued ? "排队中（等当前任务执行完）…" : "准备中";
    runResult.value = null;
    runOpen.value = true;
  } catch (e) {
    const msg = (e as Error).message || "执行失败";
    if (trackId.value && runOpen.value) {
      ElMessage.error(msg);
      return;
    }
    trackId.value = "";
    runPhase.value = "";
    runResult.value = { ok: false, message: msg };
    runOpen.value = true;
  }
}

function finishTrack(entry?: { ok: boolean; detail: string; tokens: number }) {
  if (!trackId.value) return;
  trackId.value = "";
  if (entry && entry.ok) {
    runResult.value = { ok: true, message: entry.detail || "执行完成", extra: [entry.tokens ? `消耗 ${formatInteger(entry.tokens)} token` : ""].filter(Boolean) };
  } else if (entry) {
    runResult.value = { ok: false, message: entry.detail || "任务失败" };
  } else {
    runResult.value = { ok: false, message: "任务已结束（可能被跳过或取消）" };
  }
  void refresh();
}

watch(status, (s) => {
  if (!trackId.value) return;
  const rt = s?.running && s.running.id === trackId.value ? s.running : null;
  if (rt) {
    runPhase.value = rt.phase || "执行中…";
    trackStartedAt.value = rt.startedAt;
    return;
  }
  if (s?.queue?.includes(trackId.value)) {
    runPhase.value = "排队中（等当前任务执行完）…";
    return;
  }
  const entry = timeline.value.find((e) => e.task === trackId.value && e.at >= trackStartedAt.value);
  if (entry) {
    finishTrack(entry);
    return;
  }
  if (trackResolving) return;
  trackResolving = true;
  if (finishTimer) window.clearTimeout(finishTimer);
  finishTimer = window.setTimeout(() => {
    finishTimer = undefined;
    trackResolving = false;
    if (!trackId.value) return;
    finishTrack(timeline.value.find((e) => e.task === trackId.value && e.at >= trackStartedAt.value));
  }, 1600);
});

const taskConfirm = ref<TaskRow | null>(null);


const running = computed(() => status.value?.running || null);
const runPercent = computed(() => {
  const p = running.value?.percent;
  return typeof p === "number" ? Math.max(2, Math.min(100, Math.round(p))) : 0;
});


const queueRows = computed(() => (status.value?.queue || []).map((id) => ({ id, name: taskNameOf(id) })));

async function cancelRun() {
  try {
    await api.memoryAutoCancel();
    ElMessage.success("已取消排队中的任务");
    await refreshStatus();
  } catch (e) {
    ElMessage.error((e as Error).message || "取消失败");
  }
}

const editOpen = ref(false);
const editTask = ref<TaskRow | null>(null);
const editKind = ref<"interval" | "daily" | "weekly">("interval");
const editInterval = ref(30);
const editDaily = ref("11:00");
const editWeekly = ref(1);
const editWeeklyTime = ref("11:00");
const HHMM = /^\d{1,2}:\d{2}$/;
const WEEKDAY_OPTIONS = ["日", "一", "二", "三", "四", "五", "六"].map((d, i) => ({ value: i, label: `周${d}` }));

function openEdit(t: TaskRow) {
  editTask.value = t;
  if (t.weekly != null) {
    editKind.value = "weekly";
    editWeekly.value = t.weekly;
    editWeeklyTime.value = t.weeklyTime || "11:00";
  } else if (t.daily) {
    editKind.value = "daily";
    editDaily.value = t.daily;
  } else {
    editKind.value = "interval";
    editInterval.value = t.intervalMin || 30;
  }
  editOpen.value = true;
}

async function saveEdit(successMsg = "") {
  const t = editTask.value;
  if (!t) return;
  const patch: Record<string, unknown> = { intervalMin: null, daily: null, weekly: null, weeklyTime: null };
  if (editKind.value === "interval") {
    const n = Math.round(Number(editInterval.value));
    if (!Number.isFinite(n) || n < 5) {
      ElMessage.warning("间隔最小 5 分钟");
      return;
    }
    patch.intervalMin = n;
  } else if (editKind.value === "daily") {
    if (!HHMM.test(editDaily.value.trim())) {
      ElMessage.warning("时间格式为 HH:mm，如 11:00");
      return;
    }
    patch.daily = editDaily.value.trim();
  } else {
    if (!HHMM.test(editWeeklyTime.value.trim())) {
      ElMessage.warning("时间格式为 HH:mm，如 11:00");
      return;
    }
    patch.weekly = editWeekly.value;
    patch.weeklyTime = editWeeklyTime.value.trim();
  }
  try {
    await api.memoryAutoTaskSave(t.id, patch);
    editOpen.value = false;
    await refresh();
    ElMessage.success(successMsg || `${t.name} 节奏已更新`);
  } catch (e) {
    ElMessage.error((e as Error).message || "保存失败");
  }
}

function restoreDefaultRhythm() {
  const t = editTask.value;
  const d = t?.default;
  if (!t || !d) return;
  if (d.weekly != null) {
    editKind.value = "weekly";
    editWeekly.value = d.weekly;
    editWeeklyTime.value = d.weeklyTime || "11:00";
  } else if (d.daily) {
    editKind.value = "daily";
    editDaily.value = d.daily;
  } else {
    editKind.value = "interval";
    editInterval.value = d.intervalMin || 30;
  }
  void saveEdit(`已恢复「${t.name}」默认节奏（${fmtInterval({ ...t, intervalMin: d.intervalMin, daily: d.daily, weekly: d.weekly, weeklyTime: d.weeklyTime })}）`);
}

function toggleTask(t: TaskRow) {

  if (!t.enabled) {
    taskConfirm.value = t;
    return;
  }
  void saveTaskEnabled(t);
}

function confirmEnableTask() {
  const t = taskConfirm.value;
  taskConfirm.value = null;
  if (t) void saveTaskEnabled(t);
}

async function saveTaskEnabled(t: TaskRow) {
  try {
    await api.memoryAutoTaskSave(t.id, { enabled: !t.enabled });

    await refresh();
    ElMessage.success(`${t.name} 已${t.enabled ? "关闭" : "开启"}`);
  } catch (e) {
    await refresh();
    ElMessage.error((e as Error).message || "保存失败");
  }
}

const pauseConfirmOpen = ref(false);

function pauseAll(resume = false) {

  if (resume) return doPause(true);
  pauseConfirmOpen.value = true;
}

async function doPause(resume = false) {
  try {
    await api.memoryAutoPause({ resume });
    await refresh();
    ElMessage.success(resume ? "已恢复" : "已暂停");
  } catch (e) {
    ElMessage.error((e as Error).message || "操作失败");
  }
}

async function exportReport() {
  try {
    const r = await api.memoryAutoReport();
    reportPath.value = r.file || "";
    reportOpen.value = true;
  } catch (e) {
    ElMessage.error((e as Error).message || "导出失败");
  }
}


async function openReportDir() {
  if (!reportPath.value) return;
  try {

    await api.memoryOpenDir(reportPath.value);
  } catch (e) {
    ElMessage.error((e as Error).message || "打开失败");
  }
}


const reportOpen = ref(false);
const reportPath = ref("");

async function saveLimit(value: number) {
  if (!Number.isFinite(Number(value)) || Number(value) < 0) {
    ElMessage.warning("请填一个不小于 0 的数字（0 = 不限）");
    return;
  }
  try {
    await mem.save({ "auto.dailyTokenLimit": Number(value) });

    await refresh();
    ElMessage.success("日预算已更新");
  } catch (e) {
    ElMessage.error((e as Error).message || "保存失败（值超出允许范围）");
  }
}


async function saveKV(entries: Record<string, unknown>) {
  try {
    await mem.save(entries);
    await refresh();
  } catch (e) {
    ElMessage.error((e as Error).message || "保存失败");
    await refresh();
  }
}


function focusLimit() {
  limitEl.value?.focus();
  limitEl.value?.select();
}

watch(
  () => status.value?.dailyTokenLimit,
  (v) => {
    if (typeof v === "number") limitInput.value = v;
  },
);


const TASK_DESC: Record<string, string> = {
  extract: "给新记忆补一句摘要与重要度",
  summarize: "为会话/日记生成规整摘要",
  tag: "按内容补 2~5 个标签，优先复用已有标签",
  classify: "给没归项目的记忆找最像的项目（零成本）",
  supersede: "识别「新事实推翻旧事实」，只出建议",
  distill: "把每个项目的原始记忆蒸成知识/决策/术语表",
  consolidate: "全库查重：能合并的合并，拿不准的进队列",
  profile: "跨项目归纳你的人格/偏好/技术栈/工作习惯",
  "index-scan": "扫一遍有没有文件漏进索引、索引有没有坏",
  cleanup: "回收站到期文件彻底删除；开启清理开关后按类删除异常记忆（先入回收站）",
};

function fmtInterval(t: TaskRow) {
  if (t.weekly !== null && t.weekly !== undefined) return `每周${["日", "一", "二", "三", "四", "五", "六"][t.weekly] || "?"} ${t.weeklyTime || ""}`;
  if (t.daily) return `每天 ${t.daily}`;
  return `每 ${t.intervalMin || "?"} 分钟`;
}

onMounted(async () => {
  await refresh();

  offEvent = api.onUpdateEvent((e) => {
    const p = e as { event?: string; type?: string; phase?: string };
    if (p.event !== "memory") return;
    if (!active.value) return;
    onAutoEvent(p);
  });
});
onUnmounted(() => {
  if (offEvent) offEvent();
  if (statusTimer) window.clearTimeout(statusTimer);
  if (finishTimer) window.clearTimeout(finishTimer);
});
watch(active, (v) => {
  if (v) void refresh();
});
</script>

<template>
  <div class="memory-scope">
    <div v-if="status?.pending?.review" class="mem-head" style="justify-content: flex-end; min-height: unset; margin-bottom: 8px">
      <div class="mem-head-actions">

        <button class="btn-outline" @click="mem.gotoReview()">
          {{ status?.pending?.review }} 条待确认建议 →
        </button>
      </div>
    </div>

    <div v-if="running" class="mem-card">
      <div class="mem-row" style="justify-content: space-between; font-size: 12px; align-items: center; gap: 10px">
        <span>⟳ 正在执行：{{ running.name || taskNameOf(running.id) }}<template v-if="running.phase"> · {{ running.phase }}</template> · 开始于 {{ timeAgo(running.startedAt) }}</span>
        <button class="btn btn-ghost" @click="cancelRun">取消</button>
      </div>
      <div class="mem-row" style="margin-top: 8px; align-items: center; gap: 8px">
        <div class="mem-progress" style="flex: 1"><i :style="{ width: `${runPercent}%` }"></i></div>
        <span class="mem-chip accent">{{ runPercent }}%</span>
      </div>

      <div v-if="queueRows.length" class="mem-row" style="margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--mem-line); flex-wrap: wrap; gap: 6px; align-items: center">
        <span class="mem-hint" style="flex: 0 0 auto">排队中（依次执行）：</span>
        <span v-for="(q, i) in queueRows" :key="q.id" class="mem-chip">{{ i + 1 }}. {{ q.name }}</span>
      </div>
    </div>
    <div v-else-if="queueRows.length" class="mem-card">
      <div class="mem-row" style="font-size: 12px; flex-wrap: wrap; gap: 6px; align-items: center">
        <span>⏳ 排队中（依次执行）：</span>
        <span v-for="(q, i) in queueRows" :key="q.id" class="mem-chip">{{ i + 1 }}. {{ q.name }}</span>
      </div>
    </div>

    <div v-if="status?.overBudget" class="mem-banner">
      ⚠️ 今日 token 已达上限 {{ formatInteger(status.dailyTokenLimit) }}，模型类任务已自动跳过（零成本任务照常）
      <span class="b-grow"></span>
      <button class="btn btn-ghost" @click="focusLimit">调整预算</button>
    </div>

    <div class="mem-card">
      <div class="mem-card-title">
        总控
        <MemHelp text="总开关停掉全部自动化；「暂停」只是临时停（手动执行不受影响）。日 token 上限到顶后只停会调模型的任务，索引自检这类零成本任务照跑。" />
        <span class="mem-hint">{{ status?.paused ? "已暂停" : status?.enabled ? "运行中" : "已关闭" }}</span>
      </div>

      <div class="mem-row" style="gap: 14px; padding: 4px 0; border-bottom: 1px solid var(--mem-line); margin-bottom: 8px; align-items: center">
        <span class="mem-row" style="gap: 8px; align-items: center">
          <div class="switch" :class="{ on: !!status?.enabled }" role="switch" :aria-checked="!!status?.enabled" @click="saveKV({ 'auto.enabled': !status?.enabled })"></div>
          <span style="font-size: 13px">总开关<MemHelp text="关掉后所有自动化任务停止调度（手动点「立即执行」仍可用）；这是唯一的总闸。" /></span>
        </span>
        <button class="btn btn-ghost" @click="pauseAll(status?.paused)">
          {{ status?.paused ? "恢复自动化" : "暂停全部（手动「立即执行」不受影响）" }}
        </button>
      </div>
      <div class="mem-two-col" style="gap: 4px 14px">

        <div class="mem-kv">
          <span class="k">今日消耗<MemHelp text="自动化任务调用模型花掉的 token（含输入+输出）。上限到顶后模型类任务自动跳过，第二天 0 点重置。" /></span>
          <span class="v">
            <template v-if="(status?.dailyTokenLimit || 0) > 0">
              {{ formatInteger(status?.todayTokens || 0) }} / {{ formatInteger(status?.dailyTokenLimit || 0) }} token
              （{{ status?.todayCalls || 0 }} 次调用）
              <span class="mem-chip" :class="(status?.todayTokens || 0) / Math.max(1, status?.dailyTokenLimit || 1) > 0.8 ? 'warn' : ''">
                {{ Math.round(((status?.todayTokens || 0) / Math.max(1, status?.dailyTokenLimit || 1)) * 100) }}%
              </span>
            </template>
            <template v-else>
              {{ formatInteger(status?.todayTokens || 0) }} token（{{ status?.todayCalls || 0 }} 次调用）
              <span class="mem-chip">不限额</span>
            </template>
          </span>
          <span class="k">待确认<MemHelp text="要你点头的失效/归类/去重建议。其余队列（待抽取/待归类/待去重判）是自动流转的，不需要你介入。" /></span>
          <span class="v">
            <button class="btn-outline" @click="mem.gotoReview()">
              {{ status?.pending.review || 0 }} 条待裁决 →
            </button>
          </span>
        </div>

        <div class="mem-kv">
          <span class="k">日 token 上限<MemHelp text="每天允许自动化花掉的 token 上限（0 = 不限）。到顶后只跳过会调模型的任务，第二天 0 点自动重置。" /></span>
          <span class="v">
            <input ref="limitEl" v-model.number="limitInput" type="number" min="0" class="f-input" style="width: 140px" />
            <button class="btn-outline" @click="saveLimit(limitInput)">保存</button>
            <span class="mem-hint">0 = 不限额</span>
          </span>
          <span class="k">超预算行为<MemHelp text="选「暂停」只停会花钱的任务、保留索引自检这类零成本任务；选「不限制」则超了也继续跑。" /></span>
          <span class="v">
            <MemSelect
              :model-value="mem.cfg('auto.overBudgetAction', 'pause')"
              width="260px"
              :options="[
                { value: 'pause', label: '暂停模型类任务（保留零成本任务）' },
                { value: 'ignore', label: '不限制，继续跑' },
              ]"
              @change="(v: string | number) => saveKV({ 'auto.overBudgetAction': v })"
            />
          </span>
        </div>
      </div>
    </div>

    <div class="mem-grid mem-grid-3">
      <div v-for="t in status?.tasks || []" :key="t.id" class="mem-tile">
        <div class="mem-tile-head">
          <span class="t-name">{{ t.name }}</span>
          <span class="mem-row" style="gap: 6px">
            <button class="btn btn-ghost" style="padding: 0 8px; font-size: 12px" @click="openEdit(t)">编辑</button>
            <div class="switch" :class="{ on: t.enabled }" role="switch" :aria-checked="!!t.enabled" @click="toggleTask(t)"></div>
            <span class="mem-hint">{{ t.enabled ? "开" : "关" }}</span>
          </span>
        </div>
        <div class="t-row"><span>说明</span><span>{{ TASK_DESC[t.id] || "—" }}</span></div>
        <div class="t-row"><span>节奏</span><span>{{ fmtInterval(t) }}</span></div>

        <div class="t-dual">
          <span>上次</span><span>{{ t.lastAt ? timeAgo(t.lastAt) : "从未执行" }}</span>
          <span>下次</span><span>{{ t.enabled && t.nextAt ? timeUntil(t.nextAt) : "—" }}</span>
        </div>
        <div class="t-row">
          <span>统计<MemHelp :text="t.needsModel ? `调模型 · ${t.estimate}；失败会标红并可立即重跑。` : '不调模型、零成本。'" /></span>
          <span>
            {{ t.successRate === null ? "—" : t.successRate + "%" }}（{{ t.runs }} 次 · {{ formatInteger(t.tokens) }} token）
          </span>
        </div>
        <div class="mem-tile-foot">
          <button class="btn btn-ghost" @click="runTask(t.id)">立即执行</button>
          <span v-if="status?.queue?.includes(t.id)" class="mem-chip">已排队</span>
        </div>
      </div>
    </div>

    <div class="mem-card">
      <div class="mem-card-title">
        任务时间线（最近 50 次）
        <MemHelp text="每次执行的开始/结束、耗时、消耗 token 与结果详情。失败的会标红，详情里带原因（例如「没有可用模型」），修好配置后可点任务卡的「立即执行」重跑。" />
        <span class="mem-inline-ctl">
          <button v-if="timeline.length > 10" class="btn btn-ghost" @click="timelineAll = !timelineAll">{{ timelineAll ? "只看最近 10 次" : `查看全部 ${timeline.length} 次` }}</button>
          <button class="btn-outline" @click="exportReport">导出报告</button>
        </span>
      </div>

      <div v-if="timeline.length" class="mem-table-wrap mem-table-scroll">
        <table class="mem-table">
          <thead><tr><th>时间</th><th>任务</th><th>结果</th><th>耗时</th><th>token</th><th>详情</th></tr></thead>
          <tbody>
            <tr v-for="(e, i) in timelineAll ? timeline : timeline.slice(0, 10)" :key="i">
              <td>{{ formatDateTime(e.at) }}</td>
              <td>{{ e.name || taskNameOf(e.task) }}</td>
              <td>{{ e.ok ? "✓" : "✗" }}</td>
              <td class="num">{{ (e.ms / 1000).toFixed(1) }}s</td>
              <td class="num">{{ formatInteger(e.tokens) }}</td>
              <td>{{ e.detail }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="mem-empty">还没有执行记录（首轮 tick 会在启动约 90 秒后进行）</div>
    </div>


    <MemProgressDialog
      v-model:open="runOpen"
      :title="`立即执行 · ${trackName}`"
      sub="手动跑一次任务（仍受单日 token 上限约束）；忙时可排队，不必等一个跑完"
      :running="runTracking"
      :phase="runPhase"
      :started-at="trackStartedAt"
      :result="runResult"
    />


    <MemDialog :open="!!taskConfirm" title="开启自动化任务" sub="确认前先看预计消耗" width="520px" @update:open="(v: boolean) => { if (!v) taskConfirm = null; }">
      <p v-if="taskConfirm" style="margin: 0; line-height: 1.8">
        「{{ taskConfirm.name }}」预计消耗：{{ taskConfirm.estimate }}<br />
        当前日预算：{{ formatInteger(status?.dailyTokenLimit || 0) }} token，今日已用 {{ formatInteger(status?.todayTokens || 0) }}。
      </p>
      <template #foot>
        <button class="btn btn-cta" @click="confirmEnableTask">开启</button>
        <button class="btn btn-ghost" @click="taskConfirm = null">取消</button>
      </template>
    </MemDialog>


    <MemDialog :open="editOpen" :title="`编辑节奏 · ${editTask?.name || ''}`" sub="改的是调度节奏，不影响任务本身" width="520px" @update:open="(v: boolean) => { if (!v) editOpen = false; }">
      <div v-if="editTask" style="display: grid; gap: 12px">
        <div class="mem-row" style="gap: 10px; align-items: center">
          <span class="mem-hint" style="flex: 0 0 auto; width: 64px">节奏类型</span>
          <MemSelect
            :model-value="editKind"
            width="220px"
            :options="[
              { value: 'interval', label: '每隔固定分钟' },
              { value: 'daily', label: '每天固定时间' },
              { value: 'weekly', label: '每周固定日 + 时间' },
            ]"
            @change="(v: string | number) => (editKind = v as 'interval' | 'daily' | 'weekly')"
          />
        </div>
        <div v-if="editKind === 'interval'" class="mem-row" style="gap: 10px; align-items: center">
          <span class="mem-hint" style="flex: 0 0 auto; width: 64px">每隔</span>
          <input v-model.number="editInterval" type="number" min="5" class="f-input" style="width: 100px" />
          <span class="mem-hint">分钟执行一次（最小 5）</span>
        </div>
        <div v-else-if="editKind === 'daily'" class="mem-row" style="gap: 10px; align-items: center">
          <span class="mem-hint" style="flex: 0 0 auto; width: 64px">每天</span>
          <input v-model="editDaily" type="time" class="f-input" style="width: 140px" />
          <span class="mem-hint">执行</span>
        </div>
        <div v-else class="mem-row" style="gap: 10px; align-items: center">
          <span class="mem-hint" style="flex: 0 0 auto; width: 64px">每周</span>
          <MemSelect :model-value="editWeekly" width="110px" :options="WEEKDAY_OPTIONS" @change="(v: string | number) => (editWeekly = Number(v))" />
          <input v-model="editWeeklyTime" type="time" class="f-input" style="width: 140px" />
        </div>
        <div class="mem-hint">改完即生效：「下次」时间会按新节奏重新推算；当天已跑过的按天/按周任务从下一周期开始。</div>
      </div>
      <template #foot>
        <button class="btn btn-ghost" style="margin-right: auto" @click="restoreDefaultRhythm">恢复默认时间</button>
        <button class="btn btn-cta" @click="saveEdit()">保存</button>
        <button class="btn btn-ghost" @click="editOpen = false">取消</button>
      </template>
    </MemDialog>


    <MemDialog v-model:open="pauseConfirmOpen" title="暂停自动化" sub="临时停止，随时可恢复" width="480px">
      <p style="margin: 0; line-height: 1.7">
        暂停后所有自动化任务停止调度；手动点「立即执行」不受影响，点「恢复自动化」即回到原节奏。
      </p>
      <template #foot>
        <button class="btn btn-cta" @click="pauseConfirmOpen = false; doPause(false)">确认暂停</button>
        <button class="btn btn-ghost" @click="pauseConfirmOpen = false">取消</button>
      </template>
    </MemDialog>


    <MemDialog v-model:open="reportOpen" title="报告已生成" sub="完整 Markdown 报告路径如下" width="600px">
      <div class="mem-section">
        <div class="s-title">报告路径</div>
        <div class="mem-mono" style="word-break: break-all; padding: 8px 10px; background: var(--mem-soft); border-radius: var(--r-sm)">
          {{ reportPath }}
        </div>
      </div>
      <template #foot>
        <button class="btn btn-cta" @click="openReportDir">打开所在目录</button>
        <button class="btn btn-ghost" @click="reportOpen = false">关闭</button>
      </template>
    </MemDialog>
  </div>
</template>
