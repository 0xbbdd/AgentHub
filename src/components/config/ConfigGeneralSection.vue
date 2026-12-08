
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { useAppStore } from "../../stores/app";
import { usePlatformStore } from "../../stores/platform";
import * as api from "../../api/ipc";
import type { UpdateStatus, UpdateEvent } from "../../types";

const app = useAppStore();
const platform = usePlatformStore();
const version = ref("v0.1.0");
const dataDir = ref("");
const isPortable = ref(false);

async function refresh() {
  try {
    version.value = "v" + (await api.getAppVersion());
  } catch {

  }
  try {
    dataDir.value = await api.getDataDir();
  } catch {

  }
  try {
    isPortable.value = await api.getIsPortable();
  } catch {

  }
  try {
    update.value = await api.getUpdateStatus();
  } catch {

  }
}


const update = ref<UpdateStatus>({
  status: "idle",
  isPortable: false,
  currentVersion: "",
  latestVersion: "",
  percent: 0,
  notes: "",
  message: "",
});
const updateCard = ref<HTMLElement | null>(null);
const highlight = ref(false);
let highlightTimer: ReturnType<typeof setTimeout> | undefined;

const updateBusy = computed(() => update.value.status === "checking" || update.value.status === "downloading");

watch(() => update.value.status, (st) => {
  if (st === "available" || st === "downloaded") app.updateAvailable = true;
  else if (st === "up-to-date" || st === "idle") app.updateAvailable = false;
});


const updateStateText = computed(() => {
  const s = update.value;
  switch (s.status) {
    case "checking":
      return "正在检查更新…";
    case "up-to-date":
      return "已是最新版本";
    case "available":
      return s.isPortable ? `发现新版本 v${s.latestVersion}，便携版请手动下载` : `发现新版本 v${s.latestVersion}`;
    case "downloading":
      return `正在下载更新 ${s.percent}%`;
    case "downloaded":
      return "更新已下载，重启应用即安装";
    case "error":
      return "更新未完成";
    default:
      return "尚未检查";
  }
});


const active = computed(() => app.settingsOpen && app.settingsTab === "general");
watch(active, (v) => { if (v) refresh(); }, { immediate: true });


watch(
  () => app.configFocusUpdate,
  async (n) => {
    if (!n) return;
    await nextTick();
    scrollToCard();
  },
  { immediate: true }
);

async function scrollToCard() {
  await nextTick();
  updateCard.value?.scrollIntoView({ block: "center", behavior: "smooth" });
  highlight.value = true;
  if (highlightTimer) clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => (highlight.value = false), 1600);
}


async function doCheck() {
  try {
    update.value = await api.checkUpdate();
  } catch {

  }
}
async function doDownload() {
  try {
    update.value = await api.downloadUpdate();
  } catch {

  }
}
async function doInstall() {
  try {
    update.value = await api.installUpdate();
  } catch {

  }
}
async function clearCacheAndRetry() {
  try {
    update.value = await api.clearUpdateCache();
    await doCheck();
  } catch {

  }
}
function openReleases() {
  api.openReleasePage().catch(() => {});
}
function openRepo() {
  api.openRepoPage().catch(() => {});
}


async function setAutoCheck() {
  await app.save();
}

async function toggleAppBehavior() {
  await app.save();
}

function featureDisabledReason(id: string) {
  const cap = platform.feature(id);
  if (!cap || (cap.status !== "blocked" && cap.status !== "not-applicable")) return "";
  return cap.reason || "当前平台不支持该功能";
}

const autoStartDisabledReason = computed(() =>
  isPortable.value ? "便携版不支持开机自启（注册的会是临时副本）" : featureDisabledReason("desktop.autostart")
);
const trayDisabledReason = computed(() => featureDisabledReason("desktop.tray"));
const shortcutDisabledReason = computed(() => featureDisabledReason("desktop.global-shortcut"));


const lightweightDisabledReason = computed(() => {
  if (trayDisabledReason.value) return trayDisabledReason.value;
  return app.config.schedule.minimizeToTray ? "" : "已关闭「关闭最小化到托盘」：关窗本身就会释放界面，无需轻量模式";
});


async function toggleLightweightMode(v: string | number | boolean | undefined) {
  if (v !== true) {
    app.config.schedule.lightweightMode = false;
    await toggleAppBehavior();
    return;
  }
  try {
    await ElMessageBox.confirm(
      "开启后，点关闭按钮会直接释放整个界面进程（实测省约 300 MB 内存），托盘与后台服务照常运行。\n" +
        "下次点托盘「显示主界面」需要重新加载界面，约 1~3 秒，界面内未保存的临时状态会重置。",
      "开启轻量模式？",
      { confirmButtonText: "开启", cancelButtonText: "取消", type: "warning" }
    );
  } catch {
    return;
  }
  app.config.schedule.lightweightMode = true;
  await toggleAppBehavior();
}


function setTheme(v: string | number | boolean | undefined) {
  if (v === "dark" || v === "light") app.setTheme(v);
}


function move(idx: number, dir: -1 | 1) {
  const order = app.config.moduleOrder.slice();
  const to = idx + dir;
  if (to < 0 || to >= order.length) return;
  [order[idx], order[to]] = [order[to], order[idx]];
  app.setModuleOrder(order);
}


const toggling = ref("");
const moduleMsg = ref("");

function toggleHint(mod: { key: string; name: string; enabled: boolean }) {
  if (mod.key === "proxy") {
    return mod.enabled
      ? `停用「${mod.name}」：网关服务与额度/签到定时全部停止，正在使用网关（127.0.0.1）的客户端会断开`
      : `启用「${mod.name}」：重新加载规则与号池库（网关是否自启仍看「记住网关开关」）`;
  }
  if (mod.key === "memory") {
    return mod.enabled
      ? `停用「${mod.name}」：索引库释放、监听与自动化任务停止，已注入外部 Agent 的记忆 MCP 将不可用`
      : `启用「${mod.name}」：重新打开索引库与监听，立即恢复`;
  }
  return mod.enabled
    ? `停用「${mod.name}」：定时同步/自动感知停止${mod.key === "sync" ? "、本地用量库释放" : ""}，左上角置灰不可点`
    : `启用「${mod.name}」：恢复定时能力，立即生效`;
}

async function toggleModule(mod: { key: string; enabled: boolean }) {
  if (toggling.value) return;
  toggling.value = mod.key;
  moduleMsg.value = "";
  try {
    const r = await app.toggleModule(mod.key, !mod.enabled);
    if (r && r.ok === false) moduleMsg.value = r.message || "切换失败";
  } catch (e) {
    moduleMsg.value = String((e as Error).message || e);
  } finally {
    toggling.value = "";
  }
}


const dragIndex = ref(-1);
const dragOriginal = ref("");

function onDragStart(i: number, e: DragEvent) {
  dragIndex.value = i;
  dragOriginal.value = app.config.moduleOrder.join();
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(i));
  }
}
function onDragEnter(i: number) {
  const from = dragIndex.value;
  if (from < 0 || from === i) return;
  const order = app.config.moduleOrder.slice();
  const [item] = order.splice(from, 1);
  order.splice(i, 0, item);
  app.config.moduleOrder = order;
  dragIndex.value = i;
}
function onDragOver(i: number, e: DragEvent) {
  if (dragIndex.value < 0) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
}
function onDragEnd() {
  if (dragIndex.value >= 0 && dragOriginal.value !== app.config.moduleOrder.join()) {
    void app.save();
  }
  dragIndex.value = -1;
}

async function openDataDir() {
  try {
    await api.openDataDir();
  } catch {

  }
}


const disclaimerOpen = ref(false);
const DISCLAIMER: { h: string; p: string[] }[] = [
  {
    h: "一、软件性质与用途",
    p: [
      "AgentHub（以下简称「本软件」）是由作者「沐晖」开发并免费提供的开源工具，仅供技术交流、学习研究与个人合法使用。本软件不构成任何商业产品、服务或承诺，作者不提供任何形式的担保、技术支持义务或质量保证。",
      "你在下载、安装、复制、修改或使用的任一时刻，即视为已阅读、理解并自愿接受本声明的全部内容；如不同意，请立即停止使用并删除本软件。",
    ],
  },
  {
    h: "二、账号与第三方平台风险",
    p: [
      "本软件的「反代网关」等功能涉及将你本机已登录的第三方平台客户端（包括但不限于 Trae、WorkBuddy 等）的凭证用于本地 API 转发。此类使用方式可能违反相关平台的用户协议、服务条款或使用政策。",
      "因使用本软件（包括反代、共享账号额度、调用第三方接口等）导致的账号被限制、冻结、停用、封禁，额度被清零，或被第三方平台追究任何责任等一切后果，均由使用者本人自行承担，作者概不负责。",
      "请你务必自行评估风险，并优先使用你自己拥有合法权益的账号与额度；切勿将反代服务开放给不可信的网络环境或他人使用。",
    ],
  },
  {
    h: "三、数据安全与文件操作",
    p: [
      "本软件涉及技能目录的收纳、合并、Junction 挂载、删除，以及 WebDAV 网盘的上传、下载与合并等文件操作。尽管已提供回收站、备份压缩包与冲突裁决机制，作者仍不对任何数据丢失、文件损坏、同步冲突误判、配置错乱或云端数据被覆盖等后果承担责任。",
      "请在首次使用前自行备份重要数据；执行删除、清空回收站、从压缩包恢复等不可逆操作前，请仔细确认弹窗中的提示内容。",
      "WebDAV 密码等凭据经系统密钥加密后保存在本机，作者不会、也无能力收集你的任何凭据与数据；因本机系统环境（如密钥损坏、重装系统）导致凭据无法解密的风险由使用者自行承担。",
    ],
  },
  {
    h: "四、免责范围",
    p: [
      "在法律允许的最大范围内，作者不对使用或无法使用本软件所引起的一切直接、间接、附带、特殊或后果性损害承担责任，包括但不限于：数据丢失、账号损失、工作中断、设备故障、利润损失、商业机会损失，以及与第三方平台产生的任何纠纷。",
      "本软件按「现状」提供，不保证无错误、不中断运行，也不保证与任何第三方软件、系统版本或网盘服务持续兼容。",
    ],
  },
  {
    h: "五、知识产权与第三方资源",
    p: [
      "本软件中提及的第三方平台名称、商标与服务（如 Trae、WorkBuddy、坚果云、Nextcloud、群晖等）均归其各自权利人所有，本软件与上述平台无任何隶属、合作或背书关系。",
      "使用者通过本软件管理的技能、脚本与配置等内容的合法性与合规性由使用者本人负责，与作者无关。",
    ],
  },
  {
    h: "六、其他",
    p: [
      "本声明的最终解释权归作者所有。作者有权在不另行通知的情况下修改本声明，修改后的声明随新版本软件发布即生效。",
      "若本声明的任何条款被认定为无效或不可执行，不影响其余条款的效力。",
    ],
  },
];

const shortcutDraft = ref("");
const shortcutMsg = ref<{ ok: boolean; text: string } | null>(null);
const shortcutBusy = ref(false);

const isDesktop = computed(() => api.isElectron());

const MODS = ["Ctrl", "Alt", "Shift", "Super"];
const KEY_ALIASES: Record<string, string> = {

  "~": "`", "`": "`", "-": "-", "=": "=", "[": "[", "]": "]", "\\": "\\",
  ";": ";", "'": "'", ",": ",", ".": ".", "/": "/",
  space: "Space", tab: "Tab", enter: "Enter", return: "Enter",
  backspace: "Backspace", delete: "Delete", insert: "Insert",
  home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown",
  up: "Up", down: "Down", left: "Left", right: "Right",
  plus: "Plus", numpadadd: "numadd", numpadsub: "numsub",
};


function normalizeShortcut(input: string): { ok: boolean; accelerator?: string; message?: string } {
  const raw = String(input || "").trim();
  if (!raw) return { ok: false, message: "快捷键不能为空（留空表示不启用快捷键）" };
  const parts = raw.split("+").map((s) => s.trim()).filter((s) => s !== "");
  if (!parts.length) return { ok: false, message: "快捷键不能为空" };
  const mods: string[] = [];
  const keys: string[] = [];
  for (const p of parts) {
    const lower = p.toLowerCase();
    const canon = MODS.find((m) => m.toLowerCase() === lower)
      || (lower === "option" ? "Alt" : lower === "cmd" || lower === "meta" || lower === "win" || lower === "command" ? "Super" : "");
    if (canon) { if (!mods.includes(canon)) mods.push(canon); }
    else keys.push(p);
  }
  if (!mods.length) return { ok: false, message: "必须包含至少一个功能键（Ctrl / Alt / Shift / Super）" };
  if (!keys.length) return { ok: false, message: "必须包含一个字符键（如 ~、A、1、F5）" };
  if (keys.length > 1) return { ok: false, message: `只能有一个字符键，当前给了 ${keys.length} 个` };
  let key = keys[0];
  if (/^[A-Za-z]$/.test(key)) key = key.toUpperCase();
  else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) key = key.toUpperCase();
  else {
    const alias = KEY_ALIASES[key.toLowerCase()] || KEY_ALIASES[key];
    if (alias) key = alias;
    else if (!/^[0-9]$/.test(key)) return { ok: false, message: `不支持的字符键「${keys[0]}」` };
  }
  return { ok: true, accelerator: [...MODS.filter((m) => mods.includes(m)), key].join("+") };
}


async function saveShortcut() {
  const v = normalizeShortcut(shortcutDraft.value);
  if (!v.ok) {
    shortcutMsg.value = { ok: false, text: v.message || "格式不正确" };
    return;
  }
  shortcutBusy.value = true;
  try {
    app.config.schedule.shortcutToggle = v.accelerator!;
    await app.save();
    shortcutDraft.value = v.accelerator!;
    shortcutMsg.value = { ok: true, text: `已设为 ${v.accelerator}（若已被其它程序占用，会弹气泡提示并自动重试）` };
  } finally {
    shortcutBusy.value = false;
  }
}


async function clearShortcut() {
  shortcutBusy.value = true;
  try {
    app.config.schedule.shortcutToggle = "";
    await app.save();
    shortcutDraft.value = "";
    shortcutMsg.value = { ok: true, text: "已关闭快捷键" };
  } finally {
    shortcutBusy.value = false;
  }
}


let offUpdate: (() => void) | undefined;
onMounted(() => {

  shortcutDraft.value = app.config.schedule.shortcutToggle || "";
  offUpdate = api.onUpdateEvent((e) => {
    const { event, ...state } = e as UpdateEvent;

    if (event !== "state") return;
    update.value = state;
  });
});
onUnmounted(() => {
  if (offUpdate) offUpdate();
  if (highlightTimer) clearTimeout(highlightTimer);
});
</script>

<template>
  <div class="cfg-sec">
    <div class="card">
      <div class="set-row">
        <div class="set-info">
          <div class="set-name">外观</div>
          <div class="set-desc">深色 / 浅色主题，即时生效并记住</div>
        </div>
        <el-radio-group :model-value="app.isDark ? 'dark' : 'light'" @update:model-value="setTheme">
          <el-radio-button value="dark">深色</el-radio-button>
          <el-radio-button value="light">浅色</el-radio-button>
        </el-radio-group>
      </div>
    </div>

    <div class="card">
      <div class="set-row set-row-head">
        <div class="set-info">
          <div class="set-name">模块顺序</div>
          <div class="set-desc">左栏模块的显示顺序，按住上下拖动即可换位；右侧开关控制板块启停——停用后左上角置灰不可点，后台完全不运行、不统计（轻量模式）</div>
        </div>
      </div>
      <div class="rows">
        <div
          v-for="(mod, i) in app.orderedModules"
          :key="mod.key"
          class="row"
          :class="{ dragging: dragIndex === i }"
          draggable="true"
          @dragstart="onDragStart(i, $event)"
          @dragenter="onDragEnter(i)"
          @dragover="onDragOver(i, $event)"
          @dragend="onDragEnd"
        >
          <i class="ph ph-dots-six-vertical grip"></i>
          <span class="num">{{ i + 1 }}</span>
          <div class="grow"><div class="name">{{ mod.name }}</div></div>
          <button class="btn btn-ghost" :disabled="i === 0" @click="move(i, -1)">上移</button>
          <button class="btn btn-ghost" :disabled="i === app.orderedModules.length - 1" @click="move(i, 1)">下移</button>
          <el-tooltip
            :content="toggleHint(mod)"
            placement="top"
          >
            <div
              class="switch"
              :class="{ on: mod.enabled, busy: toggling === mod.key }"
              role="switch"
              :aria-checked="mod.enabled"
              @click="toggleModule(mod)"
            ></div>
          </el-tooltip>
        </div>
      </div>
      <div v-if="moduleMsg" class="set-desc" style="margin-top: 8px; color: var(--err)">{{ moduleMsg }}</div>
    </div>


    <div class="card">
      <div class="set-row">
        <div class="set-info">
          <div class="set-name">开机自启</div>
          <div class="set-desc">{{ autoStartDisabledReason || "登录系统后自动运行 AgentHub，改动即时生效" }}</div>
        </div>
        <el-tooltip :content="autoStartDisabledReason" :disabled="!autoStartDisabledReason" placement="top">
          <div
            class="switch"
            :class="{ on: app.config.schedule.autoStart, disabled: !!autoStartDisabledReason }"
            role="switch"
            :aria-checked="!!app.config.schedule.autoStart"
            @click="!autoStartDisabledReason && (app.config.schedule.autoStart = !app.config.schedule.autoStart, toggleAppBehavior())"
          ></div>
        </el-tooltip>
      </div>
      <div class="set-row">
        <div class="set-info">
          <div class="set-name">关闭最小化到托盘</div>
          <div class="set-desc">{{ trayDisabledReason || "点关闭按钮不退出，仅最小化到托盘（托盘菜单「退出」才是真正退出）" }}</div>
        </div>
        <div
          class="switch"
          :class="{ on: app.config.schedule.minimizeToTray, disabled: !!trayDisabledReason }"
          role="switch"
          :aria-checked="!!app.config.schedule.minimizeToTray"
          @click="!trayDisabledReason && (app.config.schedule.minimizeToTray = !app.config.schedule.minimizeToTray, toggleAppBehavior())"
        ></div>
      </div>

      <div v-if="isDesktop" class="set-row">
        <div class="set-info">
          <div class="set-name">全局快捷键（唤起 / 收起界面）</div>
          <div class="set-desc">
            应用在后台或托盘时也能用。按下时：界面可见则收起，不可见则唤回。<br />
            必须是「功能键 + 字符键」，如 <code>Alt+`</code>、<code>Ctrl+Shift+K</code>；留空表示不启用。<br />
            <b>注意</b>：不要用 <code>~</code> —— 它需要 Shift，实际会变成三键（<code>Alt+Shift+`</code>）；填 <code>Alt+~</code> 会自动按 <code>Alt+`</code> 处理。
          </div>
          <div v-if="shortcutDisabledReason" class="set-desc sc-err">{{ shortcutDisabledReason }}</div>
          <div v-if="shortcutMsg" class="set-desc" :class="shortcutMsg.ok ? 'sc-ok' : 'sc-err'">{{ shortcutMsg.text }}</div>
        </div>
        <div class="sc-edit">
          <el-input
            v-model="shortcutDraft"
            class="sc-input"
            size="small"
            :placeholder="app.config.schedule.shortcutToggle || '未启用'"
            :disabled="!!shortcutDisabledReason"
            @keyup.enter="saveShortcut"
          />
          <el-button size="small" type="primary" :loading="shortcutBusy" :disabled="!!shortcutDisabledReason" @click="saveShortcut">保存</el-button>
          <el-button size="small" :disabled="shortcutBusy || !app.config.schedule.shortcutToggle" @click="clearShortcut">清除</el-button>
        </div>
      </div>

      <div v-if="isDesktop" class="set-row">
        <div class="set-info">
          <div class="set-name">轻量模式（关窗释放界面内存）</div>
          <div class="set-desc">
            {{
              lightweightDisabledReason ||
              "点关闭按钮时销毁界面进程，托盘与后台服务（反代网关 / 定时同步 / 记忆中枢）照常运行；实测省约 300 MB 内存，唤回时重新加载界面"
            }}
          </div>
        </div>
        <el-tooltip :content="lightweightDisabledReason" :disabled="!lightweightDisabledReason" placement="top">
          <div
            class="switch"
            :class="{ on: app.config.schedule.lightweightMode, disabled: !!lightweightDisabledReason }"
            role="switch"
            :aria-checked="!!app.config.schedule.lightweightMode"
            @click="!lightweightDisabledReason && toggleLightweightMode(!app.config.schedule.lightweightMode)"
          ></div>
        </el-tooltip>
      </div>
    </div>

    <div ref="updateCard" class="card" :class="{ flash: highlight }">
      <div class="set-row">
        <div class="set-info">
          <div class="set-name">
            {{ updateStateText }}
            <el-tag
              v-if="update.status === 'available' || update.status === 'downloading' || update.status === 'downloaded'"
              type="success"
              class="upd-ver"
            >
              {{ update.currentVersion }} → {{ update.latestVersion }}
            </el-tag>
          </div>
          <div v-if="update.message" class="set-desc">{{ update.message }}</div>
          <div v-else-if="update.isPortable" class="set-desc">便携版为免安装单文件，无法自动覆盖，检测到新版后请到 Releases 手动替换</div>
        </div>
        <div class="upd-actions">


          <span v-if="update.status === 'available' && !update.isPortable" class="dot-host">
            <button class="btn btn-cta" @click="doDownload">下载更新</button>
            <span class="dot-ping"></span>
          </span>
          <span v-else-if="update.status === 'downloaded' && !update.isPortable" class="dot-host">
            <button class="btn btn-cta" @click="doInstall">重启并安装</button>
            <span class="dot-ping"></span>
          </span>
          <span v-else-if="update.status === 'available'" class="dot-host">
            <button class="btn btn-cta" @click="openReleases">前往下载</button>
            <span class="dot-ping"></span>
          </span>
          <button v-if="update.status === 'error'" class="btn btn-ghost" @click="clearCacheAndRetry">清理缓存并重试</button>
          <button v-if="update.status === 'error'" class="btn btn-ghost" @click="openReleases">前往下载</button>
          <button class="btn btn-ghost" :disabled="updateBusy" @click="doCheck">
            {{ updateBusy ? "处理中…" : "检查更新" }}
          </button>
        </div>
      </div>

      <el-progress
        v-if="update.status === 'downloading'"
        class="upd-progress"
        :percentage="update.percent"
        :stroke-width="4"
        :show-text="false"
      />

      <div v-if="update.notes" class="upd-notes">
        <div class="upd-notes-head">更新说明</div>
        <div class="upd-notes-body">{{ update.notes }}</div>
      </div>

      <div class="set-row">
        <div class="set-info">
          <div class="set-name">自动检查更新</div>
          <div class="set-desc">每小时检查更新，发现新版仅提醒</div>
        </div>
        <div
          class="switch"
          :class="{ on: app.config.update.autoCheck }"
          role="switch"
          :aria-checked="!!app.config.update.autoCheck"
          @click="app.config.update.autoCheck = !app.config.update.autoCheck; setAutoCheck()"
        ></div>
      </div>
    </div>

    <div class="card">
      <div class="set-row">
        <div class="set-info"><div class="set-name">版本</div></div>
        <span class="num">{{ version }} · 作者 沐晖</span>
      </div>
      <div class="set-row">
        <div class="set-info">
          <div class="set-name">数据目录</div>
          <div class="set-desc">{{ dataDir || "（浏览器预览）" }}</div>
        </div>
        <button class="btn btn-ghost" @click="openDataDir">打开目录</button>
      </div>
      <div class="set-row">
        <div class="set-info">
          <div class="set-name">GitHub 仓库</div>
          <div class="set-desc">0xbbdd/AgentHub · 软件更新与安装包发布地址</div>
        </div>
        <button class="btn btn-ghost" @click="openRepo">打开仓库</button>
      </div>
      <div class="set-row">
        <div class="set-info">
          <div class="set-name">免责声明</div>
          <div class="set-desc">本平台仅供交流学习使用；使用本平台（含反代网关等功能）产生的一切后果，作者概不负责</div>
        </div>
        <button class="btn btn-ghost" @click="disclaimerOpen = true">查看声明</button>
      </div>
    </div>


    <el-dialog v-model="disclaimerOpen" class="disclaimer-dialog" width="560px" align-center append-to-body>
      <template #header>
        <div>
          <div class="dc-title">免责声明</div>
          <div class="dc-sub">使用本平台前请仔细阅读；继续使用即视为你已理解并接受全部条款</div>
        </div>
      </template>
      <div class="dc-body">
        <section v-for="sec in DISCLAIMER" :key="sec.h" class="dc-sec">
          <h3>{{ sec.h }}</h3>
          <p v-for="(p, i) in sec.p" :key="i">{{ p }}</p>
        </section>
        <div class="dc-foot">—— 作者：沐晖 · AgentHub</div>
      </div>
      <template #footer>
        <button class="btn btn-cta" @click="disclaimerOpen = false">我已知晓</button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>

.switch.disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.set-row-head {
  padding-bottom: 2px;
  border-bottom: none;
}

.rows .row {
  cursor: grab;
}
.rows .row.dragging {
  opacity: 0.4;
}
.grip {
  flex-shrink: 0;
  font-size: 13px;
  color: var(--text-3);
}

.card.flash {
  border-color: var(--accent-line);
  box-shadow: 0 0 0 3px var(--accent-dim);
}

.upd-ver {
  margin-left: 8px;
}
.upd-progress {
  margin: 2px 0 10px;
}
.upd-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.sc-edit {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.sc-input {
  width: 168px;
}

.sc-ok {
  color: var(--ok, #3ecf8e);
}
.sc-err {
  color: var(--danger, #f56c6c);
}

.set-desc code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--code-bg);
  font-family: var(--mono, ui-monospace, monospace);
  font-size: 0.94em;
}


.upd-notes {
  margin: 2px 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--code-bg);
  overflow: hidden;
}
.upd-notes-head {
  padding: 7px 11px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-2);
  border-bottom: 1px solid var(--line);
}

.upd-notes-body {
  max-height: 148px;
  overflow: auto;
  padding: 9px 11px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}


.disclaimer-dialog {
  max-width: calc(100vw - 48px);
}
.disclaimer-dialog :deep(.el-dialog__body) {
  max-height: min(52vh, 460px);
  overflow-y: auto;
}
.dc-title {
  font-size: 15px;
  font-weight: 700;
}
.dc-sub {
  font-size: 11px;
  color: var(--text-3);
  margin-top: 2px;
}
.dc-sec {
  margin-bottom: 14px;
}
.dc-sec h3 {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  margin: 0 0 6px;
}
.dc-sec p {
  font-size: 12px;
  line-height: 1.75;
  color: var(--text-2);
  margin: 0 0 6px;
  text-align: justify;
}
.dc-foot {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-3);
  text-align: right;
}

.switch.busy {
  opacity: 0.5;
  pointer-events: none;
}
</style>
