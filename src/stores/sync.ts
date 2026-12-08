/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-22
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */


import { defineStore } from "pinia";
import type { SyncConfig, SourceInfo, SourceVisibility, SyncProgress, SyncStage, TotalMode, TopBarItem } from "../types/sync";
import { GROUP_PREFIX, SOURCE_GROUPS, sourceGroupOf } from "../types/sync";
import { usePlatformStore } from "./platform";
import * as api from "../api/sync";
import { useAppStore } from "./app";


import { TOTAL_MODES } from "../types/sync";


function childOrderOfList(vis: SourceVisibility, groupKey: string): string[] {
  const def = SOURCE_GROUPS.find((g) => g.key === groupKey);
  if (!def) return [];
  const saved = vis.groupOrder?.[groupKey];
  const list = Array.isArray(saved) ? Array.from(new Set(saved)).filter((id) => def.items.includes(id)) : [];
  for (const id of def.items) if (!list.includes(id)) list.push(id);
  return list;
}
let progressTimer = 0;
let progressPolling = false;

const defaultConfig: SyncConfig = {
  deviceName: "这台电脑",
  webdav: { endpoint: "", username: "", password: "", root: "/dosage-sync", preset: "feiniu" },
  localBackup: { dir: "" },
  sources: [
    { source: "zcode", enabled: true, dataDir: null },
    { source: "codex", enabled: false, dataDir: null },
    { source: "dsh", enabled: false, dataDir: null },
    { source: "workbuddy", enabled: true, dataDir: null },
    { source: "workbuddy-ai", enabled: true, dataDir: null },
    { source: "reasonix", enabled: true, dataDir: null },
    { source: "codebuddy", enabled: false, dataDir: null },
    { source: "qoder", enabled: false, dataDir: null },
    { source: "qoder-cn", enabled: false, dataDir: null },
    { source: "antigravity", enabled: false, dataDir: null },
    { source: "antigravity-ide", enabled: false, dataDir: null },
    { source: "antigravity-legacy", enabled: false, dataDir: null },
    { source: "trae", enabled: false, dataDir: null },
    { source: "trae-cn", enabled: false, dataDir: null },
    { source: "trae-solo", enabled: false, dataDir: null },
    { source: "trae-solo-cn", enabled: false, dataDir: null },
    { source: "opensquilla", enabled: false, dataDir: null },
    { source: "grok", enabled: false, dataDir: null },
    { source: "autoclaw", enabled: true, dataDir: null },
  ],
  sourceVisibility: {
    order: ["zcode", "codex", "dsh", "workbuddy", "workbuddy-ai", "reasonix", "codebuddy", "qoder", "qoder-cn", "antigravity", "antigravity-ide", "antigravity-legacy", "trae", "trae-cn", "trae-solo", "trae-solo-cn", "opensquilla", "grok", "autoclaw"],
    hidden: [],
    initialized: false,
  },
  schedule: { hourly: false, hourlyInterval: 1, daily: false, dailyTime: "23:30", autoStart: false, minimizeToTray: true, notifyOnSuccess: false },
  totalMode: "full",
  billing: {
    enabled: false,
    displayCurrency: "CNY" as const,
    usdToCny: 7.2,
    importProxy: "",
    newApi: {
      enabled: false,
      baseUrl: "",
      token: "",
      group: "",
      intervalHours: 24,
    },
    remotePricing: {
      enabled: false,
      url: "https://raw.githubusercontent.com/Wei-Shaw/model-price-repo/main/model_prices_and_context_window.json",
      hashUrl: "https://raw.githubusercontent.com/Wei-Shaw/model-price-repo/main/model_prices_and_context_window.sha256",
      intervalHours: 24,
    },
  },
};


export const ALL_SOURCES = "all";

function cloneDefaultConfig(): SyncConfig {
  return JSON.parse(JSON.stringify(defaultConfig)) as SyncConfig;
}

export const useSyncStore = defineStore("sync", {
  state: () => ({
    config: cloneDefaultConfig(),
    loaded: false,
    activeSource: ALL_SOURCES as string,

    sources: [] as SourceInfo[],
    sync: { running: false, stage: "idle" as SyncStage, stageLabel: "", percent: 0, message: "", lastSyncAt: null, localOnly: false } as SyncProgress & { lastSyncAt: number | null },
    syncing: false,
    syncDialogOpen: false,
    syncStartError: "",
    dataDir: "",
  }),
  getters: {

    isDark: () => useAppStore().isDark,
    totalMode: (s) => s.config.totalMode,

    activePage: () => useAppStore().activePage,

    webdavReady: (s) => !!s.config.webdav.endpoint.trim(),
    isSourceEnabled: (s) => (source: string) => !!s.config.sources.find((item) => item.source === source)?.enabled,
    sourceName: (s) => (source: string) => (source === ALL_SOURCES ? "全部" : s.sources.find((item) => item.id === source)?.name || source),

    querySource: (s) => (s.activeSource === ALL_SOURCES ? null : s.activeSource),

    anyVisibleSourceEnabled(): boolean {
      return this.visibleSources.some((item) => this.isSourceEnabled(item.id));
    },

    activeSourceEnabled(): boolean {
      return this.activeSource === ALL_SOURCES ? this.anyVisibleSourceEnabled : this.isSourceEnabled(this.activeSource);
    },

    childOrderOf: (s) => (groupKey: string): string[] => childOrderOfList(s.config.sourceVisibility, groupKey),

    topItems: (s) => (includeHidden: boolean): TopBarItem[] => {
      const vis = s.config.sourceVisibility;
      const hidden = new Set(vis.hidden || []);
      const platform = usePlatformStore();
      const unavailable = (id: string) => !includeHidden && platform.sourceBlocked(id);
      const byId = new Map(s.sources.map((x) => [x.id, x]));
      const items: TopBarItem[] = [];
      const used = new Set<string>();
      const shown = new Set<string>();
      for (const token of Array.isArray(vis.order) ? vis.order : []) {
        if (typeof token !== "string") continue;
        if (token.startsWith(GROUP_PREFIX)) {
          const key = token.slice(GROUP_PREFIX.length);
          const def = SOURCE_GROUPS.find((g) => g.key === key);
          if (!def) continue;
          const children = childOrderOfList(vis, key)
            .map((id) => byId.get(id))
            .filter((x): x is SourceInfo => !!x && (includeHidden || (!hidden.has(x.id) && !unavailable(x.id))));
          if (!children.length) continue;
          children.forEach((c) => used.add(c.id));
          shown.add(key);
          items.push({ kind: "group", key, label: def.label, children });
        } else {
          if (used.has(token)) continue;

          if (sourceGroupOf(token)) { used.add(token); continue; }
          const src = byId.get(token);
          if (!src) continue;
          if (!includeHidden && hidden.has(token)) continue;
          if (unavailable(token)) continue;
          used.add(token);
          items.push({ kind: "source", source: src });
        }
      }

      for (const src of s.sources) {
        if (used.has(src.id)) continue;
        if (!includeHidden && hidden.has(src.id)) continue;
        if (unavailable(src.id)) continue;
        if (sourceGroupOf(src.id)) continue;
        used.add(src.id);
        items.push({ kind: "source", source: src });
      }

      for (const g of SOURCE_GROUPS) {
        if (shown.has(g.key)) continue;
        const children = childOrderOfList(vis, g.key)
          .map((id) => byId.get(id))
          .filter((x): x is SourceInfo => !!x && (includeHidden || (!hidden.has(x.id) && !unavailable(x.id))));
        if (!children.length) continue;
        children.forEach((c) => used.add(c.id));
        items.push({ kind: "group", key: g.key, label: g.label, children });
      }
      return items;
    },

    visibleSources: (s) => {
      const vis = s.config.sourceVisibility;
      const hidden = new Set(vis.hidden || []);
      const rank = new Map((vis.order || []).map((id, i) => [id, i]));
      const platform = usePlatformStore();
      return [...s.sources]
        .filter((item) => !hidden.has(item.id) && !platform.sourceBlocked(item.id))
        .sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
    },
  },
  actions: {

    async reloadConfig() {
      try {
        const loaded = await api.loadConfig();
        const fresh = cloneDefaultConfig();
        Object.assign(this.config, fresh, loaded);
        this.config.webdav = { ...fresh.webdav, ...(loaded.webdav || {}) };
        this.config.localBackup = { ...fresh.localBackup, ...(loaded.localBackup || {}) };
        this.config.schedule = { ...fresh.schedule, ...(loaded.schedule || {}) };
        this.config.billing = {
          ...fresh.billing,
          ...(loaded.billing || {}),
          newApi: { ...fresh.billing.newApi, ...(loaded.billing?.newApi || {}) },
          remotePricing: { ...fresh.billing.remotePricing, ...(loaded.billing?.remotePricing || {}) },
        };
        this.config.sourceVisibility = { ...fresh.sourceVisibility, ...(loaded.sourceVisibility || {}) };

        if (!TOTAL_MODES[this.config.totalMode]) this.config.totalMode = "compact";
      } catch {
        this.config = cloneDefaultConfig();
      }

      try {
        if (this.migrateGroupOrder()) await api.saveConfig(this.config);
      } catch {

      }
      this.loadDataDir();
    },
    async load() {
      await this.reloadConfig();
      this.loaded = true;
      this.loadSources();
      await this.refreshProgress().catch(() => {});

      if (this.sync.running || this.syncing) this.startProgressPolling();
    },

    async loadSources() {
      try {
        this.sources = await api.listSources();
      } catch {
        this.sources = this.config.sources.map((s) => ({ id: s.source, name: s.source, enabled: s.enabled, visible: true }));
      }

      if (this.activeSource !== ALL_SOURCES) {
        const visibleIds = this.visibleSources.map((s) => s.id);
        if (!visibleIds.includes(this.activeSource)) this.activeSource = ALL_SOURCES;
      }
    },
    async loadDataDir() {
      try {
        this.dataDir = await api.getDataDir();
      } catch {
        this.dataDir = "";
      }
    },
    async save() {
      return api.saveConfig(this.config);
    },
    setTotalMode(mode: TotalMode) {
      this.config.totalMode = mode;
      this.save();
    },
    setActiveSource(source: string) {
      this.activeSource = source;
    },

    async setSourceVisible(source: string, visible: boolean) {
      const vis = this.config.sourceVisibility;
      const hidden = new Set(vis.hidden || []);
      if (visible) hidden.delete(source);
      else hidden.add(source);
      vis.hidden = Array.from(hidden);

      if (!visible && this.activeSource === source) this.activeSource = ALL_SOURCES;
      await this.save();
    },

    migrateGroupOrder(): boolean {
      const vis = this.config.sourceVisibility;
      if (!vis || !Array.isArray(vis.order)) return false;
      let changed = false;
      const out: string[] = [];
      const placed = new Set<string>();
      for (const t of vis.order) {
        if (typeof t !== "string") continue;
        if (t.startsWith(GROUP_PREFIX)) {
          placed.add(t.slice(GROUP_PREFIX.length));
          out.push(t);
          continue;
        }
        const def = sourceGroupOf(t);
        if (def && !placed.has(def.key)) {
          out.push(GROUP_PREFIX + def.key);
          placed.add(def.key);
          changed = true;
        }
        out.push(t);
      }

      for (const g of SOURCE_GROUPS) {
        if (!placed.has(g.key)) {
          out.push(GROUP_PREFIX + g.key);
          changed = true;
        }
      }
      if (!changed) return false;
      vis.order = out;
      return true;
    },

    async moveTopItem(token: string, targetIndex: number) {
      const items = this.topItems(true).map((it) => (it.kind === "group" ? GROUP_PREFIX + it.key : it.source.id));
      const from = items.indexOf(token);
      if (from < 0) return;
      const to = Math.max(0, Math.min(targetIndex, items.length - 1));
      if (from === to) return;
      const order = (this.config.sourceVisibility.order || []).slice();
      const f = order.indexOf(token);
      if (f < 0) return;
      order.splice(f, 1);
      const targetToken = items[to];
      const t = order.indexOf(targetToken);
      if (t < 0) order.push(token);
      else order.splice(from < to ? t + 1 : t, 0, token);
      this.config.sourceVisibility.order = order;
      await this.save();
    },

    async moveTopUp(token: string) {
      const items = this.topItems(true).map((it) => (it.kind === "group" ? GROUP_PREFIX + it.key : it.source.id));
      const idx = items.indexOf(token);
      if (idx > 0) await this.moveTopItem(token, idx - 1);
    },

    async moveTopDown(token: string) {
      const items = this.topItems(true).map((it) => (it.kind === "group" ? GROUP_PREFIX + it.key : it.source.id));
      const idx = items.indexOf(token);
      if (idx >= 0 && idx < items.length - 1) await this.moveTopItem(token, idx + 1);
    },

    async moveChildInGroup(groupKey: string, childId: string, targetIndex: number) {
      const vis = this.config.sourceVisibility;
      const go = vis.groupOrder || (vis.groupOrder = {});
      const list = this.childOrderOf(groupKey);
      const from = list.indexOf(childId);
      if (from < 0) return;
      const to = Math.max(0, Math.min(targetIndex, list.length - 1));
      if (from === to) return;
      const [moved] = list.splice(from, 1);
      list.splice(to, 0, moved);
      go[groupKey] = list;
      await this.save();
    },

    async moveChildUp(groupKey: string, childId: string) {
      const idx = this.childOrderOf(groupKey).indexOf(childId);
      if (idx > 0) await this.moveChildInGroup(groupKey, childId, idx - 1);
    },

    async moveChildDown(groupKey: string, childId: string) {
      const list = this.childOrderOf(groupKey);
      const idx = list.indexOf(childId);
      if (idx >= 0 && idx < list.length - 1) await this.moveChildInGroup(groupKey, childId, idx + 1);
    },

    setPage(page: "overview" | "detail" | "costs" | "billing" | "log") {
      const framework = useAppStore();
      framework.selectModule("sync");
      framework.setPage(page);
    },

    async startSync(mode: "auto" | "backup" = "auto") {
      this.syncing = true;
      this.syncDialogOpen = true;
      this.syncStartError = "";

      const saved = await api.saveConfig(this.config);
      if (!saved.ok) {
        this.syncing = false;
        this.syncStartError = saved.message;
        this.sync = { ...this.sync, running: false, stage: "error", stageLabel: "失败", message: saved.message };
        return;
      }

      try {
        const r = await api.startSync(mode === "backup" ? { mode: "backup" } : undefined);

        if (r && r.ok === false) {
          this.syncing = false;
          this.syncStartError = r.message;
          this.sync = { ...this.sync, running: false, stage: "error", stageLabel: "失败", message: r.message };
          return;
        }
        await this.refreshProgress();
        this.startProgressPolling();
      } catch (e) {
        const message = e instanceof Error ? e.message : "同步启动失败";
        this.syncing = false;
        this.sync = { ...this.sync, running: false, stage: "error", stageLabel: "失败", message };
      }
    },
    closeSyncDialog() {
      if (!this.sync.running && !this.syncing) {
        this.syncDialogOpen = false;

        this.syncStartError = "";
      }
    },
    async cancelSync() {
      await api.cancelSync();
      this.startProgressPolling();
    },
    async refreshProgress() {
      const progress = await api.getSyncProgress();
      this.sync = { ...progress, lastSyncAt: progress.lastSyncAt ?? this.sync.lastSyncAt ?? null };

      if (!this.sync.running) this.syncing = false;
    },


    startProgressPolling() {
      if (progressPolling) return;
      progressPolling = true;
      const tick = async () => {
        try {
          await this.refreshProgress();
        } catch {

        }
        if (!this.sync.running && !this.syncing) {
          progressPolling = false;
          progressTimer = 0;
          return;
        }
        progressTimer = window.setTimeout(tick, 600);
      };
      window.clearTimeout(progressTimer);
      progressTimer = window.setTimeout(tick, 600);
    },
  },
});
