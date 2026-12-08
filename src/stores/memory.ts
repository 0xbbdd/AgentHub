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
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */

import { defineStore } from "pinia";
import type {
  MemoryStats, MemoryIndexStatus, MemoryStatusEnvelope, MemoryConfigFieldMeta,
  MemoryBeatsRow, MemoryBridgeStatus,
} from "../types";
import * as api from "../api/ipc";
import { useAppStore } from "./app";
import { type ReviewCounts, pickReviewTab } from "./memory-nav";

type MemoryConfigTree = Record<string, any>;

export const useMemoryStore = defineStore("memory", {
  state: () => ({
    loaded: false,
    loadError: "",

    enabled: true,

    root: "",

    config: {} as MemoryConfigTree,
    schema: {} as Record<string, MemoryConfigFieldMeta>,
    diff: [] as { key: string; value: unknown; default: unknown }[],

    stats: null as MemoryStats | null,
    index: null as MemoryIndexStatus | null,
    bridge: { running: false, port: 0 } as MemoryBridgeStatus,

    beats: [] as MemoryBeatsRow[],
    verifiedAgents: 0,
    lastNewId: "",

    configTabHint: "",

    browsePrefilter: "",

    browseViewHint: "",

    reviewTabHint: "",

    reviewCounts: { supersede: 0, classify: 0, dedup: 0 } as ReviewCounts,

    detailDrawerOpen: false,
    detailDrawerId: "",

    indexEvent: null as { running: boolean; done: number; total: number; detail?: string } | null,

    diagnose: null as { consistent: boolean; broken: number; orphan: number; unindexed: number } | null,


    pending: {} as Record<string, number>,

    pendingAt: 0,

    projects: [] as { slug: string; name: string; remotes?: string[]; gitUrl?: string }[],
  }),

  getters: {

    cfg: (s) => (key: string, fallback?: unknown) => {
      let cur: any = s.config;
      for (const seg of key.split(".")) {
        if (cur === null || typeof cur !== "object") return fallback;
        cur = cur[seg];
      }
      return cur === undefined ? fallback : cur;
    },

    realtimeEnabled(s): boolean {
      const v = s.config?.ui?.realtimeRefresh;
      return v !== false;
    },


    indexHealthy(s): boolean {
      const d = s.diagnose;
      if (!d) return false;
      return !!d.consistent && !d.broken && !d.orphan && !d.unindexed;
    },
  },

  actions: {
    async loadAll(force = false) {
      if (this.loaded && !force) return;
      try {
        const env = await api.memoryConfigGet();
        this.config = env.config || {};


        if (this.config?.ui?.defaultTab === "review") this.config.ui.defaultTab = "dashboard";
        this.schema = env.schema || {};
        this.diff = env.diff || [];
        this.root = env.root || "";
        this.loaded = true;
        this.loadError = "";

        try {
          const app = useAppStore();
          const tabs = (this.config?.ui?.tabs as unknown) || [];
          app.memoryTabs = Array.isArray(tabs) ? tabs.filter((x): x is string => typeof x === "string") : [];
        } catch {

        }
      } catch (e) {
        this.loadError = (e as Error).message || "读取配置失败";
      }
      await Promise.all([this.loadStats(), this.loadIndex(), this.loadStatus()]);
      void this.loadProjects();
      void this.refreshPending(true);
      void this.refreshDiagnose();
    },


    async loadProjects() {
      try {
        const p = await api.memoryProjects();
        this.projects = (p.projects || []).map((x) => ({ slug: x.slug, name: x.name, remotes: x.remotes, gitUrl: x.gitUrl }));
      } catch {

      }
    },

    async loadStats() {
      try {
        this.stats = await api.memoryStats();
      } catch {

      }
    },

    async loadIndex() {
      try {
        this.index = await api.memoryIndexStatus();
      } catch {

      }
    },

    async loadStatus() {
      try {
        const st: MemoryStatusEnvelope = await api.memoryStatus();
        this.enabled = st.enabled;
        this.root = st.root || this.root;
        this.bridge = st.bridge;
        this.beats = st.beats || [];
        this.verifiedAgents = st.verifiedAgents || 0;
        if (st.index) this.index = st.index;
      } catch {

      }
    },

    async refreshPending(force = false) {
      const now = Date.now();
      if (!force && now - this.pendingAt < 2000) return;
      this.pendingAt = now;

      const out: Record<string, number> = { ...this.pending };
      try {
        const [supRes, clsRes, dedRes] = await Promise.allSettled([
          api.memoryReviewList("supersede"),
          api.memoryReviewList("classify"),
          api.memoryDedupReviewList(),
        ]);
        const sCount = supRes.status === "fulfilled" ? ((supRes.value as any)?.items?.length || 0) : this.reviewCounts.supersede;
        const cCount = clsRes.status === "fulfilled" ? ((clsRes.value as any)?.items?.length || 0) : this.reviewCounts.classify;
        const dCount = dedRes.status === "fulfilled" ? ((dedRes.value as any)?.items?.length || 0) : this.reviewCounts.dedup;
        this.reviewCounts = { supersede: sCount, classify: cCount, dedup: dCount };
        out.browse = sCount + cCount + dCount;
      } catch {
        out.browse = this.reviewCounts.supersede + this.reviewCounts.classify + this.reviewCounts.dedup;
      }
      try {
        const i = await api.memoryIndexStatus();
        out.index = i.consistent === false ? 1 : 0;
      } catch {

      }
      try {
        const c = await api.memoryConflictsList();
        out.sync = c.conflicts.length;
      } catch {

      }
      this.pending = out;
    },


    async save(entries: Record<string, unknown>, local = false) {
      await api.memoryConfigSave(entries, local);
      await this.loadAll(true);
    },

    async reset(keys?: string[]) {
      await api.memoryConfigReset(keys);
      await this.loadAll(true);
    },

    gotoReview(kind?: "supersede" | "classify" | "dedup") {
      const targetKind = kind || pickReviewTab(this.reviewCounts);
      this.reviewTabHint = targetKind;
      this.browseViewHint = "review";
      try {
        const app = useAppStore();
        if (app.activeModule !== "memory" || app.settingsOpen) app.selectModule("memory");
        app.settingsOpen = false;
        app.pageBeforeConfig = "";
        app.setPage("browse");
      } catch {

      }
    },


    onEvent(p: { type?: string; id?: string; done?: number; total?: number; running?: boolean; detail?: string; port?: number; diagnose?: { consistent: boolean; broken: number; orphan: number; unindexed: number } }) {
      const type = p?.type || "";

      if (type) void this.refreshPending();
      if (type === "memory-new") {
        this.lastNewId = p.id || "";
        void this.loadStats();
        void this.loadIndex();
        return;
      }
      if (type === "config-changed") {
        void this.loadAll(true);
        return;
      }
      if (type === "index") {
        this.indexEvent = { running: !!p.running, done: p.done || 0, total: p.total || 0, detail: p.detail };
        if (!p.running) {
          void this.loadIndex();
          void this.loadStats();

          if (p.diagnose) this.diagnose = { ...p.diagnose };
          else void this.refreshDiagnose();
        }
        return;
      }
      if (type === "bridge") {
        this.bridge = { ...this.bridge, running: true, port: p.port || this.bridge.port };
        return;
      }
      if (type === "deleted" || type === "supersede" || type === "root-changed") {
        void this.loadStats();
        void this.loadIndex();
      }
    },


    async refreshDiagnose() {
      try {
        const d = await api.memoryIndexDiagnose();
        this.diagnose = {
          consistent: !d.diagnose.fts.rebuilt,
          broken: d.graph.broken,
          orphan: d.diagnose.orphanRows.length,
          unindexed: d.diagnose.unindexed.length,
        };
      } catch {
        this.diagnose = null;
      }
    },

    async fixIndex(): Promise<{ ok: boolean; message: string }> {
      try {
        const r = await api.memoryIndexBuild();
        const swept = r.pruned ? `、清掉 ${r.pruned} 条失效索引行` : "";

        const cased = r.caseFixed ? `、大小写归一 ${r.caseFixed} 条` : "";

        if (r.diagnose) this.diagnose = { ...r.diagnose };
        else await this.refreshDiagnose();
        await Promise.all([this.loadStats(), this.loadIndex(), this.loadProjects()]);
        const d = this.diagnose;
        if (!d) return { ok: false, message: `已重算 ${r.files} 个文件${swept}${cased}，但复核诊断失败，请稍后手动刷新确认` };
        if (this.indexHealthy) return { ok: true, message: `已修复：重算 ${r.files} 个文件${swept}${cased}，索引已收敛` };
        return { ok: false, message: `已重算 ${r.files} 个文件${swept}${cased}，仍有差异：孤儿行 ${d.orphan} · 未索引 ${d.unindexed} · 断链 ${d.broken}` };
      } catch (e) {
        return { ok: false, message: (e as Error).message || "修复失败" };
      }
    },


    openDetail(id: string) {
      if (!id) return;
      this.detailDrawerId = id;
      this.detailDrawerOpen = true;
    },

    closeDetail() {
      this.detailDrawerOpen = false;
    },


    async onMemoryUpdated() {
      await Promise.all([this.loadStats(), this.loadIndex(), this.refreshPending(true)]);
    },
  },
});
