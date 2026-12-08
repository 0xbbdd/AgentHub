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
import { onMounted, onBeforeUnmount, ref, watch, nextTick, computed } from "vue";
import { graphic, init, type ECharts } from "../../utils/echarts";
import { useSyncStore } from "../../stores/sync";
import { formatToken } from "../../composables/useFormat";
import { glassTooltip, tooltipCard, markerColor, type TooltipParam } from "../../utils/chart-tooltip";

const props = defineProps<{ data: { date: string; total: number; models?: Record<string, number>; cacheHitRate?: number }[]; range: number; day: string | null }>();
const emit = defineEmits<{ (e: "change-range", days: number): void; (e: "change-day", date: string | null): void }>();

const app = useSyncStore();
const el = ref<HTMLDivElement | null>(null);
let chart: ECharts | null = null;

const ranges = [
  { key: 7, label: "近七天" },
  { key: 30, label: "月" },
  { key: 90, label: "季" },
  { key: 180, label: "半年" },
  { key: 365, label: "年" },
];


const dayModel = ref<string | null>(props.day || "");

function disableFuture(d: Date) {
  const n = new Date();
  return d.getTime() > new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
}
watch(dayModel, (v) => emit("change-day", v || null));
watch(
  () => props.day,
  (v) => {
    if ((v || "") !== (dayModel.value || "")) dayModel.value = v || null;
  }
);

const completeData = computed(() => {
  if (props.day) {
    return props.data.map((d) => ({
      date: d.date,
      total: d.total,
      models: d.models || {},
      cacheHitRate: d.cacheHitRate || 0,
    }));
  }

  const map = new Map<string, { total: number; models: Record<string, number>; cacheHitRate: number }>();
  props.data.forEach((d) => {
    map.set(d.date, { total: d.total, models: d.models || {}, cacheHitRate: d.cacheHitRate || 0 });
  });

  const list: { date: string; total: number; models: Record<string, number>; cacheHitRate: number }[] = [];
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const count = props.range || 30;

  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const key = `${y}-${m}-${day}`;
    const existing = map.get(key);
    list.push({
      date: key,
      total: existing ? existing.total : 0,
      models: existing ? existing.models : {},
      cacheHitRate: existing ? existing.cacheHitRate : 0,
    });
  }
  return list;
});

const palette = ["#2563eb", "#0f766e", "#d97706", "#dc2626", "#7c3aed", "#0891b2", "#65a30d"];
const modelNames = computed(() =>
  Array.from(new Set(completeData.value.flatMap((d) => Object.keys(d.models || {}))))
    .filter((model) => completeData.value.some((d) => Number(d.models?.[model] || 0) > 0))
);


const view = ref<"total" | "models">("total");
const showLegend = computed(() => (view.value === "models" ? modelNames.value.length > 0 : true));
const isDay = computed(() => !!props.day);

const rangeTotal = computed(() => completeData.value.reduce((s, d) => s + (d.total || 0), 0));

function render() {
  if (!chart || !el.value) return;
  const css = getComputedStyle(document.documentElement);
  const accent = css.getPropertyValue("--accent").trim() || "#2563eb";
  const gridColor = css.getPropertyValue("--border").trim() || "rgba(15,23,42,0.08)";
  const textColor = css.getPropertyValue("--text-3").trim() || "#94a3b8";
  const dataset = completeData.value;

  const hitValues = dataset.map((d) => Math.round((d.cacheHitRate || 0) * 1000) / 10);


  let hMin = hitValues.length ? Math.min(...hitValues) : 0;
  let hMax = hitValues.length ? Math.max(...hitValues) : 100;
  if (hMin === hMax) { hMin -= 1; hMax += 1; }
  const hPad = Math.max((hMax - hMin) * 0.2, 2);
  const hitAxisMin = Math.max(0, Math.floor(hMin - hPad));
  const hitAxisMax = Math.min(100, Math.ceil(hMax + hPad));

  const hitColor = app.isDark ? "#ffffff" : "#4b5563";

  const xLabels = dataset.map((d) => (isDay.value ? d.date.slice(0, 2) + "时" : d.date.slice(5)));

  chart.clear();
  chart.setOption({
    animation: false,
    grid: { left: 60, right: 50, top: showLegend.value ? 58 : 26, bottom: 32 },
    tooltip: {
      ...glassTooltip(),
      formatter: (params: TooltipParam | TooltipParam[]) => {
        const list = Array.isArray(params) ? params : [params];
        if (!list.length) return "";
        const dateStr = dataset[list[0].dataIndex]?.date || "";
        const title = isDay.value ? `${props.day} ${dateStr.slice(0, 2)}时` : dateStr;
        return tooltipCard(
          title,
          list.map((p) => {
            const isHit = p.seriesName === "缓存命中率";
            return {
              color: markerColor(p.marker),
              label: p.seriesName || "总量",
              value: isHit ? Number(p.value || 0).toFixed(1) : formatToken(Number(p.value || 0)),
              unit: isHit ? "%" : "token",
            };
          })
        );
      },
    },
    xAxis: {
      type: "category",
      data: xLabels,
      boundaryGap: false,
      axisLine: { lineStyle: { color: gridColor } },
      axisTick: { show: false },
      axisLabel: { color: textColor, fontSize: 10.5, interval: "auto" },
    },
    yAxis: [
      {
        type: "value",
        axisLabel: {
          color: textColor,
          fontSize: 10.5,
          formatter: (v: number) => formatToken(v),
        },
        splitLine: { lineStyle: { color: gridColor } },
      },
      {


        type: "value",
        min: hitAxisMin,
        max: hitAxisMax,
        show: view.value === "total",
        axisLabel: { color: textColor, fontSize: 10.5, formatter: "{value}%" },
        splitLine: { show: false },
      },
    ],
    series:
      view.value === "total"
        ? [
            {


              name: "总量",
              type: "line",
              color: accent,
              data: dataset.map((d) => d.total),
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
            {

              name: "缓存命中率",
              type: "line",
              color: hitColor,
              yAxisIndex: 1,
              data: hitValues,
              smooth: true,
              symbol: "none",
              lineStyle: { width: 1.6, type: "dashed", color: hitColor },
              itemStyle: { color: hitColor },
              z: 3,
            },
          ]
        : modelNames.value.map((model, i) => ({
            name: model,
            type: "line",
            color: palette[i % palette.length],
            data: dataset.map((d) => d.models?.[model] || 0),
            smooth: true,
            symbol: "none",
            lineStyle: { width: 1.8, color: palette[i % palette.length] },
          })),
    legend: {
      show: showLegend.value,
      top: 12,
      left: 60,
      right: 28,
      type: "scroll",
      icon: "roundRect",
      itemWidth: 10,
      itemHeight: 10,
      itemGap: 16,

      pageIconSize: 15,
      pageIconColor: textColor,
      pageIconInactiveColor: gridColor,
      textStyle: { color: textColor, fontSize: 11 },
    },
  });
}

let resizeObserver: ResizeObserver | null = null;

function onResize() {
  chart?.resize();
}

onMounted(() => {
  if (!el.value) return;
  nextTick(() => {
    if (!el.value) return;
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
  window.removeEventListener("resize", onResize);
  resizeObserver?.disconnect();
  chart?.dispose();
  chart = null;
});

watch(() => completeData.value, () => nextTick(render), { deep: true });
watch(() => props.range, () => nextTick(render));
watch(() => props.day, () => nextTick(render));
watch(() => app.isDark, () => nextTick(render));
watch(view, () => nextTick(render));
</script>

<template>
  <div class="card anim">
    <div class="card-head">
      <h2>用量趋势</h2>
      <span class="hint">此时间段总用量：{{ formatToken(rangeTotal) }}token</span>
      <div class="right">
        <div class="tabs">
          <button class="tab" :class="{ active: view === 'total' }" @click="view = 'total'">汇总</button>
          <button class="tab" :class="{ active: view === 'models' }" @click="view = 'models'">按模型</button>
        </div>
        <div class="tabs">
          <button v-for="r in ranges" :key="r.key" class="tab" :class="{ active: !day && range === r.key }" @click="emit('change-range', r.key)">
            {{ r.label }}
          </button>
          <el-tooltip content="选择某一天按小时查看；清空回到近七天" placement="top">
            <el-date-picker
              v-model="dayModel"
              type="date"
              size="small"
              value-format="YYYY-MM-DD"
              placeholder="选择某天"
              clearable
              popper-class="glass-popper"
              class="trend-date"
              :disabled-date="disableFuture"
            />
          </el-tooltip>
        </div>
      </div>
    </div>
    <div class="chart-wrap"><div ref="el" class="chart trend-chart"></div></div>
  </div>
</template>

<style scoped>
.trend-chart {
  height: 320px;
}

.tabs :deep(.trend-date) {
  width: 110px;
  margin-left: 4px;
  --el-component-size-small: 24px;
}
.tabs :deep(.trend-date .el-input__wrapper) {
  padding: 0 6px;
}
.tabs :deep(.trend-date .el-input__inner) {
  font-size: 11px;
}
</style>
