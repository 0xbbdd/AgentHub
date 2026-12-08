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

export interface UsageRecord {
  id: string;
  deviceId: string;
  deviceName: string;
  source: string;
  providerId: string;
  modelId: string;
  variant?: string;
  taskType?: string;
  sessionId?: string;
  agent?: string;
  mode?: string;


  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  credits?: number;

  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  status: string;


  costNative?: number;
  costCurrency?: "CNY" | "USD";
  costDisplay?: number;
  priced?: boolean;
}


export type TotalMode = "full" | "compact";


export const TOTAL_MODES: Record<TotalMode, { label: string; desc: string }> = {
  full: { label: "完整口径", desc: "输入 + 输出 + 推理" },
  compact: { label: "简洁口径", desc: "输入 + 输出" },
};


export interface AggregateRow {
  key: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  count: number;
  cost: number;
  unpricedRecords: number;
}


export interface Summary {
  totalTokens: number;
  todayTokens: number;
  cacheHitRate: number;
  todayCacheHitRate: number;
  cacheReadTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheCreationTokens: number;
  todayInputTokens: number;
  todayCacheReadTokens: number;
  recordCount: number;
  todayRecordCount: number;
  totalCost: number;
  todayCost: number;
  monthCost: number;
  monthCostPrev: number;
  unpricedRecords: number;
  unpricedTokens: number;
  unpricedModels: number;
}

export interface DeviceBreakdown {
  deviceId: string;
  deviceName: string;
  isLocal: boolean;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  recordCount: number;
  cost: number;
}


export interface DeviceMeta {
  deviceId: string;
  deviceName: string;
  source: string;
  lastSyncAt: number | null;
  online: boolean;
  totalTokens: number;
  isLocal: boolean;
}


export interface WebDavConfig {
  endpoint: string;
  username: string;
  password: string;
  root: string;
  preset: string;
}


export interface LocalBackupConfig {

  dir: string;
}


export interface SourceConfig {
  source: string;
  enabled: boolean;
  dataDir: string | null;
}


export interface SourceInfo {
  id: string;
  name: string;
  enabled: boolean;

  visible: boolean;
}

export interface SourceVisibility {

  order: string[];

  hidden: string[];

  groupOrder?: Record<string, string[]>;

  initialized: boolean;
}


export interface SourceGroupDef {
  key: string;
  label: string;
  items: string[];
}


export const SOURCE_GROUPS: SourceGroupDef[] = [
  { key: "workbuddy", label: "WorkBuddy", items: ["workbuddy", "workbuddy-ai", "codebuddy"] },
  { key: "trae", label: "Trae", items: ["trae", "trae-cn", "trae-solo", "trae-solo-cn"] },
  { key: "qoder", label: "Qoder", items: ["qoder", "qoder-cn"] },
  { key: "antigravity", label: "Antigravity", items: ["antigravity", "antigravity-ide"] },
];


export const GROUP_PREFIX = "g:";


export function sourceGroupOf(sourceId: string): SourceGroupDef | null {
  return SOURCE_GROUPS.find((g) => g.items.includes(sourceId)) ?? null;
}


export type TopBarItem =
  | { kind: "source"; source: SourceInfo }
  | { kind: "group"; key: string; label: string; children: SourceInfo[] };


export interface ScheduleConfig {
  hourly: boolean;
  hourlyInterval: number;
  daily: boolean;
  dailyTime: string;
  autoStart: boolean;
  minimizeToTray: boolean;
  notifyOnSuccess: boolean;
}


export interface SyncConfig {
  deviceName: string;
  webdav: WebDavConfig;
  localBackup: LocalBackupConfig;
  sources: SourceConfig[];

  sourceVisibility: SourceVisibility;
  schedule: ScheduleConfig;
  totalMode: TotalMode;
  billing: BillingConfig;
}


export interface BillingConfig {
  enabled: boolean;
  displayCurrency: "CNY" | "USD";
  usdToCny: number;
  importProxy: string;
  newApi: NewApiPricingConfig;
  remotePricing: RemotePricingConfig;
}

export interface NewApiPricingConfig {
  enabled: boolean;
  baseUrl: string;
  token: string;
  group: string;
  intervalHours: number;
}


export interface NewApiPricingStatus extends NewApiPricingConfig {
  lastAt: number | null;
  lastHash: string | null;
  lastModels: number | null;
  lastTotal: number | null;
  lastGroup: string | null;
  lastGroupRatio: string | null;
  lastError: string | null;
  lastErrorAt: number | null;
}


export interface NewApiPreviewItem extends ImportPreviewItem {
  overriddenSource?: PriceEntry["source"];
  willApply?: boolean;
}


export interface NewApiPreview {
  ok: boolean;
  message?: string;
  url?: string;
  group?: string;
  groupRatio?: number;
  groups?: string[];
  usableGroups?: Record<string, string>;
  total?: number;
  pricedCount?: number;
  additions: NewApiPreviewItem[];
  changes: NewApiPreviewItem[];
  unchanged: { modelId: string }[];
  unmatched: { modelId: string }[];
  fuzzy: { modelId: string; matchedFrom: string }[];
  skipped: {
    request: string[];
    tiered: string[];
    invalid: string[];
    suspect: { modelId: string; reason: string; inputPerM: number }[];
  };
}


export interface RemotePricingConfig {
  enabled: boolean;
  url: string;
  hashUrl: string;
  intervalHours: number;
}


export interface SyncLog {
  id: number;
  time: number;
  kind: string;
  level: "ok" | "error" | "info" | "warn";
  message: string;
  detail?: string;
}


export type SyncStage = "idle" | "extract" | "package" | "upload" | "download" | "merge" | "done" | "cancelled" | "error";


export interface SyncProgress {
  running: boolean;
  restoring?: boolean;
  stage: SyncStage;
  stageLabel: string;
  percent: number;
  message: string;
  lastSyncAt?: number | null;
  localOnly?: boolean;
  backupOnly?: boolean;
}


export interface BackupInfo {
  ok: boolean;
  message?: string;
  dir: string;
  isDefault: boolean;
  lastBackupAt: number | null;
  archiveExists: boolean;
  archiveSize: number;
}


export interface SourceHealth {
  source: string;
  name: string;
  detected: boolean;
  dataDir: string | null;
  readable: boolean;
  lastSyncAt: number | null;
}


export interface DataDirInfo {
  dataDir: string;
  defaultDataDir: string;
  isCustom: boolean;
}


export interface SetDataDirResult {
  ok: boolean;
  message: string;
  migrated?: boolean;
  dataDir?: string;
  defaultDataDir?: string;
}


export interface PriceEntry {
  id: number;
  providerId: string | null;
  modelId: string;
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
  currency: "CNY" | "USD";
  effectiveFrom: number;
  effectiveTo: number | null;
  updatedAt: number;
  updatedBy: string;
  source: "manual" | "newapi" | "remote" | "builtin";
}


export interface PriceRow extends PriceEntry {
  versions: number;
  sources: PriceEntry["source"][];
  active: boolean;
}


export interface UnpricedModel {
  providerId: string;
  modelId: string;
  records: number;
  tokens: number;
  firstSeen: number;
}


export interface ModelAlias {
  alias: string;
  targetModelId: string;
}


export interface ImportPreviewItem {
  providerId: string | null;
  modelId: string;
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
  currency: "CNY" | "USD";
  prev?: PriceEntry;
}


export interface ImportPreview {
  ok: boolean;
  message?: string;
  sourceName?: string;
  resolvedUrl?: string;
  additions: ImportPreviewItem[];
  changes: ImportPreviewItem[];
  missing: { modelId: string }[];
}
