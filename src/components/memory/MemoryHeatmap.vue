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
import { computed, nextTick, onMounted, ref, watch } from "vue";

const props = defineProps<{ data: { day: string; count: number }[]; picked?: string | null }>();
const emit = defineEmits<{ (e: "pick", day: string): void }>();


const HEAT_LEVELS = [
  "rgba(236, 236, 236, 0.28)", "#D9F2E3", "#CDEEDA", "#C0EAD1", "#B3E7C7",
  "#A6E3BE", "#98E0B4", "#8BDDAA", "#7DDA9F", "#6FD895",
  "#61D58A", "#53D37F", "#44D174", "#35CF69", "#2DC760",
  "#29BB58", "#25AE50", "#21A248", "#1D9541", "#19883A", "#167B33",
];

const dayCount = computed(() => {
  const m: Record<string, number> = {};
  props.data.forEach((d) => (m[d.day] = d.count));
  return m;
});

const maxCount = computed(() => Math.max(0, ...props.data.map((d) => d.count)));

function cellColor(v: number): string {
  if (v <= 0) return HEAT_LEVELS[0];
  const ratio = Math.pow(v / (maxCount.value || 1), 0.2);
  const idx = Math.max(1, Math.min(20, Math.ceil(ratio * 20)));
  return HEAT_LEVELS[idx];
}

function fmt(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const grid = computed(() => {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end);
  start.setDate(start.getDate() - 364);
  const first = new Date(start);
  const dow = first.getDay() || 7;
  first.setDate(first.getDate() - (dow - 1));

  const cells: { date: string | null; color: string }[] = [];
  const d = new Date(first);
  while (d <= end) {
    const key = fmt(d);
    const inWindow = d >= start;
    cells.push({ date: inWindow ? key : null, color: inWindow ? cellColor(dayCount.value[key] || 0) : "transparent" });
    d.setDate(d.getDate() + 1);
  }
  return cells;
});

const weeks = computed(() => {
  const out: (typeof grid.value)[] = [];
  for (let i = 0; i < grid.value.length; i += 7) out.push(grid.value.slice(i, i + 7));
  return out;
});

const months = computed(() => {
  const firstWeekOf: Record<string, number> = {};
  weeks.value.forEach((week, wi) => {
    week.forEach((cell) => {
      if (!cell.date) return;
      const key = cell.date.slice(0, 7);
      if (!(key in firstWeekOf)) firstWeekOf[key] = wi;
    });
  });
  const all = Object.entries(firstWeekOf)
    .sort((a, b) => a[1] - b[1])
    .map(([key, wi]) => ({ offset: wi, label: parseInt(key.slice(5), 10) + "月" }));
  const kept: typeof all = [];
  for (let i = all.length - 1; i >= 0; i--) {
    if (!kept.length || kept[0].offset - all[i].offset >= 2) kept.unshift(all[i]);
  }
  return kept;
});

const todayStr = fmt(new Date());

const tipCell = ref<{ date: string; count: number } | null>(null);
const tipEl = ref<HTMLElement | null>(null);
let tipXY = { x: 0, y: 0 };

function positionTip() {
  const el = tipEl.value;
  if (!el) return;
  const { x, y } = tipXY;
  const offset = 14;
  const width = el.offsetWidth || 190;
  const height = el.offsetHeight || 36;
  let left = x + offset;
  let top = y + offset;
  if (x + width + offset > window.innerWidth - 12) left = Math.max(8, x - width - 10);
  if (y + height + offset > window.innerHeight - 12) top = Math.max(8, y - height - 10);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}


function cellFromEvent(e: MouseEvent): { date: string; count: number } | null {
  const el = (e.target as HTMLElement | null)?.closest?.(".mem-heat-cell") as HTMLElement | null;
  const date = el?.dataset?.day;
  if (!date) return null;
  return { date, count: dayCount.value[date] || 0 };
}

function onCellOver(e: MouseEvent) {
  const cell = cellFromEvent(e);
  if (!cell) {
    tipCell.value = null;
    return;
  }
  tipXY = { x: e.clientX, y: e.clientY };
  if (tipCell.value?.date !== cell.date) tipCell.value = cell;
  else positionTip();
}

function onCellMove(e: MouseEvent) {
  if (!tipCell.value) return;
  tipXY = { x: e.clientX, y: e.clientY };
  positionTip();
}

function onCellClick(e: MouseEvent) {
  const cell = cellFromEvent(e);
  if (cell) emit("pick", cell.date);
}


watch(tipCell, async (v) => {
  if (!v) return;
  await nextTick();
  positionTip();
});

const scrollEl = ref<HTMLElement | null>(null);


function scrollToEnd() {
  nextTick(() => {
    const el = scrollEl.value;
    if (el) el.scrollLeft = el.scrollWidth;
  });
}

onMounted(scrollToEnd);
watch(() => props.data, scrollToEnd);
</script>

<template>
  <div ref="scrollEl" class="mem-heat-scroll" @scroll="tipCell = null">
    <div class="mem-heat-main">
      <div class="mem-heat-months">
        <span v-for="(m, i) in months" :key="i" :style="{ left: m.offset * 16 + 'px' }">{{ m.label }}</span>
      </div>
      <div
        class="mem-heat-body"
        @mouseover="onCellOver"
        @mousemove="onCellMove"
        @mouseleave="tipCell = null"
        @click="onCellClick"
      >
        <div v-for="(week, wi) in weeks" :key="wi" class="mem-heat-col">
          <span
            v-for="(cell, ci) in week"
            :key="ci"
            class="mem-heat-cell"
            :class="{ 'is-empty': !cell.date, 'is-today': cell.date === todayStr, 'is-picked': !!cell.date && cell.date === picked }"
            :data-day="cell.date || undefined"
            :style="{ background: cell.color, '--d': wi * 7 + ci }"
          ></span>
        </div>
      </div>
    </div>
  </div>
  <Teleport to="body">
    <div v-if="tipCell" ref="tipEl" class="mem-heat-tip">
      <span class="mh-date">{{ tipCell.date }}</span>
      <span class="mh-sep"></span>
      <span class="mh-val">{{ tipCell.count > 0 ? tipCell.count + " 条记录" : "当天没有记录" }}</span>
    </div>
  </Teleport>
  <div class="mem-heat-legend">
    <span>无记录</span>
    <span class="cells"><i v-for="(c, i) in HEAT_LEVELS" :key="i" :style="{ background: c }"></i></span>
    <span>记录多</span>
  </div>
</template>
