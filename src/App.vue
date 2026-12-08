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
import zhCn from "element-plus/es/locale/lang/zh-cn";
import { ElConfigProvider } from "element-plus";
import { defineAsyncComponent, onMounted, onUnmounted, ref, watch } from "vue";
import { useAppStore } from "./stores/app";
import { useSyncStore, ALL_SOURCES } from "./stores/sync";
import { useUsageStore } from "./stores/usage";
import { usePlatformStore } from "./stores/platform";
import Sidebar from "./components/Sidebar.vue";
import PageTabs from "./components/PageTabs.vue";
import SettingsDialog from "./components/config/SettingsDialog.vue";
import ConfigSkillsSection from "./components/config/ConfigSkillsSection.vue";
import ConfigUsageSection from "./components/config/ConfigUsageSection.vue";
import ConfigProxySection from "./components/config/ConfigProxySection.vue";
import SkillsHelpDialog from "./components/SkillsHelpDialog.vue";
import SyncTopBar from "./components/sync/SyncTopBar.vue";
import SyncDialog from "./components/sync/SyncDialog.vue";
import MemoryDetailDrawer from "./components/memory/MemoryDetailDrawer.vue";


const asyncView = (loader: () => Promise<unknown>) => defineAsyncComponent(loader as () => Promise<{ default: object }>);

const SkillsDashboardView = asyncView(() => import("./views/skills/SkillsDashboardView.vue"));
const SkillsLibraryView = asyncView(() => import("./views/skills/SkillsLibraryView.vue"));
const SkillsDedupView = asyncView(() => import("./views/skills/SkillsDedupView.vue"));
const SkillsSyncView = asyncView(() => import("./views/skills/SkillsSyncView.vue"));
const SkillsWebdavView = asyncView(() => import("./views/skills/SkillsWebdavView.vue"));
const SkillsSkillDetailView = asyncView(() => import("./views/skills/SkillsSkillDetailView.vue"));
const SyncOverviewView = asyncView(() => import("./views/sync/OverviewView.vue"));
const SyncDetailView = asyncView(() => import("./views/sync/DetailView.vue"));
const SyncCostsView = asyncView(() => import("./views/sync/CostsView.vue"));
const SyncBillingRulesView = asyncView(() => import("./views/sync/BillingRulesView.vue"));
const SyncLogView = asyncView(() => import("./views/sync/LogView.vue"));
const ProxyHomeView = asyncView(() => import("./views/proxy/ProxyHomeView.vue"));
const ProxyKeysView = asyncView(() => import("./views/proxy/ProxyKeysView.vue"));
const ProxyProvidersView = asyncView(() => import("./views/proxy/ProxyProvidersView.vue"));
const ProxyAgentsView = asyncView(() => import("./views/proxy/ProxyAgentsView.vue"));
const ProxyExpiryView = asyncView(() => import("./views/proxy/ProxyExpiryView.vue"));
const ProxyModelsView = asyncView(() => import("./views/proxy/ProxyModelsView.vue"));
const ProxyStatsView = asyncView(() => import("./views/proxy/ProxyStatsView.vue"));
const ProxyPoolSyncView = asyncView(() => import("./views/proxy/ProxyPoolSyncView.vue"));
const ProxyCcSwitchView = asyncView(() => import("./views/proxy/ProxyCcSwitchView.vue"));
const ProxyLogView = asyncView(() => import("./views/proxy/ProxyLogView.vue"));
const ProxyNetworkView = asyncView(() => import("./views/proxy/ProxyNetworkView.vue"));
const MemoryDashboardView = asyncView(() => import("./views/memory/DashboardView.vue"));
const MemoryBrowseView = asyncView(() => import("./views/memory/BrowseView.vue"));
const MemoryProjectsView = asyncView(() => import("./views/memory/ProjectsView.vue"));
const MemoryProfileView = asyncView(() => import("./views/memory/ProfileView.vue"));
const MemoryAgentsView = asyncView(() => import("./views/memory/AgentsView.vue"));
const MemoryIndexView = asyncView(() => import("./views/memory/IndexView.vue"));
const MemoryAutoView = asyncView(() => import("./views/memory/AutoView.vue"));
const MemoryImportView = asyncView(() => import("./views/memory/ImportView.vue"));
const MemorySyncView = asyncView(() => import("./views/memory/SyncView.vue"));
const ConfigMemorySection = asyncView(() => import("./components/config/ConfigMemorySection.vue"));

import { useMemoryStore } from "./stores/memory";
import * as api from "./api/ipc";
import type { UpdateEvent } from "./types";

const app = useAppStore();
const usage = useSyncStore();
const memory = useMemoryStore();
const platform = usePlatformStore();


let memoryDefaultApplied = false;
const usageData = useUsageStore();

let dispose: (() => void)[] = [];

onMounted(() => {
  app.load();
  platform.load();
  usage.load();
  usageData.startDayWatcher();
  app.refreshUpdateStatus();


  const offFocusUpdate = api.onUpdateEvent((e) => {
    const ev = e as UpdateEvent;
    if (ev.event === "focus-update") {
      app.openSettings("general");
      app.configFocusUpdate++;
      return;
    }
    if (ev.event === "usage-local-synced") {

      usageData.refreshQuietly();
      return;
    }
    if (ev.event === "usage-sync-finished") {

      void usage.refreshProgress();
      return;
    }

    if ((ev as { event?: string }).event === "memory") {
      memory.onEvent(ev as unknown as Parameters<typeof memory.onEvent>[0]);
      return;
    }

    if ((ev as { event?: string }).event === "config-changed") {
      app.refreshConfig();
      return;
    }
    if ((ev as { event?: string }).event === "state") {
      app.updateAvailable = ev.status === "available" || ev.status === "downloaded";
    }
  });
  if (offFocusUpdate) dispose.push(offFocusUpdate);
});
onUnmounted(() => {
  dispose.forEach((fn) => fn());
  dispose = [];
});


watch(
  [() => platform.ready, () => usage.activeSource],
  ([ready, source]) => {
    if (ready && source !== ALL_SOURCES && platform.sourceBlocked(source)) usage.setActiveSource(ALL_SOURCES);
  },
  { immediate: true },
);


watch(
  () => app.activeModule,
  (m) => {
    if (m !== "memory" || memoryDefaultApplied) return;
    memoryDefaultApplied = true;
    void memory.loadAll().then(() => {
      const def = memory.cfg("ui.defaultTab", "dashboard");
      if (typeof def === "string" && app.pagesOf.some((p) => p.id === def)) app.activePage = def;
    });
  }
);


const on = (mod: string, page: string) => app.activeModule === mod && app.activePage === page;

const visited = ref<Record<string, boolean>>({});
watch(
  [() => app.loaded, () => `${app.activeModule}/${app.activePage}`],
  ([loaded, k]) => {
    if (loaded) {
      visited.value[k] = true;


      app.mirrorActivePage();
    }
  },
  { immediate: true }
);
const seen = (mod: string, page: string) => !!visited.value[`${mod}/${page}`];
</script>

<template>
  <el-config-provider :locale="zhCn">

  <div class="app">
    <Sidebar />
    <PageTabs />
    <main class="main glass">

      <SyncTopBar v-if="on('sync', 'overview')" />
      <div class="pages">
        <SkillsDashboardView v-if="seen('skills', 'dashboard')" v-show="on('skills', 'dashboard')" />
        <SkillsLibraryView v-if="seen('skills', 'library')" v-show="on('skills', 'library')" />
        <SkillsDedupView v-if="seen('skills', 'dedup')" v-show="on('skills', 'dedup')" />
        <SkillsSyncView v-if="seen('skills', 'sync')" v-show="on('skills', 'sync')" />
        <SkillsWebdavView v-if="seen('skills', 'webdav')" v-show="on('skills', 'webdav')" />
        <SkillsSkillDetailView v-if="seen('skills', 'skill-detail')" v-show="on('skills', 'skill-detail')" />

        <SyncOverviewView v-if="seen('sync', 'overview')" v-show="on('sync', 'overview')" class="sync-scope" />
        <SyncDetailView v-if="seen('sync', 'detail')" v-show="on('sync', 'detail')" class="sync-scope" />
        <SyncCostsView v-if="seen('sync', 'costs')" v-show="on('sync', 'costs')" class="sync-scope" />
        <SyncBillingRulesView v-if="seen('sync', 'billing')" v-show="on('sync', 'billing')" class="sync-scope" />
        <SyncLogView v-if="seen('sync', 'log')" v-show="on('sync', 'log')" class="sync-scope" />
        <ProxyHomeView v-if="seen('proxy', 'home')" v-show="on('proxy', 'home')" />
        <ProxyKeysView v-if="seen('proxy', 'keys')" v-show="on('proxy', 'keys')" />
        <ProxyProvidersView v-if="seen('proxy', 'providers')" v-show="on('proxy', 'providers')" />
        <ProxyAgentsView v-if="seen('proxy', 'agents')" v-show="on('proxy', 'agents')" />
        <ProxyExpiryView v-if="seen('proxy', 'expiry')" v-show="on('proxy', 'expiry')" />
        <ProxyModelsView v-if="seen('proxy', 'models')" v-show="on('proxy', 'models')" />
        <ProxyStatsView v-if="seen('proxy', 'stats')" v-show="on('proxy', 'stats')" />
        <ProxyPoolSyncView v-if="seen('proxy', 'poolsync')" v-show="on('proxy', 'poolsync')" />
        <ProxyCcSwitchView v-if="seen('proxy', 'ccswitch')" v-show="on('proxy', 'ccswitch')" />
        <ProxyLogView v-if="seen('proxy', 'proxylog')" v-show="on('proxy', 'proxylog')" />
        <ProxyNetworkView v-if="seen('proxy', 'netproxy')" v-show="on('proxy', 'netproxy')" />


        <MemoryDashboardView v-if="seen('memory', 'dashboard')" v-show="on('memory', 'dashboard')" class="page" />
        <MemoryBrowseView v-if="seen('memory', 'browse')" v-show="on('memory', 'browse')" class="page" />
        <MemoryProjectsView v-if="seen('memory', 'projects')" v-show="on('memory', 'projects')" class="page" />
        <MemoryProfileView v-if="seen('memory', 'profile')" v-show="on('memory', 'profile')" class="page" />
        <MemoryAgentsView v-if="seen('memory', 'agents')" v-show="on('memory', 'agents')" class="page" />
        <MemoryIndexView v-if="seen('memory', 'index')" v-show="on('memory', 'index')" class="page" />
        <MemoryAutoView v-if="seen('memory', 'auto')" v-show="on('memory', 'auto')" class="page" />
        <MemoryImportView v-if="seen('memory', 'import')" v-show="on('memory', 'import')" class="page" />
        <MemorySyncView v-if="seen('memory', 'sync')" v-show="on('memory', 'sync')" class="page" />


        <div v-if="seen('skills', 'config')" v-show="on('skills', 'config')" class="page cfg-body">
          <ConfigSkillsSection />
        </div>
        <div v-if="seen('sync', 'config')" v-show="on('sync', 'config')" class="page cfg-body">
          <ConfigUsageSection />
        </div>
        <div v-if="seen('proxy', 'config')" v-show="on('proxy', 'config')" class="page cfg-body">
          <ConfigProxySection />
        </div>
        <div v-if="seen('memory', 'config')" v-show="on('memory', 'config')" class="page cfg-body">
          <ConfigMemorySection />
        </div>
      </div>
    </main>

    <SyncDialog />
    <SkillsHelpDialog />
    <SettingsDialog />
    <MemoryDetailDrawer
      :show="memory.detailDrawerOpen"
      :id="memory.detailDrawerId"
      @close="memory.closeDetail"
      @open="memory.openDetail"
      @changed="memory.onMemoryUpdated"
    />
  </div>
  </el-config-provider>
</template>
