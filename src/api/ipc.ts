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
  AppConfig, SkillRow, SkillDetail, Overview, SyncPlan, SyncResult, ConflictItem, ConflictDiff,
  ReportRow, ToolRow, TrashRow, UpdateStatus, ProbeRow, RemoveToolPlan,
  WebDavStatus, RemoteDevice, WebDavLog, HubExtraRow, WatchStatus,
  ProxyGatewayStatus, ProxyKeyRow, ProxyChannelView, ProxyAccount, ProxyStatsOverview, ProxyStatsDetail,
  ProxyStatsAggRow, ProxyStatsKeyRow,
  ProxyUsageRow, ProxyModel, ProxyScanCandidate, ProxyRuleFile, ProxyRoute, ProxyChannelId, ProxyPoolStrategy, ProxyCostTier,
  ProxyCheckinRow, CcSwitchStatus, CcSwitchRegisterResult, CcSwitchAppType, ZcodeDeviceStatusResult, ZcodeClaimModeResult,
  ProxyProvider, ProxyProviderKind, ProxyProviderModel, ProxyProviderTestResult,
  ProxyOpLogList,
  ProxyNetProxyList, ProxyNetProxyItem, ProxyNetProxyTest, ProxyNetProxyMode,
  MemoryRow, MemoryDetail, MemoryStats, MemoryIndexStatus, MemoryTimelineNode, MemoryProjectCard,
  MemoryAgentCard, MemoryAgentVerify, MemoryBridgeStatus, MemoryConfigEnvelope, MemoryStatusEnvelope,
  MemoryToolRow,
} from "../types";

export type {
  AppConfig, SkillRow, SkillDetail, Overview, SyncPlan, SyncResult, ConflictItem, ConflictDiff,
  ReportRow, ToolRow, TrashRow, UpdateStatus, UpdateEvent, ProbeRow, RemoveToolPlan,
  WebDavStatus, RemoteDevice, WebDavLog, WebDavEvent, HubExtraRow, WatchStatus,
  ProxyGatewayStatus, ProxyKeyRow, ProxyChannelView, ProxyAccount, ProxyStatsOverview, ProxyStatsDetail,
  ProxyStatsDim, ProxyStatsAggRow, ProxyStatsKeyRow,
  ProxyUsageRow, ProxyModel, ProxyScanCandidate, ProxyRuleFile, ProxyRoute, ProxyChannelId, ProxyPoolStrategy, ProxyCostTier,
  ProxyAccountStatus, ProxyEvent, ProxyCheckinRow, CcSwitchStatus, CcSwitchRegisterResult,
  ProxyOpLogList, ProxyOpLogRow,
  ProxyNetProxyList, ProxyNetProxyItem, ProxyNetProxyTest, ProxyNetProxyMode,
  MemoryRow, MemoryDetail, MemoryStats, MemoryIndexStatus, MemoryTimelineNode, MemoryProjectCard,
  MemoryAgentCard, MemoryAgentVerify, MemoryBridgeStatus, MemoryConfigEnvelope, MemoryStatusEnvelope,
  MemoryToolRow, MemoryEvent,
} from "../types";

import { denyReason, isWebTransport } from "./caps";
import { subscribeWebEvents } from "./events";
import { remoteActive } from "./remote";
import { webInvoke } from "./web-transport";

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;


declare global {
  interface Window {
    agenthub?: {
      invoke: InvokeFn;
      onUpdateEvent?: (callback: (payload: unknown) => void) => () => void;
    };
  }
}

export function isElectron(): boolean {
  return typeof window !== "undefined" && !!window.agenthub;
}

function toPlain<T>(v: T): T {
  return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

const DEFAULT_TIMEOUT_MS = 45_000;

function invokeWithTimeout<T>(p: Promise<T>, cmd: string, timeoutMs: number): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return p;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`命令 ${cmd} 响应超时（${Math.round(timeoutMs / 1000)}s）：主进程可能正忙或已卡住，请稍后重试；持续出现请重启应用`));
    }, timeoutMs);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}


function unwrapResult<T>(cmd: string, res: unknown): T {
  if (res && typeof res === "object" && (res as { ok?: unknown }).ok === false) {
    const msg = (res as { message?: unknown }).message;
    throw new Error(typeof msg === "string" && msg ? msg : `命令 ${cmd} 执行失败`);
  }
  return res as T;
}


const LOCAL_ONLY_CMDS = new Set([
  "get_platform_capabilities",
  "get_is_portable",
  "get_update_status",
  "check_update",
  "download_update",
  "install_update",
  "clear_update_cache",
  "open_release_page",
  "open_repo_page",
  "remote_targets_list",
  "remote_targets_save",
  "remote_targets_delete",
  "remote_targets_activate",
  "remote_test",
]);

const INFLIGHT_DEDUPE_CMDS = new Set([
  "proxy_status",
  "proxy_pool",
  "proxy_ide_status",
  "proxy_models",
  "skills_side_stats",
  "memory_status",
  "memory_stats",
  "memory_projects",
  "get_platform_capabilities",
]);
const inflightCalls = new Map<string, Promise<unknown>>();

async function call<T>(cmd: string, args?: Record<string, unknown>, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<T> {
  const plainArgs = toPlain(args);
  const dedupeKey = INFLIGHT_DEDUPE_CMDS.has(cmd)
    ? `${remoteActive() && !LOCAL_ONLY_CMDS.has(cmd) ? "R" : "L"}:${cmd}:${plainArgs === undefined ? "" : JSON.stringify(plainArgs)}`
    : "";
  if (dedupeKey) {
    const existing = inflightCalls.get(dedupeKey);
    if (existing) return existing as Promise<T>;
  }
  const run = (async (): Promise<T> => {
    if (isElectron()) {

      if (remoteActive() && !LOCAL_ONLY_CMDS.has(cmd)) {
        const res = await invokeWithTimeout(
          window.agenthub!.invoke("remote_invoke", { cmd, args: plainArgs }),
          cmd,
          timeoutMs + 5_000,
        );
        return unwrapResult<T>(cmd, res);
      }
      const res = await invokeWithTimeout(window.agenthub!.invoke(cmd, plainArgs), cmd, timeoutMs);
      return unwrapResult<T>(cmd, res);
    }

    if (isWebTransport()) {
      const denied = denyReason(cmd);
      if (denied) throw new Error(denied);
      const res = await invokeWithTimeout(webInvoke(cmd, plainArgs), cmd, timeoutMs);
      return unwrapResult<T>(cmd, res);
    }

    const { mock } = await import("./mock");
    return (await mock.invoke(cmd, args)) as T;
  })();
  if (!dedupeKey) return run;
  inflightCalls.set(dedupeKey, run);
  return run.finally(() => {
    if (inflightCalls.get(dedupeKey) === run) inflightCalls.delete(dedupeKey);
  });
}


export const loadConfig = () => call<AppConfig>("load_config");
export const saveConfig = (cfg: AppConfig) =>
  call<{ ok: boolean; message: string }>("save_config", { config: cfg });


export const getAppVersion = () => call<string>("get_app_version");

export type PlatformCapabilityStatus = "supported" | "compatible" | "fallback" | "blocked" | "not-applicable";

export interface PlatformCapabilityItem {
  id: string;
  label: string;
  status: PlatformCapabilityStatus;
  reason: string;
}

export interface PlatformChannelCapability {
  id: string;
  label: string;
  localClient: boolean;
  credentialDependency?: boolean;
  inference: { status: PlatformCapabilityStatus; reason: string };
  localImport: { status: PlatformCapabilityStatus; reason: string } | null;
  ideSwitch: { status: PlatformCapabilityStatus; reason: string } | null;
}

export interface PlatformCapabilitySnapshot {
  schema: number;
  platform: { name: string; arch: string; supported: boolean };
  runtime?: {
    secureStorage: {
      backend: "os-keychain" | "aes-256-gcm" | "plaintext-fallback";
      encrypted: boolean;
      platform: string;
      policy?: {
        failClosed: boolean;
        plaintextAllowed: boolean;
        packaged: boolean;
        envFailClosed?: boolean;
      };
      reason?: string;
    };
    credentialBackend?: {
      command: string;
      path: string;
      available: boolean;
      reason: string;
    };
    desktop?: {
      tray: { available: boolean | null; reason: string };
      globalShortcut: { available: boolean | null; reason: string };
      session: {
        platform: string;
        type: string;
        desktop: string;
        isWayland: boolean;
        globalShortcutHint?: string;
        trayHint?: string;
      };
    };
  } | null;
  features: Record<string, PlatformCapabilityItem>;
  sources: PlatformCapabilityItem[];
  channels: PlatformChannelCapability[];
}


export const getPlatformCapabilities = () => call<PlatformCapabilitySnapshot>("get_platform_capabilities");
export const getDataDir = () => call<string>("get_data_dir");
export const openDataDir = () => call<void>("open_data_dir");

export const browseDir = () => call<{ ok: boolean; canceled?: boolean; path: string | null }>("browse_dir", {}, 0);


export const getIsPortable = () => call<boolean>("get_is_portable");
export const getUpdateStatus = () => call<UpdateStatus>("get_update_status");
export const checkUpdate = () => call<UpdateStatus>("check_update");
export const downloadUpdate = () => call<UpdateStatus>("download_update");
export const installUpdate = () => call<UpdateStatus>("install_update");
export const clearUpdateCache = () => call<UpdateStatus>("clear_update_cache");
export const openReleasePage = () => call<void>("open_release_page");
export const openRepoPage = () => call<void>("open_repo_page");

export function onUpdateEvent(cb: (payload: unknown) => void): (() => void) | undefined {
  if (window.agenthub?.onUpdateEvent) return window.agenthub.onUpdateEvent((payload) => cb(payload));
  if (isWebTransport()) return subscribeWebEvents(cb);
  return undefined;
}

export const webdavSync = () => call<{ ok: boolean; message?: string }>("webdav_sync", {}, 0);
export const webdavCancel = () => call<{ ok: boolean }>("webdav_cancel");
export const webdavStatus = () => call<WebDavStatus>("webdav_status");
export const webdavLogs = () => call<WebDavLog[]>("webdav_logs");
export const webdavDevices = () => call<{ devices: RemoteDevice[]; error?: string }>("webdav_devices");


export interface SharedWebdavConfig {

  type: "webdav" | "s3";
  endpoint: string;
  username: string;

  password: string;

  encryptionPassphrase: string;
  s3: { bucket: string; region: string; pathStyle: boolean };
  roots: { skills: string; usage: string; proxy: string; memory: string };
}
export const webdavSharedGet = () => call<SharedWebdavConfig>("webdav_shared_get");
export const webdavSharedSave = (cfg: SharedWebdavConfig) =>
  call<{ ok: boolean; message: string }>("webdav_shared_save", { config: JSON.parse(JSON.stringify(cfg)) });
export const webdavSharedTest = (cfg: Partial<SharedWebdavConfig>) =>
  call<{ ok: boolean; message: string; latencyMs?: number }>("webdav_shared_test", { config: JSON.parse(JSON.stringify(cfg)) });
export const webdavSharedClear = () => call<{ ok: boolean; message: string }>("webdav_shared_clear");


export const moduleToggle = (module: string, enabled: boolean) =>
  call<{ ok: boolean; message: string }>("module_toggle", { module, enabled });


export interface ProxyPoolSyncStatus {
  running: boolean;
  stage: string;
  stageLabel: string;
  detail: string;
  lastError: string;
  lastSyncAt: number;
  lastSummary: string;

  percent: number;

  channel: string;
  configured: boolean;
  deviceId: string;
  deviceName: string;
}
export const proxyPoolsyncStatus = () => call<ProxyPoolSyncStatus>("proxy_poolsync_status");
export const proxyPoolsyncRun = (channel?: ProxyChannelId | "") =>

  call<{ ok: boolean; message?: string; summary?: string; pulled?: number; added?: number; updated?: number; removed?: number; skipped?: number; uploaded?: boolean }>(
    "proxy_poolsync_run",
    { channel: channel || "" },
    0
  );
export const proxyPoolsyncCancel = () => call<{ ok: boolean }>("proxy_poolsync_cancel");


export const listTools = () => call<ToolRow[]>("list_tools");

export interface SkillsSideStats {
  skillCount: number;
  pendingConflicts: number;
  toolCount: number;
  mountOk: number;
  mountTotal: number;
  tools: { id: string; name: string; dir: string; skillCount: number }[];
}
export const skillsSideStats = () => call<SkillsSideStats>("skills_side_stats");
export const probeAgents = () => call<ProbeRow[]>("probe_agents");
export const removeTool = (id: string, confirm?: boolean) =>
  call<{ ok: boolean; message?: string; builtin?: boolean; mounts?: { skill: string; path: string }[]; sourceCount?: number; openConflicts?: number; unmounted?: number }>("remove_tool", { id, confirm: !!confirm });


export const getOverview = () => call<Overview>("get_overview");
export const listSkills = () => call<SkillRow[]>("list_skills");
export const getSkill = (name: string) => call<SkillDetail | null>("get_skill", { name });


export const syncPlan = () => call<SyncPlan>("sync_plan");
export const syncExecute = (plan: SyncPlan) => call<SyncResult>("sync_execute", { plan: JSON.parse(JSON.stringify(plan)) });
export const listReports = () => call<ReportRow[]>("list_reports");
export const readReport = (file: string) => call<{ content: string }>("read_report", { file });
export const openReport = (file: string) =>
  call<{ ok: boolean }>("open_report", { file }).catch(() => ({ ok: false }));


export const listConflicts = () => call<ConflictItem[]>("list_conflicts");
export const getConflictDiff = (id: string) => call<ConflictDiff | null>("get_conflict_diff", { id });
export const resolveConflict = (id: string, choice: string) => call<{ ok: boolean; message: string }>("resolve_conflict", { id, choice });
export const dismissConflict = (id: string) => call<{ ok: boolean }>("dismiss_conflict", { id });


export const toggleMount = (skill: string, toolId: string, enable: boolean) =>
  call<{ ok: boolean; message: string }>("toggle_mount", { skill, toolId, enable });
export const repairMounts = () => call<{ repaired: number; details: string[] }>("repair_mounts");

export const trashList = () => call<TrashRow[]>("trash_list");
export const trashRestore = (name: string) => call<{ ok: boolean; message?: string; dest?: string }>("trash_restore", { name });
export const trashPurge = () => call<{ purged: number }>("trash_purge");

export const removeSkill = (name: string) => call<{ ok: boolean; message?: string }>("remove_skill", { name });

export const watchStatus = () => call<WatchStatus>("watch_status");
export const adoptHubSkill = (name: string) => call<{ ok: boolean; message?: string; name?: string; mounts?: number }>("adopt_hub_skill", { name });


export const proxyStatus = () => call<ProxyGatewayStatus>("proxy_status");
export const proxyStart = () => call<{ ok: boolean; port?: number; already?: boolean; message?: string }>("proxy_start");
export const proxyStop = () => call<{ ok: boolean }>("proxy_stop");
export const proxyRestart = () => call<{ ok: boolean; port?: number; message?: string }>("proxy_restart");


export const proxyKeysList = () => call<ProxyKeyRow[]>("proxy_keys_list");
export const proxyKeyCreate = (opts: { name: string; route: ProxyRoute; routeOrder?: string; dailyQuota: number; rateLimit?: number }) =>
  call<ProxyKeyRow & { secret: string }>("proxy_key_create", opts as unknown as Record<string, unknown>);
export const proxyKeyUpdate = (id: string, patch: Partial<Pick<ProxyKeyRow, "name" | "route" | "routeOrder" | "dailyQuota" | "rateLimit" | "enabled">>) =>
  call<{ ok: boolean; message?: string }>("proxy_key_update", { id, ...patch });
export const proxyKeyDelete = (id: string) => call<{ ok: boolean; message?: string }>("proxy_key_delete", { id });

export const proxyKeysDeleteBatch = (ids: string[]) =>
  call<{ ok: boolean; removed?: number; missing?: number; message?: string }>("proxy_keys_delete", { ids });


export const proxyPool = () => call<ProxyChannelView[]>("proxy_pool");

export const proxyChannelList = () => call<ProxyChannelView[]>("proxy_channel_list");
export const proxyChannelToggle = (channel: ProxyChannelId | string, enabled: boolean) =>
  call<{ ok: boolean; channel?: string; enabled?: boolean; message?: string }>("proxy_channel_toggle", { channel, enabled });
export const proxyPoolStrategy = (channel: ProxyChannelId, strategy: ProxyPoolStrategy) =>
  call<{ ok: boolean; message?: string }>("proxy_pool_strategy", { channel, strategy });

export const proxyPoolTier = (channel: ProxyChannelId, tier: ProxyCostTier) =>
  call<{ ok: boolean; message?: string }>("proxy_pool_tier", { channel, tier });
export const proxyAccountAdd = (opts: { channel: ProxyChannelId; name?: string; token: string; refreshToken?: string; uid?: string }) =>
  call<{ ok: boolean; id?: string; message?: string }>("proxy_account_add", opts as unknown as Record<string, unknown>);
export const proxyAccountRemove = (id: string) => call<{ ok: boolean; message?: string }>("proxy_account_remove", { id });

export const proxyAccountRemoveBatch = (ids: string[]) =>
  call<{ ok: boolean; removed?: number; missing?: number; message?: string }>("proxy_account_remove_batch", { ids });


export const proxyAccountExportPlain = (ids: string[]) =>
  call<{ ok: boolean; accounts?: Record<string, unknown>[]; missing?: string[]; exportedAt?: number; message?: string }>(
    "proxy_account_export_plain",
    { ids }
  );
export const proxyAccountToggle = (id: string, enabled: boolean) =>
  call<{ ok: boolean; message?: string }>("proxy_account_toggle", { id, enabled });

export const proxyAccountRename = (id: string, name: string) =>
  call<{ ok: boolean; message?: string }>("proxy_account_rename", { id, name });

export const proxyAccountNote = (id: string, note: string) =>
  call<{ ok: boolean; message?: string }>("proxy_account_note", { id, note });

export const proxyAccountCoolOff = (id: string) =>
  call<{ ok: boolean; message?: string; releasedModels?: number }>("proxy_account_cool_off", { id });

export const proxyAccountRefresh = (id: string) =>
  call<{ ok?: boolean; id?: string; credits?: number; expiresAt?: number; message?: string }>("proxy_account_refresh", { id }, 0);

export const proxyCreditsRefreshChannel = (channel: ProxyChannelId) =>
  call<{ ok: boolean; total?: number; failed?: number; results?: { ok: boolean; message?: string; unavailable?: boolean; credits?: number }[] }>(
    "proxy_credits_refresh_channel",
    { channel },
    0
  );


export const proxyCheckinStatus = (channel?: ProxyChannelId | "", accountId?: string) =>
  call<{ ok: boolean; action: string; total: number; okCount: number; rows: ProxyCheckinRow[] }>("proxy_checkin_status", { channel, accountId }, 0);
export const proxyCheckinRun = (opts: { channel?: ProxyChannelId | ""; accountId?: string; action?: "checkin" | "trial" }) =>
  call<{ ok: boolean; action: string; total: number; okCount: number; rows: ProxyCheckinRow[]; message?: string }>("proxy_checkin_run", opts as Record<string, unknown>, 0);

export const proxyCheckinAutoSet = (opts: { channel: ProxyChannelId; enabled: boolean; time: string; jitterMin: number }) =>
  call<{ ok: boolean; channel: ProxyChannelId; enabled: boolean; time: string; jitterMin: number; message?: string }>(
    "proxy_checkin_auto_set",
    opts as unknown as Record<string, unknown>
  );

export const proxyScan = (channel?: ProxyChannelId) => call<ProxyScanCandidate[]>("proxy_scan", { channel });

export const proxyScanImport = (index: number, channel?: ProxyChannelId, file?: string, uid?: string) =>
  call<{ ok: boolean; id?: string; updated?: boolean; message?: string }>("proxy_scan_import", { index, channel, file, uid });


export const proxyOauthBegin = (channel: ProxyChannelId) =>
  call<{ ok: boolean; url?: string; mode?: string; port?: number; userCode?: string; message?: string }>("proxy_oauth_begin", { channel });

export const proxyOauthBeginWithCaptcha = (channel: ProxyChannelId, captchaVerifyParam: string, vendor: "zai" | "google" = "zai") =>
  call<{ ok: boolean; url?: string; mode?: string; port?: number; message?: string }>("proxy_oauth_begin", { channel, captchaVerifyParam, vendor }, 0);

export const proxyAutoclawCaptchaConfig = (channel: ProxyChannelId) =>
  call<{ ok: boolean; enabled?: boolean; region?: string; prefix?: string; sceneId?: string; supplier?: string; message?: string }>("proxy_autoclaw_captcha_config", { channel }, 0);

export const proxyAutoclawSmsSend = (channel: ProxyChannelId, phone: string) =>
  call<{ ok: boolean; deviceId?: string; message?: string }>("proxy_autoclaw_sms_send", { channel, phone }, 0);

export const proxyAutoclawSmsLogin = (channel: ProxyChannelId, phone: string, code: string, deviceId: string) =>
  call<{ ok: boolean; id?: string; uid?: string; updated?: boolean; message?: string }>("proxy_autoclaw_sms_login", { channel, phone, code, deviceId }, 0);

export const proxyLoomySmsSend = (phone: string) =>
  call<{ ok: boolean; msgid?: string; phoneTail?: string; message?: string }>("proxy_loomy_sms_send", { phone }, 0);

export const proxyLoomySmsLogin = (phone: string, code: string, msgid: string) =>
  call<{ ok: boolean; id?: string; uid?: string; message?: string }>("proxy_loomy_sms_login", { phone, code, msgid }, 0);

export const proxyCodeartsWelfarePreview = (accountId = "") =>
  call<{ ok: boolean; rows?: { name: string; ok: boolean; message: string }[]; message?: string }>("proxy_codearts_welfare_preview", { accountId }, 0);
export const proxyOauthCancel = () => call<{ ok: boolean; cancelled?: boolean }>("proxy_oauth_cancel");

export const proxyOauthSubmitCallback = (channel: ProxyChannelId, url: string) =>
  call<{ ok: boolean; message?: string }>("proxy_oauth_submit_callback", { channel, url }, 0);

export const proxyAccountImportJson = (channel: ProxyChannelId, json: string) =>
  call<{ ok: boolean; added?: number; dup?: number; invalid?: number; message?: string }>("proxy_account_import_json", { channel, json });

export const proxyAccountImportFile = (channel: ProxyChannelId) =>
  call<{ ok: boolean; canceled?: boolean; added?: number; dup?: number; invalid?: number; file?: string; message?: string }>("proxy_account_import_file", { channel }, 0);


export const proxyModels = () => call<ProxyModel[]>("proxy_models");
export const proxyModelsSync = (channel: string) =>

  call<{ ok: boolean; channel?: string; count?: number; withRate?: number; message?: string }>("proxy_models_sync", { channel }, 0);

export interface ProxyProviderInput {
  id: string;
  display?: string;
  baseUrl: string;
  kind?: ProxyProviderKind;
  models?: ProxyProviderModel[];
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  enabled?: boolean;
  keys?: { name?: string; key: string }[];
}

export const proxyProviderList = () =>
  call<{ ok: boolean; providers?: ProxyProvider[]; message?: string }>("proxy_provider_list");
export const proxyProviderCreate = (input: ProxyProviderInput) =>
  call<{ ok: boolean; provider?: ProxyProvider; keyIds?: string[]; message?: string }>("proxy_provider_create", input as unknown as Record<string, unknown>);
export const proxyProviderUpdate = (input: Partial<ProxyProviderInput> & { id: string }) =>
  call<{ ok: boolean; provider?: ProxyProvider; message?: string }>("proxy_provider_update", input as unknown as Record<string, unknown>);
export const proxyProviderDelete = (id: string) =>
  call<{ ok: boolean; message?: string }>("proxy_provider_delete", { id });
export const proxyProviderAddKey = (id: string, key: string, name?: string) =>
  call<{ ok: boolean; id?: string; message?: string }>("proxy_provider_add_key", { id, key, name });
export const proxyProviderRemoveKey = (accountId: string) =>
  call<{ ok: boolean; message?: string }>("proxy_provider_remove_key", { accountId });


export const proxyProviderTest = (input: {
  id?: string; accountId?: string; baseUrl: string; key: string; model: string;
  kind?: ProxyProviderKind; extraHeaders?: Record<string, string>; extraBody?: Record<string, unknown>;
}) => call<ProxyProviderTestResult>("proxy_provider_test", input as unknown as Record<string, unknown>);

export const proxyProviderFetchModels = (id: string) =>
  call<{ ok: boolean; models?: string[]; message?: string }>("proxy_provider_fetch_models", { id });


export interface IdeSwitchProbe {
  channel: string;
  clientName: string;
  file: string;
  exe: string;
  running: boolean;
  relaunch: boolean;
  note?: string;
  warning?: string;
}

export const proxyIdeSwitch = (accountId: string, confirmAck?: boolean) =>
  call<{ ok: boolean; channel?: string; file?: string; backup?: string; needConfirm?: boolean; probe?: IdeSwitchProbe; relaunched?: boolean; message?: string }>("proxy_ide_switch", { accountId, confirmAck }, 0);
export const proxyIdeStatus = () => call<{ workbuddyInstalled: boolean; workbuddyAiInstalled?: boolean; traeInstalled?: boolean; raccoonInstalled?: boolean; modelscopeInstalled?: boolean; lobsterInstalled?: boolean; zcodeInstalled?: boolean; qoderInstalled?: boolean; qoderIntlInstalled?: boolean; currentUid: string }>("proxy_ide_status");

export const proxyZcodeSwitchRollback = () =>
  call<{ ok: boolean; message?: string }>("proxy_zcode_switch_rollback");

export const proxyZcodeDeviceStatus = () => call<ZcodeDeviceStatusResult>("proxy_zcode_device_status");

export const proxyZcodeDeviceRepair = (all?: boolean) =>
  call<ZcodeDeviceStatusResult & { repaired: number }>("proxy_zcode_device_repair", { all: !!all });


export const proxyZcodeClaimMode = (accountId: string, confirmAck?: boolean) =>
  call<ZcodeClaimModeResult>("proxy_zcode_claim_mode", { accountId, confirmAck }, 0);

export const proxyZcodeRestoreMid = (confirmAck?: boolean) =>
  call<ZcodeClaimModeResult>("proxy_zcode_restore_mid", { confirmAck }, 0);


export const proxyZcodeSolveCaptcha = (accountId: string) =>
  call<{ ok: boolean; message?: string }>("proxy_zcode_solve_captcha", { accountId }, 150_000);

export const proxyStatsOverview = (opts?: { from?: number; to?: number; granularity?: "auto" | "hour" | "day" }) =>
  call<ProxyStatsOverview>("proxy_stats_overview", opts as Record<string, unknown>);

export const proxyStatsDetail = (opts: {
  from?: number;
  to?: number;
  page?: number;
  pageSize?: number;
  channel?: string;
  keyId?: string;
  key?: string;
  model?: string;
  status?: string;
}) => call<ProxyStatsDetail>("proxy_stats_detail", opts as Record<string, unknown>);
export const proxyStatsCleanup = (days?: number, all?: boolean) =>
  call<{ deleted: number }>("proxy_stats_cleanup", { days, all });
export const proxyRecent = (limit?: number) => call<ProxyUsageRow[]>("proxy_recent", { limit });


export interface ProxyOpLogFilter {

  from?: number | null;
  to?: number | null;
  level?: string;
  op?: string;
  limit?: number;
  offset?: number;
}
export const proxyOpLogList = (filter: ProxyOpLogFilter) => call<ProxyOpLogList>("proxy_oplog_list", filter as Record<string, unknown>);
export const proxyOpLogOps = () => call<string[]>("proxy_oplog_ops");

export const proxyOpLogExport = (filter: Omit<ProxyOpLogFilter, "limit" | "offset">) =>
  call<{ ok: boolean; path?: string; count?: number; message?: string }>("proxy_oplog_export", filter as Record<string, unknown>);
export const proxyRulesList = () => call<ProxyRuleFile[]>("proxy_rules_list");


export interface ProxyNetProxyDraft {

  id?: string;
  name: string;
  protocol: "http" | "socks5";
  host: string;
  port: number;
  username?: string;
  password?: string;
  clearPassword?: boolean;
  enabled?: boolean;
}
export const proxyNetproxyList = () => call<ProxyNetProxyList>("proxy_netproxy_list");
export const proxyNetproxySave = (draft: ProxyNetProxyDraft) =>
  call<{ ok: boolean; item: ProxyNetProxyItem }>("proxy_netproxy_save", draft as unknown as Record<string, unknown>);
export const proxyNetproxyRemove = (id: string) => call<{ ok: boolean }>("proxy_netproxy_remove", { id });
export const proxyNetproxyToggle = (id: string, enabled: boolean) =>
  call<{ ok: boolean; item: ProxyNetProxyItem }>("proxy_netproxy_toggle", { id, enabled });

export const proxyNetproxyTest = (args: { id?: string; draft?: Omit<ProxyNetProxyDraft, "id" | "clearPassword"> }) =>
  call<ProxyNetProxyTest & { ok: boolean }>("proxy_netproxy_test", args as unknown as Record<string, unknown>, 0);
export const proxyNetproxySaveSettings = (args: {
  mode?: ProxyNetProxyMode;
  fixedId?: string;
  testUrl?: string;
  timeoutMs?: number;
}) => call<ProxyNetProxyList>("proxy_netproxy_settings", args as Record<string, unknown>);
export const proxyOpenRulesDir = () => call<{ ok: boolean }>("proxy_open_rules_dir");
export const proxyOpenDataDir = () => call<{ ok: boolean }>("proxy_open_data_dir");
export const proxyVaultStatus = () => call<{ encrypted: boolean; driver: string; dataDir: string }>("proxy_vault_status");


export const proxyCcSwitchStatus = () => call<CcSwitchStatus>("proxy_ccswitch_status");
export const proxyCcSwitchRegister = (opts: { appType: CcSwitchAppType; apiKey: string; model: string; port?: number }) =>
  call<CcSwitchRegisterResult>("proxy_ccswitch_register", opts as unknown as Record<string, unknown>);


export const memoryConfigGet = () => call<MemoryConfigEnvelope>("memory_config_get");
export const memoryConfigSave = (entries: Record<string, unknown>, local = false) =>
  call<{ ok: boolean }>("memory_config_save", { entries, local });
export const memoryConfigReset = (keys?: string[]) => call<{ ok: boolean }>("memory_config_reset", { keys });
export const memoryConfigExport = () => call<{ ok: boolean; json: string }>("memory_config_export");
export const memoryConfigImport = (json: string) => call<{ ok: boolean; applied: number }>("memory_config_import", { json });
export const memoryRootGet = () => call<{ root: string; defaultRoot: string }>("memory_root_get");
export const memoryRootSet = (dir: string, migrate = true) =>
  call<{ ok: boolean; root: string; migrated: boolean }>("memory_root_set", { dir, migrate });
export const memoryStatus = () => call<MemoryStatusEnvelope>("memory_status");
export const memoryToggle = (enabled: boolean) => call<{ ok: boolean; enabled: boolean }>("memory_toggle", { enabled });
export const memoryCostsEstimate = () => call<{ estimates: Record<string, string> }>("memory_costs_estimate");


export const memoryStats = () => call<MemoryStats>("memory_stats");
export const memoryList = (opts: {
  project?: string; agent?: string; layer?: string; type?: string; tag?: string;
  page?: number; pageSize?: number; includeSuperseded?: boolean; starred?: boolean; pinned?: boolean;
  after?: number; before?: number;
}) => call<{ rows: MemoryRow[]; total: number; page: number; pageSize: number }>("memory_list", opts as Record<string, unknown>);
export const memoryGet = (id: string) =>
  call<{ memory: MemoryDetail; related: { id: string; title: string; summary: string }[]; timeline: MemoryTimelineNode[] }>("memory_get", { id });
export const memoryWrite = (input: {
  title?: string; body: string; type?: string; layer?: string; project?: string; agent?: string;
  tags?: string[]; importance?: number; supersedes?: string[]; cwd?: string; session?: string;
}) => call<{ ok: boolean; id: string; path: string; anchor?: string | null; project?: string | null; noop?: boolean; superseded?: string[] }>("memory_write", input as unknown as Record<string, unknown>);
export const memoryUpdate = (id: string, patch: {
  title?: string; body?: string; tags?: string[]; importance?: number; summary?: string; pinned?: boolean; starred?: boolean;
}) => call<{ ok: boolean; id: string }>("memory_update", { id, ...patch });
export const memoryDelete = (id: string, purge = false) => call<{ ok: boolean; id: string }>("memory_delete", { id, purge });
export const memoryPin = (id: string, value: boolean) => call<{ ok: boolean }>("memory_pin", { id, value });
export const memoryStar = (id: string, value: boolean) => call<{ ok: boolean }>("memory_star", { id, value });
export const memoryRecent = (opts?: { project?: string; agent?: string; days?: number; limit?: number }) =>
  call<{ rows: MemoryRow[] }>("memory_recent", opts as Record<string, unknown>);
export const memoryHeatmap = (days = 365) => call<{ days: { day: string; count: number }[] }>("memory_heatmap", { days });
export const memoryTags = () => call<{ tags: { name: string; count: number }[] }>("memory_tags");


export const memoryTrashList = () =>
  call<{ items: { name: string; trashedAt: number; originPath: string; size: number }[] }>("memory_trash_list");
export const memoryTrashRestore = (name: string, dest: string) => call<{ ok: boolean }>("memory_trash_restore", { name, dest });
export const memoryTrashPurge = (days?: number) => call<{ removed: number }>("memory_trash_purge", { days });


export const memoryProjects = () =>
  call<{ projects: MemoryProjectCard[]; general: { count: number; latest: number } }>("memory_projects");
export const memoryProjectDetail = (slug: string) =>
  call<{ project: MemoryProjectCard | null; agents: { agent: string; c: number }[]; files: { path: string; c: number }[] }>("memory_project_detail", { slug });
export const memoryProjectMerge = (from: string, to: string) => call<{ ok: boolean; moved: number }>("memory_project_merge", { from, to });
export const memoryProjectRename = (slug: string, name: string, aliases?: string[]) =>
  call<{ ok: boolean }>("memory_project_rename", { slug, name, aliases });
export const memoryProjectAssign = (ids: string[], slug: string | null) =>
  call<{ ok: boolean; moved: number }>("memory_project_assign", { ids, slug });
export const memoryProjectSuggest = () =>
  call<{ items: { id: string; slug: string; name: string; score: number; candidate: string; memoryId: string; title: string; path: string }[] }>("memory_project_suggest");
export const memoryProjectConfirm = (id: string, slug: string | null) =>
  call<{ ok: boolean; memoryId: string; slug: string | null }>("memory_project_confirm", { id, slug });

export const memoryProjectAttach = (slug: string, dir: string) =>
  call<{ ok: boolean; message?: string; isRepo?: boolean; addedRemotes?: string[]; localPath?: string }>("memory_project_attach", { slug, dir });


export const memoryIndexStatus = () => call<MemoryIndexStatus>("memory_index_status");
export const memoryIndexBuild = () =>
  call<{ ok: boolean; files: number; pruned: number; caseFixed?: number; diagnose?: { consistent: boolean; broken: number; orphan: number; unindexed: number } }>("memory_index_build");
export const memoryIndexRebuild = () => call<{ ok: boolean; files: number; tookMs: number }>("memory_index_rebuild");
export const memoryIndexDiagnose = () =>
  call<{ diagnose: { orphanRows: string[]; unindexed: string[]; fts: { rebuilt: boolean } }; graph: { nodes: number; edges: number; broken: number; isolated: number } }>("memory_index_diagnose");
export const memoryIndexVacuum = () => call<{ ok: boolean; before: number; after: number }>("memory_index_vacuum");
export const memorySearch = (query: string, opts?: {
  project?: string; agent?: string; layer?: string; limit?: number; offset?: number; includeSuperseded?: boolean;
  type?: string; tag?: string; starred?: boolean; pinned?: boolean;
}) => call<{ results: MemoryRow[]; total: number; tookMs: number; text: string }>("memory_search", { query, ...(opts || {}) } as Record<string, unknown>);
export const memorySearchDebug = (query: string, opts?: { project?: string; layer?: string }) =>
  call<{
    tokens: string[]; synonyms: Record<string, string[]>; tookMs: number; total: number;
    results: (MemoryRow & { scoreParts?: Record<string, number> })[]; explain: string;
  }>("memory_search_debug", { query, ...(opts || {}) });
export const memoryTokenEstimate = (texts: string[]) =>
  call<{ per: number[]; total: number; note: string }>("memory_token_estimate", { texts });
export const memoryGraphStats = () =>
  call<{ nodes: number; edges: number; broken: number; isolated: number }>("memory_graph_stats");
export const memoryDigest = (maxLines?: number) =>
  call<{ rows: { project: string | null; title: string; summary: string; created: number; tags: string }[]; counts: { p: string; c: number; latest: number }[]; limit: number; text: string; lines: number }>("memory_digest", { maxLines });
export const memoryTimeline = (args: { id?: string; topic?: string }) =>
  call<{ chain?: MemoryTimelineNode[]; chains?: { root: string; chain: MemoryTimelineNode[] }[]; text: string }>("memory_timeline", args);
export const memorySupersede = (id: string, byId: string, reason?: string) =>
  call<{ ok: boolean; id: string }>("memory_supersede", { id, byId, reason });


export const memoryAgentsList = () =>
  call<{
    agents: MemoryAgentCard[];
    command: { command: string | null; args: string[]; env: Record<string, string>; hostExists: boolean; bridgeExists: boolean };
    bridge: MemoryBridgeStatus;
  }>("memory_agents_list");

export const memoryAgentVerify = (id: string, skipHandshake = false) => call<MemoryAgentVerify>("memory_agent_verify", { id, skipHandshake }, 0);
export const memoryAgentVerifyAll = () => call<MemoryAgentVerify[]>("memory_agent_verify_all", {}, 0);
export const memoryAgentInject = (id: string) =>
  call<{ ok: boolean; steps: { ok: boolean; action: string; file: string; backup?: string | null }[]; configPath: string; instructionPath: string }>("memory_agent_inject", { id });
export const memoryAgentUninject = (id: string) =>
  call<{ ok: boolean; steps: { ok: boolean; action: string; file: string }[] }>("memory_agent_uninject", { id });
export const memoryAgentSnippet = (id: string, format?: string) =>
  call<{
    ok: boolean; json: string; toml: string; yaml: string; cli: string; instruction: string;
    command: { command: string | null; args: string[]; hostExists: boolean; bridgeExists: boolean };
    configPath: string; instructionPath: string; hint: string;
  }>("memory_agent_snippet", { id, format });
export const memoryAgentCustomSave = (entry: { id?: string; name: string; path: string; format?: string; instructionPath?: string }) =>
  call<{ ok: boolean; id: string }>("memory_agent_custom_save", { entry });
export const memoryAgentsTools = () => call<{ tools: MemoryToolRow[] }>("memory_agents_tools");
export const memoryBridgeStatus = () => call<{ bridge: MemoryBridgeStatus; root: string }>("memory_bridge_status");
export const memoryBridgeRestart = () => call<{ ok: boolean; port: number }>("memory_bridge_restart", {}, 0);


export const memoryReportsList = () =>
  call<{ reports: { name: string; size: number; mtime: number }[] }>("memory_reports_list");
export const memoryReportRead = (name: string) => call<{ name: string; content: string }>("memory_report_read", { name });

export const memoryExport = (scope?: string) => call<{ content: string; files: number }>("memory_export", { scope }, 0);
export const memoryExportZip = () => call<{ file: string; files: number; bytes: number }>("memory_export_zip", {}, 0);
export const memoryOpenDir = (rel?: string) => call<{ path: string }>("memory_open_dir", { rel });


export const memoryProviderList = () => call<{ providers: Record<string, unknown>[] }>("memory_provider_list");
export const memoryGatewayList = () =>
  call<{ gateways: { id: string; name: string; baseUrl: string; available: boolean; urlOverride: string; modelCount: number; enabledModelCount: number; fallbackModel: string }[] }>("memory_gateway_list");
export const memoryProviderSave = (input: Record<string, unknown>) =>
  call<{ ok: boolean; id: string }>("memory_provider_save", input as Record<string, unknown>);
export const memoryProviderDelete = (id: string) => call<{ ok: boolean; removedModels: number }>("memory_provider_delete", { id });

export const memoryProviderToggle = (id: string, enabled: boolean) =>
  call<{ ok: boolean; enabled: boolean }>("memory_provider_toggle", { id, enabled });

export const memoryProviderTest = (id: string, modelId?: string) =>
  call<{
    ok: boolean; message?: string;
    l1: { ok: boolean; latencyMs?: number; status?: number; message?: string };
    l2: { ok: boolean; models?: number; message?: string };
    l3: { ok: boolean; status?: number; message?: string };
    suggestion: { apiFormat: string; reason: string } | null;
  }>("memory_provider_test", { id, modelId }, 0);
export const memoryProviderFetchModels = (id: string) =>
  call<{ ok: boolean; models: { id: string; tags: string[]; reasoning: { enabled: boolean; effort: string }; caps: Record<string, unknown> }[]; message?: string }>("memory_provider_fetch_models", { id }, 0);
export const memoryProviderQuirks = (id?: string) => call<{ memo: Record<string, unknown>; log: unknown[] }>("memory_provider_quirks", { id });
export const memoryModelList = (providerId?: string) =>
  call<{ models: Record<string, unknown>[] }>("memory_model_list", { providerId });
export const memoryModelSave = (input: Record<string, unknown>) => call<{ ok: boolean; id: string }>("memory_model_save", input as Record<string, unknown>);
export const memoryModelDelete = (id: string) => call<{ ok: boolean }>("memory_model_delete", { id });
export const memoryModelToggle = (id: string, enabled: boolean) => call<{ ok: boolean; enabled: boolean }>("memory_model_toggle", { id, enabled });
export const memoryModelBatch = (ids: string[], op: "enable" | "disable" | "setTags" | "setEffort", value?: unknown) =>
  call<{ ok: boolean; changed: number }>("memory_model_batch", { ids, op, value });
export const memoryModelProbe = (id: string) => call<{ ok: boolean; caps: Record<string, unknown> }>("memory_model_probe", { id });
export const memoryLlmSources = () =>
  call<{ order: string[]; tagDefs: string[]; sources: { key: string; available: boolean; detail: string }[]; routing: unknown[]; taskEffort: Record<string, string>; degrade: Record<string, unknown> }>("memory_llm_sources");
export const memoryLlmSourcesSave = (payload: { order?: string[]; routing?: unknown[]; taskEffort?: Record<string, string>; tagDefs?: string[]; degrade?: Record<string, unknown> }) =>
  call<{ ok: boolean }>("memory_llm_sources_save", payload as Record<string, unknown>);
export const memoryLlmRouting = () =>
  call<{ routing: { task: string; tags: string[]; effort: string; providerId?: string; modelId?: string; chain: { providerId: string; providerName: string; modelId: string; priority: number; source: string }[] }[] }>("memory_llm_routing");
export const memoryLlmRoutingSave = (payload: { routing?: unknown[] }) => call<{ ok: boolean }>("memory_llm_routing_save", payload as Record<string, unknown>);
export const memoryLlmTestCall = (providerId: string, modelId?: string, effort?: string) =>

  call<{ ok: boolean; latencyMs?: number; text?: string; providerId?: string; modelId?: string; effort?: string; usage?: { input: number; output: number }; message?: string; tried?: string[] }>("memory_llm_test_call", { providerId, modelId, effort }, 0);
export const memoryLlmUsage = (days?: number) =>
  call<{ usage: { provider: string; model: string; task: string; calls: number; tokensIn: number; tokensOut: number; successRate: number }[]; today: { tokens: number; calls: number } }>("memory_llm_usage", { days });


export const memoryAutoStatus = () => call<Record<string, unknown>>("memory_auto_status");
export const memoryAutoTimeline = (limit?: number) => call<{ entries: Record<string, unknown>[] }>("memory_auto_timeline", { limit });
export const memoryAutoTaskRun = (id: string) =>

  call<{ ok: boolean; queued?: boolean; started?: boolean; task?: string; tokens?: number; detail?: string; ms?: number; message?: string }>("memory_auto_task_run", { id }, 0);
export const memoryAutoTaskSave = (id: string, patch: Record<string, unknown>) => call<{ ok: boolean }>("memory_auto_task_save", { id, patch });
export const memoryAutoPause = (opts: { until?: number; resume?: boolean }) => call<Record<string, unknown>>("memory_auto_pause", opts as Record<string, unknown>);
export const memoryAutoCancel = () => call<{ ok: boolean }>("memory_auto_cancel");
export const memoryAutoCost = () => call<Record<string, unknown>>("memory_auto_cost");
export const memoryAutoReport = () => call<{ ok: boolean; file: string }>("memory_auto_report", {}, 0);


export const memoryDistillRun = (opts?: { project?: string }) =>

  call<{ processed: number; updated: number; tokens: number; detail: string; report?: string }>("memory_distill_run", opts as Record<string, unknown>, 0);
export const memoryProfileGet = () =>
  call<{ sections: { name: string; path: string; text: string; exists: boolean }[]; history: { name: string; mtime: number }[]; lastAt: number }>("memory_profile_get");
export const memoryProfileGenerate = () =>

  call<{ processed: number; updated: number; tokens: number; detail: string; report?: string }>("memory_profile_generate", {}, 0);
export const memoryProfileSave = (name: string, text: string) => call<{ ok: boolean }>("memory_profile_save", { name, text });
export const memoryReviewList = (kind: "supersede" | "classify" | "dedup" | "supersede-done") =>
  call<{ items: { id: string; kind: string; payload: Record<string, any>; created: number }[] }>("memory_review_list", { kind });
export const memoryReviewResolve = (id: string, action: "confirm" | "dismiss" | "merge" | "assign" | "newProject" | "general", payload?: Record<string, unknown>) =>

  call<{ ok: boolean; stale?: boolean; message?: string }>("memory_review_resolve", { id, action, payload });


export const memorySyncStatus = () =>
  call<{ running: boolean; stage: string; stageLabel: string; percent: number; detail: string; lastSyncAt: number; conflicts: number; tombstones: number; configured: boolean }>("memory_sync_status");
export const memorySyncRun = () =>

  call<{ ok: boolean; uploaded?: number; downloaded?: number; conflicts?: number; merged?: number; message?: string; cancelled?: boolean }>("memory_sync_run", {}, 0);
export const memorySyncCancel = () => call<{ ok: boolean; message?: string }>("memory_sync_cancel");
export const memorySyncLogs = (limit?: number) => call<{ logs: { at: number; stage: string; detail: string }[] }>("memory_sync_logs", { limit });
export const memoryConflictsList = () => call<{ conflicts: Record<string, unknown>[] }>("memory_conflicts_list");
export const memoryConflictsDiff = (index: number) =>
  call<{ ok: boolean; path: string; note: string; localText: string; remoteText: string; local?: { size: number; mtime: number; hash: string } | null; remote?: { size: number; mtime: number; hash: string } | null }>("memory_conflicts_diff", { index });
export const memoryConflictsResolve = (index: number, decision: "keepLocal" | "keepRemote" | "keepBoth" | "merge", mergedText?: string) =>
  call<{ ok: boolean; message?: string }>("memory_conflicts_resolve", { index, decision, mergedText });

export const memoryConflictsResolveRecommended = (items: { path: string; decision: "keepLocal" | "keepRemote" }[]) =>
  call<{ ok: boolean; total: number; resolved: number; paths: string[]; failed: { path: string; message: string }[] }>(
    "memory_conflicts_resolve_recommended",
    { items },
  );
export const memorySyncDevices = () => call<{ devices: { deviceId: string; name?: string; lastSyncAt?: number; count?: number }[]; deviceId: string }>("memory_sync_devices");
export const memorySyncPacks = () => call<{ packs: { at: number; bytes: number; files: number; dir: string }[] }>("memory_sync_packs");


export const memoryDedupStatus = () =>
  call<{ total: number; pending: number; done: number; merged: number; queued: number; dedupRate: number; learnedPairs: number; tokensUsed: number; layerCounts: { l1: number; learned: number }; autoDeleteDisabled: boolean }>("memory_dedup_status");
export const memoryDedupScan = (useModel = true) =>

  call<{ scanned: number; merged: number; queued: number; acted: number; tokens: number }>("memory_dedup_scan", { useModel }, 0);
export const memoryDedupReviewList = () => call<{ items: { id: string; payload: Record<string, any> }[] }>("memory_dedup_review_list");
export const memoryDedupReviewResolve = (id: string, action: "adoptNew" | "keepOld" | "keepBoth" | "merge" | "dismiss", payload?: Record<string, unknown>) =>
  call<{ ok: boolean; stale?: boolean; message?: string }>("memory_dedup_review_resolve", { id, action, payload });
export const memoryDedupPairsGet = () => call<{ pairs: { a: string; b: string; aTitle: string; bTitle: string }[] }>("memory_dedup_pairs_get");
export const memoryDedupPairsClear = (pair?: string) => call<{ ok: boolean }>("memory_dedup_pairs_clear", { pair });
export const memoryDedupLayerToggle = (layer: "l1" | "l2" | "l4", enabled: boolean) => call<{ ok: boolean }>("memory_dedup_layer_toggle", { layer, enabled });


export const memoryImportSources = () =>
  call<{ sources: Record<string, unknown>[]; importDir: string }>("memory_import_sources");
export const memoryImportSourceSave = (list: { id: string; name: string; kind: string; path: string; enabled: boolean; table?: string }[]) =>
  call<{ ok: boolean; sources: Record<string, unknown>[] }>("memory_import_source_save", { list });
export const memoryImportSourceDetect = (id: string, path?: string) =>

  call<{ detect: Record<string, unknown> }>("memory_import_source_detect", { id, path }, 0);
export const memoryImportPreview = (opts?: { sourceIds?: string[]; limit?: number }) =>

  call<Record<string, unknown>>("memory_import_preview", opts as Record<string, unknown>, 0);
export const memoryImportApply = (opts?: { sourceIds?: string[] }) =>

  call<{ ok: boolean; created: number; merged: number; skipped: number; sensitive: number; failed: number; report?: string; verify?: Record<string, unknown>; message?: string }>("memory_import_apply", opts as Record<string, unknown>, 0);
export const memoryImportCancel = () => call<{ ok: boolean; message?: string }>("memory_import_cancel");
export const memoryImportProgress = () =>
  call<{ phase: string; done: number; total: number; created: number; merged: number; skipped: number; sensitive: number; running: boolean }>("memory_import_progress");
export const memoryImportReport = () => call<{ ok: boolean; files: string[]; content: string }>("memory_import_report");
export const memoryImportCursorsGet = () => call<{ ok: boolean; cursors: Record<string, unknown>; file: string }>("memory_import_cursors_get");
export const memoryImportCursorsReset = (id?: string) => call<{ ok: boolean; cursors: Record<string, unknown> }>("memory_import_cursors_reset", { id });
export const memoryImportMapSave = (id: string, mapping: { table?: string }) => call<{ ok: boolean; sources: Record<string, unknown>[] }>("memory_import_map_save", { id, mapping });

type RemoteTargetsResult = { activeId: string; targets: import("../types").RemoteTarget[] };
export const remoteTargetsList = () => call<RemoteTargetsResult>("remote_targets_list");
export const remoteTargetsSave = (p: { id?: string; alias: string; baseUrl: string; token: string }) =>
  call<RemoteTargetsResult>("remote_targets_save", p as unknown as Record<string, unknown>);
export const remoteTargetsDelete = (id: string) => call<RemoteTargetsResult>("remote_targets_delete", { id });
export const remoteTargetsActivate = (id: string) => call<RemoteTargetsResult>("remote_targets_activate", { id });
export const remoteTest = (p: { id?: string; baseUrl?: string; token?: string }) =>
  call<import("../types").RemoteTestResult>("remote_test", p as unknown as Record<string, unknown>, 15000);
