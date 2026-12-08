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
import { nextTick, onMounted, ref, watch } from "vue";
import { useAppStore } from "../stores/app";
import { useMemoryStore } from "../stores/memory";
import * as api from "../api/ipc";
import { activeTargetName, refreshRemoteState, remoteActive, remoteState } from "../api/remote";
import { toast } from "../utils/toast";

const app = useAppStore();
const mem = useMemoryStore();
const scrollEl = ref<HTMLElement | null>(null);

function pendingCount(pageId: string): number {
  if (app.activeModule === "skills") return pageId === "dedup" ? app.conflictCount : 0;
  if (app.activeModule === "memory") return mem.pending[pageId] || 0;
  return 0;
}


function updateFades() {
  const el = scrollEl.value;
  if (!el) return;
  el.classList.toggle("fade-l", el.scrollLeft > 4);
  el.classList.toggle("fade-r", el.scrollLeft < el.scrollWidth - el.clientWidth - 4);
}


function onWheel(e: WheelEvent) {
  const el = e.currentTarget as HTMLElement;
  if (!el || el.scrollWidth <= el.clientWidth) return;
  e.preventDefault();
  el.scrollLeft += e.deltaY;
}


watch(
  () => app.activeModule,
  () =>
    nextTick(() => {
      if (scrollEl.value) scrollEl.value.scrollLeft = 0;
      updateFades();
    })
);

async function onRemoteCommand(cmd: string | number) {
  const id = String(cmd);
  if (id === "manage") {
    app.openModuleConfig();
    return;
  }
  if (id === remoteState.activeId) return;
  try {
    await api.remoteTargetsActivate(id);
    await refreshRemoteState();
    toast.success(id === "local" ? "已切回本机，页面即将刷新" : "已切到远程实例，页面即将刷新");
    setTimeout(() => window.location.reload(), 400);
  } catch (e) {
    toast.error((e as Error).message);
  }
}

onMounted(updateFades);
</script>

<template>
  <nav class="tabs glass">
    <div ref="scrollEl" class="tabs-scroll" @scroll.passive="updateFades" @wheel="onWheel">
      <button
        v-for="p in app.pagesOf"
        :key="p.id"
        class="tab"
        :class="{ active: app.activePage === p.id }"
        @click="app.setPage(p.id)"
      >
        {{ p.name }}
        <el-tooltip v-if="pendingCount(p.id)" :content="`${pendingCount(p.id)} 项待处理`" placement="top">
          <span class="tab-dot"></span>
        </el-tooltip>
      </button>
    </div>


    <el-dropdown
      v-if="app.activeModule === 'proxy' && remoteState.targets.length"
      trigger="click"
      @command="onRemoteCommand"
    >
      <button class="tab tab-remote" :class="{ 'remote-on': remoteActive() }">
        <i class="ph" :class="remoteActive() ? 'ph-cloud-check' : 'ph-desktop'"></i>{{ activeTargetName() }}
      </button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item command="local" :disabled="remoteState.activeId === 'local'">本机</el-dropdown-item>
          <el-dropdown-item
            v-for="t in remoteState.targets"
            :key="t.id"
            :command="t.id"
            :disabled="remoteState.activeId === t.id"
          >
            {{ t.alias }}
          </el-dropdown-item>
          <el-dropdown-item divided command="manage">管理远程实例…</el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>

    <button v-if="app.activePage === 'config'" class="tab tab-config active" @click="app.closeModuleConfig()">
      <i class="ph ph-check"></i>完成
    </button>
    <button v-else class="tab tab-config" @click="app.openModuleConfig()">
      <i class="ph ph-gear-six"></i>配置
    </button>
  </nav>
</template>

<style scoped>
.tabs {
  grid-area: tabs;
  border-radius: var(--r-panel);
  display: flex;
  overflow: hidden;
  min-height: 46px;
}
.tabs-scroll {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  overflow-x: auto;

  scrollbar-width: none;
}
.tabs-scroll::-webkit-scrollbar {
  display: none;
}
.fade-l {
  mask-image: linear-gradient(to right, transparent, #000 20px);
}
.fade-r {
  mask-image: linear-gradient(to right, #000 calc(100% - 20px), transparent);
}
.fade-l.fade-r {
  mask-image: linear-gradient(to right, transparent, #000 20px, #000 calc(100% - 20px), transparent);
}

.tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: var(--ctl-h);
  padding: 0 14px;
  border-radius: var(--r-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1;
  font-family: var(--font-ui);
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}
.tab .ph {
  font-size: 14px;
}
.tab:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.05);
}
:root[data-theme="light"] .tab:hover {
  background: rgba(15, 23, 42, 0.045);
}
.tab.active {
  color: var(--accent-strong);
  background: var(--accent-dim);
  border-color: var(--accent-line);
}
.tab:focus-visible {
  outline: 2px solid var(--accent-line);
  outline-offset: 2px;
}


.tab-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--danger);
  box-shadow: 0 0 0 2px var(--glass-a);
}
.tab.active .tab-dot {
  box-shadow: 0 0 0 2px var(--accent-dim);
}


.tab-remote {
  margin: 6px 0 6px 2px;
  border-left: 1px solid var(--line);
  border-radius: 0;
  padding-left: 12px;
}
.tab-remote.remote-on {
  color: var(--accent-strong);
}


.tab-config {
  flex-shrink: 0;
  margin: 6px 10px 6px 2px;
  border-left: 1px solid var(--line);
  border-radius: 0 var(--r-sm) var(--r-sm) 0;
  padding-left: 12px;
}
</style>
