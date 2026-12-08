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
import type { DeviceBreakdown, DeviceMeta, Summary, UsageRecord } from "../types/sync";
import * as api from "../api/sync";
import { useSyncStore } from "./sync";


export interface HeatmapRow {
  date: string;
  total: number;
  cost?: number;
  inputTokens?: number;
  cacheReadTokens?: number;
  callCount?: number;
}

let trendRequestId = 0;
let overviewRequestId = 0;
let recordsRequestId = 0;


export function localDayKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

let dayTicker = 0;
let lastDayKey = "";

export const useUsageStore = defineStore("usage", {
  state: () => ({
    summary: null as Summary | null,
    devices: [] as DeviceMeta[],
    deviceBreakdowns: [] as DeviceBreakdown[],
    trend: [] as { date: string; total: number; models?: Record<string, number>; cacheHitRate?: number }[],
    heatmap: [] as HeatmapRow[],
    records: [] as UsageRecord[],
    recordsTotal: 0,
    loading: false,
    loadError: "",
    recordsError: "",
    trendDays: 7,
    trendDay: null as string | null,
    selectedDeviceId: null as string | null,
  }),
  getters: {
    selectedDevice: (s) => (s.selectedDeviceId ? s.devices.find((d) => d.deviceId === s.selectedDeviceId) : undefined),
    isFiltered: (s) => s.selectedDeviceId !== null,
  },
  actions: {
    resetOverview() {
      overviewRequestId++;
      trendRequestId++;
      this.summary = null;
      this.devices = [];
      this.deviceBreakdowns = [];
      this.trend = [];
      this.trendDay = null;
      this.heatmap = [];
      this.selectedDeviceId = null;
      this.loadError = "";
      this.loading = false;
    },

    refreshQuietly() {
      if (this.loading) return;
      void this.loadOverview();
    },

    startDayWatcher() {
      if (dayTicker) return;
      const check = () => {
        const today = localDayKey();
        if (!lastDayKey) { lastDayKey = today; return; }
        if (today === lastDayKey) return;
        lastDayKey = today;
        if (this.summary) this.refreshQuietly();
      };
      check();
      dayTicker = window.setInterval(check, 60000);
      window.addEventListener("focus", check);
    },
    async loadOverview() {
      const app = useSyncStore();
      const mode = app.totalMode;
      const deviceId = this.selectedDeviceId;
      const source = app.querySource;
      const requestId = ++overviewRequestId;
      const trendDaysAtCall = this.trendDays;
      const trendDayAtCall = this.trendDay;
      this.loading = true;
      try {

        const now = new Date();
        const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const start = new Date(end);
        start.setDate(start.getDate() - 364);
        const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        const [summary, devices, deviceBreakdowns, trend, heatmap] = await Promise.all([
          api.getSummary(mode, deviceId, source),
          api.getDevices(mode, source),
          api.getDeviceBreakdowns(mode, deviceId, source),
          api.getTrend(mode, this.trendDays, deviceId, source, this.trendDay),
          api.getHeatmap(mode, fmt(start), fmt(end), deviceId, source),
        ]);
        if (requestId !== overviewRequestId) return;
        this.summary = summary;
        this.devices = devices;
        this.deviceBreakdowns = deviceBreakdowns;


        if (trendDaysAtCall === this.trendDays && trendDayAtCall === this.trendDay) this.trend = trend;
        this.heatmap = heatmap;
        this.loadError = "";
      } catch (e) {

        if (requestId === overviewRequestId) this.loadError = e instanceof Error ? e.message : "总览数据加载失败";
      } finally {
        if (requestId === overviewRequestId) this.loading = false;
      }
    },
    async selectDevice(deviceId: string | null) {

      this.selectedDeviceId = deviceId;
      await this.loadOverview();
    },

    async refreshDevices() {
      const app = useSyncStore();
      try {
        this.devices = await api.getDevices(app.totalMode, app.querySource);
      } catch {

      }
    },
    async loadTrend(days: number) {
      const app = useSyncStore();
      this.trendDays = days;
      const requestId = ++trendRequestId;
      try {
        const next = await api.getTrend(app.totalMode, days, this.selectedDeviceId, app.querySource, this.trendDay);
        if (requestId === trendRequestId) {
          this.trend = next;
          this.loadError = "";
        }
      } catch (e) {

        if (requestId === trendRequestId) this.loadError = e instanceof Error ? e.message : "趋势数据加载失败";
      }
    },

    async setTrendDay(date: string | null) {
      this.trendDay = date;
      if (!date) this.trendDays = 7;
      await this.loadTrend(date ? 1 : this.trendDays);
    },
    async loadRecords(filter: Parameters<typeof api.getRecords>[0]) {

      const requestId = ++recordsRequestId;
      try {
        const res = await api.getRecords(filter);
        if (requestId !== recordsRequestId) return;
        this.records = res.records;
        this.recordsTotal = res.total;
        this.recordsError = "";
      } catch (e) {
        if (requestId === recordsRequestId) this.recordsError = e instanceof Error ? e.message : "明细数据加载失败";
      }
    },
  },
});
