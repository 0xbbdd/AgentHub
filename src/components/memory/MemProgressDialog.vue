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
import { computed, onUnmounted, ref, watch } from "vue";
import MemDialog from "./MemDialog.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    sub?: string;

    running: boolean;

    phase?: string;

    detail?: string;

    done?: number;
    total?: number;

    extra?: { label: string; value: string | number }[];

    startedAt?: number;

    result?: { ok: boolean; message: string; extra?: string[] } | null;

    cancelText?: string;

    staleMs?: number;
  }>(),
  { sub: "", phase: "", detail: "", done: 0, total: 0, startedAt: 0, result: null, cancelText: "", staleMs: 120_000 },
);

const emit = defineEmits<{
  (e: "update:open", v: boolean): void;
  (e: "cancel"): void;
}>();


const elapsed = ref(0);
let timer: number | undefined;
function stopTimer() {
  if (timer) window.clearInterval(timer);
  timer = undefined;
}
function startTimer() {
  stopTimer();
  const base = props.startedAt || Date.now();
  elapsed.value = Date.now() - base;
  timer = window.setInterval(() => {
    elapsed.value = Date.now() - base;
  }, 1000);
}
watch(
  () => [props.open, props.running, props.startedAt] as const,
  ([open, running]) => {
    if (open && running) startTimer();
    else stopTimer();
  },
  { immediate: true },
);
onUnmounted(stopTimer);

const elapsedText = computed(() => {
  const s = Math.max(0, Math.round(elapsed.value / 1000));
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
});

const determinate = computed(() => props.total > 0);
const percent = computed(() => (determinate.value ? Math.min(100, Math.round((100 * props.done) / props.total)) : 0));

const stale = computed(() => props.running && props.staleMs > 0 && elapsed.value > props.staleMs);
</script>

<template>
  <MemDialog
    :open="open"
    :title="title"
    :sub="sub"
    width="520px"
    :close-on-click-modal="false"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <div class="mpd">

      <div class="mpd-line">
        <span v-if="running" class="mpd-spin" aria-hidden="true"></span>
        <span v-else class="mpd-ico" :class="result ? (result.ok ? 'ok' : 'bad') : ''">{{ result ? (result.ok ? "✓" : "✗") : "•" }}</span>
        <span class="mpd-phase">{{ running ? phase || "执行中…" : result?.message || "已结束" }}</span>
        <span class="mpd-time">{{ elapsedText }}</span>
      </div>


      <div v-if="stale" class="mem-hint" style="color: var(--warn, #d97706)">
        耗时明显偏长：主进程可能繁忙或无响应。可点「后台继续」稍后再看；若一直不出结果，请重启应用后重试。
      </div>

      <div class="mem-progress" :class="{ 'is-busy': running && !determinate }">
        <i :style="determinate ? { width: `${percent}%` } : undefined"></i>
      </div>


      <div v-if="determinate || running" class="mpd-nums">
        <template v-if="determinate">
          <span class="mem-mono">{{ done }} / {{ total }}</span>
          <span class="mem-chip accent">{{ percent }}%</span>
        </template>
        <span v-else class="mem-hint">这一步由模型处理，没有可拆分的进度：跑完会显示结果</span>
      </div>

      <div v-if="detail" class="mpd-detail">{{ detail }}</div>

      <div v-if="(extra || []).length" class="mem-kv">
        <template v-for="e in extra" :key="e.label">
          <span class="k">{{ e.label }}</span>
          <span class="v">{{ e.value }}</span>
        </template>
      </div>

      <div v-if="!running && result?.extra?.length" class="mem-col" style="gap: 4px">
        <div v-for="(x, i) in result.extra" :key="i" class="mem-hint">{{ x }}</div>
      </div>
    </div>

    <template #foot>
      <button v-if="running && cancelText" class="btn btn-ghost" @click="emit('cancel')">{{ cancelText }}</button>
      <button class="btn btn-ghost" @click="emit('update:open', false)">{{ running ? "后台继续（关闭）" : "关闭" }}</button>
    </template>
  </MemDialog>
</template>
