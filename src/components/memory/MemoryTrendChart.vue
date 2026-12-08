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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { graphic, init, type ECharts } from "../../utils/echarts";
import { useAppStore } from "../../stores/app";
import { formatInteger } from "../../composables/useFormat";
import { glassTooltip, tooltipCard, markerColor, type TooltipParam } from "../../utils/chart-tooltip";

const props = defineProps<{

  data: { day: string; count: number }[];

  range: number;
}>();
const emit = defineEmits<{ (e: "change-range", days: number): void }>();

const ui = useAppStore();
const el = ref<HTMLDivElement | null>(null);
let chart: ECharts | null = null;


const ranges = [
  { key: 7, label: "近七天", word: "近七天" },
  { key: 30, label: "月", word: "近 30 天" },
  { key: 90, label: "季", word: "近 90 天" },
  { key: 180, label: "半年", word: "近半年" },
  { key: 365, label: "年", word: "近一年" },
];
const rangeWord = computed(() => ranges.find((r) => r.key === props.range)?.word || `近 ${props.range} 天`);
const total = computed(() => props.data.reduce((s, d) => s + (d.count || 0), 0));

function render() {
  if (!chart || !el.value) return;
  const css = getComputedStyle(document.documentElement);
  const accent = css.getPropertyValue("--accent").trim() || "#1e9e5f";
  const gridColor = css.getPropertyValue("--border").trim() || "rgba(15,23,42,0.08)";
  const textColor = css.getPropertyValue("--text-3").trim() || "#94a3b8";
  const dataset = props.data;

  chart.clear();
  chart.setOption({
    animation: false,
    grid: { left: 52, right: 18, top: 16, bottom: 28 },
    tooltip: {
      ...glassTooltip(),
      formatter: (params: TooltipParam | TooltipParam[]) => {
        const list = Array.isArray(params) ? params : [params];
        if (!list.length) return "";
        return tooltipCard(dataset[list[0].dataIndex]?.day || "", [
          {
            color: markerColor(list[0].marker),
            label: "新增记忆",
            value: formatInteger(Number(list[0].value || 0)),
            unit: "条",
          },
        ]);
      },
    },
    xAxis: {
      type: "category",
      data: dataset.map((d) => d.day.slice(5)),
      boundaryGap: false,
      axisLine: { lineStyle: { color: gridColor } },
      axisTick: { show: false },
      axisLabel: { color: textColor, fontSize: 10.5, interval: "auto" },
    },
    yAxis: {
      type: "value",

      minInterval: 1,
      min: 0,

      max: (() => {
        const peak = Math.max(0, ...dataset.map((d) => d.count));
        return peak <= 0 ? 4 : Math.ceil(peak * 1.15);
      })(),
      axisLabel: { color: textColor, fontSize: 10.5, formatter: (v: number) => formatInteger(v) },
      splitLine: { lineStyle: { color: gridColor } },
    },
    series: [
      {
        name: "新增记忆",
        type: "line",
        color: accent,
        data: dataset.map((d) => d.count),
        smooth: true,
        symbol: "none",
        lineStyle: { width: 2.2, color: accent, shadowColor: accent, shadowBlur: 8, shadowOffsetY: 3 },
        areaStyle: {
          color: new graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: accent + "4d" },
            { offset: 1, color: accent + "00" },
          ]),
        },
      },
    ],
  });
}

let resizeObserver: ResizeObserver | null = null;


let disposed = false;

function onResize() {
  chart?.resize();
}

onMounted(() => {
  if (!el.value) return;
  nextTick(() => {
    if (disposed || !el.value) return;
    chart = init(el.value);
    render();


    resizeObserver = new ResizeObserver(() => {
      chart?.resize();
    });
    resizeObserver.observe(el.value);
  });
  window.addEventListener("resize", onResize);
});

onBeforeUnmount(() => {
  disposed = true;
  window.removeEventListener("resize", onResize);
  resizeObserver?.disconnect();
  resizeObserver = null;
  chart?.dispose();
  chart = null;
});

watch(() => props.data, () => nextTick(render), { deep: true });
watch(() => props.range, () => nextTick(render));
watch(() => ui.isDark, () => nextTick(render));
</script>

<template>
  <div class="mem-card mem-card-fill">
    <div class="mem-card-title">
      <span>记忆增长趋势 <span class="mem-hint">{{ rangeWord }}共 {{ formatInteger(total) }} 条</span></span>
      <div class="mem-tabs">
        <button v-for="r in ranges" :key="r.key" class="mem-tab" :class="{ active: range === r.key }" @click="emit('change-range', r.key)">
          {{ r.label }}
        </button>
      </div>
    </div>
    <div class="mem-chart-wrap">
      <div ref="el" class="mem-chart" :data-range="range" :data-points="data.length"></div>
    </div>
  </div>
</template>
