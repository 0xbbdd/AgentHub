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
import { MODULES } from "../types";
import { moduleEnabled } from "../api/caps";
import type { AppConfig, SettingsTab, ModuleDef, ModuleKey, PageDef, Overview, ToolRow } from "../types";
import * as api from "../api/ipc";

function mergeConfigDeep<T>(base: T, patch: unknown): T {
  if (Array.isArray(base) || Array.isArray(patch)) return (patch === undefined ? base : (patch as T));
  if (base && typeof base === "object" && patch && typeof patch === "object") {
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const key of Object.keys(patch as Record<string, unknown>)) {
      out[key] = mergeConfigDeep((base as Record<string, unknown>)[key], (patch as Record<string, unknown>)[key]);
    }
    return out as T;
  }
  return patch === undefined ? base : (patch as T);
}


const defaultConfig: AppConfig = {
  theme: "dark",
  moduleOrder: MODULES.map((m) => m.key),
  modules: { skills: { enabled: true }, sync: { enabled: true }, proxy: { enabled: true }, memory: { enabled: true } },
  tools: {},
  customDirs: [],
  mountMode: "junction",
  l3: { enabled: false, threshold: 0.85 },
  trashDays: 7,
  update: { channel: "stable", autoCheck: true, notifiedVersion: "" },
  webdav: { endpoint: "", username: "", password: "", root: "/agent-skills", deviceId: "", deviceName: "" },
  schedule: { minimizeToTray: true, shortcutToggle: "Alt+`", lightweightMode: false, autoStart: false, hourly: false, daily: false, dailyTime: "09:00", notifyOnSuccess: false },
  watch: { enabled: true, intervalSeconds: 15 },

  proxy: {
    port: 9527,
    bind: "127.0.0.1",
    restoreOnLaunch: false,
    routeStrategy: "smart",
    fixedChannel: "trae",
    routeOrder: "score",
    rateLimitPerMin: 120,
    concurrency: 8,
    creditsRefreshMin: 30,
    usageRetentionDays: 90,
    expiringSoonDays: 1,
    poolsyncSchedule: { hourly: false, hourlyInterval: 6, daily: false, dailyTime: "04:00" },
    debugStatus: false,
    modelOverrides: {},
    humanizeJitter: true,
    disabledModels: [],
    modelFallback: {},
    modelAliases: {},
    modelReverseAliases: {},
    modelCustom: {},
    autoFallbackEnabled: true,
    checkinAutoRules: {},
    fallbackModel: "",
    channelFailover: true,
    channelFailoverMax: 3,
    channelCooldownMs: 120000,
    channelCooldownCapMs: 900000,
    channelEnabled: {},
    ccSwitchModel: "",
  },

  memory: { enabled: true, rootDir: "" },
};


export type SkillsPageId = "dashboard" | "library" | "skill-detail" | "sync" | "webdav" | "dedup";

const PAGE_MIRROR_KEY = "agenthub.lastPage";

function mirrorPage(moduleKey: string, pageId: string) {
  try {
    localStorage.setItem(PAGE_MIRROR_KEY, JSON.stringify({ module: moduleKey, id: pageId }));
  } catch {

  }
}

function readMirroredPage(): { module: string; id: string } | null {
  try {
    const raw = localStorage.getItem(PAGE_MIRROR_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && typeof v.module === "string" && typeof v.id === "string") {
      return { module: v.module, id: v.id };
    }
  } catch {

  }
  return null;
}

export const useAppStore = defineStore("app", {
  state: () => ({
    config: { ...defaultConfig } as AppConfig,
    loaded: false,
    activeModule: "skills" as ModuleKey,
    activePage: MODULES[0].pages[0].id,

    settingsOpen: false,
    settingsTab: "general" as SettingsTab,

    configFocusUpdate: 0,

    updateAvailable: false,

    pageBeforeConfig: "",

    toolMeta: [] as ToolRow[],
    conflictCount: 0,
    skillDetailName: "",
    helpOpen: false,
    helpSection: "",


    memoryTabs: [] as string[],
  }),
  getters: {
    isDark: (s) => s.config.theme === "dark",
    moduleOf: () => (key: ModuleKey): ModuleDef => MODULES.find((m) => m.key === key) || MODULES[0],

    orderedModules(s): (ModuleDef & { enabled: boolean })[] {
      const byKey = new Map(MODULES.map((m) => [m.key, m]));
      return s.config.moduleOrder.map((k) => byKey.get(k)).filter((m): m is ModuleDef => !!m)
        .filter((m) => moduleEnabled(m.key))
        .map((m) => ({ ...m, enabled: !s.config.modules?.[m.key] || s.config.modules[m.key].enabled !== false }));
    },

    pagesOf(s): PageDef[] {
      const all = this.moduleOf(s.activeModule).pages;
      if (s.activeModule !== "memory") return all;
      const DEFAULT_TABS = ["dashboard", "browse", "projects", "profile", "agents", "auto", "import", "sync"];
      const allow = new Set(s.memoryTabs.length ? s.memoryTabs : DEFAULT_TABS);
      allow.add("dashboard");
      allow.add("browse");
      return all.filter((p) => allow.has(p.id));
    },
  },
  actions: {


    async toggleModule(key: string, enabled: boolean) {
      const r = await api.moduleToggle(key, enabled);
      if (r && r.ok) {
        const mods = this.config.modules as Record<string, { enabled: boolean }> | undefined;
        if (mods && mods[key]) mods[key].enabled = enabled;
      }
      return r;
    },
    async load() {
      try {

        const remote = await api.loadConfig();
        Object.assign(this.config, mergeConfigDeep(structuredClone(defaultConfig), remote));
      } catch {
        this.config = JSON.parse(JSON.stringify(defaultConfig));
      }


      const first = this.orderedModules.find((m) => m.enabled) || this.orderedModules[0];
      if (first) {
        this.activeModule = first.key;
        this.activePage = first.pages[0].id;
      }

      const mirrored = readMirroredPage();
      if (mirrored) {
        const mod = this.orderedModules.find((m) => m.key === mirrored.module && m.enabled);
        if (mod && this.moduleOf(mod.key).pages.some((p) => p.id === mirrored.id)) {
          this.activeModule = mod.key;
          this.activePage = mirrored.id;
        }
      }
      this.applyTheme(this.config.theme);
      this.loaded = true;

      this.toolMeta = (await api.listTools().catch(() => null)) || [];
      if (this.activeModule === "skills") this.refreshSkillsStats();
    },
    async save() {
      try {
        return await api.saveConfig(this.config);
      } catch (e) {

        console.warn("配置保存失败", e);
        return { ok: false, message: String((e as Error).message || e) };
      }
    },
    applyTheme(theme: "dark" | "light") {
      this.config.theme = theme;
      document.documentElement.setAttribute("data-theme", theme);

      document.documentElement.classList.toggle("dark", theme === "dark");
    },
    toggleTheme() {
      this.applyTheme(this.isDark ? "light" : "dark");
      this.save();
    },

    setTheme(theme: "dark" | "light") {
      if (this.config.theme === theme) return;
      this.applyTheme(theme);
      this.save();
    },


    mirrorActivePage() {
      mirrorPage(this.activeModule, this.activePage);
    },


    async refreshConfig() {
      try {
        const remote = await api.loadConfig();
        Object.assign(this.config, mergeConfigDeep(structuredClone(defaultConfig), remote));
      } catch {

      }
      this.applyTheme(this.config.theme);
    },

    openSettings(tab?: SettingsTab) {
      if (tab) this.settingsTab = tab;
      this.settingsOpen = true;
    },

    openModuleConfig() {
      if (this.activePage === "config") return;
      this.pageBeforeConfig = this.activePage;
      this.settingsOpen = false;
      this.activePage = "config";
    },

    closeModuleConfig() {
      const pages = this.moduleOf(this.activeModule).pages;
      const back = this.pageBeforeConfig && pages.some((p) => p.id === this.pageBeforeConfig) ? this.pageBeforeConfig : pages[0].id;
      this.pageBeforeConfig = "";
      this.activePage = back;
    },

    selectModule(key: ModuleKey) {
      this.settingsOpen = false;
      this.pageBeforeConfig = "";

      if (this.config.modules?.[key] && this.config.modules[key].enabled === false) return;
      if (this.activeModule === key) return;
      this.activeModule = key;
      this.activePage = this.moduleOf(key).pages[0].id;

      if (key === "skills") this.refreshSkillsStats();
    },
    setPage(id: string) {
      this.settingsOpen = false;
      this.activePage = id;
    },

    go(page: SkillsPageId) {
      this.settingsOpen = false;
      this.activeModule = "skills";
      this.activePage = page;
    },

    openSkillDetail(name: string) {
      this.skillDetailName = name;
      this.settingsOpen = false;
      this.activeModule = "skills";
      this.activePage = "skill-detail";
    },
    showHelp(section = "") {
      this.helpSection = section;
      this.helpOpen = true;
    },

    async setModuleOrder(order: ModuleKey[]) {
      if (order.join() === this.config.moduleOrder.join()) return;
      this.config.moduleOrder = order;
      await this.save();
    },

    async refreshSkillsStats() {
      const conflicts = await api.listConflicts().catch(() => null);
      if (Array.isArray(conflicts)) this.conflictCount = conflicts.length;
    },

    async refreshTools() {
      this.toolMeta = (await api.listTools().catch(() => [])) || [];
    },

    async refreshUpdateStatus() {
      try {
        const st = await api.getUpdateStatus();
        this.updateAvailable = st.status === "available" || st.status === "downloaded";
      } catch {

      }
    },
    toolName(id: string): string {
      const t = this.toolMeta.find((x) => x.id === id);
      return t?.name || id;
    },
    toolIcon(id: string): string {
      const t = this.toolMeta.find((x) => x.id === id);
      return t?.icon || "ph-folder-open";
    },
  },
});
