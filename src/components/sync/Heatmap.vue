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
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type { HeatmapRow } from "../../stores/usage";
import { formatToken } from "../../composables/useFormat";

const props = defineProps<{ data: HeatmapRow[] }>();
const emit = defineEmits<{ (e: "pick", date: string): void }>();


const HEAT_LEVELS = [
  'rgba(236, 236, 236, 0.28)', '#DDF7FA', '#C9F1F5', '#B5EBF1', '#A1E5EC',
  '#8DDFE7', '#79D9E2', '#64D3DD', '#50CDD8', '#3CC7D3',
  '#28C1CE', '#1AB9C7', '#13ADBB', '#10A1AE', '#0E95A1',
  '#0C8994', '#0A7D87', '#08717A', '#06656D', '#045960', '#034D53'
];


const totalMap = computed(() => {
  const m: Record<string, number> = {};
  props.data.forEach((d) => (m[d.date] = d.total));
  return m;
});

const maxTotal = computed(() => Math.max(0, ...props.data.map((d) => d.total)));

function cellColor(v: number): string {
  if (v <= 0) return HEAT_LEVELS[0];
  const ratio = Math.pow(v / (maxTotal.value || 1), 0.2);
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
    cells.push({ date: inWindow ? key : null, color: inWindow ? cellColor(totalMap.value[key] || 0) : "transparent" });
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
  return Object.entries(firstWeekOf)
    .sort((a, b) => a[1] - b[1])
    .map(([key, wi]) => ({ offset: wi, label: parseInt(key.slice(5), 10) + "月" }));
});

const activeDays = computed(() => props.data.filter((d) => d.total > 0).length);


const todayStr = fmt(new Date());

const tipCell = ref<{ date: string; total: number } | null>(null);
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


function cellFromEvent(e: MouseEvent): { date: string; total: number } | null {
  const el = (e.target as HTMLElement | null)?.closest?.(".heat-cell") as HTMLElement | null;
  const date = el?.dataset?.date;
  if (!date) return null;
  return { date, total: totalMap.value[date] || 0 };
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
  <div class="card anim top-heatmap-card">
    <div class="card-head">
      <div class="heat-head-title">
        <h2>全年用量热力图</h2>
      </div>
      <div class="right">
        <span class="heat-badge mono">近一年 · 活跃 {{ activeDays }} 天</span>
      </div>
    </div>
    <div ref="scrollEl" class="heat-scroll" @scroll="tipCell = null">
      <div class="heat-main">
        <div class="heat-months">
          <span v-for="(m, i) in months" :key="i" :style="{ left: m.offset * 16 + 'px' }">{{ m.label }}</span>
        </div>
        <div
          class="heat-body"
          @mouseover="onCellOver"
          @mousemove="onCellMove"
          @mouseleave="tipCell = null"
          @click="onCellClick"
        >
          <div v-for="(week, wi) in weeks" :key="wi" class="heat-col">
            <span
              v-for="(cell, ci) in week"
              :key="ci"
              class="heat-cell"
              :class="{ 'is-empty': !cell.date, 'is-today': cell.date === todayStr }"
              :data-date="cell.date || undefined"
              :style="{ background: cell.color, '--d': wi * 7 + ci }"
            ></span>
          </div>
        </div>
      </div>
    </div>
    <Teleport to="body">
      <div v-if="tipCell" ref="tipEl" class="heat-tip sync-scope">
        <span class="ht-date mono">{{ tipCell.date }}</span>
        <span class="ht-sep"></span>
        <span class="ht-val mono">{{ tipCell.total > 0 ? formatToken(tipCell.total) + " token" : "暂无用量记录" }}</span>
      </div>
    </Teleport>
    <div class="heat-legend">
      <span class="heat-legend-label">无用量</span>
      <span class="cells"><i v-for="(c, i) in HEAT_LEVELS" :key="i" :style="{ background: c }"></i></span>
      <span class="heat-legend-label">高用量</span>
    </div>
  </div>
</template>
