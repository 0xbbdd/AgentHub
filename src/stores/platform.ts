
import { defineStore } from "pinia";
import {
  getPlatformCapabilities,
  isElectron,
  type PlatformCapabilitySnapshot,
  type PlatformChannelCapability,
  type PlatformCapabilityStatus,
} from "../api/ipc";
import { isWebTransport } from "../api/caps";

export type ChannelCapabilityAction = "inference" | "localImport" | "ideSwitch";

export interface CapabilityState {
  status: PlatformCapabilityStatus;
  reason: string;
}

export const usePlatformStore = defineStore("platform", {
  state: () => ({
    snapshot: null as PlatformCapabilitySnapshot | null,
    loading: false,
    error: "",
  }),
  getters: {
    ready: (s) => !!s.snapshot,
    secureStorage: (s) => s.snapshot?.runtime?.secureStorage || null,
    channel: (s) => (id: string): PlatformChannelCapability | null =>
      (s.snapshot?.channels || []).find((item) => item.id === id) || null,
    source: (s) => (id: string) => (s.snapshot?.sources || []).find((item) => item.id === id) || null,
    feature: (s) => (id: string) => s.snapshot?.features?.[id] || null,
  },
  actions: {
    async load(force = false) {
      if (this.loading || (this.snapshot && !force)) return this.snapshot;

      if (!isElectron() && isWebTransport()) return null;
      this.loading = true;
      this.error = "";
      try {
        this.snapshot = await getPlatformCapabilities();
        return this.snapshot;
      } catch (error) {
        this.error = String((error as Error)?.message || error);
        return this.snapshot;
      } finally {
        this.loading = false;
      }
    },

    capability(channelId: string, action: ChannelCapabilityAction): CapabilityState | null {
      const channel = this.channel(channelId);
      if (!channel) return null;
      const value = channel[action];
      if (!value) return null;
      return { status: value.status, reason: value.reason || "" };
    },


    blocked(channelId: string, action: ChannelCapabilityAction): boolean {
      const cap = this.capability(channelId, action);
      return !!cap && (cap.status === "blocked" || cap.status === "not-applicable");
    },

    reason(channelId: string, action: ChannelCapabilityAction): string {
      return this.capability(channelId, action)?.reason || "";
    },


    warning(channelId: string, action: ChannelCapabilityAction): string {
      const cap = this.capability(channelId, action);
      if (!cap) return "";
      if (cap.status === "compatible") return cap.reason || "当前平台为兼容实现，尚未完成真机验收";
      if (cap.status === "fallback") return cap.reason || "当前平台使用降级替代路径";
      return "";
    },

    sourceBlocked(sourceId: string): boolean {
      const item = this.source(sourceId);
      return !!item && (item.status === "blocked" || item.status === "not-applicable");
    },

    sourceReason(sourceId: string): string {
      return this.source(sourceId)?.reason || "";
    },
  },
});
