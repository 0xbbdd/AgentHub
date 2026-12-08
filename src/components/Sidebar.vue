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
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { useAppStore } from "../stores/app";
import { useMemoryStore } from "../stores/memory";
import { useSyncStore } from "../stores/sync";
import { useUsageStore } from "../stores/usage";
import * as syncApi from "../api/sync";
import { formatToken, formatCost, formatInteger, timeAgo } from "../composables/useFormat";
import { fmtBalance, balanceUnit } from "../views/proxy/format";
import { isUnusableChannel } from "../views/proxy/channelHealth";
import type { DeviceMeta } from "../types/sync";
import type { ModuleKey } from "../types";
import * as api from "../api/ipc";
import { coalesceAsync } from "../utils/timing";
import ProxyUpstreamDialog from "./ProxyUpstreamDialog.vue";
import logoUrl from "../assets/logo.png";

const app = useAppStore();
const memStore = useMemoryStore();
const usageApp = useSyncStore();
const usage = useUsageStore();

const scheduleProxyRefresh = coalesceAsync(() => Promise.all([refreshProxyMeta(), refreshChannels()]), 800);
const scheduleMemoryRefresh = coalesceAsync(refreshMemoryStats, 800);


const version = ref("v0.1.0");

function modOn(k: string) {
  const mods = app.config.modules as Partial<Record<string, { enabled: boolean }>> | undefined;
  const m = mods?.[k];
  return !m || m.enabled !== false;
}
function refreshStatsForEnabled(only?: string) {
  const want = (k: string) => (only ? only === k : true);
  if (want("proxy") && modOn("proxy")) { refreshProxyMeta(); refreshChannels(); }
  if (want("skills") && modOn("skills")) refreshSkillsStats();
  if (want("memory") && modOn("memory")) refreshMemoryStats();
  if (want("sync") && modOn("sync")) ensureUsageSummary();
}

function openRepo() {
  api.openRepoPage().catch(() => {});
}
onMounted(async () => {
  refreshStatsForEnabled();
  try {
    version.value = "v" + (await api.getAppVersion());
  } catch {

  }


  offProxyEvent = api.onUpdateEvent((e) => {
    const p = e as { event?: string; type?: string; module?: string; enabled?: boolean };

    if (p.event === "module-toggled") {
      if (p.enabled) refreshStatsForEnabled(p.module);
      return;
    }
    if (p.event === "proxy" && (p.type === "status" || p.type === "poolsync" || p.type === "credits")) {
      scheduleProxyRefresh();
      return;
    }

    if (p.event === "memory") scheduleMemoryRefresh();
  });
});
let offProxyEvent: (() => void) | undefined;
let moduleRefreshTimer: ReturnType<typeof setTimeout> | undefined;
onUnmounted(() => {
  if (offProxyEvent) offProxyEvent();
  if (moduleRefreshTimer) clearTimeout(moduleRefreshTimer);
  scheduleProxyRefresh.cancel();
  scheduleMemoryRefresh.cancel();
});

watch(
  () => app.activeModule,
  (m) => {
    if (moduleRefreshTimer) clearTimeout(moduleRefreshTimer);
    moduleRefreshTimer = setTimeout(() => {
      moduleRefreshTimer = undefined;
      if (!modOn(m)) return;
      if (m === "proxy") {
        refreshChannels();
        refreshProxyMeta();
      } else if (m === "skills") {
        refreshSkillsStats();
      } else if (m === "sync") {

        ensureUsageSummary(app.activePage !== "overview");
      } else if (m === "memory") {
        refreshMemoryStats();
      }
    }, 0);
  }
);


const skillsStats = ref<api.SkillsSideStats | null>(null);
async function refreshSkillsStats() {
  try {
    skillsStats.value = await api.skillsSideStats();
  } catch {

  }
}


const proxyRunning = ref(false);
const proxyKeyCount = ref(0);
async function refreshProxyMeta() {
  try {
    const st = await api.proxyStatus();
    proxyRunning.value = !!st.running;
    proxyKeyCount.value = st.keyCount ?? 0;
  } catch {

  }
}


type MemoryOverview = {
  enabled: boolean; total: number; today: number; l2: number; projects: number; pending: number;
  agents: number; verifiedAgents: number; consistent: boolean;
  topProjects: { slug: string; name: string; count: number; latest: number }[];
};
const memoryOverview = ref<MemoryOverview | null>(null);
async function refreshMemoryStats() {
  try {

    const [st, stats, projects] = await Promise.all([
      api.memoryStatus(),
      api.memoryStats().catch(() => null),
      api.memoryProjects().catch(() => null),
    ]);
    memoryOverview.value = {
      enabled: st.enabled,
      total: st.index?.rows ?? stats?.total ?? 0,
      today: stats?.today ?? 0,
      l2: stats?.l2 ?? 0,
      projects: stats?.projects ?? (projects ? projects.projects.length : 0),
      pending: stats?.pending ?? 0,
      agents: st.beats.length,
      verifiedAgents: st.verifiedAgents,
      consistent: st.index ? st.index.consistent : true,
      topProjects: (projects ? projects.projects : [])
        .slice()
        .sort((a, b) => (b.latest || 0) - (a.latest || 0))
        .slice(0, 3)
        .map((p) => ({ slug: p.slug, name: p.name, count: p.count, latest: p.latest })),
    };
  } catch {

  }
}


function gotoMemory(page: string) {
  if (app.activeModule !== "memory" || app.settingsOpen) {
    app.selectModule("memory");
    app.settingsOpen = false;
  }
  app.activePage = page;
}


async function ensureUsageSummary(force = false) {
  if (!force && usage.summary) return;
  if (usage.loading) return;
  await usage.loadOverview().catch(() => {});
}
const syncTodayCost = computed(() => usage.summary?.todayCost ?? null);
const syncTodayTokens = computed(() => usage.summary?.todayTokens ?? 0);
const billingOn = computed(() => !!usageApp.config.billing?.enabled);
const currency = computed(() => usageApp.config.billing?.displayCurrency || "CNY");


const MODULE_META = computed<Record<ModuleKey, { state: string; level: "ok" | "warn"; stats: { v: string; label: string; unit?: string }[] }>>(() => {
  const sk = skillsStats.value;
  const syncStats: { v: string; label: string; unit?: string }[] = [
    { v: String(usage.devices.length), label: "机器", unit: "台" },
  ];
  if (billingOn.value && syncTodayCost.value !== null) {
    syncStats.push({ v: formatCost(syncTodayCost.value, 2, currency.value), label: "今日费用" });
  }
  syncStats.push({ v: formatToken(syncTodayTokens.value), label: "今日 tokens" });
  return {
    skills: {
      state: sk && sk.pendingConflicts > 0 ? `${sk.pendingConflicts} 冲突待裁决` : "运行中",
      level: sk && sk.pendingConflicts > 0 ? "warn" : "ok",
      stats: [
        { v: sk ? String(sk.skillCount) : "-", label: "已收纳", unit: "个" },
        { v: sk ? String(sk.pendingConflicts) : "-", label: "待裁决", unit: "个" },
        { v: sk ? String(sk.toolCount) : "-", label: "接入工具", unit: "个" },
      ],
    },
    sync: {
      state: usage.loadError ? "加载失败" : "已同步",
      level: usage.loadError ? "warn" : "ok",
      stats: syncStats,
    },
    proxy: {
      state: proxyRunning.value ? "网关运行中" : "网关未启动",
      level: proxyRunning.value ? "ok" : "warn",
      stats: [
        { v: String(app.config.proxy.port), label: "端口" },
        { v: String(proxyKeyCount.value), label: "Key", unit: "个" },
        { v: channels.value.length ? String(channels.value.length) : "-", label: "已启用上游", unit: "个" },
      ],
    },
    memory: {
      state: !memoryOverview.value
        ? "未启用"
        : memoryOverview.value.pending > 0
          ? `${memoryOverview.value.pending} 项待处理`
          : memoryOverview.value.verifiedAgents > 0
            ? `${memoryOverview.value.verifiedAgents} 个 Agent 已连通`
            : "等待 Agent 调用",
      level: memoryOverview.value && memoryOverview.value.pending === 0 && memoryOverview.value.verifiedAgents > 0 ? "ok" : "warn",
      stats: [

        { v: memoryOverview.value ? String(Math.max(0, memoryOverview.value.total - memoryOverview.value.l2)) : "-", label: "普通记忆", unit: "条" },
        { v: memoryOverview.value ? String(memoryOverview.value.l2) : "-", label: "深层记忆", unit: "条" },
      ],
    },
  };
});


type ProxyChannelRow = {
  id: string;
  display: string;
  summary: { totalCredits: number; accountCount: number; onlineCount: number; earliestExpire: number; expiringSoon: boolean };
};
const channels = ref<ProxyChannelRow[]>([]);
async function refreshChannels() {
  channels.value = (await api.proxyPool().catch(() => channels.value)) || [];
}


const visibleChannels = computed(() => {
  const now = Date.now();
  return channels.value.filter((c) => !isUnusableChannel(c.summary, now));
});
const fmtDay = (ts: number) => {
  if (!ts) return "-";
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};


const upOpen = ref(false);


const MODULE_ICONS: Record<ModuleKey, string> = {
  skills: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
  sync: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v5h-5"/>',
  proxy: '<path d="M4 17l6-6-6-6"/><path d="M12 19h8"/>',

  memory: '<path d="M12 3a6 6 0 0 0-6 6v9a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3V9a6 6 0 0 0-6-6z"/><path d="M9 10h6M9 14h6"/>',
};


const OVERVIEW = computed<Record<ModuleKey, { title: string; hint: string }>>(() => ({
  skills: {
    title: "工具连接",
    hint: skillsStats.value ? `${skillsStats.value.mountOk}/${skillsStats.value.mountTotal} 挂载` : "挂载",
  },
  sync: { title: "设备用量", hint: `${devices.value.length} 台设备` },
  proxy: { title: "渠道额度", hint: visibleChannels.value.length ? `${visibleChannels.value.length} 个渠道` : "渠道" },
  memory: {
    title: "记忆概况",
    hint: memoryOverview.value ? `${memoryOverview.value.total} 条记忆` : "记忆中枢",
  },
}));


const devices = computed(() => usage.devices);
const allTotalTokens = computed(() => usage.devices.reduce((s, d) => s + (d.totalTokens || 0), 0));

function onSelectDevice(deviceId: string | null) {
  if (suppressNextClick) {
    suppressNextClick = false;
    return;
  }

  if (app.activeModule !== "sync" || app.activePage !== "overview" || app.settingsOpen) {
    app.activeModule = "sync";
    app.activePage = "overview";
    app.settingsOpen = false;
  }
  usage.selectDevice(deviceId);
}


const swipedId = ref("");
let swipe = { id: "", startX: 0, dx: 0, active: false, moved: false };
let suppressNextClick = false;

function onDevicePointerDown(d: DeviceMeta, e: PointerEvent) {
  if (d.isLocal) return;
  swipe = { id: d.deviceId, startX: e.clientX, dx: 0, active: true, moved: false };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function onDevicePointerMove(d: DeviceMeta, e: PointerEvent) {
  if (!swipe.active || swipe.id !== d.deviceId) return;
  swipe.dx = Math.max(-72, Math.min(0, e.clientX - swipe.startX));
  if (Math.abs(swipe.dx) > 6) swipe.moved = true;
  const el = e.currentTarget as HTMLElement;
  el.style.transform = `translateX(${swipe.dx}px)`;
}
function onDevicePointerUp(d: DeviceMeta, e: PointerEvent) {
  if (!swipe.active || swipe.id !== d.deviceId) return;
  swipe.active = false;
  const el = e.currentTarget as HTMLElement;

  el.style.transform = "";
  if (swipe.moved) suppressNextClick = true;

  if (swipe.dx < -36) {
    swipedId.value = d.deviceId;
  } else if (swipedId.value === d.deviceId) {
    swipedId.value = "";
  }
  swipe.dx = 0;
  swipe.moved = false;
}


async function removeDevice(d: DeviceMeta) {
  swipedId.value = "";
  try {
    await ElMessageBox.confirm(
      `将同时删除 WebDAV 上「${d.deviceName}」的数据与本地记录，不可恢复。`,
      `删除退役设备「${d.deviceName}」？`,
      { confirmButtonText: "确认删除", cancelButtonText: "取消", type: "warning" }
    );
  } catch {
    return;
  }
  const r = await syncApi.deleteDevice(d.deviceId);
  if (!r || !r.ok) {
    await ElMessageBox.alert(r?.message || "删除设备失败", "删除失败", { type: "error" });
    return;
  }
  if (usage.selectedDeviceId === d.deviceId) usage.selectedDeviceId = null;
  await usage.refreshDevices();
  await usage.loadOverview();
}

const TOOLS = computed<{ name: string; meta: string; label: string; ok: boolean }[]>(() => {
  const sk = skillsStats.value;
  if (!sk) return [];
  return sk.tools.map((t) => ({
    name: t.name,
    meta: `${t.dir} · ${t.skillCount} 个技能`,
    label: t.skillCount > 0 || sk.mountTotal > 0 ? "已接入" : "空目录",
    ok: true,
  }));
});
</script>

<template>
  <aside class="side-col">

    <div class="side glass">
      <div class="brand">
        <img class="brand-mark" :src="logoUrl" alt="AgentHub" />
        <div class="brand-txt">
          <div class="brand-name">AgentHub</div>
          <div class="brand-sub">Agent中控台</div>
        </div>
      </div>

      <nav class="modules">
        <div
          v-for="mod in app.orderedModules"
          :key="mod.key"
          class="module-card"
          :class="{ active: app.activeModule === mod.key, disabled: !mod.enabled }"
          :aria-disabled="!mod.enabled"
          @click="app.selectModule(mod.key)"
        >
          <span v-if="!mod.enabled" class="mc-off">已停用</span>
          <div class="mc-top">
            <div class="mc-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" v-html="MODULE_ICONS[mod.key]"></svg>
            </div>
            <div class="mc-name">{{ mod.name }}</div>
            <el-tooltip
              v-if="mod.key === 'proxy'"
              placement="right-start"
              :show-after="120"
              popper-class="glass-popper qa-tip"
            >
              <template #content>
                本反向代理网关仅作技术测试用途。上游站点监控策略严格，服务存在更新滞后、随时失效、访问不稳定等情况，不保证持续可用，请谨慎使用，请勿用于违规场景。
              </template>
              <i class="mc-qa ph ph-question" @click.stop></i>
            </el-tooltip>
            <span
              v-if="mod.enabled"
              class="mc-state"
              :class="MODULE_META[mod.key].level === 'warn' ? 'st-warn' : 'st-ok'"
            >
              <i class="mc-dot"></i>{{ MODULE_META[mod.key].state }}
            </span>
          </div>
          <div class="mc-stats">
            <div v-for="s in MODULE_META[mod.key].stats" :key="s.label" class="mc-stat">
              <b>{{ s.v }}<span v-if="s.unit" class="mc-unit">{{ s.unit }}</span></b><span>{{ s.label }}</span>
            </div>

            <el-tooltip v-if="mod.key === 'proxy'" content="上游启闭：控制各渠道在反代网关中的启用与可见" placement="top">
              <button class="mc-up-btn" @click.stop="upOpen = true">
                <i class="ph ph-plugs-connected"></i>上游启闭
              </button>
            </el-tooltip>
          </div>
        </div>
      </nav>
    </div>


    <div class="side-overview glass">
      <div class="ov-head">
        <span class="ov-title">{{ OVERVIEW[app.activeModule].title }}</span>
        <span class="ov-hint">{{ OVERVIEW[app.activeModule].hint }}</span>
      </div>
      <div class="ov-body">

        <template v-if="app.activeModule === 'sync'">
          <el-tooltip content="点击查看所有电脑数据汇总" placement="right">
            <div class="ov-row ov-pick" :class="{ selected: usage.selectedDeviceId === null }" @click="onSelectDevice(null)">
              <span class="ov-dot"></span>
              <div class="grow">
                <div class="ov-name">全部电脑<span class="ov-tag">汇总</span></div>
                <div class="ov-meta">{{ devices.length }} 台设备合计</div>
              </div>
              <b class="ov-num">{{ formatToken(allTotalTokens) }}</b>
            </div>
          </el-tooltip>
          <el-tooltip
            v-for="d in devices"
            :key="d.deviceId"
            :content="d.isLocal ? '本机设备' : '点击只看该设备；向左滑可删除'"
            placement="right"
          >
            <div
              class="ov-row ov-pick ov-device"
              :class="{ selected: usage.selectedDeviceId === d.deviceId, swiped: swipedId === d.deviceId }"
              @click="onSelectDevice(d.deviceId)"
              @pointerdown="onDevicePointerDown(d, $event)"
              @pointermove="onDevicePointerMove(d, $event)"
              @pointerup="onDevicePointerUp(d, $event)"
              @pointercancel="onDevicePointerUp(d, $event)"
            >
              <span class="ov-dot" :class="{ off: !d.online }"></span>
              <div class="grow">
                <div class="ov-name">{{ d.deviceName }}<span v-if="d.isLocal" class="ov-tag">本机</span></div>
                <div class="ov-meta">{{ timeAgo(d.lastSyncAt) }}</div>
              </div>
              <b class="ov-num">{{ formatToken(d.totalTokens) }}</b>
              <el-tooltip v-if="!d.isLocal" content="删除该退役设备（同时删除 WebDAV 上的数据）" placement="top">
                <button class="ov-del" @click.stop="removeDevice(d)">删除</button>
              </el-tooltip>
            </div>
          </el-tooltip>
        </template>


        <template v-else-if="app.activeModule === 'skills'">
          <div v-for="t in TOOLS" :key="t.name" class="ov-row">
            <div class="grow">
              <div class="ov-name">{{ t.name }}</div>
              <div class="ov-meta">{{ t.meta }}</div>
            </div>
            <el-tag :type="t.ok ? 'success' : 'warning'">{{ t.label }}</el-tag>
          </div>
          <div v-if="!TOOLS.length" class="ov-row">
            <div class="grow"><div class="ov-meta">未探测到已接入的工具目录</div></div>
          </div>
        </template>


        <template v-else-if="app.activeModule === 'memory'">
          <template v-if="memoryOverview">
            <el-tooltip content="点击查看记忆浏览" placement="right">
              <div class="ov-row ov-pick" @click="gotoMemory('browse')">
                <span class="ov-dot" :class="{ off: !memoryOverview.enabled }"></span>
                <div class="grow">
                  <div class="ov-name">记忆总量<span class="ov-tag">L2 {{ formatInteger(memoryOverview.l2) }} 条</span></div>
                  <div class="ov-meta">
                    今日新增 {{ formatInteger(memoryOverview.today) }} 条 · {{ formatInteger(memoryOverview.projects) }} 个项目
                  </div>
                </div>
                <b class="ov-num">{{ formatInteger(memoryOverview.total) }}<span class="ov-unit">条</span></b>
              </div>
            </el-tooltip>

            <el-tooltip :content="memoryOverview.pending ? '有待处理项：待确认失效/归类/去重' : '暂无待处理项'" placement="right">
              <div class="ov-row ov-pick" @click="memStore.gotoReview()">
                <span class="ov-dot" :class="memoryOverview.pending ? 'warn-dot' : ''"></span>
                <div class="grow">
                  <div class="ov-name">
                    待确认
                    <span v-if="memoryOverview.pending" class="ov-tag warn">需处理</span>
                  </div>
                  <div class="ov-meta">事实失效 / 归类 / 去重</div>
                </div>
                <b class="ov-num">{{ formatInteger(memoryOverview.pending) }}<span class="ov-unit">项</span></b>
              </div>
            </el-tooltip>

            <el-tooltip
              v-for="p in memoryOverview.topProjects"
              :key="p.slug"
              :content="`点击查看项目归档（最近更新 ${timeAgo(p.latest)}）`"
              placement="right"
            >
              <div
                class="ov-row ov-pick"
                @click="gotoMemory('projects')"
              >
                <span class="ov-dot"></span>
                <div class="grow">
                  <div class="ov-name">{{ p.name }}</div>
                  <div class="ov-meta">最近 {{ timeAgo(p.latest) }}</div>
                </div>
                <b class="ov-num">{{ formatInteger(p.count) }}<span class="ov-unit">条</span></b>
              </div>
            </el-tooltip>
            <div v-if="!memoryOverview.topProjects.length" class="ov-row">
              <div class="grow"><div class="ov-meta">还没有项目 —— Agent 带上项目路径写记忆后会自动建项目文件夹</div></div>
            </div>

            <el-tooltip content="点击查看 Agent 接入（三级校验）" placement="right">
              <div class="ov-row ov-pick" @click="gotoMemory('agents')">
                <span class="ov-dot" :class="memoryOverview.verifiedAgents ? '' : 'off'"></span>
                <div class="grow">
                  <div class="ov-name">Agent 接入</div>
                  <div class="ov-meta">
                    {{ memoryOverview.agents ? `${memoryOverview.verifiedAgents}/${memoryOverview.agents} 真实调用过` : "尚未探测到可接入的 Agent" }}
                  </div>
                </div>
                <el-tag :type="memoryOverview.verifiedAgents ? 'success' : 'warning'">
                  {{ memoryOverview.verifiedAgents ? "已连通" : "待调用" }}
                </el-tag>
              </div>
            </el-tooltip>

            <el-tooltip :content="memoryOverview.consistent ? '索引与记忆文件一致' : '索引不一致：去「检索与索引」点诊断修复'" placement="right">
              <div class="ov-row ov-pick" @click="gotoMemory('index')">
                <span class="ov-dot" :class="memoryOverview.consistent ? '' : 'warn-dot'"></span>
                <div class="grow">
                  <div class="ov-name">索引健康</div>
                  <div class="ov-meta">{{ memoryOverview.consistent ? "索引与文件一致" : "检出不一致，需重建" }}</div>
                </div>
                <el-tag :type="memoryOverview.consistent ? 'success' : 'warning'">{{ memoryOverview.consistent ? "正常" : "需修复" }}</el-tag>
              </div>
            </el-tooltip>
          </template>
          <div v-else class="ov-row">
            <div class="grow"><div class="ov-meta">记忆中枢加载中…（未启用时可在「设置 · 通用」或配置页开启）</div></div>
          </div>
        </template>


        <template v-else>
          <div v-for="c in visibleChannels" :key="c.id" class="ov-row">
            <div class="grow">
              <div class="ov-name">
                {{ c.display }}<span v-if="c.summary.expiringSoon" class="ov-tag warn">即将到期</span>
              </div>
              <div class="ov-meta">
                {{ c.summary.accountCount ? `${c.summary.onlineCount}/${c.summary.accountCount} 可用` : "空号池" }}<template v-if="c.summary.earliestExpire"> · 最早到期 {{ fmtDay(c.summary.earliestExpire) }}</template>
              </div>
            </div>
            <b class="ov-num">{{ fmtBalance(c.summary.totalCredits, c.id) }}<span class="ov-unit">{{ balanceUnit(c.id) }}</span></b>
          </div>
          <div v-if="!visibleChannels.length" class="ov-row">
            <div class="grow"><div class="ov-meta">{{ channels.length ? "无可用余额渠道（已过期或额度耗尽）" : "号池尚未接入或加载中" }}</div></div>
          </div>
        </template>
      </div>


      <div class="side-foot">
        <div class="foot-meta">
          <div class="foot-ver">{{ version }}</div>
          <el-tooltip content="作者" placement="top">
            <div class="foot-author"><i class="ph ph-user"></i><b>沐晖</b></div>
          </el-tooltip>
        </div>
        <el-tooltip content="Star 支持" placement="top">
          <button class="btn btn-ghost" @click="openRepo()">
            <i class="ph ph-github-logo"></i>
          </button>
        </el-tooltip>
        <el-tooltip content="切换亮暗主题" placement="top">
          <button class="btn btn-ghost" @click="app.toggleTheme()">
            <i class="ph" :class="app.isDark ? 'ph-moon' : 'ph-sun'"></i>
          </button>
        </el-tooltip>

        <span class="dot-host">
          <el-tooltip content="设置" placement="top">
            <button class="btn btn-ghost settings-btn" @click="app.openSettings('general')">
              <i class="ph ph-gear-six"></i>
            </button>
          </el-tooltip>
          <span v-if="app.updateAvailable" class="dot-ping"></span>
        </span>
      </div>
    </div>


    <ProxyUpstreamDialog :open="upOpen" @close="upOpen = false" />
  </aside>
</template>

<style scoped>

.side-col {
  grid-area: side;
  display: flex;
  flex-direction: column;
  gap: var(--gap-shell);
  min-height: 0;
  overflow-y: auto;
}
.side-col::-webkit-scrollbar {
  width: 4px;
}


.side {
  border-radius: var(--r-panel);
  display: flex;
  flex-direction: column;
  padding: 18px 12px 12px;
  overflow: hidden;
  flex-shrink: 0;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 8px 16px;
}
.brand-mark {
  width: 33px;
  height: 33px;
  border-radius: var(--r-sm);
  flex-shrink: 0;
  object-fit: cover;
  display: block;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
}
.brand-txt {
  flex: 1;
  line-height: 1.2;
}
.brand-name {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.2px;
}
.brand-sub {
  font-size: 10.5px;
  color: var(--text-3);
  margin-top: 1px;
}

.side-foot .ph {
  font-size: 15px;
}

.side-foot .settings-btn {
  position: relative;
}


.modules {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
}
.module-card {
  border-radius: var(--r-ctl);
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.025);
  padding: 10px 11px 9px;
  cursor: pointer;
  position: relative;
  transition: background 0.2s var(--ease), border-color 0.2s, transform 0.15s;
}

.module-card.disabled {
  opacity: 0.45;
  cursor: not-allowed;
  filter: grayscale(0.6);
}
.module-card.disabled:hover { background: rgba(255, 255, 255, 0.025); }
.module-card.disabled:active { transform: none; }
.module-card.disabled::after { display: none; }
.mc-off {
  position: absolute;
  top: 6px;
  right: 8px;
  font-size: 10px;
  line-height: 1;
  color: var(--text-3);
  background: var(--surface-3);
  border-radius: 4px;
  padding: 2px 5px;
}
:root[data-theme="light"] .module-card {
  background: rgba(15, 23, 42, 0.02);
}
.module-card:hover {
  background: rgba(255, 255, 255, 0.05);
  transform: translateY(-1px);
}
:root[data-theme="light"] .module-card:hover {
  background: rgba(15, 23, 42, 0.045);
}
.module-card:active {
  transform: scale(0.985);
}
.module-card.active {
  background: var(--accent-dim);
  border-color: var(--accent-line);
}
.module-card.active::before {
  content: "";
  position: absolute;
  left: 0;
  top: 12px;
  bottom: 12px;
  width: 3px;
  border-radius: var(--r-pill);
  background: var(--accent);
}

@media (prefers-reduced-motion: no-preference) {
  .module-card.active::before {
    animation: barBreathe 3s ease-in-out infinite;
  }
  @keyframes barBreathe {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.55;
    }
  }
}
.mc-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px;
}
.mc-icon {
  width: 26px;
  height: 26px;
  border-radius: var(--r-sm);
  flex-shrink: 0;
  display: grid;
  place-items: center;
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-2);
  transition: all 0.2s;
}
:root[data-theme="light"] .mc-icon {
  background: rgba(15, 23, 42, 0.05);
}
.module-card.active .mc-icon {
  background: var(--accent-dim);
  color: var(--accent);
}
.module-card:hover .mc-icon {
  transform: scale(1.06);
}
.mc-icon svg {
  width: 13px;
  height: 13px;
}
.mc-name {
  flex: 1 1 auto;
  min-width: 0;
  font-weight: 600;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mc-qa {
  font-size: 12px;
  color: var(--danger, #f26d6d);
  cursor: help;
  flex-shrink: 0;
  margin-left: -3px;
  animation: mc-qa-blink 2.6s ease-in-out infinite;
}
.mc-qa:hover {
  animation-play-state: paused;
  opacity: 1;
  color: #ff4d4f;
}
@keyframes mc-qa-blink {
  0%,
  100% {
    opacity: 0.6;
  }
  50% {
    opacity: 1;
  }
}
.mc-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
  margin-top: 8px;
}
.mc-stat b {
  font-family: var(--font-mono);
  font-size: 12.5px;
  font-weight: 600;
  display: block;
}

.mc-unit {
  font-size: 9px;
  font-weight: 500;
  color: var(--text-3);
  margin-left: 2px;
  font-family: var(--font-ui);
}
.mc-stat span {
  font-size: 9px;
  color: var(--text-3);
}

.mc-up-btn {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: var(--r-pill);
  border: 1px solid var(--accent-line);
  background: transparent;
  color: var(--text-3);
  font-size: 9px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.mc-up-btn .ph {
  font-size: 10px;
}
.mc-up-btn:hover {
  color: var(--accent-strong);
  border-color: var(--accent-strong);
  background: var(--accent-dim);
}
.mc-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  margin-left: auto;
  font-size: 9px;
  font-family: var(--font-mono);
  padding: 2px 6px;
  border-radius: var(--r-pill);
  white-space: nowrap;
  flex-shrink: 0;
}

.mc-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 6px currentColor;
  position: relative;
  flex-shrink: 0;
}
.mc-dot::after {
  content: "";
  position: absolute;
  inset: -2px;
  border-radius: 50%;
  border: 1px solid currentColor;
  opacity: 0;
}
@media (prefers-reduced-motion: no-preference) {
  .mc-dot::after {
    animation: mcDotRipple 2.4s var(--ease) infinite;
  }
  @keyframes mcDotRipple {
    from {
      transform: scale(1);
      opacity: 0.7;
    }
    to {
      transform: scale(3);
      opacity: 0;
    }
  }
}
.st-ok {
  color: var(--accent-strong);
  background: var(--accent-dim);
}
.st-warn {
  color: var(--warn);
  background: var(--warn-dim);
}


.side-foot {
  margin-top: 8px;
  border-top: 1px solid var(--line);
  padding: 10px 4px 2px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.foot-meta {
  line-height: 1.4;
  flex: 1;
}
.foot-ver {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--text-2);
}
.foot-author {
  font-size: 10px;
  color: var(--text-3);
  display: flex;
  align-items: center;
  gap: 4px;
}
.foot-author .ph {
  font-size: 11px;
}
.foot-author b {
  color: var(--text-2);
  font-weight: 600;
}


.side-overview {
  flex: 1;

  min-height: 150px;
  border-radius: var(--r-panel);
  display: flex;
  flex-direction: column;
  padding: 12px 12px 10px;
  overflow: hidden;
}
.ov-head {
  display: flex;
  align-items: center;
  padding: 2px 8px 8px;
  flex-shrink: 0;
}
.ov-title {
  font-size: 9.5px;
  letter-spacing: 0.14em;
  font-weight: 600;
  color: var(--text-3);
}
.ov-hint {
  margin-left: auto;
  font-size: 9px;
  font-family: var(--font-mono);
  color: var(--text-3);
}
.ov-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 2px 2px;
  display: flex;
  flex-direction: column;
}
.ov-body::-webkit-scrollbar {
  width: 4px;
}
.ov-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px;
  border-radius: var(--r-sm);
  font-size: 12px;
}

.ov-row:not(.selected):hover {
  background: rgba(255, 255, 255, 0.035);
}
:root[data-theme="light"] .ov-row:not(.selected):hover {
  background: rgba(15, 23, 42, 0.03);
}
.ov-row + .ov-row {
  border-top: 1px solid var(--line);
}
.ov-row .grow {
  flex: 1;
  min-width: 0;
}
.ov-name {
  font-weight: 550;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ov-meta {
  font-size: 10px;
  color: var(--text-3);
  font-family: var(--font-mono);
  margin-top: 1px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ov-num {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-2);
  flex-shrink: 0;
}

.ov-unit {
  font-size: 9px;
  font-weight: 500;
  color: var(--text-3);
  margin-left: 3px;
  font-family: var(--font-ui);
}
.ov-tag {
  font-size: 9px;
  padding: 1px 5px;
  border-radius: var(--r-pill);
  background: var(--accent-dim);
  color: var(--accent-strong);
  font-weight: 600;
  margin-left: 5px;
}
.ov-tag.warn {
  background: var(--warn-dim);
  color: var(--warn);
}

.ov-pick {
  cursor: pointer;
  user-select: none;
  transition: background 0.15s;
}
.ov-pick.selected {
  background: var(--accent-dim);
}

.ov-device {
  position: relative;
  touch-action: pan-y;
  transition: transform 0.18s var(--ease), background 0.15s;
}
.ov-device .ov-del {
  position: absolute;
  right: -56px;
  top: 0;
  bottom: 0;
  width: 52px;
  border: none;
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
  background: var(--danger);
  color: #fff;
  font-size: 11px;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
}
.ov-device.swiped .ov-del,
.ov-device:active .ov-del {
  opacity: 1;
}

.ov-body {
  overflow-x: clip;
}


.ov-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 6px var(--accent);
  position: relative;
  flex-shrink: 0;
}
.ov-dot.off {
  background: var(--text-3);
  box-shadow: none;
}

.ov-dot.warn-dot {
  background: var(--warn);
  box-shadow: 0 0 6px var(--warn);
}
.ov-dot::after {
  content: "";
  position: absolute;
  inset: -2px;
  border-radius: 50%;
  border: 1px solid var(--accent);
  opacity: 0;
}
@media (prefers-reduced-motion: no-preference) {
  .ov-dot:not(.off)::after {
    animation: ovDotRipple 2.4s var(--ease) infinite;
  }
  @keyframes ovDotRipple {
    from {
      transform: scale(1);
      opacity: 0.7;
    }
    to {
      transform: scale(3);
      opacity: 0;
    }
  }
}
</style>
