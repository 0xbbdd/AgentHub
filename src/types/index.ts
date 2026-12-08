/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-21
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */


export type ModuleKey = "skills" | "sync" | "proxy" | "memory";
export type Theme = "dark" | "light";

export interface PageDef {
  id: string;
  name: string;

  badge?: string;
}

export interface ModuleDef {
  key: ModuleKey;
  name: string;
  pages: PageDef[];
}

export type HealthIssue = { level: "warn" | "bad"; text: string };

export type SkillSource = { tool: string; originalName?: string; name?: string; dir?: string; firstSeen?: string; origin?: string };

export type SkillMount = {
  tool: string;
  name: string;
  path: string;
  type: "junction" | "symlink" | "copy";
  enabled: boolean;
};

export type SkillRow = {
  name: string;
  skillName: string;
  description: string;
  version: string;
  treeHash: string;
  health: HealthIssue[];
  sources: SkillSource[];
  inManifest: boolean;
  mounts: SkillMount[];
  mtimeMs: number;

  origin?: "user" | "system" | "hub-extra";
};


export type HubExtraRow = {
  name: string;
  isLink: boolean;
  hasSkillMd: boolean;
  mtimeMs: number;
  health: HealthIssue[];
};

export type Overview = {
  hubDir: string;
  skillCount: number;
  manifestCount: number;
  sourceCount: number;
  l1Merged: number;
  l2Conflicts: number;
  tools: { id: string; name: string; dir: string; skillCount: number; mountCount: number }[];
  mountHealth: { skill: string; tool: string; name: string; path: string; type: string; enabled: boolean; isLink: boolean; valid: boolean }[];
  orphans: OrphanRow[];
  pendingConflicts: ConflictItem[];
  recentReports: ReportRow[];
  trashCount: number;
  hubExtra: HubExtraRow[];
};

export type ReportRow = { file: string; path: string; mtimeMs: number };

export type SyncAction = {
  type: "import" | "mount" | "skip" | "error" | "conflict";
  skill: string;
  mountName?: string;
  toolId?: string;
  parentDir?: string;
  dir?: string;
  replaceReal?: boolean;
  note: string;
  sources?: { tool: string; name: string; dir: string }[];
};

export type SyncPlan = {
  mode: "junction" | "copy";
  actions: SyncAction[];
  conflicts: ConflictItem[];
  orphans: OrphanRow[];
  dedup: { duplicates: { kept: { name: string; tool: string }; removed: { name: string; tool: string }; rule: string; basis: string }[]; hints: { a: string; b: string; sim: number }[] };
  scannedSummary: { id: string; name: string; dir: string; skillCount: number; mountCount: number }[];
};

export type SyncResult = {
  mode: string;
  summary: { imported: number; merged: number; conflicts: number; skipped: number; mounted: number; repaired: number; cleaned: number };
  imports: { name: string; sources: string; action: string; path: string }[];
  merges: { kept: string; removed: string; basis: string }[];
  conflicts: { title: string; detail: string }[];
  mounts: { skill: string; dir: string; action: string; outcome: string }[];
  manifestDiff: string[];
  reportFile: string;
};

export type ConflictItem = {
  id: string;
  kind: "content" | "diff-link" | "norm" | "remote";
  skill?: string;
  toolId?: string;
  dir?: string;
  title: string;
  detail: string;
  a?: string;
  b?: string;
  localHash?: string;
  remoteHash?: string;
  at: string;
  resolved?: { at: string; choice: string };
};

export type ConflictDiff = {
  item: ConflictItem;
  left: { label: string; path: string; md: string };
  right: { label: string; path: string; md: string };

  link?: {
    linkPath: string;
    target: string;
    resolved: string | null;
    isLink: boolean;
    resolves: boolean;
    hasSkillMd: boolean;
    centralPath: string;
    centralExists: boolean;
    sameAsCentral: boolean;
    targetInsideHub: boolean;
  };
};

export type ToolRow = {
  id: string;
  name: string;
  icon: string;
  builtin: boolean;
  deletable: boolean;
  enabled: boolean;
  dir: string | null;
  candidatePaths: string[];
};


export type ProbeRow = { suggestId: string; name: string; icon: string; hitDirs: string[]; skillCount: number };


export type RemoveToolPlan = {
  builtin: boolean;
  mounts: { skill: string; path: string }[];
  sourceCount: number;
  openConflicts: number;
};


export type OrphanRow = { name: string; tool: string; dir: string; mtimeMs?: number };

export type TrashRow = { name: string; path: string; trashedAt: number; sizeBytes: number };


export type WatchStatus = { intervalSeconds: number; lastScanAt: number };

export type SkillDetail = {
  manifest: {
    name: string;
    version: string;
    description: string;
    treeHash: string;
    skillName: string;
    sources: SkillSource[];
    mounts: SkillMount[];
    mergeHistory: { at: string; action: string; detail: string }[];
    health?: HealthIssue[];
  } | null;
  dir: string;
  health: HealthIssue[];
  skillMd: string;

  sources?: SkillSource[];
};

export type WebDavStatus = {
  running: boolean;
  configured: boolean;
  deviceId: string;
  deviceName: string;
  lastSyncAt: string;
  stage: "idle" | "connect" | "pull" | "download" | "upload" | "push" | "done" | "cancelled" | "error";
  stageLabel: string;
  detail: string;
  pct?: number;
  lastError: string;
};

export type RemoteDevice = { id: string; name: string; appVersion: string; lastSyncAt: string; self: boolean };

export type WebDavLog = { at: string; text: string };

export type WebDavEvent = { event: "webdav"; stage: string; detail: string; pct?: number; running: boolean };

export type SettingsTab = "general" | "webdav" | "data" | "timing";

export const SETTINGS_TABS: { key: SettingsTab; name: string; icon: string; desc: string }[] = [
  { key: "general", name: "通用", icon: "ph-sliders-horizontal", desc: "外观 · 模块顺序 · 更新" },
  { key: "webdav", name: "WebDAV 同步", icon: "ph-cloud", desc: "统一服务器 · 号池同步" },
  { key: "timing", name: "同步时间", icon: "ph-clock-countdown", desc: "各板块自动同步 / 刷新周期" },
  { key: "data", name: "数据与备份", icon: "ph-database", desc: "备份压缩包 · 缓存目录" },
];

export interface AppConfig {
  theme: Theme;
  moduleOrder: ModuleKey[];


  modules: Record<ModuleKey, { enabled: boolean }>;
  tools: Record<string, { enabled: boolean; paths: string[]; name?: string; icon?: string }>;
  customDirs: string[];
  mountMode: "junction" | "copy";
  l3: { enabled: boolean; threshold: number };
  trashDays: number;

  update: UpdateConfig;
  webdav: {
    endpoint: string;
    username: string;
    password: string;
    root: string;
    deviceId: string;
    deviceName: string;
  };
  schedule: {
    minimizeToTray: boolean;

    shortcutToggle: string;


    lightweightMode: boolean;
    autoStart: boolean;
    hourly: boolean;
    daily: boolean;
    dailyTime: string;
    notifyOnSuccess: boolean;
  };
  watch: { enabled: boolean; intervalSeconds: number };

  proxy: ProxyConfig;

  memory: MemoryPointerConfig;
}

export interface MemoryPointerConfig {
  enabled: boolean;
  rootDir: string;
}

export interface UpdateConfig {
  channel: string;
  autoCheck: boolean;
  notifiedVersion: string;
}


export interface ProxyConfig {
  port: number;
  bind: string;

  restoreOnLaunch: boolean;
  routeStrategy: "smart" | "fixed";

  fixedChannel: string;

  routeOrder: "score" | "cost-first";
  rateLimitPerMin: number;
  concurrency: number;
  creditsRefreshMin: number;


  usageRetentionDays: number;


  expiringSoonDays: number;


  poolsyncSchedule: { hourly: boolean; hourlyInterval: number; daily: boolean; dailyTime: string };
  debugStatus: boolean;

  modelOverrides: Record<string, string>;

  humanizeJitter: boolean;

  disabledModels: string[];

  modelFallback: Record<string, string>;

  modelAliases: Record<string, string>;

  modelReverseAliases: Record<string, Record<string, string>>;

  modelCustom: Record<string, ModelCustomEntry>;

  autoFallbackEnabled: boolean;

  fallbackModel: string;

  channelFailover: boolean;

  channelFailoverMax: number;

  channelCooldownMs: number;

  channelCooldownCapMs: number;

  checkinAutoRules: Record<string, ProxyCheckinAutoRule>;

  channelEnabled: Record<string, boolean>;

  ccSwitchModel: string;
}


export interface ProxyCheckinAutoRule {
  enabled: boolean;

  time: string;

  jitterMin: number;
}

export type ProxyChannelId = "trae" | "workbuddy" | "workbuddy_ai" | "raccoon" | "modelscope" | "lobster" | "zcode" | "catpaw" | "qoder" | "qoder_intl" | "autoclaw" | "autoclaw_intl" | "cline_free" | "cline_pass" | "accio" | "accio_cn" | "codearts" | "loomy";

export type ProxyRoute = "auto" | ProxyChannelId | (string & {});
export type ProxyAccountStatus = "online" | "cooling" | "exhausted" | "relogin" | "disabled";
export type ProxyPoolStrategy = "expire_first" | "credit_first" | "round_robin";

export type ProxyCostTier = "free" | "low" | "normal";

export type ProxyRouteOrder = "" | "score" | "cost-first";

export interface ProxyKeyRow {
  id: string;
  name: string;
  mask: string;
  route: ProxyRoute;

  routeOrder: ProxyRouteOrder;
  dailyQuota: number;
  rateLimit: number;
  enabled: boolean;
  createdAt: number;
  todayReq: number;
  todayTokens: number;

  secret?: string;
}

export type CcSwitchAppType = "claude" | "codex" | "claude-desktop";
export interface CcSwitchEntry {
  appType: CcSwitchAppType;
  registered: boolean;
  name?: string;
}


export interface CcSwitchLiveRoute {
  url: string;
  target: "gateway" | "ccswitch" | "other" | "unset";
}
export interface CcSwitchStatus {
  installed: boolean;

  incompatible?: boolean;
  dbPath?: string;

  takeover?: { claude: boolean; codex: boolean; claudeDesktop: boolean };

  live?: { claude: CcSwitchLiveRoute; codex: CcSwitchLiveRoute };
  entries?: CcSwitchEntry[];
}
export interface CcSwitchRegisterResult {
  ok?: boolean;
  action?: "inserted" | "updated";
  backupPath?: string;
  dbPath?: string;
  appType?: CcSwitchAppType;

  name?: string;
  message?: string;
}

export interface ProxyCreditPackage {

  code: string;

  name: string;

  total: number;

  used: number;

  remaining: number;

  expiresAt: number;

  expired?: boolean;

  expiringSoon?: boolean;
}

export interface ProxyAccount {
  id: string;
  channel: ProxyChannelId;
  uid: string;
  name: string;
  status: ProxyAccountStatus;
  credits: number;
  creditsAt: number;
  expiresAt: number;
  coolUntil: number;
  coolReason: string;

  lastError?: { at: number; message: string } | null;

  checkin?: ProxyCheckinRecord | null;

  modelCool?: { model: string; until: number; reason: string }[];

  packages?: ProxyCreditPackage[];
  source: "scan" | "oauth" | "paste";

  note?: string;
  lastUsed: number;
  todayReq: number;
  todayTokens: number;
  createdAt: number;
  hasToken: boolean;

  liveHere?: boolean;
}

export interface ProxyPoolSummary {
  channel: ProxyChannelId;
  totalCredits: number;
  accountCount: number;
  onlineCount: number;
  earliestExpire: number;
  expiringSoon: boolean;
  todayReq: number;
  todayTokens: number;
  lastCreditsAt: number;
}


export interface ProxyChannelHealth {

  until: number;

  reason: string;

  streak: number;
}

export interface ProxyChannelView {
  id: ProxyChannelId;
  display: string;
  domain: string;
  poolStrategy: ProxyPoolStrategy;

  costTier: ProxyCostTier | "";

  checkinAuto: ProxyCheckinAutoRule;
  summary: ProxyPoolSummary;
  accounts: ProxyAccount[];

  health: ProxyChannelHealth | null;

  enabled?: boolean;
}

export type ProxyProviderKind = "openai_compat";

export type ProxyChannelKind = "builtin" | ProxyProviderKind;


export type ProxyProviderModel = string | {
  model: string;

  upstream?: string;

  aliases?: string[];

  reasoning?: { supportedEfforts?: string[]; defaultEffort?: string };
  name?: string;
  rate?: number;
  capabilities?: Record<string, boolean | string | number>;
  contextLength?: number;
  maxOutputTokens?: number;
};


export type ProxyProviderModelRow = Exclude<ProxyProviderModel, string>;

export interface ProxyProviderKey {
  id: string;
  name: string;
  status: ProxyAccountStatus;
  hasToken: boolean;
  coolUntil: number;
  coolReason: string;
  todayReq: number;
  lastUsed: number;
}

export interface ProxyProvider {

  id: string;
  display: string;
  domain?: string;
  kind: ProxyChannelKind;
  enabled: boolean;
  baseUrl: string;
  models: ProxyProviderModel[];
  extraHeaders: Record<string, string>;
  extraBody: Record<string, unknown>;
  updatedAt: number;
  keyCount?: number;
  onlineCount?: number;

  keys?: ProxyProviderKey[];
}

export interface ProxyProviderTestResult {
  ok: boolean;
  message?: string;
  status?: number;
  ms?: number;
  model?: string;
  sample?: string;
  finishReason?: string;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

export interface ProxyGatewayStatus {
  running: boolean;
  port: number;
  bind: string;
  baseUrl: string;
  uptime: number;
  active: number;
  today: { req: number; tokens: number; successRate: number; ttftAvg: number };
  channels: (ProxyPoolSummary & { id: ProxyChannelId; display: string; health: ProxyChannelHealth | null })[];
  keyCount: number;
  vaultOk: boolean;
  dbDriver: string;
}


export interface RemoteTarget {
  id: string;
  alias: string;
  baseUrl: string;
  hasToken: boolean;
  createdAt: number;
}

export interface RemoteTestResult {
  ok: boolean;
  message?: string;
  version?: string;
  platform?: string;
  gatewayRunning?: boolean;
}

export interface ProxyUsageRow {
  id: number;
  ts: number;
  reqId: string;
  keyId: string;
  keyName: string;
  channel: string;
  accountId: string;
  accountName: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  ttftMs: number;
  latencyMs: number;
  status: number;
  error: string;
}


export interface ProxyStatsRange {
  from: number;
  to: number;
  granularity: "hour" | "day";
}


export interface ProxyStatsAggRow {


  id: string;
  name: string;
  req: number;
  ok: number;
  err: number;
  successRate: number;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  tokens: number;
  ttftAvg: number;
  latencyAvg: number;
}


export interface ProxyStatsKeyRow extends ProxyStatsAggRow {
  keyId: string;
  lastTs: number;
}


export interface ProxyStatsPoint {
  t: number;
  label: string;
  req: number;
  ok: number;
  err: number;
  successRate: number;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  tokens: number;
  ttftAvg: number;
  latencyAvg: number;
}


export interface ProxyStatsSummary {
  req: number;
  ok: number;
  err: number;
  successRate: number;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  ttftAvg: number;
  ttftP50: number;
  latencyAvg: number;
  channels: number;
  models: number;
  keys: number;
  accounts: number;
}

export type ProxyStatsDim = "channel" | "model" | "key" | "account";

export interface ProxyStatsOverview {
  range: ProxyStatsRange;
  summary: ProxyStatsSummary;
  series: ProxyStatsPoint[];
  tops: Record<ProxyStatsDim, ProxyStatsAggRow[]>;
  keys: ProxyStatsKeyRow[];
  status: { name: string; key: string; value: number }[];
  tokenMix: { name: string; key: string; value: number }[];
}

export interface ProxyStatsDetail {
  total: number;
  page: number;
  pageSize: number;

  agg: { req: number; promptTokens: number; completionTokens: number; cacheReadTokens: number; cacheCreationTokens: number; tokens: number };
  rows: ProxyUsageRow[];
}


export interface ProxyOpLogRow {
  id: number;
  ts: number;

  level: string;

  op: string;
  message: string;
  channel: string;

  target: string;

  detail: string;
}

export interface ProxyOpLogList {
  rows: ProxyOpLogRow[];
  total: number;
}

export interface ProxyNetProxyTest {
  success: boolean;

  status: number | null;

  ip: string;
  durationMs: number;

  error: string;

  at?: number;
}

export interface ProxyNetProxyItem {
  id: string;
  name: string;
  protocol: "http" | "socks5";
  host: string;
  port: number;
  username: string;

  hasPassword: boolean;
  enabled: boolean;
  lastTest: ProxyNetProxyTest | null;
  createdAt: number;
  updatedAt: number;
}


export type ProxyNetProxyMode = "off" | "fixed" | "rotate";

export interface ProxyNetProxyList {
  ok: boolean;
  mode: ProxyNetProxyMode;
  fixedId: string;
  settings: {
    testUrl: string;
    timeoutMs: number;

    defaultTestUrl: string;
    defaultTimeoutMs: number;
  };
  items: ProxyNetProxyItem[];
}

export interface ModelCustomEntry {

  contextLength?: number;

  maxOutputTokens?: number;

  reasoningEffort?: string;
}

export interface ProxyModel {
  id: string;
  object: string;
  created: number;
  owned_by: string;
  sources: ProxyChannelId[];

  channelModelIds?: Partial<Record<ProxyChannelId, string[]>>;

  name?: string;
  rate?: number | null;
  capabilities?: { images?: boolean; reasoning?: boolean; tools?: boolean };
  contextLength?: number;
  maxOutputTokens?: number;

  enabled: boolean;
  override: "" | ProxyChannelId;
  fallback: string;
  custom?: ModelCustomEntry;
}

export interface ProxyScanCandidate {
  channel: ProxyChannelId;
  uid: string;
  name: string;
  credits?: number;
  expiresAt?: number;
  source: string;
  file: string;

  encrypted?: boolean;
  imported: boolean;
}

export interface ProxyRuleFile {
  file: string;
  desc: string;
  size: number;
  mtimeMs: number;
  ok: boolean;
  error: string;
}


export interface ProxyEvent {
  event: "proxy";
  type: "request" | "status" | "credits" | "oauth-done" | "poolsync";
  ok?: boolean;
  message?: string;
  id?: string;
  uid?: string;

  stage?: string;
  detail?: string;
  percent?: number;
  running?: boolean;
}


export interface ZcodeDeviceRow {
  id: string;
  name: string;
  uid: string;
  deviceMid: string;

  short: string;

  isLive: boolean;

  conflictWith: number[];

  liveShared: boolean;

  burnedLikely: boolean;
}

export interface ZcodeDeviceStatusResult {
  ok: boolean;

  liveMid: string;

  anchorMid?: string;

  anchorSavedAt?: number;

  claimMode?: boolean;
  rows: ZcodeDeviceRow[];

  repaired?: number;
  message?: string;
}


export interface ZcodeClaimModeResult {
  ok: boolean;
  channel?: string;

  needConfirm?: boolean;
  probe?: {
    channel: string;
    clientName: string;
    file: string;
    exe: string;
    running: boolean;
    relaunch: boolean;
    note?: string;
    warning?: string;
  };

  from?: string;
  to?: string;

  unchanged?: boolean;

  anchorMid?: string;

  relaunched?: boolean;
  message?: string;
}


export interface ProxyCheckinRecord {

  day: string;

  at: number;

  action: "checkin" | "trial";
  ok: boolean;

  already?: boolean;

  unavailable?: boolean;

  needCaptcha?: boolean;

  deviceBurned?: boolean;

  credit?: number;

  streakDays?: number;

  message?: string;
}


export interface ProxyCheckinRow {
  accountId: string;
  channel: ProxyChannelId;
  name: string;
  uid: string;
  ok: boolean;

  unavailable?: boolean;

  already?: boolean;
  checkedIn?: boolean;
  enable?: boolean;
  active?: boolean;
  streakDays?: number;
  dailyCredit?: number;
  todayCredit?: number;
  credits?: number;
  credit?: number;
  consecutiveDays?: number;
  checkinDates?: string[];
  weekProgress?: boolean[];
  claimed?: boolean;
  success?: boolean;
  reward?: unknown;

  needCaptcha?: boolean;

  deviceBurned?: boolean;

  plans?: { planId: string; name: string; description: string; priority: number; endsAt: number }[];

  nextAt?: number;
  message?: string;
}


export interface UpdateStatus {


  status: "idle" | "checking" | "up-to-date" | "available" | "downloading" | "downloaded" | "error";

  isPortable: boolean;
  currentVersion: string;
  latestVersion: string;

  percent: number;

  notes: string;
  message: string;
}


export interface UpdateEvent extends UpdateStatus {
  event: "state" | "focus-update" | "usage-local-synced" | "usage-sync-finished";
}

export const MODULES: ModuleDef[] = [
  {
    key: "skills",
    name: "技能仓库",
    pages: [
      { id: "dashboard", name: "仪表盘" },
      { id: "library", name: "中央技能库" },
      { id: "dedup", name: "去重与冲突" },
      { id: "sync", name: "同步中心" },
      { id: "webdav", name: "WebDAV 同步" },
    ],
  },
  {
    key: "sync",
    name: "用量统计",
    pages: [
      { id: "overview", name: "总览" },
      { id: "detail", name: "用量明细" },
      { id: "costs", name: "费用" },
      { id: "billing", name: "计费规则" },
      { id: "log", name: "同步日志" },
    ],
  },
  {
    key: "proxy",
    name: "反代网关",
    pages: [
      { id: "home", name: "总览" },
      { id: "providers", name: "自定义提供商" },
      { id: "agents", name: "号池" },
      { id: "expiry", name: "积分日历" },
      { id: "keys", name: "API Keys" },
      { id: "models", name: "模型目录" },
      { id: "stats", name: "用量统计" },
      { id: "poolsync", name: "号池同步" },
      { id: "ccswitch", name: "生态接入" },
      { id: "proxylog", name: "日志" },

      { id: "netproxy", name: "网络代理" },
    ],
  },
  {
    key: "memory",
    name: "记忆中枢",
    pages: [
      { id: "dashboard", name: "仪表盘" },


      { id: "browse", name: "记忆浏览" },
      { id: "projects", name: "项目归档" },
      { id: "profile", name: "深层画像" },
      { id: "agents", name: "Agent 接入" },
      { id: "index", name: "检索与索引" },
      { id: "auto", name: "自动化" },
      { id: "import", name: "导入与去重" },
      { id: "sync", name: "WebDAV同步" },
    ],
  },
];

export type MemoryLayer = "l1" | "l2";

export type MemoryRow = {
  id: string;

  path: string;

  anchor?: string | null;
  type: string;
  layer: MemoryLayer;
  title: string;
  summary: string;
  tags: string[];
  project: string | null;

  projectName?: string | null;
  agent: string;
  device?: string | null;
  session?: string | null;
  created: number;
  updated?: number;
  importance: number;
  pinned?: boolean;
  starred?: boolean;

  superseded?: boolean;
  validTo?: number | null;
  supersededBy?: string | null;

  score?: number;
  scoreParts?: Record<string, number>;
};

export type MemoryDetail = MemoryRow & {
  body: string;
  hash?: string;
  refs?: string[];
  dedupStatus?: string;
  aiProcessed?: boolean;
  bodyMissing?: boolean;
};

export type MemoryStats = {
  total: number;
  projects: number;
  today: number;
  yesterday: number;
  pending: number;
  l2: number;
  agents: number;
  indexBytes: number;
  llmToday: number;
  llmCalls: number;
};

export type MemoryIndexStatus = {
  rows: number;
  fts: number;
  ftsW: number;
  consistent: boolean;
  projects: number;
  today: number;
  pending: number;
  sizeBytes: number;
  walBytes: number;
  lastBuildAt: number;
  lastScanAt: number;
  rootDir: string;
};

export type MemoryTimelineNode = {
  id: string;
  title: string;
  created: number;
  validFrom?: number | null;
  validTo?: number | null;
  supersededBy?: string | null;
  current: boolean;
};

export type MemoryProjectCard = {
  slug: string;
  name: string;
  remotes: string[];

  gitUrl?: string;
  aliases: string[];
  localPaths: string[];
  origin: string;
  updated: number;
  count: number;
  l2: number;
  latest: number;
  agents: string[];
};

export type MemoryAgentCard = {
  id: string;
  name: string;
  custom?: boolean;
  optional?: boolean;
  enabled: boolean;
  note?: string;
  configPath: string;
  configExists: boolean;
  format: string;
  snippetHint?: string;
  instructionPath: string;
  instructionExists: boolean;
  injected: boolean;
  verifyConfig: { ok: boolean; message: string };
  beat: { lastCall: number; calls: number; writes: number; searches: number; errors: number; lastTool: string } | null;
  pathReady: boolean;
};

export type MemoryAgentVerify = {
  agent: string;
  name: string;

  level: "none" | "detected" | "configured" | "handshaked" | "verified";
  config: { ok: boolean; message: string };
  handshake: { ok: boolean; message?: string; latencyMs?: number; tools?: number; serverInfo?: Record<string, unknown> };
  real: { ok: boolean; message?: string; lastCall?: number; calls?: number; writes?: number; searches?: number; errors?: number; lastTool?: string };
  command: { command: string | null; args: string[]; env: Record<string, string>; hostExists: boolean; bridgeExists: boolean };
  configPath: string;
  instructionPath: string;
  instructionInjected: boolean;
};

export type MemoryBridgeStatus = { running: boolean; port: number; tokenReady?: boolean; pid?: number };

export type MemoryConfigFieldMeta = {
  type: string;
  def: unknown;
  label: string;
  group: string;
  hot?: boolean;
  desc?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  tier?: "basic" | "advanced" | "internal";
};

export type MemoryConfigEnvelope = {
  config: Record<string, any>;
  schema: Record<string, MemoryConfigFieldMeta>;
  root: string;
  diff: { key: string; value: unknown; default: unknown }[];
};

export type MemoryStatusEnvelope = {
  enabled: boolean;
  root: string;
  bridge: MemoryBridgeStatus;
  index: MemoryIndexStatus | null;
  verifiedAgents: number;
  beats: { agent: string; last_call: number; calls: number; writes: number; searches: number; errors: number; last_tool: string }[];
};

export type MemoryToolRow = {
  name: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  idempotent: boolean;
  openWorld: boolean;
};

export type MemoryBeatsRow = { agent: string; last_call: number; calls: number; writes: number; searches: number; errors: number; last_tool: string };


export interface MemoryEvent {
  event: "memory";
  type: string;
  [key: string]: unknown;
}
