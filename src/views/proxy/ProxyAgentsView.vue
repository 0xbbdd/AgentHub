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
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import * as api from "../../api/ipc";
import type { ProxyChannelView, ProxyAccount, ProxyChannelId, ProxyPoolStrategy, ProxyCostTier, ProxyScanCandidate, ProxyCheckinRow, ZcodeDeviceRow } from "../../types";
import { useAppStore } from "../../stores/app";
import { usePlatformStore, type ChannelCapabilityAction } from "../../stores/platform";
import { fmtInt, fmtK, fmtDate, fmtAgo, fmtCredits, ACCOUNT_STATUS, SOURCE_NAMES, channelName, fmtBalance, fmtPkgTotal, fmtPkgUsed, pkgFallbackName, balanceUnit, isQoderChannel, isClineChannel, costTierName, checkinLabels, todayStr } from "./format";

import { CHANNEL_ICONS, channelInitial } from "./channelIcons";
import { coalesceAsync } from "../../utils/timing";
import { commandMode } from "../../api/caps";
import { solveCaptcha, cancelCaptcha, CaptchaCancelledError } from "../../utils/aliyunCaptcha";

const app = useAppStore();
const platform = usePlatformStore();
const pool = ref<ProxyChannelView[]>([]);
const refreshingChannel = ref(false);
const refreshingId = ref("");


const expandedIds = ref<Set<string>>(new Set());
function togglePkg(id: string) {
  const next = new Set(expandedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedIds.value = next;
}

function onRowClick(e: MouseEvent, acc: ProxyAccount) {
  if (!acc.packages || !acc.packages.length) return;
  const t = e.target as HTMLElement | null;
  if (t && t.closest("button, input, .acc-name, .status-tag, .acc-uid, .acc-note")) return;
  togglePkg(acc.id);
}

function pkgUsedPct(pkg: { used: number; total: number }): number {
  if (!pkg.total || pkg.total <= 0) return 0;
  const used = pkg.used === -1 ? 0 : Math.max(0, pkg.used);
  return Math.min(100, Math.round((used / pkg.total) * 100));
}

function pkgDaysText(pkg: { expiresAt: number; expired?: boolean }): string {
  if (!pkg.expiresAt) return "长期";
  if (pkg.expired) return "已过期";
  return `剩 ${Math.max(1, Math.ceil((pkg.expiresAt - Date.now()) / 86400000))} 天`;
}


function pkgStatusCls(pkg: { expired?: boolean; expiringSoon?: boolean }): string {
  if (pkg.expired) return "tag-err";
  if (pkg.expiringSoon) return "tag-warn";
  return "tag-dim";
}
function pkgStatusText(pkg: { expired?: boolean; expiringSoon?: boolean }): string {
  if (pkg.expired) return "已过期";
  if (pkg.expiringSoon) return "即将到期";
  return "生效中";
}


const toasts = ref<{ id: number; text: string; kind: "info" | "err" }[]>([]);
let toastSeq = 0;
function toast(text: string, kind: "info" | "err" = "info") {
  if (!text) return;
  const id = ++toastSeq;
  toasts.value.push({ id, text, kind });
  if (toasts.value.length > 4) toasts.value.shift();
  setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }, 4200);
}

const activeChannel = ref<ProxyChannelId>("trae");


const switcherCollapsed = ref(true);


function stripTip(ch: ProxyChannelView): string {
  const usage = ch.summary.accountCount ? `${ch.summary.onlineCount}/${ch.summary.accountCount} 可用` : "空号池";
  const degrade = ch.health && ch.health.until > now.value ? ` · 降级 ${channelCoolLeft(ch)}` : "";
  return `${ch.display || channelName(ch.id)} · ${usage}${degrade}`;
}

const ideStatus = ref<{ workbuddyInstalled: boolean; workbuddyAiInstalled?: boolean; traeInstalled?: boolean; raccoonInstalled?: boolean; lobsterInstalled?: boolean; zcodeInstalled?: boolean; qoderInstalled?: boolean; qoderIntlInstalled?: boolean; currentUid: string } | null>(null);
const ideSwitching = ref("");
let offEvent: (() => void) | undefined;


const checkinBusy = ref(false);
const checkinOpen = ref(false);
const checkinShownChannel = ref<ProxyChannelId>("trae");
const checkinByChannel = ref<Record<string, ProxyCheckinRow[]>>({});
const shownCheckin = computed(() => checkinByChannel.value[checkinShownChannel.value] || []);
const shownCheckinName = computed(
  () => pool.value.find((c) => c.id === checkinShownChannel.value)?.display || checkinShownChannel.value
);
const shownCheckinStats = computed(() => {
  const rows = shownCheckin.value;
  return {
    ok: rows.filter((r) => r.ok && !r.already && !r.unavailable).length,
    already: rows.filter((r) => r.already).length,
    unavail: rows.filter((r) => r.unavailable).length,
    fail: rows.filter((r) => !r.ok).length,
  };
});
function putCheckin(channel: ProxyChannelId, rows: ProxyCheckinRow[]) {
  checkinByChannel.value = { ...checkinByChannel.value, [channel]: rows };
}


type AddMethod = "oauth" | "sms" | "local" | "file" | "paste";
const addOpen = ref(false);
const addChannel = ref<ProxyChannelId>("trae");
const addMethod = ref<AddMethod>("oauth");


function capabilityOf(channel: string, action: ChannelCapabilityAction) {
  return platform.capability(channel, action);
}
function capabilityBlocked(channel: string, action: ChannelCapabilityAction) {
  return platform.blocked(channel, action);
}
const addInferenceCapability = computed(() => capabilityOf(addChannel.value, "inference"));
const addLocalImportCapability = computed(() => capabilityOf(addChannel.value, "localImport"));
const activeInferenceCapability = computed(() => capabilityOf(activeChannel.value, "inference"));
const addPlatformNotice = computed(() => {
  const inference = addInferenceCapability.value;
  if (inference && (inference.status === "blocked" || inference.status === "not-applicable")) {
    return `当前平台暂不能使用 ${channelName(addChannel.value)}：${inference.reason || "缺少本平台运行依赖"}`;
  }
  const local = addLocalImportCapability.value;
  if (local && (local.status === "blocked" || local.status === "not-applicable")) {
    return `当前平台无法从本机客户端导入：${local.reason || "缺少本平台客户端适配"}。仍可使用 OAuth、文件、粘贴或号池同步。`;
  }
  return "";
});
const addLocalImportWarning = computed(() => {
  const local = addLocalImportCapability.value;
  if (!local || local.status === "supported") return "";
  if (local.status === "compatible") return local.reason || "当前平台为兼容实现，尚未完成真机验收";
  if (local.status === "fallback") return local.reason || "当前平台使用降级路径";
  return "";
});
const activePlatformNotice = computed(() => {
  const inference = activeInferenceCapability.value;
  if (!inference || inference.status !== "blocked") return "";
  return `当前平台暂不可用：${inference.reason || "该渠道缺少本平台运行依赖"}`;
});
const secureStorageWarning = computed(() => {
  const state = platform.secureStorage;
  if (!state || state.encrypted) return "";
  const reason = state.reason || "系统钥匙串不可用且未设置 AGENTHUB_SECRET_KEY";
  if (state.policy?.failClosed) {
    return `安全存储不可用：${reason}。生产环境已拒绝明文落盘，新增或修改凭据会保存失败。`;
  }
  return `安全存储不可用：${reason}。当前为开发兼容模式，新增凭据可能以明文落盘。`;
});
const pasteJson = ref("");
const pasteMsg = ref("");
const pasteErr = ref(false);
const pasteBusy = ref(false);
const fileMsg = ref("");
const fileErr = ref(false);
const fileBusy = ref(false);
const oauthWaiting = ref(false);
const oauthMsg = ref("");
const oauthMode = ref("");

const oauthUserCode = ref("");

const callbackInput = ref("");
const callbackBusy = ref(false);
const callbackMsg = ref("");

const scanList = ref<ProxyScanCandidate[]>([]);
const scanBusy = ref(false);
const scanMsg = ref("");
const scanErr = ref(false);

const scanImporting = ref("");

const renamingId = ref("");
const renameText = ref("");

const smsPhone = ref("");
const smsCode = ref("");


const smsTicket = ref("");
const smsBusy = ref(false);
const smsMsg = ref("");
const smsErr = ref(false);
const smsCountdown = ref(0);
let smsTimer: ReturnType<typeof setTimeout> | undefined;

const NO_OAUTH_CHANNELS: ProxyChannelId[] = ["catpaw"];


const SMS_ONLY_CHANNELS: ProxyChannelId[] = ["autoclaw", "loomy"];

const NO_CHECKIN_CHANNELS: ProxyChannelId[] = ["catpaw", "cline_free", "cline_pass", "accio", "accio_cn"];


type SmsProfile = {
  send: (phone: string) => Promise<{ ok: boolean; deviceId?: string; msgid?: string; message?: string }>;
  login: (phone: string, code: string, ticket: string) => Promise<{ ok: boolean; message?: string }>;
  ticketKey: "deviceId" | "msgid";
  phoneRe: RegExp;
};
const SMS_PROFILES: Partial<Record<ProxyChannelId, SmsProfile>> = {
  autoclaw: {
    send: (phone) => api.proxyAutoclawSmsSend("autoclaw", phone),
    login: (phone, code, ticket) => api.proxyAutoclawSmsLogin("autoclaw", phone, code, ticket),
    ticketKey: "deviceId",
    phoneRe: /^1[2-9]\d{9}$/,
  },
  loomy: {
    send: (phone) => api.proxyLoomySmsSend(phone),
    login: (phone, code, ticket) => api.proxyLoomySmsLogin(phone, code, ticket),
    ticketKey: "msgid",
    phoneRe: /^1[3-9]\d{9}$/,
  },
};
function addTabAllowed(key: AddMethod, channel: ProxyChannelId = addChannel.value || activeChannel.value): boolean {

  if (key === "oauth" && commandMode("proxy_oauth_begin") === "deny") return false;
  if (key === "file" && commandMode("proxy_account_import_file") === "deny") return false;
  if (key === "local" && (commandMode("proxy_scan") === "deny" || commandMode("proxy_scan_import") === "deny")) return false;
  if (key === "local" && capabilityBlocked(channel, "localImport")) return false;
  if (key === "oauth" && NO_OAUTH_CHANNELS.includes(channel)) return false;

  if (key === "sms") return SMS_ONLY_CHANNELS.includes(channel);
  if (key === "oauth" && SMS_ONLY_CHANNELS.includes(channel)) return false;


  if (channel === "modelscope" && (key === "file" || key === "local")) return false;
  return true;
}


function allowedMethods(channel: ProxyChannelId): AddMethod[] {
  return (["oauth", "sms", "local", "file", "paste"] as AddMethod[]).filter((key) => addTabAllowed(key, channel));
}


const containerForm = computed(() => commandMode("proxy_oauth_begin") === "deny");


const METHOD_TABS = computed(
  () =>
    [
      { key: "oauth" as const, label: "OAuth 登录", icon: "ph-key" },
      { key: "sms" as const, label: "手机验证码", icon: "ph-device-mobile" },
      { key: "local" as const, label: "从本机软件导入", icon: "ph-desktop-tower" },
      { key: "file" as const, label: "从 JSON/ZIP 文件", icon: "ph-file-arrow-up" },
      { key: "paste" as const, label: "粘贴 JSON", icon: "ph-clipboard-text" },
    ]

      .map((t) => ((addChannel.value || activeChannel.value) === "modelscope" && t.key === "paste" ? { ...t, label: "粘贴令牌", icon: "ph-key" } : t))
      .filter((t) => addTabAllowed(t.key, addChannel.value || activeChannel.value)) as { key: AddMethod; label: string; icon: string }[]
);


const OAUTH_HELP: Record<string, { title: string; desc: string }> = {
  trae: {
    title: "用 Trae SOLO CN 官方授权页登录",
    desc: "跳转官方授权页（登录域由官方下发），授权后回调本机回环地址完成登录。<br />每账号独立执行一次，可反复添加多账号；3 分钟无响应即超时。<br />若浏览器停在回调页没自动跳回，可把地址栏内容整段粘到下方。",
  },
  workbuddy: {
    title: "用 WorkBuddy CN 官方登录页登录",
    desc: "跳转官方登录页，登录完成后本机每 1.5 秒轮询一次授权结果，无需手动回调。<br />每账号独立执行一次，可反复添加多账号；3 分钟无响应即超时。",
  },
  workbuddy_ai: {
    title: "用 WorkBuddy AI 官方登录页登录",
    desc: "跳转国际版官方登录页，登录完成后本机自动轮询授权结果。<br />每账号独立执行一次，可反复添加多账号；3 分钟无响应即超时。",
  },
  raccoon: {
    title: "用「商汤小浣熊」官方授权页登录",
    desc: "在应用内弹出的授权窗里完成登录，授权码由本应用直接截获入池——不经过系统浏览器，也不会拉起或顶掉本机小浣熊客户端的登录（深链永不出本应用）。<br />每账号独立执行一次，可反复添加多账号；3 分钟无响应即超时。<br /><span style=\"color: var(--warn, #e5b454); font-weight: 500;\">⚠️ 注意：多账号入池请统一在此处「OAuth 登录」。切勿在电脑端小浣熊软件点击「退出登录」，否则商汤服务端会吊销旧号凭证导致号池旧号失效。</span><br />授权窗被意外拦截时，可把 office-raccoon://auth/callback?code=… 整段粘到下方兜底。",
  },
  modelscope: {
    title: "用 ModelScope（魔搭）官方授权页登录",
    desc: "点「打开授权页」会弹出应用内授权窗口，登录后点一次「授权」即自动入池。<br /><b>无需安装任何客户端，也无需手动建应用</b>——AgentHub 会自动完成互联应用注册（OAuth 动态注册）。<br />授权时会一并取得 Web 会话，因此<b>推理、每日登录奖励、点赞任务全部可用</b>，凭据自动续期（30 天）。<br />⚠️ 调用推理前需先在魔搭绑定阿里云账号并完成实名认证（否则会提示 401 / 403）。",
  },
  lobster: {
    title: "用「LobsterAI（网易有道龙虾）」官方登录页登录",
    desc: "跳转官方登录页（lobsterai.youdao.com），登录完成后回调本机回环地址自动入池——<b>无需本机安装 LobsterAI 客户端</b>，也无需手动粘贴回调。<br />每账号独立执行一次，可反复添加多账号；3 分钟无响应即超时。<br />入池后可「每日签到」领 100 积分（常驻活动，桌面端侧边栏同款）。",
  },
  zcode: {
    title: "用 Z.ai 官方授权页登录 ZCode（智谱）",
    desc: "跳转 Z.ai 授权页完成登录后，本机按服务端轮询自动完成入池（无需粘贴回调）。<br />登录后后台自动初始化套餐并解析编码套餐 API Key（约几十秒），期间账号已可用于 Start 套餐对话。<br />若浏览器停在 zcode:// 回调页，可把地址栏整段粘到下方兜底。",
  },
  qoder: {
    title: "用 Qoder 官方登录页登录",
    desc: "跳转 Qoder 官方登录页（qoder.cn），登录完成后本机每秒轮询一次、直接取回设备凭据（含刷新令牌），<b>无需本机安装 Qoder 客户端</b>，也无需手动粘贴回调。<br />每账号独立执行一次，可反复添加多账号；3 分钟无响应即超时。",
  },
  qoder_intl: {
    title: "用 Qoder 国际版官方登录页登录",
    desc: "跳转 Qoder 国际版登录页（qoder.com），登录完成后本机自动轮询取回设备凭据。<br />注意：国际版免费额度不含 DeepSeek / GLM Flash 系列，需充值才有可用模型。",
  },
  autoclaw_intl: {
    title: "用 Z.ai / Google 账号登录 AutoClaw 国际版",
    desc: "点「打开登录页」后<b>先弹出官方风控滑块</b>（阿里云验证，拖一次即可），验证通过自动打开官方登录页（默认 Z.ai），登录完成自动入池。<br />每账号独立执行一次，可反复添加多账号；3 分钟无响应即超时。<br />若浏览器停在回调页没自动跳回，可把地址栏内容整段粘到下方。",
  },
  cline_free: {
    title: "用 Cline 官方设备授权登录（免费额度池）",
    desc: "点「打开登录页」会跳转 WorkOS 设备授权页（已带用户码，直接确认即可）——<b>无需安装 Cline 客户端</b>，也不占用本地回调端口。<br />确认后本机自动轮询完成入池；每账号独立执行一次，可反复添加多账号；5 分钟无响应即超时。<br />同一份 Cline 登录态可分别在 Free / Pass 两个渠道各导入一次（两个池的账号互不相通）。",
  },
  cline_pass: {
    title: "用 Cline 官方设备授权登录（ClinePass 订阅池）",
    desc: "点「打开登录页」会跳转 WorkOS 设备授权页（已带用户码，直接确认即可）——<b>无需安装 Cline 客户端</b>。<br />确认后本机自动轮询完成入池；每账号独立执行一次，可反复添加多账号；5 分钟无响应即超时。<br />注意：订阅池只对已开通 ClinePass 的账号开放模型（免费账号请求会得到 403 无权限提示）。",
  },
};


const pastePlaceholder = computed(() => {
  if (addChannel.value === "zcode") {
    return `zcode 支持三种形态：\n① 轻量：{ "zcodeJwtToken": "…", "codingPlanKey": "apiKey.secret（选填）", "provider": "zai" }\n② 快照：{ "credentials": {…}, "config": {…} }（整份凭据，含切号快照）\n③ ZCode 账号切换工具的导出文件 accounts 数组条目`;
  }
  if (addChannel.value === "catpaw") {

    return `{\n  "name": "主账号（选填）",\n  "accessToken": "X-Passport-Token 值（必填，取自 CatPaw 客户端登录态）",\n  "uid": "user-uid（建议填：它不在 token 里，缺省时按账号名解析）"\n}\n也可整段粘贴 Cookie 串（X-Passport-Token=…; …），会自动取出该字段`;
  }
  if (isClineChannel(addChannel.value)) {
    return `{\n  "name": "主账号（选填）",\n  "accessToken": "workos: 开头的凭据（必填；不带 workos: 前缀会自动补上）",\n  "refreshToken": "选填（建议填：access token 只有 1 小时有效期）",\n  "uid": "选填，缺省从 token 的 external_id 声明解析"\n}\n也可直接从 ~/.cline/data/settings/providers.json 的 providers.cline.settings.auth 整段粘贴`;
  }
  const tokenKey = addChannel.value === "trae" ? "jwt" : "accessToken";
  const extra = addChannel.value === "raccoon" ? `\n  "officeIdentity": "选填，团队版组织标识",` : "";
  return `单个对象或数组均可，字段容忍别名：\n{\n  "name": "主账号（选填）",\n  "${tokenKey}": "渠道原生 token（必填）",\n  "refreshToken": "选填",${extra}\n  "uid": "选填，缺省从 token 解析"\n}`;
});


const delOpen = ref(false);
const delRow = ref<ProxyAccount | null>(null);


const selectedIds = ref<Set<string>>(new Set());
const batchDelOpen = ref(false);
const batchDelBusy = ref(false);
const activeChannelAccounts = computed(() => pool.value.find((c) => c.id === activeChannel.value)?.accounts || []);
const selectedCount = computed(() => activeChannelAccounts.value.filter((a) => selectedIds.value.has(a.id)).length);
const allSelected = computed(
  () => activeChannelAccounts.value.length > 0 && activeChannelAccounts.value.every((a) => selectedIds.value.has(a.id))
);
function toggleSelect(accId: string) {
  const next = new Set(selectedIds.value);
  if (next.has(accId)) next.delete(accId);
  else next.add(accId);
  selectedIds.value = next;
}
function toggleSelectAll() {
  selectedIds.value = allSelected.value ? new Set() : new Set(activeChannelAccounts.value.map((a) => a.id));
}
watch(activeChannel, () => {
  selectedIds.value = new Set();
});

const exportOpen = ref(false);
const exportBusy = ref(false);
async function doExport() {
  if (exportBusy.value) return;
  const rows = activeChannelAccounts.value.filter((a) => selectedIds.value.has(a.id));
  if (!rows.length) {
    exportOpen.value = false;
    return;
  }
  exportBusy.value = true;
  try {
    const r = await api.proxyAccountExportPlain(rows.map((a) => a.id));
    if (r.ok === false) throw new Error(r.message || "导出失败");
    const accounts = r.accounts || [];
    if (!accounts.length) throw new Error("选中账号都已不存在");
    const payload = {


      format: "agenthub-credentials",
      exportedAt: new Date().toISOString(),
      channel: activeChannel.value,
      accounts,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `agenthub-credentials-${activeChannel.value}-${todayStr()}.json`;
    link.click();
    URL.revokeObjectURL(url);
    const miss = (r.missing || []).length;
    toast(`已导出 ${accounts.length} 个账号的明文凭据${miss ? `（${miss} 个已不存在，已跳过）` : ""}，请妥善保管`, "info");
    exportOpen.value = false;
  } catch (e) {
    toast(String((e as Error)?.message || e), "err");
  } finally {
    exportBusy.value = false;
  }
}


async function doBatchDelete() {
  if (batchDelBusy.value) return;
  const ids = activeChannelAccounts.value.filter((a) => selectedIds.value.has(a.id)).map((a) => a.id);
  if (!ids.length) {
    batchDelOpen.value = false;
    return;
  }
  batchDelBusy.value = true;
  try {
    const r = await api.proxyAccountRemoveBatch(ids);
    const okDone = r.ok !== false;
    toast(okDone ? `已删除 ${r.removed ?? ids.length} 个账号` : r.message || "批量删除失败", okDone ? "info" : "err");
    batchDelOpen.value = false;
    selectedIds.value = new Set();
    await refresh();
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    batchDelBusy.value = false;
  }
}

const STRATEGIES: { value: ProxyPoolStrategy; label: string }[] = [
  { value: "expire_first", label: "到期优先" },
  { value: "credit_first", label: "余额优先" },
  { value: "round_robin", label: "轮询" },
];


const COST_TIERS: { value: ProxyCostTier; label: string }[] = [
  { value: "free", label: "免费" },
  { value: "low", label: "低成本" },
  { value: "normal", label: "普通" },
];


const strategyOpen = ref(false);
const strategyChannel = ref<ProxyChannelId>("trae");
const shownStrategyChannel = computed(() => pool.value.find((c) => c.id === strategyChannel.value) || null);

function openStrategy(ch: ProxyChannelView) {
  strategyChannel.value = ch.id;
  strategyOpen.value = true;
}

const loading = ref(false);
const zcodeHasReward = ref(false);

async function checkZcodeReward() {
  try {
    const res = await api.proxyCheckinStatus("zcode");
    if (res && res.ok && Array.isArray(res.rows)) {
      zcodeHasReward.value = res.rows.some((r) => {
        if (!r.ok || r.already || r.unavailable) return false;
        if (Array.isArray(r.plans) && r.plans.length > 0) return true;
        return !r.already && !r.unavailable && r.ok;
      });
    } else {
      zcodeHasReward.value = false;
    }
  } catch {
    zcodeHasReward.value = false;
  }

  try {
    const ds = await api.proxyZcodeDeviceStatus();
    devRows.value = ds.rows || [];
    devLiveMid.value = ds.liveMid || "";
    devAnchorMid.value = ds.anchorMid || "";
    devClaimMode.value = !!ds.claimMode;
  } catch {   }
}

async function refresh() {
  if (!pool.value.length) loading.value = true;
  try {
    const [nextPool, nextIde] = await Promise.all([
      api.proxyPool(),
      api.proxyIdeStatus().catch(() => null),
    ]);
    pool.value = nextPool;

    if (pool.value.length && !pool.value.some((c) => c.id === activeChannel.value)) {
      activeChannel.value = pool.value[0].id as ProxyChannelId;
    }
    ideStatus.value = nextIde;
    void checkZcodeReward();
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    loading.value = false;
  }
}


async function refreshCurrentChannel() {
  if (refreshingChannel.value) return;
  const channel = activeChannel.value;
  refreshingChannel.value = true;
  try {
    const r = await api.proxyCreditsRefreshChannel(channel);
    const unavail = (r.results || []).filter((x) => x.unavailable);
    let text = `${channelName(channel)} 已刷新 ${r.total ?? 0} 个账号，失败 ${r.failed ?? 0}`;
    if (unavail.length) text += ` · ${unavail.length} 个账号积分服务未开放（${unavail[0].message || ""}）`;
    toast(text, r.failed ? "err" : "info");
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    refreshingChannel.value = false;
    await refresh();
  }
}

function checkinTagCls(r: ProxyCheckinRow) {
  if (!r.ok) return r.needCaptcha || r.deviceBurned ? "tag-warn" : "tag-err";
  if (r.already) return "tag-dim";
  if (r.unavailable) return "tag-warn";
  return "tag-ok";
}
function checkinTagText(r: ProxyCheckinRow) {
  if (!r.ok) return r.needCaptcha ? "需过码" : r.deviceBurned ? "指纹被烧" : "失败";
  if (r.already) return checkinShownChannel.value === "zcode" ? "已领取" : "已签到";
  if (r.unavailable) return "不开放";
  return "成功";
}


const welfareBusy = ref(false);
async function previewWelfare() {
  if (welfareBusy.value) return;
  welfareBusy.value = true;
  try {
    const r = await api.proxyCodeartsWelfarePreview();
    toast(r.message || (r.ok ? "已查询" : "查询失败"), r.ok ? "info" : "err");
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    welfareBusy.value = false;
  }
}


async function runCheckinChannel() {
  if (checkinBusy.value) return;
  const channel = activeChannel.value;
  checkinBusy.value = true;
  try {
    const r = await api.proxyCheckinRun({ channel, action: "checkin" });
    if (r.ok === false) {
      toast(r.message || "签到失败", "err");
      return;
    }
    putCheckin(channel, r.rows);
    checkinShownChannel.value = channel;
    checkinOpen.value = true;
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    checkinBusy.value = false;
    await refresh();
  }
}


async function runCheckinAccount(acc: ProxyAccount) {
  if (checkinBusy.value) return;
  checkinBusy.value = true;
  try {
    const r = await api.proxyCheckinRun({ channel: acc.channel, accountId: acc.id, action: "checkin" });
    if (r.ok === false) {
      toast(r.message || "签到失败", "err");
      return;
    }
    putCheckin(acc.channel, r.rows);
    checkinShownChannel.value = acc.channel;
    checkinOpen.value = true;
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    checkinBusy.value = false;
    await refresh();
  }
}


async function runTrial() {
  if (checkinBusy.value) return;
  checkinBusy.value = true;
  try {
    const r = await api.proxyCheckinRun({ channel: "workbuddy_ai", action: "trial" });
    if (r.ok === false) {
      toast(r.message || "领取失败", "err");
      return;
    }
    putCheckin("workbuddy_ai", r.rows);
    checkinShownChannel.value = "workbuddy_ai";
    checkinOpen.value = true;
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    checkinBusy.value = false;
    await refresh();
  }
}

const checkinDetail = ref<ProxyAccount | null>(null);

const today = ref(todayStr());


function checkinRowState(acc: ProxyAccount): "todo" | "done" | "fail" {
  const c = acc.checkin;
  if (!c || c.day !== today.value) return "todo";
  if (c.ok || c.already || c.unavailable) return "done";
  return "fail";
}


function checkinRowText(acc: ProxyAccount): string {
  const st = checkinRowState(acc);
  const L = checkinLabels(acc.channel);

  if (st === "done") return acc.checkin?.unavailable ? "不开放" : L.shortDone;
  if (st === "fail") return L.shortFail;
  return L.shortRun;
}


function checkinRowTitle(acc: ProxyAccount): string {
  const st = checkinRowState(acc);
  const L = checkinLabels(acc.channel);
  if (st === "done") return `点开查看今日${L.detail}`;
  if (st === "fail") return "点开查看本次失败原因";
  if (acc.channel === "workbuddy_ai") return "国际版无每日签到，点此领一次性加油包";
  if (acc.channel === "raccoon") return "登录送积分（幂等，锁定当日积分 7 天）";
  if (acc.channel === "modelscope") return "执行每日任务：会话触碰（登录 200 + 绑云 50）+ 收藏/喜欢至 20 次（+40 魔粒）。点赞是公开星标动作";
  if (acc.channel === "lobster") return "每日签到领 100 积分（常驻活动，需客户端版本 ≥ 2026.9.4）";
  if (isQoderChannel(acc.channel)) return "领取当前可领的活动 Credits（每日 100，10:00 UTC+8 刷新）；需完成任务的活动会跳过";
  return "对该账号执行每日签到";
}


function onRowCheckin(acc: ProxyAccount) {
  if (checkinRowState(acc) === "todo") void runCheckinAccount(acc);
  else checkinDetail.value = acc;
}


function checkinDetailTag(acc: ProxyAccount): { text: string; cls: string } {
  const L = checkinLabels(acc.channel);
  const c = acc.checkin;
  if (checkinRowState(acc) === "fail") {
    if (c?.needCaptcha) return { text: "需人机校验", cls: "tag-warn" };
    if (c?.deviceBurned) return { text: "指纹被消耗", cls: "tag-warn" };
    return { text: L.shortFail, cls: "tag-err" };
  }
  if (c?.unavailable) return { text: "服务不开放", cls: "tag-dim" };
  if (c?.already) return { text: "已完成（幂等）", cls: "tag-dim" };
  return { text: L.shortDone, cls: "tag-ok" };
}


function channelCheckinDone(ch: ProxyChannelView): boolean {
  const list = ch.accounts.filter((a) => a.hasToken && a.status !== "disabled");
  return list.length > 0 && list.every((a) => checkinRowState(a) === "done");
}


function checkinToolbarTitle(ch: ProxyChannelView): string {
  const L = checkinLabels(ch.id);
  if (!checkinBusy.value && channelCheckinDone(ch)) return `今日已全部完成，点击可重新执行（${L.shortRun}幂等，已完成的账号自动跳过）`;
  if (ch.id === "workbuddy_ai") return "国际版无每日签到，这是一次性 trial 加油包";
  if (ch.id === "zcode") return "领取当前可领的奖励套餐（周末包等）；需要人机校验时会弹官方验证窗";
  if (isQoderChannel(ch.id)) return "领取当前可领的活动 Credits（每日 100，10:00 UTC+8 刷新，领取后 30 天有效）。只处理可领取的活动，需完成任务的活动会跳过";
  return `对渠道内全部账号执行每日${L.shortRun === "签到" ? "签到" : L.shortRun}（幂等，已完成的账号自动跳过）`;
}


const labelsOf = (channel?: string) => checkinLabels(channel);


const autoDlg = ref<ProxyChannelView | null>(null);
const autoBusy = ref(false);
const autoForm = ref<{ enabled: boolean; time: string; jitterMin: number }>({ enabled: false, time: "09:00", jitterMin: 0 });

function openAutoCheckin(ch: ProxyChannelView) {
  autoDlg.value = ch;
  autoForm.value = {
    enabled: !!ch.checkinAuto?.enabled,
    time: ch.checkinAuto?.time || "09:00",
    jitterMin: Number(ch.checkinAuto?.jitterMin || 0),
  };
}

async function saveAutoCheckin() {
  const ch = autoDlg.value;
  if (!ch || autoBusy.value) return;
  autoBusy.value = true;
  try {
    const r = await api.proxyCheckinAutoSet({
      channel: ch.id,
      enabled: autoForm.value.enabled,
      time: autoForm.value.time || "09:00",
      jitterMin: Number(autoForm.value.jitterMin) || 0,
    });
    if (r.ok === false) {
      toast(r.message || "保存失败", "err");
      return;
    }
    autoDlg.value = null;
    const L = checkinLabels(ch.id);
    toast(
      r.enabled
        ? `${ch.display}：自动${L.shortRun}已开启（每天 ${r.time}${r.jitterMin ? ` 起随机 ${r.jitterMin} 分钟内` : ""}执行）`
        : `${ch.display}：自动${L.shortRun}已关闭`
    );
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    autoBusy.value = false;
    await refresh();
  }
}


const solvingCaptchaId = ref<string>("");

function hasFreshError(acc?: ProxyAccount | null): boolean {
  if (!acc || !acc.lastError) return false;
  return !acc.lastUsed || acc.lastError.at >= acc.lastUsed;
}


function isNeedCaptcha(acc?: ProxyAccount | null): boolean {
  if (!acc) return false;
  const msg = String((hasFreshError(acc) ? acc.lastError?.message : "") || acc.coolReason || "");
  return acc.channel === "zcode" && (/人机校验|验证码|3007|captcha|verify/i.test(msg));
}


async function runSolveCaptcha(acc: ProxyAccount) {
  if (!acc || solvingCaptchaId.value) return;
  solvingCaptchaId.value = acc.id;
  try {
    toast(`正在为「${acc.name || acc.id}」打开人机校验窗口…`, "info");
    const r = await api.proxyZcodeSolveCaptcha(acc.id);
    if (r.ok) {
      toast(r.message || "人机校验通过，账号已恢复可用", "info");
      if (errRow.value?.id === acc.id) errRow.value = null;
    } else {
      toast(r.message || "人机校验未完成", "err");
    }
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    solvingCaptchaId.value = "";
    await refresh();
  }
}

async function ideSwitch(acc: ProxyAccount) {
  if (ideSwitching.value) return;
  ideSwitching.value = acc.id;
  try {
    const r = await api.proxyIdeSwitch(acc.id);
    if (r.needConfirm) {

      pendingConfirm.value = { kind: "switch", accountId: acc.id, channel: acc.channel, name: acc.name || acc.uid || "", message: r.message || "", probe: r.probe || null };
      return;
    }
    toast(r.message || (r.ok ? "已切换" : "暂不支持"), r.ok ? "info" : "err");
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    ideSwitching.value = "";
    ideStatus.value = await api.proxyIdeStatus().catch(() => ideStatus.value);
  }
}


const pendingConfirm = ref<{ kind: "switch" | "claim" | "restore"; accountId: string; channel: string; name: string; message: string; probe: api.IdeSwitchProbe | null } | null>(null);

const confirmTitleText = computed(() => {
  const k = pendingConfirm.value?.kind;
  if (k === "claim") return "进入领取模式（临时借出指纹）";
  if (k === "restore") return "恢复本机锚定指纹";
  return `切换 ${channelName(pendingConfirm.value?.channel || "zcode")} 登录账号`;
});

const confirmActionText = computed(() => {
  const k = pendingConfirm.value?.kind;
  const verb = k === "claim" ? "进入领取模式" : k === "restore" ? "恢复本机指纹" : "切换并写入登录态";
  const p = pendingConfirm.value && pendingConfirm.value.probe;
  if (p && p.running) return p.relaunch ? `关闭客户端并${k === "switch" ? "切换" : "执行"}` : `关闭客户端（需手动重开）`;
  return verb;
});
const confirmBusy = ref(false);
async function confirmIdeSwitch() {
  const p = pendingConfirm.value;
  if (!p || confirmBusy.value) return;
  confirmBusy.value = true;
  try {
    const r = p.kind === "claim"
      ? await api.proxyZcodeClaimMode(p.accountId, true)
      : p.kind === "restore"
        ? await api.proxyZcodeRestoreMid(true)
        : await api.proxyIdeSwitch(p.accountId, true);
    toast(r.message || (r.ok ? "已完成" : "失败"), r.ok ? "info" : "err");
    if (r.ok) pendingConfirm.value = null;
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    confirmBusy.value = false;
    ideStatus.value = await api.proxyIdeStatus().catch(() => ideStatus.value);
    await refreshDevState();
  }
}

async function enterClaimMode(acc: ProxyAccount) {
  if (ideSwitching.value) return;
  ideSwitching.value = acc.id;
  try {
    const r = await api.proxyZcodeClaimMode(acc.id);
    if (r.needConfirm) {
      pendingConfirm.value = { kind: "claim", accountId: acc.id, channel: acc.channel, name: acc.name || acc.uid || "", message: r.message || "", probe: r.probe || null };
      return;
    }
    toast(r.message || (r.ok ? "已进入领取模式" : "无法进入领取模式"), r.ok ? "info" : "err");
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    ideSwitching.value = "";
    await refreshDevState();
  }
}


async function restoreRemoteMid() {
  if (devBusy.value) return;
  devBusy.value = true;
  try {
    const r = await api.proxyZcodeRestoreMid();
    if (r.needConfirm) {
      pendingConfirm.value = { kind: "restore", accountId: "", channel: "zcode", name: "", message: r.message || "", probe: r.probe || null };
      return;
    }
    toast(r.message || (r.ok ? "已恢复" : "恢复失败"), r.ok ? "info" : "err");
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    devBusy.value = false;
    await refreshDevState();
  }
}


async function zcodeRollback() {
  const r = await api.proxyZcodeSwitchRollback().catch((e) => ({ ok: false, message: String((e as Error).message || e) }));
  toast(r.message || (r.ok ? "已回滚" : "回滚失败"), r.ok ? "info" : "err");
}


const devDlgOpen = ref(false);
const devRows = ref<ZcodeDeviceRow[]>([]);
const devLiveMid = ref("");
const devAnchorMid = ref("");
const devClaimMode = ref(false);
const devBusy = ref(false);

async function openDeviceDiag() {
  devBusy.value = true;
  try {
    const r = await api.proxyZcodeDeviceStatus();
    devRows.value = r.rows || [];
    devLiveMid.value = r.liveMid || "";
    devAnchorMid.value = r.anchorMid || "";
    devClaimMode.value = !!r.claimMode;
    devDlgOpen.value = true;
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    devBusy.value = false;
  }
}


async function refreshDevState() {
  try {
    const r = await api.proxyZcodeDeviceStatus();
    devRows.value = r.rows || [];
    devLiveMid.value = r.liveMid || "";
    devAnchorMid.value = r.anchorMid || "";
    devClaimMode.value = !!r.claimMode;
  } catch {   }
}

async function runDeviceRepair(all: boolean) {
  if (devBusy.value) return;
  devBusy.value = true;
  try {
    const r = await api.proxyZcodeDeviceRepair(all);
    devRows.value = r.rows || [];
    devLiveMid.value = r.liveMid || "";
    toast(r.repaired ? `已给 ${r.repaired} 个账号重派全新设备指纹` : "当前没有需要修复的指纹", "info");
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    devBusy.value = false;
  }
}


const devHasIssue = computed(() => devRows.value.some((r) => r.conflictWith.length > 0 || r.burnedLikely || !r.deviceMid));


function ideSupported(acc: ProxyAccount) {
  if (capabilityBlocked(acc.channel, "ideSwitch")) return false;
  if (acc.channel === "trae") return false;

  if (acc.channel === "lobster") return false;

  if (acc.channel === "modelscope") return false;
  if (!ideStatus.value) return true;
  if (acc.channel === "raccoon") return ideStatus.value.raccoonInstalled !== false;
  if (acc.channel === "zcode") return ideStatus.value.zcodeInstalled !== false;
  if (acc.channel === "qoder") return ideStatus.value.qoderInstalled !== false;
  if (acc.channel === "qoder_intl") return ideStatus.value.qoderIntlInstalled !== false;
  if (acc.channel === "workbuddy_ai") return ideStatus.value.workbuddyAiInstalled !== false;
  if (acc.channel === "workbuddy") return ideStatus.value.workbuddyInstalled !== false;
  return false;
}

function ideTitle(acc: ProxyAccount) {
  if (capabilityBlocked(acc.channel, "ideSwitch")) {
    return platform.reason(acc.channel, "ideSwitch") || "当前平台不支持写回本机客户端登录态";
  }
  if (acc.channel === "trae") return "Trae 本地登录态为 ByteCrypto 加密信封（绑定设备密钥），无法构造合法信封，暂不支持写回";
  if (acc.channel === "lobster") return "LobsterAI 渠道走应用内回环 OAuth 登录（无需安装官方客户端），不支持写回本机登录态";
  if (acc.channel === "modelscope") return "ModelScope 渠道用你自建的 ms- 访问令牌（官方公开 API，无客户端登录态），不支持写回本机";
  if (acc.channel === "raccoon") return "把该账号写为小浣熊本机登录态（~/.box-agent/config/auth.json）；点击后弹确认框，确认即自动关闭客户端、写入、再重新打开，登录文件缺失时按号池凭据重建";
  if (acc.channel === "zcode") return "把该账号写为本机 ZCode 当前登录态（合并式写回，移动端远程连接地址保持不变）；点击后弹确认框，确认即自动关闭客户端、写入、再重新打开";
  if (!ideSupported(acc)) return "本机未找到对应客户端的登录文件（未安装或从未登录过）";
  return `把该账号写为本地 ${channelName(acc.channel)} 当前登录态；点击后弹确认框，确认即自动关闭客户端、写入、再重新打开`;
}

async function refreshOne(acc: ProxyAccount) {
  refreshingId.value = acc.id;
  try {
    await api.proxyAccountRefresh(acc.id);
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    refreshingId.value = "";
    await refresh();
  }
}

async function setStrategy(ch: ProxyChannelView, strategy: ProxyPoolStrategy) {
  try {
    await api.proxyPoolStrategy(ch.id, strategy);
    await refresh();
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  }
}

async function setCostTier(ch: ProxyChannelView, tier: ProxyCostTier) {
  try {
    await api.proxyPoolTier(ch.id, tier);
    await refresh();
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  }
}

async function toggleAccount(acc: ProxyAccount) {
  try {
    await api.proxyAccountToggle(acc.id, acc.status === "disabled");
    await refresh();
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  }
}


const coolOffId = ref("");

function startRename(acc: ProxyAccount) {
  renamingId.value = acc.id;
  renameText.value = acc.name || "";
}

async function commitRename(acc: ProxyAccount) {
  const name = renameText.value.trim();
  if (!name || name === acc.name) {
    renamingId.value = "";
    return;
  }
  try {
    const r = await api.proxyAccountRename(acc.id, name);
    if (r.ok === false) toast(r.message || "重命名失败", "err");
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    renamingId.value = "";
    renameText.value = "";
    await refresh();
  }
}


const noteOpen = ref(false);
const noteRow = ref<ProxyAccount | null>(null);
const noteText = ref("");
const noteBusy = ref(false);

function openNote(acc: ProxyAccount) {
  noteRow.value = acc;
  noteText.value = acc.note || "";
  noteOpen.value = true;
}

async function saveNote() {
  const acc = noteRow.value;
  if (!acc || noteBusy.value) return;
  const text = noteText.value.trim();
  noteBusy.value = true;
  try {
    const r = await api.proxyAccountNote(acc.id, text);
    if (r.ok === false) {
      toast(r.message || "保存失败", "err");
      return;
    }
    noteOpen.value = false;
    toast(text ? "备注已保存（将随 WebDAV 同步）" : "备注已清除");
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    noteBusy.value = false;
    await refresh();
  }
}

async function releaseCool(acc: ProxyAccount) {
  if (coolOffId.value) return;
  coolOffId.value = acc.id;
  try {
    const r = await api.proxyAccountCoolOff(acc.id);
    if (r.ok === false) {
      toast(r.message || "解除失败", "err");
      return;
    }
    toast(r.releasedModels ? `已解除冷却，并豁免 ${r.releasedModels} 个模型级冷却` : "已解除冷却");
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  } finally {
    coolOffId.value = "";
    await refresh();
  }
}

async function doDelete() {
  if (!delRow.value) return;
  try {
    await api.proxyAccountRemove(delRow.value.id);
    delOpen.value = false;
    await refresh();
  } catch (e) {
    toast(String((e as Error).message || e), "err");
  }
}

function openAdd(ch: ProxyChannelView) {
  addChannel.value = ch.id;


  addMethod.value = allowedMethods(ch.id)[0] || "oauth";
  pasteJson.value = "";
  pasteMsg.value = "";
  pasteErr.value = false;
  fileMsg.value = "";
  fileErr.value = false;
  oauthMsg.value = "";
  oauthMode.value = "";
  oauthUserCode.value = "";
  callbackInput.value = "";
  callbackMsg.value = "";
  smsPhone.value = "";
  smsCode.value = "";
  smsTicket.value = "";
  smsMsg.value = "";
  smsErr.value = false;
  scanMsg.value = "";
  scanErr.value = false;
  scanList.value = [];
  addOpen.value = true;


  if (addMethod.value === "local") loadScan();
}


function closeAdd() {
  addOpen.value = false;
  if (oauthWaiting.value) cancelOauth();


  cancelCaptcha();
}

function switchMethod(m: AddMethod) {
  if (oauthWaiting.value) return;
  addMethod.value = m;
  if (m === "local" && !scanList.value.length) loadScan();
}

async function beginOauth() {
  if (oauthWaiting.value) return;

  if (addChannel.value === "autoclaw_intl") return beginAutoclawOauth();
  oauthWaiting.value = true;
  oauthMsg.value =
    addChannel.value === "raccoon"
      ? "已弹出应用内授权窗，完成登录后自动截获授权码加入号池（3 分钟超时）…"
      : isClineChannel(addChannel.value)
        ? "已在浏览器打开 Cline 授权页（已带用户码，确认即可），确认后自动加入号池（5 分钟超时）…"
        : "已在浏览器打开官方登录页，完成授权后自动加入号池（3 分钟超时）…";
  oauthUserCode.value = "";
  callbackMsg.value = "";
  try {
    const r = await api.proxyOauthBegin(addChannel.value);
    if (r.ok === false) {
      oauthMsg.value = r.message || "无法启动登录";
      oauthWaiting.value = false;
      return;
    }
    oauthMode.value = r.mode || "";
    oauthUserCode.value = r.userCode || "";
  } catch (e) {
    oauthMsg.value = String((e as Error).message || e);
    oauthWaiting.value = false;
  }
}

async function beginAutoclawOauth() {
  oauthWaiting.value = true;
  oauthMsg.value = "正在获取风控配置…";
  callbackMsg.value = "";
  try {
    const cfg = await api.proxyAutoclawCaptchaConfig("autoclaw_intl");
    if (!cfg.ok || !cfg.enabled) throw new Error("上游未启用网页登录（或风控配置不可用），请改用「从本机软件导入」");
    if (!cfg.prefix || !cfg.sceneId) throw new Error("风控验证配置不完整，请稍后重试");
    oauthMsg.value = "请在弹出的滑块中完成验证（官方要求的风控步骤）…";
    const answer = (await solveCaptcha(
      { region: cfg.region || "ga", prefix: cfg.prefix, sceneId: cfg.sceneId },
      async (verifyParam) => {
        const r = await api.proxyOauthBeginWithCaptcha("autoclaw_intl", verifyParam, "zai");
        if (r.ok === false) throw new Error(r.message || "无法启动登录");
        return { url: r.url, mode: r.mode };
      },
    )) as { url?: string; mode?: string };
    oauthMode.value = answer.mode || "";
    oauthMsg.value = "已在浏览器打开官方登录页，完成授权后自动加入号池（3 分钟超时）…";
  } catch (e) {
    if (e instanceof CaptchaCancelledError) {
      oauthWaiting.value = false;
      oauthMsg.value = "";
      return;
    }
    oauthMsg.value = String((e as Error).message || e);
    oauthWaiting.value = false;
  }
}

function startSmsCountdown() {
  smsCountdown.value = 60;
  if (smsTimer) clearTimeout(smsTimer);
  smsTimer = setTimeout(function tick() {
    smsCountdown.value -= 1;
    if (smsCountdown.value > 0) smsTimer = setTimeout(tick, 1000);
  }, 1000);
}

async function sendSms() {
  if (smsBusy.value || smsCountdown.value > 0) return;
  const profile = SMS_PROFILES[addChannel.value];
  if (!profile) {
    smsMsg.value = "该渠道不支持手机验证码登录";
    smsErr.value = true;
    return;
  }
  const phone = smsPhone.value.trim();
  if (!profile.phoneRe.test(phone.replace(/[\s-]/g, ""))) {
    smsMsg.value = "请输入 11 位国内手机号";
    smsErr.value = true;
    return;
  }
  smsBusy.value = true;
  smsMsg.value = "";
  smsErr.value = false;
  try {
    const r = await profile.send(phone);
    if (!r.ok) throw new Error(r.message || "验证码发送失败");
    smsTicket.value = r[profile.ticketKey] || "";
    smsMsg.value = "验证码已发送，请查收短信（约 1 分钟内到达）";
    startSmsCountdown();
  } catch (e) {
    smsMsg.value = String((e as Error).message || e);
    smsErr.value = true;
  } finally {
    smsBusy.value = false;
  }
}

async function submitSms() {
  if (smsBusy.value) return;
  const profile = SMS_PROFILES[addChannel.value];
  const code = smsCode.value.trim();
  if (!/^\d{4,8}$/.test(code)) {
    smsMsg.value = "请输入短信验证码（数字）";
    smsErr.value = true;
    return;
  }
  if (!profile) {
    smsMsg.value = "该渠道不支持手机验证码登录";
    smsErr.value = true;
    return;
  }
  smsBusy.value = true;
  smsMsg.value = "";
  smsErr.value = false;
  try {
    const r = await profile.login(smsPhone.value.trim(), code, smsTicket.value);
    if (!r.ok) throw new Error(r.message || "登录失败");
    smsMsg.value = "";
    toast(`${channelName(addChannel.value)} 登录成功，账号已加入号池`);
    closeAdd();
    await refresh();
  } catch (e) {
    smsMsg.value = String((e as Error).message || e);
    smsErr.value = true;
  } finally {
    smsBusy.value = false;
  }
}

async function cancelOauth() {
  await api.proxyOauthCancel().catch(() => {});
  oauthWaiting.value = false;
  oauthMsg.value = "";
  oauthMode.value = "";
  oauthUserCode.value = "";
}

function reauthAccount(acc: ProxyAccount) {
  addChannel.value = acc.channel;
  addOpen.value = true;


  if (NO_OAUTH_CHANNELS.includes(acc.channel)) {
    addMethod.value = allowedMethods(acc.channel)[0] || "paste";
    scanMsg.value = "CatPaw 凭证过期时：先在 CatPaw 客户端重新登录，再点上方「重新扫描」→「导入」覆盖本机登录态";
    scanErr.value = false;
    loadScan();
    return;
  }


  addMethod.value = allowedMethods(acc.channel)[0] || "oauth";
  if (addMethod.value === "oauth") beginOauth();
}


async function submitCallback() {
  if (callbackBusy.value || !callbackInput.value.trim()) return;
  callbackBusy.value = true;
  callbackMsg.value = "";
  try {
    const r = await api.proxyOauthSubmitCallback(addChannel.value, callbackInput.value.trim());
    callbackMsg.value = r.ok ? "已提交，正在换取凭据…" : r.message || "提交失败";
    if (r.ok) callbackInput.value = "";
  } catch (e) {
    callbackMsg.value = String((e as Error).message || e);
  } finally {
    callbackBusy.value = false;
  }
}

async function loadScan() {
  if (scanBusy.value) return;
  scanBusy.value = true;
  scanErr.value = false;
  try {
    scanList.value = await api.proxyScan(addChannel.value);
    scanMsg.value = scanList.value.length ? `发现 ${scanList.value.length} 个候选登录态` : "未在本机发现可导入的登录态";
  } catch (e) {
    scanErr.value = true;
    scanMsg.value = String((e as Error).message || e);
  } finally {
    scanBusy.value = false;
  }
}


const scanRows = computed(() =>
  scanList.value
    .filter((c) => c.channel === addChannel.value)
    .sort((a, b) => {
      if (a.imported !== b.imported) return a.imported ? 1 : -1;
      return 0;
    })
);

const scanKey = (c: ProxyScanCandidate) => `${c.channel}:${c.file}`;

async function importScan(c: ProxyScanCandidate, opts?: { silent?: boolean }) {
  if (scanImporting.value) return;
  scanImporting.value = scanKey(c);
  if (!opts?.silent) scanErr.value = false;
  try {
    const idx = scanList.value.indexOf(c);
    const r = await api.proxyScanImport(idx, c.channel, c.file, c.uid);
    scanMsg.value = r.message || (r.updated ? "已更新该账号凭据" : "已加入号池");
    if (!opts?.silent) {
      await loadScan();
      await refresh();
    }
    return r.ok;
  } catch (e) {
    scanErr.value = true;
    scanMsg.value = String((e as Error).message || e);
    return false;
  } finally {
    scanImporting.value = "";
  }
}


async function importAllScan() {
  const targets = scanRows.value.filter((c) => !c.encrypted && !c.imported);
  if (!targets.length) {
    scanErr.value = true;
    scanMsg.value = "没有可导入的候选（已全部导入或不含可用凭据）";
    return;
  }
  let okCount = 0;
  for (const c of targets) {
    if (await importScan(c, { silent: true })) okCount++;
  }
  scanMsg.value = `已导入 ${okCount} 个账号`;
  await loadScan();
  await refresh();
}


async function doPasteJson() {
  if (pasteBusy.value || !pasteJson.value.trim()) return;
  pasteBusy.value = true;
  pasteMsg.value = "";
  try {


    if (addChannel.value === "modelscope") {
      const r = await api.proxyAccountAdd({ channel: "modelscope", token: pasteJson.value.trim() });
      pasteErr.value = !r.ok;
      pasteMsg.value = r.message || (r.ok ? "令牌有效，已加入号池" : "入池失败");
      if (r.ok) {
        await refresh();
        pasteJson.value = "";
      }
      return;
    }
    const r = await api.proxyAccountImportJson(addChannel.value, pasteJson.value);
    pasteErr.value = !r.ok;
    pasteMsg.value = r.message || (r.ok ? "导入完成" : "导入失败");
    if (r.ok) {
      await refresh();
      if ((r.added ?? 0) > 0) pasteJson.value = "";
    }
  } catch (e) {
    pasteErr.value = true;
    pasteMsg.value = String((e as Error).message || e);
  } finally {
    pasteBusy.value = false;
  }
}


async function doImportFile() {
  if (fileBusy.value) return;
  fileBusy.value = true;
  fileMsg.value = "";
  try {
    const r = await api.proxyAccountImportFile(addChannel.value);
    if (r.canceled) return;
    fileErr.value = !r.ok;
    fileMsg.value = r.message || (r.ok ? "导入完成" : "导入失败");
    if (r.ok) await refresh();
  } catch (e) {
    fileErr.value = true;
    fileMsg.value = String((e as Error).message || e);
  } finally {
    fileBusy.value = false;
  }
}

const active = computed(() => app.activeModule === "proxy" && app.activePage === "agents");
watch(active, (on) => {
  if (!on) return;
  now.value = Date.now();

  switcherCollapsed.value = true;
  refresh();
});


const now = ref(Date.now());
let nowTimer: number | undefined;

function tickNow() {
  if (!active.value) return;
  const t = todayStr();
  if (t !== today.value) today.value = t;
  const needs = pool.value.some(
    (c) =>
      (c.health && c.health.until > now.value) ||
      c.accounts.some(
        (a) =>
          (a.status === "cooling" && a.coolUntil) ||
          (a.modelCool || []).some((m) => m.until > now.value)
      )
  );
  if (needs) now.value = Date.now();
}
function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

function coolLeft(acc: ProxyAccount): string {
  if (acc.status !== "cooling" || !acc.coolUntil) return "";
  return acc.coolUntil > now.value ? fmtLeft(acc.coolUntil - now.value) : "";
}

function modelCoolLeft(acc: ProxyAccount): string {
  const list = (acc.modelCool || []).filter((m) => m.until > now.value);
  if (!list.length) return "";
  return fmtLeft(Math.min(...list.map((m) => m.until)) - now.value);
}

function channelCoolLeft(ch: ProxyChannelView): string {
  if (!ch.health || ch.health.until <= now.value) return "";
  return fmtLeft(ch.health.until - now.value);
}

function modelCoolTitle(acc: ProxyAccount): string {
  return (acc.modelCool || [])
    .map((m) => `${m.model}：${m.reason || "模型级冷却"}，至 ${fmtClock(m.until)}`)
    .join("\n");
}

function fmtClock(ts: number): string {
  return new Date(ts).toLocaleTimeString("zh-CN", { hour12: false });
}


const uidRow = ref<ProxyAccount | null>(null);
const uidCopied = ref(false);
async function copyUid() {
  if (!uidRow.value?.uid) return;
  try {
    await navigator.clipboard.writeText(uidRow.value.uid);
    uidCopied.value = true;
    setTimeout(() => (uidCopied.value = false), 1600);
  } catch {
    toast("复制失败，请手动选择复制", "err");
  }
}


const errRow = ref<ProxyAccount | null>(null);
const errCopied = ref(false);
async function copyErr() {
  if (!errRow.value?.lastError) return;
  try {
    await navigator.clipboard.writeText(errRow.value.lastError.message);
    errCopied.value = true;
    setTimeout(() => (errCopied.value = false), 1600);
  } catch {
    toast("复制失败，请手动选择复制", "err");
  }
}

const scheduleRefresh = coalesceAsync(refresh, 1200);

onMounted(() => {
  nowTimer = window.setInterval(tickNow, 1000);
  refresh();
  offEvent = api.onUpdateEvent((e) => {
    const p = e as { event?: string; type?: string; ok?: boolean; message?: string; channel?: string };
    if (p.event !== "proxy") return;
    if (p.type === "oauth-done") {
      oauthWaiting.value = false;
      oauthMode.value = "";
      oauthUserCode.value = "";


      const noCheckin = NO_CHECKIN_CHANNELS.includes((p.channel || addChannel.value) as ProxyChannelId);
      oauthMsg.value = p.ok ? `登录成功，已加入号池${noCheckin ? "" : "（已自动签到）"}` : `登录失败：${p.message || ""}`;
      if (p.ok) {
        addOpen.value = false;
        refresh();
      }
    } else if (p.type === "credits" || p.type === "status" || p.type === "channel-health") {
      if (active.value) scheduleRefresh();
    }
  });
});
onUnmounted(() => {
  if (offEvent) offEvent();
  scheduleRefresh.cancel();
  if (nowTimer) clearInterval(nowTimer);
  if (smsTimer) clearTimeout(smsTimer);
  cancelCaptcha();
});
</script>

<template>
  <section class="page">
    <div class="page-body">


      <div class="ch-switch">
        <div v-if="switcherCollapsed" class="ch-strip">

          <div class="ch-strip-list" aria-label="渠道切换">
            <span v-if="!pool.length" class="ch-strip-empty">加载中…</span>
            <el-tooltip
              v-for="ch in pool"
              :key="ch.id"
              :content="stripTip(ch)"
              placement="top"
              :show-after="140"
            >
              <button
                class="ch-sq"
                :class="{ active: activeChannel === ch.id }"
                :aria-pressed="activeChannel === ch.id"
                :aria-label="stripTip(ch)"
                @click="activeChannel = ch.id"
              >
                <img v-if="CHANNEL_ICONS[ch.id]" :src="CHANNEL_ICONS[ch.id]" alt="" />
                <b v-else>{{ channelInitial(ch.id, ch.display) }}</b>

                <span v-if="ch.health && ch.health.until > now" class="ch-sq-dot" aria-hidden="true"></span>
              </button>
            </el-tooltip>
          </div>
          <el-tooltip content="展开全部渠道" placement="top" :show-after="140">
            <button class="ch-sq ch-sq-arrow" :disabled="!pool.length" aria-label="展开全部渠道" @click="switcherCollapsed = false">
              <svg viewBox="0 0 24 24" width="14" height="14"><path d="M5 9 L12 16 L19 9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </el-tooltip>
        </div>
        <template v-else>

          <div class="channel-switch">
            <button
              v-for="ch in pool"
              :key="ch.id"
              class="channel-btn"
              :class="{ active: activeChannel === ch.id }"
              @click="activeChannel = ch.id"
            >
              <span class="ch-text">
                <span class="ch-name">{{ ch.display }}</span>
                <span class="ch-sub">
                  {{ ch.summary.accountCount ? `${ch.summary.onlineCount}/${ch.summary.accountCount}可用` : "0/0可用" }}
                  <em v-if="ch.health && ch.health.until > now" class="ch-degrade">降级 {{ channelCoolLeft(ch) }}</em>
                </span>
              </span>
            </button>
          </div>
          <div class="ch-strip-foot">
            <el-tooltip content="收起渠道切换" placement="top" :show-after="140">
              <button class="ch-sq ch-sq-arrow" aria-label="收起渠道切换" @click="switcherCollapsed = true">
                <svg viewBox="0 0 24 24" width="14" height="14"><path d="M5 16 L12 9 L19 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </button>
            </el-tooltip>
          </div>
        </template>
      </div>
      <template v-for="ch in pool" :key="ch.id">
      <div v-if="ch.id === activeChannel" class="card channel-panel" style="margin-bottom: 12px">
        <div class="card-title">
          {{ ch.display }}
          <span class="tag" :class="ch.summary.onlineCount > 0 ? 'tag-ok' : 'tag-dim'">
            {{ ch.summary.accountCount ? `${ch.summary.onlineCount}/${ch.summary.accountCount} 可用` : "空号池" }}
          </span>
          <span v-if="ch.health && ch.health.until > now" class="tag tag-err" :title="ch.health.reason || '渠道降级，流量已走其他渠道'">
            降级中 · {{ channelCoolLeft(ch) }}后回切
          </span>
          <span v-if="ch.summary.expiringSoon" class="tag tag-warn">24h 内有到期</span>
          <span v-if="costTierName(ch.costTier) !== '普通'" class="tag" :class="ch.costTier === 'free' ? 'tag-ok' : 'tag-dim'">{{ costTierName(ch.costTier) }}</span>


          <span class="panel-tools">
            <el-tooltip content="渠道账号调度策略与成本档位" placement="top">
              <button class="btn btn-sm" @click="openStrategy(ch)">调度策略</button>
            </el-tooltip>
            <button class="btn btn-sm" @click="openAdd(ch)">添加账号</button>

            <template v-if="selectedCount">
              <el-tooltip content="把选中账号导出为 JSON 文件（含明文 token/refreshToken，可直接用于其他软件）" placement="top">
                <button class="btn btn-sm" @click="exportOpen = true">导出</button>
              </el-tooltip>
              <el-tooltip content="删除选中的账号（本地加密凭据一并删除，删除会经 WebDAV 同步传播到其他设备）" placement="top">
                <button class="btn btn-sm danger" :disabled="batchDelBusy" @click="batchDelOpen = true">批量删除</button>
              </el-tooltip>
            </template>
            <el-tooltip v-if="ch.id === 'workbuddy_ai'" :content="checkinToolbarTitle(ch)" placement="top">
              <button
                class="btn btn-sm"
                :class="{ 'btn-checkin-done': !checkinBusy && channelCheckinDone(ch) }"
                :disabled="checkinBusy"
                @click="runTrial"
              >{{ checkinBusy ? "领取中…" : channelCheckinDone(ch) ? labelsOf(ch.id).done : labelsOf(ch.id).run }}</button>
            </el-tooltip>
            <el-tooltip v-else-if="ch.id === 'zcode' && zcodeHasReward" :content="checkinToolbarTitle(ch)" placement="top">
              <button
                class="btn btn-sm"
                :class="{ 'btn-checkin-done': !checkinBusy && channelCheckinDone(ch) }"
                :disabled="checkinBusy"
                @click="runCheckinChannel"
              >{{ checkinBusy ? "领取中…" : channelCheckinDone(ch) ? labelsOf(ch.id).done : labelsOf(ch.id).run }}</button>
            </el-tooltip>
            <el-tooltip v-else-if="isQoderChannel(ch.id)" :content="checkinToolbarTitle(ch)" placement="top">
              <button
                class="btn btn-sm"
                :class="{ 'btn-checkin-done': !checkinBusy && channelCheckinDone(ch) }"
                :disabled="checkinBusy"
                @click="runCheckinChannel"
              >{{ checkinBusy ? "领取中…" : channelCheckinDone(ch) ? labelsOf(ch.id).done : labelsOf(ch.id).run }}</button>
            </el-tooltip>
            <el-tooltip v-else-if="ch.id !== 'zcode' && !NO_CHECKIN_CHANNELS.includes(ch.id)" :content="checkinToolbarTitle(ch)" placement="top">
              <button
                class="btn btn-sm"
                :class="{ 'btn-checkin-done': !checkinBusy && channelCheckinDone(ch) }"
                :disabled="checkinBusy"
                @click="runCheckinChannel"
              >
                {{ checkinBusy ? "签到中…" : channelCheckinDone(ch) ? labelsOf(ch.id).done : labelsOf(ch.id).run }}
              </button>
            </el-tooltip>

            <el-tooltip v-if="ch.id === 'codearts'" content="只读探测今天有什么可领（不发写请求）；真正领取点左侧「一键领福利」" placement="top">
              <button class="btn btn-sm" :disabled="welfareBusy" @click="previewWelfare">{{ welfareBusy ? "查询中…" : "查看可领" }}</button>
            </el-tooltip>

            <el-tooltip v-if="!NO_CHECKIN_CHANNELS.includes(ch.id)" :content="`${labelsOf(ch.id).auto}设置：自定义每天执行时间与抖动`" placement="top">
              <button
                class="btn btn-sm"
                :class="{ 'btn-auto-on': ch.checkinAuto?.enabled }"
                @click="openAutoCheckin(ch)"
              >
                <i class="ph ph-clock"></i>{{ labelsOf(ch.id).auto }}
              </button>
            </el-tooltip>
            <el-tooltip v-if="ch.id === 'zcode'" content="设备指纹（deviceMid）诊断与修复：多账号共用同一枚指纹时，一个账号领取周末套餐会把全组账号的当周资格烧掉（服务端提示「不符合领取条件」/1004）。修复即给这些账号重派全新随机指纹" placement="top">
              <button
                class="btn btn-sm"
                :class="{ 'btn-warning': devHasIssue }"
                :disabled="devBusy"
                @click="openDeviceDiag"
              >{{ devBusy ? "检测中…" : devHasIssue ? "指纹异常" : "指纹诊断" }}</button>
            </el-tooltip>
            <el-tooltip v-if="ch.id === 'zcode' && devClaimMode" content="本机指纹当前借出给某账号领周末套餐（领取模式），手机远程连接不可用；点击写回本机锚定指纹并重启客户端，远程即恢复" placement="top">
              <button
                class="btn btn-sm btn-warning"
                :disabled="devBusy"
                @click="restoreRemoteMid"
              >{{ devBusy ? "恢复中…" : "恢复本机指纹" }}</button>
            </el-tooltip>
            <el-tooltip v-if="ch.id === 'zcode'" content="切号出问题或移动端远程连接异常时，一键还原到最近一次切换前的状态" placement="top">
              <button
                class="btn btn-sm"
                @click="zcodeRollback"
              >切号回滚</button>
            </el-tooltip>
            <button class="btn btn-sm btn-primary" :disabled="refreshingChannel" @click="refreshCurrentChannel">
              {{ refreshingChannel ? "刷新中…" : "刷新" }}
            </button>
          </span>
        </div>
        <div v-if="activePlatformNotice" class="platform-banner">
          <i class="ph ph-warning-circle"></i><span>{{ activePlatformNotice }}</span>
        </div>

        <div class="agg">
          <div class="agg-item">
            <span>总余额</span>
            <div class="agg-val">
              <el-tooltip
                :content="ch.id === 'zcode' ? `${fmtInt(ch.summary.totalCredits)} Tokens` : (isQoderChannel(ch.id) ? `${fmtCredits(ch.summary.totalCredits)} Credits（精确值 ${ch.summary.totalCredits}）` : '')"
                :disabled="ch.id !== 'zcode' && !isQoderChannel(ch.id)"
                placement="top"
              >
                <b>{{ fmtBalance(ch.summary.totalCredits, ch.id) }}</b>
              </el-tooltip>

              <em class="agg-unit">{{ balanceUnit(ch.id) }}</em>
            </div>
          </div>
          <div class="agg-item"><span>账号数</span><b>{{ ch.summary.accountCount }}</b></div>
          <div class="agg-item"><span>可用</span><b>{{ ch.summary.onlineCount }}</b></div>
          <div class="agg-item"><span>最早到期</span><b>{{ ch.summary.earliestExpire ? fmtDate(ch.summary.earliestExpire) : "-" }}</b></div>
          <div class="agg-item"><span>今日消耗</span><b>{{ ch.summary.todayReq }} 次 · {{ fmtK(ch.summary.todayTokens) }}</b></div>
          <div class="agg-item"><span>上次刷新</span><b>{{ fmtAgo(ch.summary.lastCreditsAt) }}</b></div>
        </div>

        <div class="table-scroll" style="margin-top: 8px">
          <table class="table table-bare pool-tbl">
            <thead>
              <tr>
                <th class="sel-col">
                  <input type="checkbox" :checked="allSelected" :disabled="!ch.accounts.length" @change="toggleSelectAll" />
                </th>
                <th>账号</th><th>状态</th><th>{{ ch.id === 'zcode' ? 'Token 余额' : '余额' }}</th><th>到期</th><th>今日</th><th>操作</th>
              </tr>
            </thead>
            <tbody>

              <template v-if="loading && !ch.accounts.length">
                <tr v-for="n in 4" :key="'sk-' + n">
                  <td class="sel-col"><div class="skeleton" style="height: 14px; width: 14px; margin: 0 auto"></div></td>
                  <td>
                    <div class="skeleton" style="height: 20px; width: 120px; margin: 0 auto"></div>
                  </td>
                  <td>
                    <div class="skeleton" style="height: 18px; width: 50px; margin: 0 auto"></div>
                  </td>
                  <td>
                    <div class="skeleton" style="height: 18px; width: 70px; margin: 0 auto"></div>
                  </td>
                  <td>
                    <div class="skeleton" style="height: 18px; width: 80px; margin: 0 auto"></div>
                  </td>
                  <td>
                    <div class="skeleton" style="height: 18px; width: 90px; margin: 0 auto"></div>
                  </td>
                  <td style="text-align: right"><div class="skeleton" style="height: 20px; width: 140px; margin-left: auto"></div></td>
                </tr>
              </template>
              <tr v-else-if="!ch.accounts.length">
                <td colspan="7" style="text-align: center; color: var(--text-3); padding: 24px 0">
                  号池为空 —— 点「添加账号」：OAuth 登录 / 从本机软件导入 / 文件导入 / 手动粘贴
                </td>
              </tr>
              <template v-else>
                <template v-for="(acc, i) in ch.accounts" :key="acc.id">
                <tr :style="{ '--i': i }" @click="onRowClick($event, acc)">
                  <td class="sel-col">
                    <input type="checkbox" :checked="selectedIds.has(acc.id)" @change="toggleSelect(acc.id)" />
                  </td>
                  <td class="acc-cell">
                    <button
                      v-if="acc.packages && acc.packages.length"
                      class="pkg-caret"
                      :class="{ open: expandedIds.has(acc.id) }"
                      :title="(expandedIds.has(acc.id) ? '收起' : '展开') + pkgFallbackName(acc.channel) + '明细'"
                      @click="togglePkg(acc.id)"
                    >


                      <svg viewBox="0 0 24 24" width="14" height="14"><path d="M9 5 L15 12 L9 19" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </button>
                    <span
                      v-if="renamingId !== acc.id"
                      class="acc-name"
                      :title="(acc.name || '（未命名账号）') + '（点击重命名）'"
                      @click="startRename(acc)"
                    >{{ acc.name || "（未命名账号）" }}</span>
                    <input
                      v-else
                      v-model="renameText"
                      class="input input-xs"
                      style="width: 120px"
                      @blur="commitRename(acc)"
                      @keydown.enter="commitRename(acc)"
                      @keydown.esc="renamingId = ''"
                    />
                      <span class="acc-sub">
                      <span class="acc-src">{{ SOURCE_NAMES[acc.source] || acc.source }}</span>
                      <i>·</i>
                      <button
                        class="acc-uid mono"
                        :disabled="!acc.uid"
                        :title="acc.uid ? '点击查看完整 UID' : undefined"
                        @click="uidRow = acc"
                      >
                        {{ acc.uid ? "UID" : "无 UID" }}
                      </button>
                      <template v-if="acc.note">
                        <i>·</i>
                        <span class="acc-note" :title="`${acc.note}（点击编辑备注）`" @click="openNote(acc)">{{ acc.note }}</span>
                      </template>
                      <template v-if="acc.liveHere">
                        <i>·</i>
                        <span class="tag tag-info acc-live" :title="`${ch.display} 客户端在本机当前登录的就是这个账号`"><i class="ph ph-desktop-tower"></i>本机登录</span>
                      </template>
                    </span>
                  </td>
                  <td>

                    <span
                      class="pill status-tag"
                      :title="hasFreshError(acc) ? '点击查看最近一次上游错误' : undefined"
                      :class="[isNeedCaptcha(acc) ? 'warn' : acc.status === 'online' ? 'ok' : acc.status === 'cooling' ? 'warn' : acc.status === 'disabled' ? 'blue' : 'err', { 'has-err': hasFreshError(acc) }]"
                      @click="hasFreshError(acc) && (errRow = acc)"
                    >
                      {{ isNeedCaptcha(acc) ? "需过码" : (ACCOUNT_STATUS[acc.status]?.text || acc.status) }}
                    </span>

                    <span v-if="coolLeft(acc)" class="cool-left mono">剩 {{ coolLeft(acc) }}</span>

                    <span v-if="modelCoolLeft(acc)" class="cool-left mono" :title="modelCoolTitle(acc)">模型冷却剩 {{ modelCoolLeft(acc) }}</span>
                  </td>
                  <td class="mono num">
                    <span :title="acc.channel === 'zcode' && acc.credits > 0 ? `${fmtInt(acc.credits)} Tokens` : undefined">{{ acc.hasToken ? (acc.credits === -1 ? "不限" : fmtBalance(acc.credits, acc.channel)) : "-" }}</span>
                  </td>
                  <td class="mono">{{ acc.expiresAt ? fmtDate(acc.expiresAt) : "-" }}</td>
                  <td class="mono num">{{ acc.todayReq }} 次 · {{ fmtK(acc.todayTokens) }}</td>
                  <td style="text-align: right">
                    <button class="btn-link btn-sm" :disabled="refreshingId === acc.id" @click="refreshOne(acc)">
                      {{ refreshingId === acc.id ? "刷新中…" : "刷新" }}
                    </button>
                    <button
                      v-if="acc.hasToken && acc.channel !== 'zcode' && !NO_CHECKIN_CHANNELS.includes(acc.channel)"
                      class="btn-link btn-sm"
                      :title="checkinRowTitle(acc)"
                      :class="{ 'ck-done': checkinRowState(acc) === 'done', 'ck-fail': checkinRowState(acc) === 'fail' }"
                      :disabled="checkinBusy && checkinRowState(acc) === 'todo'"
                      @click="onRowCheckin(acc)"
                    >
                      {{ checkinRowText(acc) }}
                    </button>
                    <button
                      v-if="acc.channel === 'zcode'"
                      class="btn-link btn-sm"
                      :title="isNeedCaptcha(acc) ? '触发了上游阿里云人机校验，点击弹出验证码窗口进行过码' : '手动完成一次阿里云人机校验以刷新上游风控信誉'"
                      :class="{ 'btn-captcha-warn': isNeedCaptcha(acc) }"
                      :disabled="solvingCaptchaId === acc.id"
                      @click="runSolveCaptcha(acc)"
                    >
                      {{ solvingCaptchaId === acc.id ? "过码中…" : (isNeedCaptcha(acc) ? "需过码" : "过码") }}
                    </button>
                    <button
                      v-if="acc.channel === 'zcode'"
                      class="btn-link btn-sm"
                      title="领取模式（人工操作）：把本机指纹临时借出为该账号专属指纹并重启客户端，之后在官方客户端里点「限时可领取」人工领取周末套餐；领完回工具栏点「恢复本机指纹」。期间手机远程不可用"
                      :disabled="ideSwitching === acc.id"
                      @click="enterClaimMode(acc)"
                    >
                      {{ ideSwitching === acc.id ? "处理中…" : "领取模式" }}
                    </button>
                    <button
                      class="btn-link btn-sm"
                      :title="ideTitle(acc) || undefined"
                      :disabled="ideSwitching === acc.id || !ideSupported(acc)"
                      @click="ideSwitch(acc)"
                    >
                      {{ ideSwitching === acc.id ? "切换中…" : "切换" }}
                    </button>
                    <button
                      v-if="acc.status === 'cooling' || (acc.modelCool && acc.modelCool.length)"
                      class="btn-link btn-sm"
                      :title="acc.status === 'cooling'
                        ? '立即结束冷却，账号马上回到可用调度（同时豁免其模型级冷却）'
                        : '该账号部分模型在冷却中（6004 限流/11102 不支持），解除后这些模型立即恢复可用'"
                      :disabled="coolOffId === acc.id"
                      @click="releaseCool(acc)"
                    >
                      {{ coolOffId === acc.id ? "解除中…" : "解冷却" }}
                    </button>
                    <button
                      v-if="acc.status === 'relogin'"
                      class="btn-link btn-sm"
                      title="该账号登录态已过期，点击重新授权登录以恢复在线"
                      style="color: var(--warn, #e5b454);"
                      @click="reauthAccount(acc)"
                    >
                      重登
                    </button>
                    <button class="btn-link btn-sm" @click="toggleAccount(acc)">{{ acc.status === "disabled" ? "启用" : "停用" }}</button>
                    <button class="btn-link btn-sm" title="添加 / 编辑备注（随 WebDAV 同步到其他设备）" @click="openNote(acc)">备注</button>
                    <button class="btn-link btn-sm danger" @click="delRow = acc; delOpen = true">删除</button>
                  </td>
                </tr>


                <tr v-if="expandedIds.has(acc.id) && acc.packages && acc.packages.length" class="pkg-row">
                  <td colspan="7" class="pkg-cell">
                    <table class="pkg-tbl">
                      <tbody>
                        <tr>
                          <th>{{ pkgFallbackName(acc.channel) }}</th><th class="num">已用</th><th class="num">总额</th><th class="num">剩余</th><th>到期</th><th class="num">剩余天数</th><th>状态</th>
                        </tr>
                        <tr v-for="(pkg, pi) in acc.packages" :key="pkg.code || pi">
                          <td class="pkg-name">
                            <span :title="pkg.name || undefined">{{ pkg.name || pkgFallbackName(acc.channel) }}</span>
                            <div
                              v-if="pkg.total > 0"
                              class="pkg-bar"
                              :title="`已用 ${fmtPkgUsed(pkg.used, pkg.total, acc.channel)} / 总额 ${fmtPkgTotal(pkg.total, pkg.remaining, acc.channel)}`"
                            >
                              <span class="pkg-bar-used" :style="{ width: pkgUsedPct(pkg) + '%' }" />
                            </div>
                          </td>
                          <td class="mono num">{{ fmtPkgUsed(pkg.used, pkg.total, acc.channel) }}</td>
                          <td class="mono num">{{ fmtPkgTotal(pkg.total, pkg.remaining, acc.channel) }}</td>
                          <td class="mono num">{{ fmtBalance(pkg.remaining, acc.channel) }}</td>
                          <td class="mono">{{ pkg.expiresAt ? fmtDate(pkg.expiresAt) : "长期" }}</td>
                          <td class="mono num">{{ pkgDaysText(pkg) }}</td>
                          <td><span class="tag" :class="pkgStatusCls(pkg)">{{ pkgStatusText(pkg) }}</span></td>
                        </tr>
                      </tbody>
                    </table>
                  </td>
                </tr>
                </template>
              </template>
            </tbody>
          </table>
        </div>
      </div>
      </template>
    </div>


    <Teleport to="body">
      <div v-if="addOpen" class="p-mask" @click.self="closeAdd()">
        <div class="p-dlg glass add-dlg" role="dialog" aria-modal="true" aria-label="添加账号">

          <header class="add-head">
            <span class="add-head-icon"><i class="ph ph-user-plus"></i></span>
            <div class="add-head-text">
              <div class="add-title">
                添加账号
                <span class="add-chip">{{ pool.find((c) => c.id === addChannel)?.display || addChannel }}</span>
              </div>
              <div class="add-sub">凭据仅本机 DPAPI 加密保管，不入日志、不外发</div>
            </div>
            <el-tooltip content="关闭" placement="top">
              <button class="add-close" @click="closeAdd()"><i class="ph ph-x"></i></button>
            </el-tooltip>
          </header>


          <div class="add-tabs">
            <button
              v-for="t in METHOD_TABS"
              :key="t.key"
              class="add-tab"
              :class="{ active: addMethod === t.key, disabled: oauthWaiting && addMethod === 'oauth' && t.key !== 'oauth' }"
              @click="switchMethod(t.key)"
            >
              <i class="ph" :class="t.icon"></i>{{ t.label }}
            </button>
          </div>


          <div v-if="containerForm" class="add-msg">
            容器形态推荐：设置 → 号池同步（WebDAV/S3）；也可粘贴含 token/refreshToken 的凭据 JSON，或调用管理 API <code>/api/accounts/import</code>。桌面端号池「导出」按钮的产物已含明文凭据（<code>format=agenthub-credentials</code>），可以直接拿来灌号。
          </div>
          <div v-if="secureStorageWarning" class="add-msg warn platform-note">
            <i class="ph ph-warning-circle"></i>{{ secureStorageWarning }}
          </div>
          <div v-if="addPlatformNotice" class="add-msg warn platform-note">
            <i class="ph ph-warning-circle"></i>{{ addPlatformNotice }}
          </div>


          <div class="add-body">

            <div v-if="addMethod === 'oauth'" class="add-pane center">
              <div class="add-pane-icon"><i class="ph ph-key"></i></div>
              <div class="add-pane-title">{{ OAUTH_HELP[addChannel]?.title || "用官方登录页登录" }}</div>
              <div class="add-pane-desc" v-html="OAUTH_HELP[addChannel]?.desc || ''"></div>

              <div v-if="(oauthMode === 'loopback' || oauthMode === 'manual' || oauthMode === 'window' || addChannel === 'zcode') && oauthWaiting" class="cb-row">
                <input
                  v-model="callbackInput"
                  class="input"
                  style="flex: 1"
                  :placeholder="addChannel === 'raccoon' ? '授权窗没自动完成？把 office-raccoon://auth/callback?code=… 整段粘到这里' : addChannel === 'zcode' ? '授权完成后一般无需操作；若停在回调页，把地址栏整段粘到这里（zcode://…）' : '浏览器没跳回？把地址栏整段粘到这里'"
                />
                <button class="btn btn-sm" :disabled="!callbackInput.trim() || callbackBusy" @click="submitCallback">
                  {{ callbackBusy ? "提交中…" : "提交" }}
                </button>
              </div>
              <div v-if="callbackMsg" class="add-msg">{{ callbackMsg }}</div>

              <div v-if="oauthWaiting && oauthUserCode" class="add-msg">
                用户码：<b class="mono">{{ oauthUserCode }}</b>（授权页已预填，直接确认即可）
              </div>
              <div v-if="oauthMsg" class="add-msg" :class="{ err: !oauthWaiting && oauthMsg.includes('失败') }">{{ oauthMsg }}</div>
            </div>


            <div v-else-if="addMethod === 'sms'" class="add-pane sms-pane">
              <div class="paste-label">手机号</div>
              <div class="cb-row">
                <input
                  v-model="smsPhone"
                  class="input"
                  style="flex: 1"
                  placeholder="11 位国内手机号"
                  maxlength="13"
                  :disabled="smsBusy"
                />
                <button class="btn btn-sm" :disabled="smsBusy || smsCountdown > 0 || !smsPhone.trim()" @click="sendSms">
                  {{ smsBusy ? "发送中…" : smsCountdown > 0 ? `${smsCountdown}s 后重发` : "发送验证码" }}
                </button>
              </div>
              <div class="paste-label" style="margin-top: 12px">短信验证码</div>
              <input
                v-model="smsCode"
                class="input"
                placeholder="6 位数字验证码"
                maxlength="8"
                :disabled="smsBusy || !smsTicket"
                @keyup.enter="submitSms"
              />
              <div class="add-pane-desc" style="margin-top: 10px">
                验证码登录使用官方短信通道（不改绑、不代收）；同一手机号可反复登录添加多个会话。<br />
                发送验证码后若 60 秒未收到，请确认手机号后重发。
              </div>
              <div v-if="smsMsg" class="add-msg" :class="{ err: smsErr }">{{ smsMsg }}</div>
            </div>


            <div v-else-if="addMethod === 'local'" class="add-pane">
              <div v-if="addLocalImportWarning" class="add-msg warn local-compat-note">
                <i class="ph ph-info"></i>{{ addLocalImportWarning }}
              </div>
              <div class="scan-head">
                <span class="scan-hint">读取本机已登录客户端的登录态，凭据不出本机</span>
                <button class="btn btn-sm" :disabled="scanBusy" @click="loadScan">{{ scanBusy ? "扫描中…" : "重新扫描" }}</button>
                <button class="btn btn-sm" :disabled="scanBusy || !scanRows.length" @click="importAllScan">全部导入</button>
              </div>
              <div class="scan-list">
                <div v-for="(c, i) in scanRows" :key="`${c.channel}-${c.uid || i}`" class="scan-row" :class="{ dim: c.imported || c.encrypted }">
                  <div class="scan-main">
                    <div class="scan-name">
                      {{ c.name || c.uid || "（未识别账号）" }}
                      <span v-if="c.imported" class="tag tag-ok">已导入</span>
                      <span v-else-if="c.encrypted" class="tag tag-warn">加密不可读</span>
                    </div>
                    <div class="scan-file">{{ c.file }}<template v-if="c.credits"> · 余额 {{ fmtInt(c.credits) }}</template></div>
                  </div>
                  <el-tooltip :content="c.encrypted ? '本机登录态已加密，请改用 OAuth 登录' : ''" :disabled="!c.encrypted" placement="top">
                    <button
                      class="btn btn-sm"
                      :disabled="c.imported || c.encrypted || !!scanImporting"
                      @click="importScan(c)"
                    >
                      {{ scanImporting === scanKey(c) ? "导入中…" : c.imported ? "已导入" : "导入" }}
                    </button>
                  </el-tooltip>
                </div>
                <div v-if="!scanRows.length" class="scan-empty">
                  未在本机发现可导入的登录态 —— 请先在本机登录对应客户端，或改用「{{ SMS_ONLY_CHANNELS.includes(activeChannel) ? "手机验证码" : NO_OAUTH_CHANNELS.includes(activeChannel) ? "粘贴 JSON" : "OAuth 登录" }}」
                </div>
              </div>
              <div v-if="scanMsg" class="add-msg" :class="{ err: scanErr }">{{ scanMsg }}</div>
            </div>


            <div v-else-if="addMethod === 'file'" class="add-pane center">
              <div class="add-pane-icon"><i class="ph ph-file-arrow-up"></i></div>
              <div class="add-pane-title">从导出文件批量入池</div>
              <div class="add-pane-desc">
                <span class="mono">.json</span> 支持单对象 / 数组 / <span class="mono">{accounts:[]}</span> 包装；<br />
                <span class="mono">.zip</span> 会读取包内全部 .json 合并导入，同渠道同 UID 自动跳过。
              </div>
              <div v-if="fileMsg" class="add-msg" :class="{ err: fileErr }">{{ fileMsg }}</div>
            </div>


            <div v-else class="add-pane paste-pane">
              <template v-if="addChannel === 'modelscope'">
                <div class="paste-label">ModelScope 访问令牌</div>
                <textarea
                  v-model="pasteJson"
                  class="input mono paste-area"
                  placeholder="粘贴 ms- 开头的访问令牌（在魔搭「访问令牌」页新建后复制整串）"
                  spellcheck="false"
                ></textarea>
                <div class="add-pane-desc" style="margin-top: 8px">
                  获取方式：打开
                  <a href="https://modelscope.cn/my/myaccesstoken" target="_blank" rel="noreferrer">魔搭「访问令牌」页</a>
                  → 新建令牌 → 复制整串粘贴到这里。<br />
                  <b>无需安装任何客户端</b>；令牌长期有效、可随时吊销。<br />
                  <span style="color: var(--warn, #e5b454)">⚠️ 调用推理前需先在魔搭绑定阿里云账号</span>（未绑定会提示 401）。
                </div>
              </template>
              <template v-else>
                <div class="paste-label">凭据 JSON</div>
                <textarea
                  v-model="pasteJson"
                  class="input mono paste-area"
                  :placeholder="pastePlaceholder"
                  spellcheck="false"
                ></textarea>
              </template>
              <div v-if="pasteMsg" class="add-msg" :class="{ err: pasteErr }">{{ pasteMsg }}</div>
            </div>
          </div>


          <footer class="add-foot">
            <span class="add-foot-hint">
              <template v-if="addMethod === 'oauth' && oauthWaiting">
                <i class="ph ph-circle-notch"></i>{{ addChannel === "raccoon" ? "已弹出应用内授权窗，完成后会自动入池（不经过本机小浣熊客户端）" : "已在浏览器打开登录页，完成后会自动入池" }}
              </template>
              <template v-else-if="addMethod === 'sms'">验证通过后自动入池，余额与签到随后自动刷新</template>
              <template v-else-if="addMethod === 'local'">导入后仍可刷新余额、切换本机登录或停用</template>
              <template v-else>入池后可在下方列表里刷新余额、切换本机登录或停用</template>
            </span>
            <button class="btn" @click="closeAdd()">{{ addMethod === "oauth" && oauthWaiting ? "取消登录" : "取消" }}</button>

            <button
              v-if="addMethod === 'oauth'"
              class="btn btn-cta"
              :disabled="oauthWaiting"
              @click="beginOauth"
            >{{ oauthWaiting ? "等待授权…" : "打开登录页" }}</button>
            <button
              v-else-if="addMethod === 'sms'"
              class="btn btn-cta"
              :disabled="smsBusy || !smsTicket || !smsCode.trim()"
              @click="submitSms"
            >{{ smsBusy ? "登录中…" : "验证并加入号池" }}</button>
            <button
              v-else-if="addMethod === 'file'"
              class="btn btn-cta"
              :disabled="fileBusy"
              @click="doImportFile"
            >{{ fileBusy ? "导入中…" : "选择文件…" }}</button>
            <button
              v-else-if="addMethod === 'paste'"
              class="btn btn-cta"
              :disabled="!pasteJson.trim() || pasteBusy"
              @click="doPasteJson"
            >{{ pasteBusy ? "导入中…" : addChannel === "modelscope" ? "校验令牌并加入号池" : "解析并加入号池" }}</button>
            <button
              v-else
              class="btn btn-cta"
              :disabled="scanBusy || !scanRows.some((c) => !c.imported && !c.encrypted)"
              @click="importAllScan"
            >加入号池</button>
          </footer>
        </div>
      </div>


      <div v-if="delOpen" class="p-mask" @click.self="delOpen = false">
        <div class="p-dlg glass">
          <div class="p-title">删除账号</div>
          <div class="set-desc">
            确定把「{{ delRow?.name }}」从号池删除？本地加密保管的凭据会一并删除，该账号不再参与调度。
          </div>
          <div class="p-actions">
            <button class="btn" @click="delOpen = false">取消</button>
            <button class="btn btn-primary danger-solid" @click="doDelete">删除</button>
          </div>
        </div>
      </div>


      <div v-if="exportOpen" class="p-mask" @click.self="exportOpen = false">
        <div class="p-dlg glass">
          <div class="p-title">导出账号凭据</div>
          <div class="set-desc">
            将把选中的 {{ selectedCount }} 个账号导出为一个 JSON 文件，其中
            <b>token / refreshToken 是明文</b>，可直接粘贴到其他软件使用。<br />
            文件一旦落盘就无法撤回，请勿放进网盘、聊天记录或代码仓库等会被他人看到的地方。
          </div>
          <div class="p-actions">
            <button class="btn" @click="exportOpen = false">取消</button>
            <button class="btn btn-primary" :disabled="exportBusy" @click="doExport">
              {{ exportBusy ? "导出中…" : "导出明文凭据" }}
            </button>
          </div>
        </div>
      </div>


      <div v-if="batchDelOpen" class="p-mask" @click.self="batchDelOpen = false">
        <div class="p-dlg glass">
          <div class="p-title">批量删除账号</div>
          <div class="set-desc">
            确定把选中的 {{ selectedCount }} 个账号从号池删除？本地加密保管的凭据会一并删除，这些账号不再参与调度（删除会经 WebDAV 同步传播到其他设备）。
          </div>
          <div class="p-actions">
            <button class="btn" @click="batchDelOpen = false">取消</button>
            <button class="btn btn-primary danger-solid" :disabled="batchDelBusy" @click="doBatchDelete">
              {{ batchDelBusy ? "删除中…" : "删除" }}
            </button>
          </div>
        </div>
      </div>


      <div v-if="pendingConfirm" class="p-mask" @click.self="pendingConfirm = null">
        <div class="p-dlg glass">
          <div class="p-title">{{ confirmTitleText }}</div>
          <div class="set-desc">
            {{ pendingConfirm?.message }}<br />
            <template v-if="pendingConfirm?.probe?.note">{{ pendingConfirm.probe.note }}<br /></template>
            <template v-if="pendingConfirm?.kind === 'switch'">切换后流量与奖励归属「{{ pendingConfirm?.name }}」。</template>
          </div>
          <div v-if="pendingConfirm?.probe" class="ide-probe">
            <div class="ide-probe-row">
              <span class="ide-probe-k">客户端状态</span>
              <span class="ide-probe-v">
                <span class="ide-dot" :class="{ on: pendingConfirm.probe.running }"></span>
                {{ pendingConfirm.probe.running ? "正在运行（将先关闭）" : "未运行（直接写入登录态）" }}
              </span>
            </div>
            <div v-if="pendingConfirm.probe.exe" class="ide-probe-row">
              <span class="ide-probe-k">程序路径</span>
              <el-tooltip :content="pendingConfirm.probe.exe" placement="top">
                <span class="ide-probe-v mono">{{ pendingConfirm.probe.exe }}</span>
              </el-tooltip>
            </div>
            <div v-if="pendingConfirm.probe.running" class="ide-probe-row">
              <span class="ide-probe-k">切换完成后</span>
              <span class="ide-probe-v">{{ pendingConfirm.probe.relaunch ? "自动重新打开客户端" : "需要手动打开客户端" }}</span>
            </div>
            <div v-if="pendingConfirm.probe.warning" class="ide-probe-warn">
              <i class="ph ph-warning"></i>{{ pendingConfirm.probe.warning }}
            </div>
          </div>
          <div class="p-actions">
            <button class="btn" @click="pendingConfirm = null">取消</button>
            <button class="btn btn-primary" :disabled="confirmBusy" @click="confirmIdeSwitch">
              {{ confirmBusy ? "切换中…" : confirmActionText }}
            </button>
          </div>
        </div>
      </div>


      <div v-if="checkinOpen" class="p-mask" @click.self="checkinOpen = false">
        <div class="p-dlg glass checkin-dlg">
          <div class="p-title checkin-head">
            <i class="ph ph-seal-check"></i>
            {{ shownCheckinName }} · 签到结果
            <span class="checkin-stats">
              <span class="tag tag-ok">成功 {{ shownCheckinStats.ok }}</span>
              <span class="tag tag-dim">已签到 {{ shownCheckinStats.already }}</span>
              <span class="tag tag-warn">不开放 {{ shownCheckinStats.unavail }}</span>
              <span class="tag tag-err">失败 {{ shownCheckinStats.fail }}</span>
            </span>
          </div>
          <div class="checkin-rows">
            <div v-for="r in shownCheckin" :key="r.accountId" class="checkin-row">
              <div class="checkin-name">
                {{ r.name || r.uid || r.accountId }}
                <span class="tag" :class="checkinTagCls(r)">{{ checkinTagText(r) }}</span>
              </div>
              <span class="checkin-msg">
                <template v-if="r.credit">+{{ r.credit }} 积分 · </template>
                <template v-if="r.streakDays">连续 {{ r.streakDays }} 天 · </template>
                {{ r.message || "" }}
              </span>
            </div>
            <div v-if="!shownCheckin.length" class="checkin-empty">本次没有需要签到的账号</div>
          </div>
          <div class="p-actions">
            <button class="btn btn-primary" @click="checkinOpen = false">完成</button>
          </div>
        </div>
      </div>


      <div v-if="checkinDetail" class="p-mask" @click.self="checkinDetail = null">
        <div class="p-dlg glass ckd-dlg">
          <div class="p-title checkin-head">
            <i class="ph" :class="checkinRowState(checkinDetail) === 'fail' ? 'ph-warning-circle' : 'ph-seal-check'"></i>
            {{ checkinRowState(checkinDetail) === "fail" ? labelsOf(checkinDetail.channel).shortFail + "原因" : "今日" + labelsOf(checkinDetail.channel).detail }}
          </div>
          <div class="set-desc">{{ checkinDetail.name || checkinDetail.uid || checkinDetail.id }} · {{ channelName(checkinDetail.channel) }}</div>
          <div class="ckd-rows">
            <div class="ckd-row">
              <span class="ckd-k">结果</span>
              <span class="tag" :class="checkinDetailTag(checkinDetail).cls">{{ checkinDetailTag(checkinDetail).text }}</span>
            </div>
            <div class="ckd-row">
              <span class="ckd-k">时间</span>
              <b class="mono">{{ checkinDetail.checkin ? fmtClock(checkinDetail.checkin.at) : "-" }}</b>
            </div>
            <div v-if="checkinDetail.checkin?.credit" class="ckd-row">
              <span class="ckd-k">本次获得</span>
              <b class="mono">+{{ checkinDetail.checkin.credit }}</b>
            </div>
            <div v-if="checkinDetail.checkin?.streakDays" class="ckd-row">
              <span class="ckd-k">连续天数</span>
              <b class="mono">{{ checkinDetail.checkin.streakDays }} 天</b>
            </div>
            <div v-if="checkinDetail.checkin?.message" class="ckd-msg mono">{{ checkinDetail.checkin.message }}</div>
          </div>
          <div class="p-actions">
            <button class="btn btn-primary" @click="checkinDetail = null">关闭</button>
          </div>
        </div>
      </div>


      <div v-if="strategyOpen" class="p-mask" @click.self="strategyOpen = false">
        <div class="p-dlg glass strategy-dlg">
          <div class="p-title checkin-head">
            <i class="ph ph-sliders-horizontal"></i>
            调度策略
            <span class="add-chip">{{ shownStrategyChannel?.display || strategyChannel }}</span>
          </div>
          <div class="set-desc">
            新请求按「渠道账号调度策略」挑选号池账号；成本档位在配置里全局开启「免费 / 低成本优先」排序时才参与排序（配置 → 反代网关）。
          </div>
          <div class="auto-rows">
            <div class="auto-row">
              <span class="auto-label">渠道账号调度策略</span>
              <el-select
                class="f-el-select strategy-select"
                popper-class="glass-popper"
                :model-value="shownStrategyChannel?.poolStrategy"
                style="width: 140px"
                @update:model-value="(v: string) => shownStrategyChannel && setStrategy(shownStrategyChannel, v as ProxyPoolStrategy)"
              >
                <el-option v-for="s in STRATEGIES" :key="s.value" :value="s.value" :label="s.label" />
              </el-select>
            </div>
            <div class="auto-row">
              <span class="auto-label">成本档位</span>
              <el-select
                class="f-el-select strategy-select"
                popper-class="glass-popper"
                :model-value="shownStrategyChannel?.costTier || 'normal'"
                style="width: 140px"
                @update:model-value="(v: string) => shownStrategyChannel && setCostTier(shownStrategyChannel, v as ProxyCostTier)"
              >
                <el-option v-for="t in COST_TIERS" :key="t.value" :value="t.value" :label="t.label" />
              </el-select>
            </div>
          </div>
          <div class="p-actions">
            <button class="btn btn-primary" @click="strategyOpen = false">完成</button>
          </div>
        </div>
      </div>


      <div v-if="autoDlg" class="p-mask" @click.self="autoDlg = null">
        <div class="p-dlg glass auto-dlg">
          <div class="p-title checkin-head">
            <i class="ph ph-clock"></i>
            {{ labelsOf(autoDlg.id).auto }}设置
            <span class="add-chip">{{ autoDlg.display }}</span>
          </div>
          <div class="set-desc">
            到点后本机自动执行本渠道{{ labelsOf(autoDlg.id).shortRun === "签到" ? "每日签到" : labelsOf(autoDlg.id).shortRun }}（幂等，已完成的账号自动跳过）；关机 / 休眠错过时间点，开机后补跑。
          </div>
          <div class="auto-rows">
            <div class="auto-row">
              <span class="auto-label">每天自动执行</span>
              <div class="switch" :class="{ on: autoForm.enabled }" role="switch" :aria-checked="autoForm.enabled" @click="autoForm.enabled = !autoForm.enabled"></div>
            </div>
            <div class="auto-row">
              <span class="auto-label">执行时间</span>
              <input v-model="autoForm.time" type="time" class="f-input" style="width: 122px" />
            </div>
            <div class="auto-row">
              <span class="auto-label">抖动时间</span>
              <span class="auto-jitter">
                <input v-model.number="autoForm.jitterMin" type="number" class="f-input" style="width: 84px" min="0" max="180" step="1" />
                <em>分钟内随机</em>
              </span>
            </div>
          </div>
          <div class="auto-hint">
            抖动 = 到点后随机延迟 0~N 分钟再执行（避免和其他用户整点同时请求上游）；当天内的延迟值是固定的，0 = 准点执行。
          </div>
          <div class="p-actions">
            <button class="btn" @click="autoDlg = null">取消</button>
            <button class="btn btn-primary" :disabled="autoBusy" @click="saveAutoCheckin">{{ autoBusy ? "保存中…" : "保存" }}</button>
          </div>
        </div>
      </div>

      <div v-if="devDlgOpen" class="p-mask" @click.self="devDlgOpen = false">
        <div class="p-dlg glass checkin-dlg">
          <div class="p-title checkin-head">
            <i class="ph ph-fingerprint"></i>
            设备指纹诊断
            <span class="checkin-stats">
              <span v-if="devClaimMode" class="tag tag-warn">领取模式中 · 远程不可用</span>
              <span class="tag" :class="devHasIssue ? 'tag-warn' : 'tag-ok'">{{ devHasIssue ? "发现异常" : "全部独立" }}</span>
              <el-tooltip :content="`本机 telemetry-state.json 当前指纹：${devLiveMid || '（无）'}`" placement="top">
                <span class="tag tag-dim">本机指纹 {{ devLiveMid ? devLiveMid.slice(0, 8) : "（无）" }}</span>
              </el-tooltip>
              <el-tooltip :content="`锚定指纹（远程连接的合法值，终生恒定）：${devAnchorMid || '（未锚定）'}`" placement="top">
                <span class="tag tag-dim">锚定 {{ devAnchorMid ? devAnchorMid.slice(0, 8) : "（未锚定）" }}</span>
              </el-tooltip>
            </span>
          </div>
          <div class="dev-hint">
            周末套餐领取资格 = 账号本周未领 + 设备指纹本周未被消耗。多个账号共用同一枚指纹时，一个账号领取成功会把全组账号的当周资格烧掉（服务端报「不符合领取条件」）。切号只写登录态、不动指纹；要在官方客户端里领套餐请用账号行的「领取模式」（临时借出指纹 → 人工领取 → 恢复锚定值），AgentHub 内「一键领取」不受影响。以下异常多为存量遗留，修复即给这些账号重派全新随机指纹。
          </div>
          <div class="checkin-rows">
            <div v-for="r in devRows" :key="r.id" class="checkin-row">
              <div class="checkin-name">
                {{ r.name || r.uid || r.id }}
                <span v-if="r.isLive" class="tag tag-info">本机登录</span>
                <span v-if="r.conflictWith.length" class="tag tag-err">与 {{ r.conflictWith.map((x) => devRows[x] ? (devRows[x].name || devRows[x].uid || "另一账号") : "另一账号").join("、") }} 共用指纹</span>
                <span v-else-if="r.burnedLikely" class="tag tag-warn">占用本机指纹</span>
                <span v-else class="tag tag-ok">独立</span>
              </div>
              <span class="checkin-msg mono">指纹 {{ r.short }}<template v-if="r.burnedLikely && r.conflictWith.length"> · 本周资格大概率已被消耗（1004）</template></span>
            </div>
            <div v-if="!devRows.length" class="checkin-empty">号池里还没有 zcode 账号</div>
          </div>
          <div class="p-actions">
            <button class="btn" :disabled="devBusy" @click="runDeviceRepair(true)">{{ devBusy ? "处理中…" : "全部换随机指纹" }}</button>
            <button class="btn btn-primary" :disabled="devBusy || !devHasIssue" @click="runDeviceRepair(false)">{{ devBusy ? "修复中…" : "修复异常指纹" }}</button>
          </div>
        </div>
      </div>


      <div v-if="uidRow" class="p-mask" @click.self="uidRow = null">
        <div class="p-dlg glass uid-dlg">
          <div class="p-title">账号 UID</div>
          <div class="set-desc">{{ uidRow.name }}（{{ channelName(uidRow.channel) }}）</div>
          <div class="uid-text mono">{{ uidRow.uid || "-" }}</div>
          <div class="p-actions">
            <button class="btn" @click="uidRow = null">关闭</button>
            <button class="btn btn-primary" :disabled="!uidRow.uid" @click="copyUid">{{ uidCopied ? "已复制" : "复制 UID" }}</button>
          </div>
        </div>
      </div>


      <div v-if="noteOpen" class="p-mask" @click.self="noteOpen = false">
        <div class="p-dlg glass note-dlg">
          <div class="p-title">账号备注</div>
          <div class="set-desc">{{ noteRow?.name }}（{{ noteRow ? channelName(noteRow.channel) : "" }}）</div>
          <input
            v-model="noteText"
            class="input note-input"
            placeholder="输入备注（留空保存即清除）"
            maxlength="200"
            @keydown.enter="saveNote"
            @keydown.esc="noteOpen = false"
          />
          <div class="p-actions">
            <button class="btn" @click="noteOpen = false">取消</button>
            <button class="btn btn-primary" :disabled="noteBusy" @click="saveNote">{{ noteBusy ? "保存中…" : "保存" }}</button>
          </div>
        </div>
      </div>


      <div v-if="errRow" class="p-mask" @click.self="errRow = null">
        <div class="p-dlg glass err-dlg">
          <div class="p-title err-head">
            <i class="ph ph-warning-circle"></i>
            最近错误
            <span v-if="errRow.lastError" class="err-time mono">{{ fmtClock(errRow.lastError.at) }}</span>
          </div>
          <div class="err-text mono">{{ errRow.lastError?.message || "（无错误详情）" }}</div>
          <div class="p-actions">
            <button class="btn" @click="errRow = null">关闭</button>
            <button
              v-if="errRow.channel === 'zcode' && isNeedCaptcha(errRow)"
              class="btn btn-warning"
              :disabled="solvingCaptchaId === errRow.id"
              @click="runSolveCaptcha(errRow)"
            >
              {{ solvingCaptchaId === errRow.id ? "正在打开验证窗…" : "立即过码" }}
            </button>
            <button class="btn btn-primary" :disabled="!errRow.lastError" @click="copyErr">{{ errCopied ? "已复制" : "复制错误" }}</button>
          </div>
        </div>
      </div>
    </Teleport>


    <Teleport to="body">
      <div class="toast-host">
        <TransitionGroup name="toast">
          <div v-for="t in toasts" :key="t.id" class="toast-item glass" :class="{ err: t.kind === 'err' }">
            <i class="ph" :class="t.kind === 'err' ? 'ph-warning-circle' : 'ph-check-circle'"></i>
            <span>{{ t.text }}</span>
          </div>
        </TransitionGroup>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>

.toast-host {
  position: fixed;
  top: 18px;
  right: 18px;
  z-index: 120;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}
.toast-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  max-width: 380px;
  padding: 9px 14px;
  border-radius: var(--r-ctl);
  border: 1px solid var(--accent-line);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text);
  word-break: break-all;
  box-shadow: var(--glass-shadow);
}
.toast-item .ph {
  flex-shrink: 0;
  font-size: 14px;
  color: var(--accent-strong);
  margin-top: 1px;
}
.toast-item.err {
  border-color: var(--danger, var(--err, #e05555));
}
.toast-item.err .ph {
  color: var(--danger, var(--err, #e05555));
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.28s var(--ease), transform 0.28s var(--ease);
}
.toast-enter-from {
  opacity: 0;
  transform: translateX(24px);
}
.toast-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}
@media (prefers-reduced-motion: reduce) {
  .toast-enter-active,
  .toast-leave-active {
    transition: none;
  }
}

.ch-switch {

  --ch-card-h: 60px;
  --ch-strip-h: 40px;
  --ch-sq: 30px;
  min-width: 0;
}

.ch-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  height: var(--ch-strip-h);
  min-width: 0;
  animation: stripIn 0.24s var(--ease);
}


.ch-strip-list {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}
.ch-strip-list::-webkit-scrollbar {
  display: none;
}
@keyframes stripIn {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ch-strip {
    animation: none;
  }
}
.ch-strip-empty {
  font-size: 11px;
  color: var(--text-3);
}
.ch-sq {
  position: relative;


  flex: 0 1 auto;
  width: var(--ch-sq);
  min-width: 24px;
  aspect-ratio: 1;
  padding: 0;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--bg-soft);
  color: var(--text-2);
  cursor: pointer;
  overflow: hidden;
  transition: border-color 0.18s, background 0.18s, color 0.18s, transform 0.24s var(--ease-spring), box-shadow 0.2s;
}
.ch-sq img {
  width: 17px;
  height: 17px;
  object-fit: contain;
  display: block;
}
.ch-sq b {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-2);
  line-height: 1;
}
.ch-sq:hover {
  color: var(--text);
  border-color: var(--line-strong);
  transform: translateY(-1px);
}
.ch-sq:active {
  transform: scale(0.94);
}
.ch-sq:focus-visible {
  outline: 2px solid var(--accent-line);
  outline-offset: 2px;
}

.ch-sq.active {
  border-color: var(--accent-line);
  background: linear-gradient(180deg, var(--accent-dim), transparent 150%);
  color: var(--text);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 0 16px -8px var(--accent-line);
}
.ch-sq.active::after {
  content: "";
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 2px;
  height: 2px;
  border-radius: var(--r-pill);
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent);
}
.ch-sq.active b {
  color: var(--accent-strong);
}

.ch-sq-dot {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--danger, var(--err, #e05555));
  box-shadow: 0 0 6px var(--danger, var(--err, #e05555));
}


.ch-sq-arrow {
  flex: 0 0 auto;
  width: var(--ch-sq);
  min-width: var(--ch-sq);
  aspect-ratio: 1;
  margin-left: auto;
  color: var(--text-3);
}
.ch-sq-arrow:hover {
  color: var(--accent-strong);
}
.ch-sq-arrow:disabled {
  opacity: 0.45;
  cursor: default;
  transform: none;
}
.ch-sq-arrow svg {
  display: block;
}

.ch-strip-foot {
  display: flex;
  justify-content: flex-end;
  margin-top: 6px;
}
.ch-strip-foot .ch-sq {
  --ch-sq: 26px;
}

.channel-switch {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}
.channel-btn {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;


  height: var(--ch-card-h, 60px);
  padding: 0 13px;
  border-radius: var(--r-ctl);
  border: 1px solid var(--line);
  background: var(--bg-soft);
  color: var(--text-2);
  font-family: var(--font-ui);
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  transition: border-color 0.22s, color 0.22s, background 0.22s, transform 0.28s var(--ease-spring), box-shadow 0.25s;
}

.channel-btn::after {
  content: "";
  position: absolute;
  left: 50%;
  bottom: 0;
  width: 0;
  height: 2px;
  border-radius: var(--r-pill);
  background: var(--accent);
  box-shadow: 0 0 10px var(--accent);
  transform: translateX(-50%);
  transition: width 0.3s var(--ease);
}
.channel-btn:hover {
  color: var(--text);
  border-color: var(--line-strong);
  transform: translateY(-2px);
  box-shadow: 0 8px 20px -14px rgba(0, 0, 0, 0.8);
}
:root[data-theme="light"] .channel-btn:hover {
  box-shadow: 0 8px 20px -14px rgba(15, 23, 42, 0.4);
}
.channel-btn:active {
  transform: scale(0.98);
}
.channel-btn:focus-visible {
  outline: 2px solid var(--accent-line);
  outline-offset: 2px;
}
.channel-btn.active {
  color: var(--text);
  border-color: var(--accent-line);
  background: linear-gradient(180deg, var(--accent-dim), transparent 140%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 0 24px -10px var(--accent-line);
}
.channel-btn.active::after {
  width: 100%;
}
.ch-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ch-name {
  font-size: 12.5px;
  line-height: 17px;
  font-weight: 650;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ch-sub {
  font-size: 11px;
  line-height: 15px;
  color: var(--text-3);
  font-family: var(--font-mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ch-degrade {
  font-style: normal;
  margin-left: 5px;
  padding: 0 5px;
  border-radius: var(--r-pill);
  background: color-mix(in srgb, var(--danger, var(--err, #e05555)) 18%, transparent);
  color: var(--danger, var(--err, #e05555));
  font-size: 10px;
  line-height: 15px;
}
.channel-btn.active .ch-sub {
  color: var(--accent-strong);
}
.ch-badge {
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 2.5px 8px;
  border-radius: var(--r-pill);
  border: 1px solid var(--line-strong);
  color: var(--text-2);
  transition: border-color 0.22s, background 0.22s, color 0.22s;
}
.ch-badge.ok {
  color: var(--accent-strong);
}
.channel-btn.active .ch-badge {
  border-color: var(--accent-line);
  background: var(--accent-dim);
  color: var(--accent-strong);
}

.channel-panel {
  animation: panelIn 0.32s var(--ease);
}
@keyframes panelIn {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .channel-panel {
    animation: none;
  }
}

.panel-tools {
  margin-left: auto;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.danger {
  color: var(--err, #e05555);
}
.agg {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 8px;
  margin-top: 4px;
}
.agg-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.agg-item span {
  font-size: 11px;
  color: var(--text-3);
}
.agg-item b {
  font-family: var(--font-mono);
  font-size: 13px;
}

.agg-val {
  display: flex;
  align-items: baseline;
  gap: 3px;
  min-width: 0;
}
.agg-unit {
  font-style: normal;
  font-size: 11px;
  color: var(--text-3);
}

.panel-tools .btn-sm {
  height: 34px;
  padding: 0 12px;
  font-size: 12px;
}

.strategy-select {
  vertical-align: middle;
  height: 34px;
  font-size: 11px;
}

.add-dlg {
  width: 560px;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.add-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 15px 18px 13px;
  border-bottom: 1px solid var(--line);
}
.add-head-icon {
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  background: var(--accent-dim);
  color: var(--accent);
  font-size: 17px;
}
.add-head-text {
  flex: 1;
  min-width: 0;
}
.add-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.3;
}
.add-chip {
  padding: 2px 8px;
  border-radius: var(--r-pill);
  border: 1px solid var(--accent-line);
  background: var(--accent-dim);
  color: var(--accent-strong);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}
.add-sub {
  font-size: 10.5px;
  color: var(--text-3);
  margin-top: 3px;
}
.add-close {
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border: 1px solid var(--line-strong);
  border-radius: 50%;
  background: var(--bg-soft);
  color: var(--text-3);
  cursor: pointer;
  font-size: 13px;
  transition: color 0.15s, border-color 0.15s, transform 0.2s var(--ease);
}
.add-close:hover {
  color: var(--text);
  border-color: var(--accent-line);
  transform: rotate(90deg);
}
.add-tabs {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 4px;
  margin: 14px 18px 0;
  padding: 4px;
  border-radius: var(--r-ctl);
  background: var(--bg-soft);
  border: 1px solid var(--line);
}
.add-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  font-family: var(--font-ui);
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.add-tab:hover {
  color: var(--text);
}
.add-tab.active {
  background: var(--accent-dim);
  border-color: var(--accent-line);
  color: var(--accent-strong);
  font-weight: 600;
}
.add-tab.disabled {
  opacity: 0.4;
  pointer-events: none;
}

.add-body {
  height: 248px;
  display: flex;
  flex-direction: column;
  padding: 16px 18px 4px;
}
.add-pane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.add-pane.center {
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 10px;
}
.add-pane-icon {
  width: 42px;
  height: 42px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: var(--r-ctl);
  background: var(--accent-dim);
  color: var(--accent-strong);
  font-size: 21px;
}
.add-pane-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.add-pane-desc {
  font-size: 11px;
  line-height: 1.75;
  color: var(--text-3);
  max-width: 420px;
}
.add-msg {
  font-size: 11px;
  line-height: 1.6;
  color: var(--ok, var(--accent-strong));
  word-break: break-all;
  max-width: 100%;
}
.add-msg.err {
  color: var(--err, #e05555);
}
.add-msg.warn {
  color: var(--warn, #e5b454);
}
.platform-note {
  margin: 8px 18px 0;
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.platform-note i {
  flex-shrink: 0;
  margin-top: 1px;
}
.local-compat-note {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}
.platform-banner {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-top: 8px;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--warn, #e5b454) 35%, transparent);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--warn, #e5b454) 8%, transparent);
  color: var(--warn, #e5b454);
  font-size: 11px;
  line-height: 1.6;
}
.platform-banner i {
  flex-shrink: 0;
  margin-top: 1px;
}

.paste-pane {
  gap: 8px;
}
.paste-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-2);
}
.paste-area {
  flex: 1;
  width: 100%;
  min-height: 0;
  padding: 9px 11px;
  resize: none;
  line-height: 1.6;
  font-size: 11.5px;
}
.add-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 18px 14px;
  border-top: 1px solid var(--line);
  margin-top: 12px;
}
.add-foot-hint {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-3);
}
.add-foot-hint .ph {
  font-size: 13px;
}
.mono {
  font-family: var(--font-code);
}


.ide-probe {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-soft);
}
.ide-probe-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 11px;
  line-height: 1.5;
}
.ide-probe-k {
  flex-shrink: 0;
  width: 68px;
  color: var(--text-3);
}
.ide-probe-v {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  color: var(--text-2);
  overflow-wrap: anywhere;
}

.ide-probe-v.mono {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.ide-dot {
  flex-shrink: 0;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
}
.ide-dot.on {
  background: var(--warn);
}
.ide-probe-warn {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 11px;
  line-height: 1.55;
  color: var(--warn);
}
.ide-probe-warn .ph {
  flex-shrink: 0;
  margin-top: 1px;
  font-size: 13px;
}


.scan-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.scan-hint {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scan-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-soft);
}
.scan-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
}
.scan-row:last-child {
  border-bottom: none;
}
.scan-row.dim {
  opacity: 0.62;
}
.scan-ch {
  flex-shrink: 0;
  width: 96px;
  font-size: 11px;
  font-weight: 600;
  color: var(--accent-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scan-main {
  flex: 1;
  min-width: 0;
}
.scan-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scan-file {
  font-size: 11px;
  color: var(--text-3);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scan-empty {
  padding: 22px 12px;
  text-align: center;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.7;
}

.cb-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  max-width: 420px;
}

.checkin-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}
.checkin-head .ph {
  font-size: 15px;
  color: var(--accent-strong);
}
.checkin-stats {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.checkin-dlg {
  width: 460px;
}

.checkin-dlg:has(.dev-hint) {
  width: 560px;
}
.dev-hint {
  margin-top: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
}
.checkin-rows {
  margin-top: 10px;
  max-height: 320px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.checkin-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 7px 10px;
  border-radius: var(--r-sm);
  background: var(--bg-soft);
  border: 1px solid var(--line);
}
.checkin-name {
  flex-shrink: 0;
  max-width: 45%;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.checkin-msg {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-3);
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.checkin-empty {
  padding: 18px 0;
  text-align: center;
  font-size: 11.5px;
  color: var(--text-3);
}

.btn-checkin-done {
  border-color: var(--accent-line);
  background: var(--accent-dim);
  color: var(--accent-strong);
}
.btn-auto-on {
  border-color: var(--accent-line);
  color: var(--accent-strong);
}
.btn-auto-on .ph {
  font-size: 13px;
  color: var(--accent-strong);
}


.btn-link.ck-done {
  color: var(--accent-strong) !important;
  background: var(--accent-dim);
}
.btn-link.ck-fail {
  color: var(--warn, #e5b454) !important;
  background: color-mix(in srgb, var(--warn, #e5b454) 12%, transparent);
}


.ckd-dlg {
  width: 420px;
}
.ckd-rows {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 11px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-soft);
}
.ckd-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
}
.ckd-k {
  flex-shrink: 0;
  width: 62px;
  font-size: 11px;
  color: var(--text-3);
}
.ckd-msg {
  margin-top: 2px;
  padding-top: 8px;
  border-top: 1px dashed var(--line);
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-2);
  word-break: break-all;
  white-space: pre-wrap;
}


.auto-dlg {
  width: 440px;
}

.strategy-dlg {
  width: 440px;
}
.auto-rows {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
}
.auto-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 0;
  border-bottom: 1px solid var(--line);
}
.auto-row:last-child {
  border-bottom: none;
}
.auto-label {
  flex: 1;
  font-size: 12px;
  color: var(--text-2);
}
.auto-jitter {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.auto-jitter em {
  font-style: normal;
  font-size: 11px;
  color: var(--text-3);
}
.auto-hint {
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-3);
}

.uid-dlg {
  width: 400px;
}

.note-dlg {
  width: 420px;
}
.note-input {
  margin-top: 10px;
  width: 100%;
}
.uid-text {
  margin-top: 10px;
  padding: 11px 12px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--bg-soft);
  font-size: 12.5px;
  letter-spacing: 0.4px;
  word-break: break-all;
  user-select: all;
}

.pool-tbl td,
.pool-tbl td.num {
  text-align: center;
}

.pool-tbl th:last-child {
  width: 340px;
}

.pkg-caret {
  border: none;
  background: none;
  cursor: pointer;
  color: var(--text-2);
  padding: 0;
  transition: transform 0.15s;

  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);

  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
}
.pkg-caret svg {
  display: block;


  transform: translateY(-0.4px);
}
.pkg-caret.open {
  transform: translateY(-50%) rotate(90deg);

  color: var(--text);
}
.pkg-row > .pkg-cell {
  padding: 0 0 8px 26px;
  background: var(--bg-2, rgba(127, 127, 127, 0.05));
}
.pkg-tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.pkg-tbl th {
  text-align: left;
  font-weight: 500;
  color: var(--text-3);
  padding: 4px 8px;
}
.pkg-tbl td {
  padding: 4px 8px;
  border-top: 1px solid var(--border, rgba(127, 127, 127, 0.15));
}
.pkg-name {
  min-width: 140px;
  max-width: 240px;
}
.pkg-bar {
  height: 4px;
  border-radius: 2px;
  background: var(--border, rgba(127, 127, 127, 0.25));
  margin-top: 3px;
  overflow: hidden;
}
.pkg-bar-used {
  display: block;
  height: 100%;
  background: var(--accent, #4c8bf5);
  border-radius: 2px;
}

.sel-col {
  width: 34px;
  text-align: center;
}
.sel-col input[type="checkbox"] {


  appearance: none;
  display: block;
  margin: 0 auto;
  width: 13px;
  height: 13px;
  border: 1px solid var(--line-strong);
  border-radius: 3px;
  background: var(--bg-2, rgba(127, 127, 127, 0.08));
  cursor: pointer;
  position: relative;
}
.sel-col input[type="checkbox"]:hover {
  border-color: var(--accent-line);
}
.sel-col input[type="checkbox"]:checked {
  background: var(--accent);
  border-color: var(--accent);
}

.sel-col input[type="checkbox"]:checked::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  width: 4px;
  height: 8px;
  border: solid #fff;
  border-width: 0 1.5px 1.5px 0;
  transform: translate(-50%, -60%) rotate(45deg);
}
.sel-col input[type="checkbox"]:focus-visible {
  outline: 1px solid var(--accent-line);
  outline-offset: 1px;
}
.acc-cell {
  position: relative;
  line-height: 1.3;

  width: 280px;
}
.acc-name {
  display: block;

  margin-inline: auto;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  cursor: text;
  border-bottom: 1px dashed transparent;
}
.acc-name:hover {
  border-bottom-color: var(--text-3);
}
.acc-sub {
  display: flex;
  align-items: center;
  gap: 5px;

  justify-content: center;
  margin-top: 2px;
  margin-inline: auto;

  max-width: 280px;
  min-width: 0;
  font-size: 10.5px;
  color: var(--text-3);
}

.acc-cell:has(.pkg-caret) .acc-name,
.acc-cell:has(.pkg-caret) .acc-sub {
  padding-inline: 12px;
}
.acc-sub i {
  font-style: normal;
  opacity: 0.6;
  flex-shrink: 0;
}
.acc-src {
  flex-shrink: 0;
  white-space: nowrap;
}

.acc-live {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
  flex-shrink: 0;
}
.acc-live .ph {
  font-size: 11px;
}

.acc-uid {
  flex-shrink: 0;
  border: 1px solid var(--line-strong);
  background: none;
  padding: 0 6px;
  border-radius: var(--r-pill);
  color: var(--text-3);
  font-size: 10px;
  line-height: 16px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s, border-color 0.15s;
}
.acc-uid:hover:not(:disabled) {
  color: var(--accent-strong);
  border-color: var(--accent-line);
}

.acc-note {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  color: var(--text-2);
  transition: color 0.15s;
}
.acc-note:hover {
  color: var(--accent-strong);
}

.cool-left {
  margin-left: 6px;
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.status-tag.has-err {
  cursor: pointer;
  transition: border-color 0.2s, box-shadow 0.2s, filter 0.2s;
}
.status-tag.has-err:hover {
  border-color: var(--danger);
  box-shadow: 0 0 10px -4px var(--danger);
  filter: brightness(1.12);
}

.err-dlg {
  width: 480px;
}
.err-head {
  display: flex;
  align-items: center;
  gap: 7px;
}
.err-head .ph {
  font-size: 15px;
  color: var(--danger);
}
.err-time {
  margin-left: auto;
  font-size: 10.5px;
  font-weight: 400;
  color: var(--text-3);
}
.err-text {
  margin-top: 10px;
  padding: 11px 12px;
  max-height: 240px;
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg-soft);
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-2);
  word-break: break-all;
  white-space: pre-wrap;
  user-select: text;
}
.tag-err {
  background: var(--danger-dim);
  color: var(--danger);
  border: 1px solid transparent;
}
.btn-captcha-warn {
  color: #f59e0b !important;
  font-weight: 600;
  background: rgba(245, 158, 11, 0.12) !important;
  border-radius: 4px;
  padding: 2px 7px !important;
  animation: pulse 1.8s infinite;
}
.btn-warning {
  background: #f59e0b !important;
  color: #ffffff !important;
  border: none;
  font-weight: 500;
}
.btn-warning:hover {
  background: #d97706 !important;
}
</style>
