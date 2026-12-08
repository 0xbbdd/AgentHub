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

import type {
  SyncConfig, Summary, DeviceMeta, DeviceBreakdown, SyncLog, SyncProgress, SourceHealth, SourceInfo, UsageRecord, TotalMode, AggregateRow,
  PriceEntry, PriceRow, UnpricedModel, ImportPreview, ImportPreviewItem, RemotePricingConfig, ModelAlias,
  NewApiPricingStatus, NewApiPreview, NewApiPreviewItem,
  DataDirInfo, SetDataDirResult, BackupInfo,
} from "../types/sync";
type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;


declare global {
  interface Window {
    agenthub?: {
      invoke: InvokeFn;
      onUpdateEvent?: (callback: (payload: unknown) => void) => () => void;
    };
  }
}

function isElectron(): boolean {
  return typeof window !== "undefined" && !!window.agenthub;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isElectron()) {
    return (await window.agenthub!.invoke(cmd, args)) as T;
  }

  const { mock } = await import("./sync-mock");
  return (await mock.invoke(cmd, args)) as T;
}


export const loadConfig = () => call<SyncConfig>("sync_load_config");
export const saveConfig = (cfg: SyncConfig) => call<{ ok: boolean; message: string }>("sync_save_config", { config: JSON.parse(JSON.stringify(cfg)) });

export const listSources = () => call<SourceInfo[]>("list_sources");
export const detectSource = (source: string) => call<{ ok: boolean; path: string | null; deviceId: string | null }>("detect_source", { source });
export const healthSource = () => call<SourceHealth[]>("health_source");


export const getSummary = (mode: TotalMode, deviceId?: string | null, source?: string | null) => call<Summary>("get_summary", { mode, deviceId, source });
export const getDevices = (mode: TotalMode, source?: string | null) => call<DeviceMeta[]>("get_devices", { mode, source });
export const getDeviceBreakdowns = (mode: TotalMode, deviceId?: string | null, source?: string | null) => call<DeviceBreakdown[]>("get_device_breakdowns", { mode, deviceId, source });

export const getTrend = (mode: TotalMode, days: number, deviceId?: string | null, source?: string | null, day?: string | null) =>
  call<{ date: string; total: number; cost: number; inputTokens: number; cacheReadTokens: number; cacheHitRate: number; models?: Record<string, number> }[]>("get_trend", { mode, days, deviceId, source, day });

export const getHeatmap = (mode: TotalMode, start: string, end: string, deviceId?: string | null, source?: string | null) => call<{ date: string; total: number; cost?: number; inputTokens?: number; cacheReadTokens?: number; callCount?: number }[]>("get_heatmap", { mode, start, end, deviceId, source });
export const getAggregate = (mode: TotalMode, dim: "model" | "provider" | "device" | "source", from: number | null, to: number | null, source?: string | null) =>
  call<AggregateRow[]>("get_aggregate", { mode, dim, from, to, source });

export const getDimensions = (dim: "model" | "provider" | "source", source?: string | null) =>
  call<string[]>("get_dimensions", { dim, source });
export const getRecords = (filter: {
  from: number | null; to: number | null; deviceId: string | null; source: string | null;
  model: string | null; provider: string | null; status: string | null; limit: number; offset: number;
}) => call<{ records: UsageRecord[]; total: number }>("get_records", filter);

export const startSync = (opts?: { mode: "backup" }) => call<{ ok: false; message: string } | null>("start_sync", opts ? { mode: opts.mode } : undefined);
export const cancelSync = () => call<void>("cancel_sync");
export const getSyncProgress = () => call<SyncProgress>("get_sync_progress");
export const getSyncLogs = (args: { limit: number; offset: number; kind?: string | null; level?: string | null }) =>
  call<{ total: number; rows: SyncLog[] }>("get_sync_logs", args);
export const clearSyncLogs = () => call<void>("clear_sync_logs");


export const getBackupInfo = () => call<BackupInfo>("get_backup_info");
export const browseBackupFile = () => call<{ ok: boolean; canceled?: boolean; path: string | null }>("browse_backup_file");

export const restoreBackup = (path: string) => call<{ ok: boolean; message: string; restoredConfig?: boolean }>("restore_backup", { path });

export interface ExportFilter {
  from: number | null;
  to: number | null;
  deviceId: string | null;
  source: string | null;
  model: string | null;
  provider: string | null;
  status: string | null;
}
export const exportData = (format: "csv" | "json", filter?: ExportFilter | null) =>
  call<{ ok: boolean; path: string | null; message: string }>("export_data", { format, filter: filter ?? null });


export const deleteDevice = (deviceId: string) =>
  call<{ ok: boolean; message: string }>("delete_device", { deviceId });


export const getPrices = () => call<PriceRow[]>("get_prices");
export const getPriceVersions = (providerId: string | null, modelId: string) =>
  call<PriceEntry[]>("get_price_versions", { providerId, modelId });
export const savePrice = (price: Partial<PriceEntry>) =>
  call<{ ok: boolean; message: string }>("save_price", { price });
export const deleteModelPrices = (providerId: string | null, modelId: string) =>
  call<{ ok: boolean; message: string }>("delete_model_prices", { providerId, modelId });
export const getUnpricedModels = () => call<UnpricedModel[]>("get_unpriced_models");
export const listAliases = () => call<ModelAlias[]>("list_aliases");
export const addAlias = (alias: string, targetModelId: string) =>
  call<{ ok: boolean; message: string }>("add_alias", { alias, targetModelId });
export const removeAlias = (alias: string) => call<{ ok: boolean; message: string }>("remove_alias", { alias });
export const importPricesPreview = (source: "litellm" | "openrouter") =>
  call<ImportPreview>("import_prices_preview", { source });
export const importPricesApply = (items: ImportPreviewItem[], effectiveFrom: number) =>
  call<{ ok: boolean; message: string }>("import_prices_apply", { items, effectiveFrom });
export const pullRemotePricing = (force = false) =>
  call<{ ok: boolean; message: string }>("pull_remote_pricing", { force });
export const getRemotePricingStatus = () =>
  call<RemotePricingConfig & { lastAt: number | null; lastHash: string | null; lastModels: number | null }>("get_remote_pricing_status");


export const pullNewApiPricing = (force = false) =>
  call<{ ok: boolean; message: string }>("pull_newapi_pricing", { force });
export const getNewApiPricingStatus = () => call<NewApiPricingStatus>("get_newapi_pricing_status");
export const previewNewApiPricing = () => call<NewApiPreview>("preview_newapi_pricing");
export const applyNewApiPricing = (items: NewApiPreviewItem[]) =>
  call<{ ok: boolean; message: string }>("apply_newapi_pricing", { items });


export const openDataDir = () => call<void>("sync_open_data_dir");
export const getDataDir = () => call<string>("sync_get_data_dir");
export const getDataDirInfo = () => call<DataDirInfo>("get_data_dir_info");
export const browseDataDir = () => call<{ ok: boolean; canceled?: boolean; path: string | null }>("browse_data_dir");
export const setDataDir = (path: string, migrate: boolean) => call<SetDataDirResult>("set_data_dir", { path, migrate });
export const resetDataDir = () => call<SetDataDirResult>("reset_data_dir");
export const resetLocalCache = () => call<{ ok: boolean; message: string }>("reset_local_cache");
