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
import { onMounted, ref, reactive, watch, computed } from "vue";
import { useAppStore } from "../../stores/app";
import { useUsageStore } from "../../stores/usage";
import { useSyncStore } from "../../stores/sync";
import { formatToken, formatDateTime, formatCost } from "../../composables/useFormat";
import * as api from "../../api/sync";
import type { UsageRecord } from "../../types/sync";

const usage = useUsageStore();
const app = useSyncStore();
const framework = useAppStore();
const active = computed(() => framework.activeModule === "sync" && framework.activePage === "detail");


const currency = computed(() => app.config.billing?.displayCurrency || "CNY");

const filter = reactive({
  from: "",
  to: "",
  model: null as string | null,
  provider: null as string | null,
  device: null as string | null,
  status: null as string | null,
});

const page = ref(0);
const pageSize = 20;

const modelOptions = ref<string[]>([]);
const providerOptions = ref<string[]>([]);

const detailShow = ref(false);
const detailSub = ref("");
const detailRows = ref<{ k: string; v: string }[]>([]);
const exportMsg = ref<{ ok: boolean; text: string } | null>(null);
let exportMsgTimer = 0;

const statusText: Record<string, { label: string; cls: string }> = {
  success: { label: "成功", cls: "ok" },
  error: { label: "失败", cls: "err" },
  cancelled: { label: "已取消", cls: "warn" },
};


function rangeToMs() {
  return {
    from: filter.from ? new Date(`${filter.from}T00:00:00`).getTime() : null,
    to: filter.to ? new Date(`${filter.to}T23:59:59.999`).getTime() : null,
  };
}


function exportFilter() {
  const { from, to } = rangeToMs();
  return { from, to, deviceId: filter.device, source: app.querySource, model: filter.model, provider: filter.provider, status: filter.status };
}

async function load() {
  const { from, to } = rangeToMs();
  await usage.loadRecords({
    from, to,
    deviceId: filter.device, source: app.querySource,
    model: filter.model, provider: filter.provider, status: filter.status,
    limit: pageSize, offset: page.value * pageSize,
  });
}

async function loadOptions() {


  try {
    const [models, providers] = await Promise.all([
      api.getDimensions("model", app.querySource),
      api.getDimensions("provider", app.querySource),
    ]);
    modelOptions.value = models;
    providerOptions.value = providers;
  } catch {

  }
}

onMounted(() => {
  if (!active.value) return;
  load();
  loadOptions();

  usage.refreshDevices();
});

let optionsDirty = false;

watch(() => app.activeSource, () => {
  filter.from = "";
  filter.to = "";
  filter.model = null;
  filter.provider = null;
  filter.device = null;
  filter.status = null;
  page.value = 0;
  if (!active.value) {
    optionsDirty = true;
    return;
  }
  optionsDirty = false;
  load();
  loadOptions();
  usage.refreshDevices();
});

watch(() => app.totalMode, () => {
  if (!active.value) return;
  load();
  loadOptions();
});


watch(() => app.sync.running, (now, prev) => {
  if (prev && !now && active.value) {
    load();
    loadOptions();
    usage.refreshDevices();
  }
});


watch(active, (on) => {
  if (on) {
    load();
    if (optionsDirty) {
      optionsDirty = false;
      loadOptions();
      usage.refreshDevices();
    }
  }
});

function pickModel(v: string) { filter.model = v || null; page.value = 0; load(); }
function pickProvider(v: string) { filter.provider = v || null; page.value = 0; load(); }
function pickDevice(v: string) { filter.device = v || null; page.value = 0; load(); }
function pickStatus(v: string) { filter.status = v || null; page.value = 0; load(); }
function pickFrom(v: string) { filter.from = v || ""; page.value = 0; load(); }
function pickTo(v: string) { filter.to = v || ""; page.value = 0; load(); }

async function doExport(fmt: "csv" | "json") {
  try {
    const r = await api.exportData(fmt, exportFilter());
    exportMsg.value = {
      ok: !!r?.ok,
      text: r?.ok ? `${r.message || "导出成功"}：${r.path}` : r?.message || "导出失败",
    };
  } catch (e) {
    exportMsg.value = { ok: false, text: `导出失败：${e instanceof Error ? e.message : "未知错误"}` };
  }
  window.clearTimeout(exportMsgTimer);
  exportMsgTimer = window.setTimeout(() => { exportMsg.value = null; }, 6000);
}

function openRecord(r: UsageRecord) {
  const billingOn = !!app.config.billing?.enabled;
  detailSub.value = `${formatDateTime(r.startedAt)} · ${r.modelId} · ${r.providerId}`;
  detailRows.value = [
    { k: "记录 ID", v: r.id },
    { k: "时间", v: formatDateTime(r.startedAt) },
    { k: "模型", v: r.modelId },
    { k: "供应商", v: r.providerId },
    { k: "变体 variant", v: r.variant || "—" },
    { k: "会话 session_id", v: r.sessionId || "—" },
    { k: "任务类型 task_type", v: r.taskType || "—" },
    { k: "agent", v: r.agent || "—" },
    { k: "模式 mode", v: r.mode || "—" },
    { k: "输入 tokens", v: formatToken(r.inputTokens) },
    { k: "输出 tokens", v: formatToken(r.outputTokens) },
    { k: "推理 tokens", v: formatToken(r.reasoningTokens) },
    { k: "缓存命中", v: formatToken(r.cacheReadTokens) },
    { k: "缓存写入", v: formatToken(r.cacheCreationTokens) },
    { k: "额度 credits", v: r.credits != null ? r.credits.toFixed(2) : "—" },

    ...(billingOn ? [
      { k: "费用", v: r.priced ? formatCost(r.costDisplay, 6, currency.value) : "未配置价格" },
      { k: "费用（原生币种）", v: r.priced ? `${(r.costNative ?? 0).toFixed(6)} ${r.costCurrency || ""}` : "—" },
    ] : []),
    { k: "状态", v: statusText[r.status]?.label || r.status },
  ];
  detailShow.value = true;
}

const totalPages = () => Math.max(1, Math.ceil(usage.recordsTotal / pageSize));
</script>

<template>
  <div class="sync-page">
    <div class="filters detail-bar">
      <div class="f-group"><label>开始日期</label>
          <el-date-picker
            :model-value="filter.from"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="不限"
            popper-class="glass-popper"
            class="f-date"
            @update:model-value="pickFrom"
          />
        </div>
        <div class="f-group"><label>结束日期</label>
          <el-date-picker
            :model-value="filter.to"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="不限"
            popper-class="glass-popper"
            class="f-date"
            @update:model-value="pickTo"
          />
        </div>
        <div class="f-group"><label>模型</label>
          <el-select :model-value="filter.model || ''" placeholder="全部模型" popper-class="glass-popper" class="f-el-select" @update:model-value="pickModel">
            <el-option value="" label="全部模型" />
            <el-option v-for="m in modelOptions" :key="m" :value="m" :label="m" />
          </el-select>
        </div>
        <div class="f-group"><label>供应商</label>
          <el-select :model-value="filter.provider || ''" placeholder="全部供应商" popper-class="glass-popper" class="f-el-select" @update:model-value="pickProvider">
            <el-option value="" label="全部供应商" />
            <el-option v-for="p in providerOptions" :key="p" :value="p" :label="p" />
          </el-select>
        </div>
        <div class="f-group"><label>设备</label>
          <el-select :model-value="filter.device || ''" placeholder="全部设备" popper-class="glass-popper" class="f-el-select" @update:model-value="pickDevice">
            <el-option value="" label="全部设备" />
            <el-option v-for="d in usage.devices" :key="d.deviceId" :value="d.deviceId" :label="d.deviceName" />
          </el-select>
        </div>
        <div class="f-group"><label>状态</label>
          <el-select :model-value="filter.status || ''" placeholder="全部状态" popper-class="glass-popper" class="f-el-select" @update:model-value="pickStatus">
            <el-option value="" label="全部状态" />
            <el-option value="success" label="成功" />
            <el-option value="error" label="失败" />
            <el-option value="cancelled" label="已取消" />
          </el-select>
        </div>
        <div style="flex: 1"></div>
        <span v-if="usage.recordsError" style="font-size: 12px; color: var(--err)">{{ usage.recordsError }}</span>
        <el-tooltip v-else-if="exportMsg" :content="exportMsg.text" placement="top">
          <span :style="{ fontSize: '12px', color: exportMsg.ok ? 'var(--ok)' : 'var(--err)', maxWidth: '320px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }">{{ exportMsg.text }}</span>
        </el-tooltip>
        <button class="btn-outline" @click="doExport('csv')">导出 CSV</button>
        <button class="btn-outline" @click="doExport('json')">导出 JSON</button>
      </div>
      <div class="card">
      <div class="table-scroll">
        <table class="table table-bare">
          <thead><tr>
            <th>时间</th><th>模型</th><th>供应商</th><th>输入</th><th>输出</th><th>推理</th><th>缓存命中</th><th>额度</th>
            <th v-if="app.config.billing?.enabled">费用</th>
            <th>状态</th>
          </tr></thead>
          <tbody>
            <tr v-for="(r, i) in usage.records" :key="r.id" :style="{ '--i': i }" @click="openRecord(r)">
              <td class="mono">{{ formatDateTime(r.startedAt) }}</td>
              <td class="mono">{{ r.modelId }}</td>
              <td>{{ r.providerId }}</td>
              <td class="num mono">{{ formatToken(r.inputTokens) }}</td>
              <td class="num mono">{{ formatToken(r.outputTokens) }}</td>
              <td class="num mono">{{ formatToken(r.reasoningTokens) }}</td>
              <td class="num mono">{{ formatToken(r.cacheReadTokens) }}</td>
              <td class="num mono">
                <el-tooltip :content="'额度点（Qoder 官方模型计量单位）'" :disabled="r.credits == null" placement="top">
                  <span>
                    <span v-if="r.credits != null" class="mono">{{ r.credits.toFixed(2) }}</span>
                    <span v-else style="color: var(--text-3)">—</span>
                  </span>
                </el-tooltip>
              </td>
              <td v-if="app.config.billing?.enabled" class="num mono">
                <el-tooltip :content="r.priced ? `原生 ${(r.costNative ?? 0).toFixed(6)} ${r.costCurrency || ''}` : '该模型未配置价格'" placement="top">
                  <span>
                    <span v-if="r.priced" class="mono">{{ formatCost(r.costDisplay, 4, currency) }}</span>
                    <span v-else style="color: var(--text-3)">—</span>
                  </span>
                </el-tooltip>
              </td>
              <td><span class="pill" :class="statusText[r.status]?.cls || 'blue'">{{ statusText[r.status]?.label || r.status }}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="pager">
        <span class="pg-info">共 {{ usage.recordsTotal }} 条 · 第 {{ page + 1 }} / {{ totalPages() }} 页</span>
        <button class="btn-ghost" :disabled="page === 0" @click="page--; load()">上一页</button>
        <button class="btn-ghost" :disabled="(page + 1) * pageSize >= usage.recordsTotal" @click="page++; load()">下一页</button>
      </div>
    </div>

    <el-dialog v-model="detailShow" width="560px" align-center append-to-body>
      <template #header>
        <div>
          <div class="sd-title">用量明细详情</div>
          <div class="sd-sub">{{ detailSub }}</div>
        </div>
      </template>
      <div class="dlg-rows">
        <div v-for="(r, i) in detailRows" :key="i" class="dlg-kv">
          <span class="k">{{ r.k }}</span>
          <span class="v">{{ r.v }}</span>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>

.detail-bar {
  position: sticky;
  top: 0;
  z-index: 10;
  margin-bottom: 14px;
  padding: 12px 14px;
  background: var(--panel);
  border: 1px solid var(--glass-border);
  border-radius: 14px;
  box-shadow: none;
}


.table-bare tbody td {
  border-bottom: none;
  padding-top: 13px;
  padding-bottom: 13px;
}

.filters :deep(.f-date),
.filters :deep(.f-el-select) {
  width: 150px;
}
.filters :deep(.f-date .el-input__wrapper),
.filters :deep(.f-el-select .el-select__wrapper) {
  min-height: 34px;
  font-size: 13px;
}


.sd-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
}
.sd-sub {
  font-size: 11px;
  color: var(--text-3);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dlg-kv {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  border-top: 1px solid var(--border);
  font-size: 13px;
}
.dlg-kv:first-child {
  border-top: none;
  padding-top: 2px;
}
.dlg-kv .k {
  color: var(--text-3);
  flex-shrink: 0;
}
.dlg-kv .v {
  color: var(--text);
  font-weight: 600;
  text-align: right;
  font-family: var(--font-mono, monospace);
  min-width: 0;
  word-break: break-all;
}
</style>
