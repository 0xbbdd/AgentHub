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


"use strict";
const path = require("node:path");
const hostPlatform = require("./backend/platform/index.cjs");
const { app, BrowserWindow, Tray, Menu, nativeImage, shell, ipcMain, nativeTheme, Notification, globalShortcut } = require("electron");
const desktopSession = hostPlatform.desktop.session();

hostPlatform.desktop.enableWaylandGlobalShortcuts(app);
hostPlatform.runtimeState.setGlobalShortcut({
  available: !!globalShortcut && typeof globalShortcut.register === "function",
  reason: desktopSession.isWayland
    ? (desktopSession.globalShortcutHint || "Wayland 全局快捷键由合成器授权")
    : "",
});

const { crashReporter } = require("electron");


const __crashlog = require("./backend/crashlog.cjs");
let __crashCount = 0;


let bootPhase = "requires";
const MB = 1024 * 1024;
function memUsage() {
  const m = process.memoryUsage();
  return `rss=${Math.round(m.rss / MB)}MB heap=${Math.round(m.heapUsed / MB)}MB ext=${Math.round(m.external / MB)}MB`;
}
function crashLogFile() {
  return path.join(process.env.APPDATA || app.getPath("appData"), "AgentHub", "logs", "crash.log");
}
function __crashLog(kind, detail) {
  if (__crashCount > 50) return;
  __crashCount++;
  __crashlog.write(kind, detail);
}
function __describe(e) {
  if (e instanceof Error) return `${e.name}: ${e.message} :: ${String(e.stack || "").replace(/\s+/g, " ").slice(0, 1200)}`;
  try { return JSON.stringify(e); } catch { return String(e); }
}
try { crashReporter.start({ uploadToServer: false, submitURL: "" }); } catch {   }

app.whenReady().then(() => {
  try { __crashLog("boot", `v${app.getVersion()} electron=${process.versions.electron} node=${process.versions.node} ${memUsage()}`); } catch {   }

  try {
    const wk = require("./backend/wakeGuard.cjs");
    wk.start({ powerMonitor: require("electron").powerMonitor, log: __crashLog });
  } catch (e) { __crashLog("wake-guard-failed", __describe(e)); }
});

process.on("uncaughtException", (e) => {
  __crashLog("uncaughtException", __describe(e));


  if (bootPhase === "requires") {
    try {
      require("electron").dialog.showErrorBox("AgentHub 启动失败", `原生组件加载失败：${(e && e.message) || e}\n日志：${crashLogFile()}`);
    } catch {   }
    app.exit(1);
  }
});
process.on("unhandledRejection", (r) => __crashLog("unhandledRejection", __describe(r)));
process.on("exit", (code) => {
  let sync = "n/a";
  try { sync = require("./backend/webdav.cjs").syncBusyTag() || "idle"; } catch {   }
  __crashLog("exit", `code=${code} uptime=${Math.round(process.uptime())}s ${memUsage()} sync=${sync}`);
});
app.on("child-process-gone", (_e, d) => __crashLog("child-process-gone", __describe(d)));
app.on("render-process-gone", (_e, _wc, d) => __crashLog("render-process-gone", __describe(d)));
app.on("gpu-process-gone", (_e, d) => __crashLog("gpu-process-gone", __describe(d)));
app.on("before-quit", () => { let p = "n/a"; try { p = String(updater.pendingInstall()); } catch {   } __crashLog("before-quit", `pendingInstall=${p}`); });
app.on("quit", (_e, code) => __crashLog("quit", `exitCode=${code}`));

app.on("browser-window-created", (_e, win) => {
  const wc = win && win.webContents;
  if (!wc) return;
  wc.on("unresponsive", () => { let u = ""; try { u = String(wc.getURL()).slice(0, 200); } catch {   } __crashLog("render-unresponsive", `url=${u}`); });
  wc.on("responsive", () => __crashLog("render-responsive", ""));
});


let memWarnAt = 0;
const memTimer = setInterval(() => {
  const rss = process.memoryUsage().rss;
  if (rss < 1536 * MB || rss - memWarnAt < 512 * MB) return;
  memWarnAt = rss;
  __crashLog("memory-high", memUsage());
}, 5 * 60 * 1000);
memTimer.unref?.();


let stallTag = "";
let stallAt = 0;
const stallTimer = setInterval(() => {
  let wd;
  try { wd = require("./backend/webdav.cjs"); } catch { return; }
  const tag = wd.syncBusyTag();
  const held = wd.syncHeldMs();
  if (!tag || held < 10 * 60 * 1000) { stallTag = ""; stallAt = 0; return; }
  if (tag === stallTag && Date.now() - stallAt < 15 * 60 * 1000) return;
  stallTag = tag;
  stallAt = Date.now();
  __crashLog("sync-stall", `tag=${tag} held=${Math.round(held / 1000)}s`);
}, 60 * 1000);
stallTimer.unref?.();


const config = require("./backend/config.cjs");
const ipc = require("./backend/ipc.cjs");
const updater = require("./backend/updater.cjs");
const remotesync = require("./backend/remotesync.cjs");
const scheduler = require("./backend/scheduler.cjs");
const watch = require("./backend/watch.cjs");

const usageConfig = require("./backend/sync-config.cjs");
const usagedb = require("./backend/db.cjs");
const usagesync = require("./backend/sync.cjs");

const proxy = require("./backend/proxy/index.cjs");
const memory = require("./backend/memory/index.cjs");
const usageScheduler = require("./backend/usage-scheduler.cjs");

const shortcut = require("./backend/shortcut.cjs");

const windowMode = require("./backend/window-mode.cjs");
const windowState = require("./backend/window-state.cjs");

bootPhase = "ready";

const DEV_URL = process.env.VITE_DEV_SERVER_URL || "http://localhost:5173";


app.setName("AgentHub");

let mainWindow = null;
let tray = null;
let trayAvailable = null;
let quitting = false;


function buildDir() {
  return app.isPackaged ? path.join(process.resourcesPath, "build") : path.join(__dirname, "..", "build");
}

function iconPath(name) {
  try {
    return nativeImage.createFromPath(path.join(buildDir(), name));
  } catch {
    return nativeImage.createEmpty();
  }
}

const WINDOW_BG = { dark: "#0a0c0f", light: "#f4f6f9" };

function applyNativeTheme(theme) {
  if (theme === "dark" || theme === "light") nativeTheme.themeSource = theme;
  const bg = WINDOW_BG[theme === "light" ? "light" : "dark"];
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(bg);
  } catch {   }
}

const DESIGN_WIDTH = 1280;
const ZOOM_MIN = 0.7;
const ZOOM_MAX = 1.25;

function restoreWindowBounds() {
  const saved = windowState.load(config.dataDir());
  const clamped = windowState.clampBounds(saved.bounds, safeDisplays(), { width: 1280, height: 820 });
  return { clamped, maximized: saved.maximized === true };
}


function safeDisplays() {
  try {
    return require("electron").screen.getAllDisplays();
  } catch {
    return [];
  }
}


function persistWindowBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const maximized = mainWindow.isMaximized();


    const bounds = maximized || mainWindow.isMinimized() ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    windowState.save(config.dataDir(), windowState.pickState({ bounds, maximized }));
  } catch {

  }
}


let boundsSaveTimer = null;
function schedulePersistBounds() {
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    boundsSaveTimer = null;
    persistWindowBounds();
  }, 400);
}

function applyViewportZoom() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [w] = mainWindow.getSize();
  const factor = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, w / DESIGN_WIDTH));
  try {
    mainWindow.webContents.setZoomFactor(factor);
  } catch {

  }
}

function createWindow() {
  const { clamped, maximized } = restoreWindowBounds();
  mainWindow = new BrowserWindow({
    width: clamped.width,
    height: clamped.height,

    x: clamped.x,
    y: clamped.y,
    minWidth: 920,
    minHeight: 640,
    title: "AgentHub",
    icon: iconPath("icon.png"),
    autoHideMenuBar: true,

    backgroundColor: WINDOW_BG[config.loadConfig().theme === "light" ? "light" : "dark"],

    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (app.isPackaged) {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  } else {
    mainWindow.loadURL(DEV_URL);
  }


  let revealed = false;
  const reveal = () => {
    if (revealed || !mainWindow || mainWindow.isDestroyed()) return;
    revealed = true;
    mainWindow.show();
  };
  mainWindow.once("ready-to-show", reveal);
  mainWindow.webContents.once("did-finish-load", reveal);


  if (maximized) {
    try { mainWindow.maximize(); } catch {   }
  }
  if (clamped.adjusted && clamped.reason !== "no-position") {
    __crashLog("window-bounds-adjusted", `${clamped.reason} → ${clamped.width}x${clamped.height}+${clamped.x},${clamped.y}`);
  }


  applyViewportZoom();
  mainWindow.on("resize", () => { applyViewportZoom(); schedulePersistBounds(); });
  mainWindow.webContents.on("did-finish-load", applyViewportZoom);

  mainWindow.on("move", schedulePersistBounds);
  mainWindow.on("maximize", schedulePersistBounds);
  mainWindow.on("unmaximize", schedulePersistBounds);


  mainWindow.on("close", (e) => {
    const cfg = config.loadConfig();
    const action = windowMode.decideCloseAction({
      quitting,
      trayAvailable,
      minimizeToTray: !!(cfg.schedule && cfg.schedule.minimizeToTray),
      lightweightMode: !!(cfg.schedule && cfg.schedule.lightweightMode),
    });
    if (action === "quit") return;
    e.preventDefault();

    persistWindowBounds();
    if (windowMode.releasesRenderer(action)) {

      __crashLog("lightweight-enter", `渲染进程释放（mode=${cfg.schedule.lightweightMode ? "lightweight" : "no-tray"}）`);
      const w = mainWindow;
      mainWindow = null;
      setImmediate(() => {
        try { w.destroy(); } catch {   }
      });
      refreshTrayMenu();
    } else {
      mainWindow.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function showWindow() {
  if (!mainWindow) {
    createWindow();
  } else {

    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }
}

let shortcutRegistrar = null;


function setupShortcut() {
  const cfg = config.loadConfig();
  const acc = (cfg.schedule && cfg.schedule.shortcutToggle) || "";

  if (!shortcutRegistrar) {
    shortcutRegistrar = shortcut.createRegistrar({
      globalShortcut,
      onTrigger: onShortcutToggle,
      notify: (title, body) => notify(title, body),
      log: (kind, detail) => __crashLog(kind, detail),
    });
  }
  hostPlatform.runtimeState.setGlobalShortcut({
    available: !!globalShortcut && typeof globalShortcut.register === "function",
    reason: desktopSession.isWayland
      ? (desktopSession.globalShortcutHint || "Wayland 全局快捷键由合成器授权")
      : "",
  });
  const st = shortcutRegistrar.set(acc);
  if (st.error) __crashLog("shortcut-invalid", String(st.error));
  return st;
}

function collapseMainWindow(reason) {
  const cfg = config.loadConfig();
  const lightOn = !!(cfg.schedule && cfg.schedule.lightweightMode);
  if (lightOn) {
    releaseWindowNow(reason);
    return;
  }
  try { mainWindow.hide(); } catch {   }
  refreshTrayMenu();
}


function onShortcutToggle() {
  try {
    const visible = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible();
    if (visible) {
      collapseMainWindow("shortcut");
    } else {
      showWindow();
    }
  } catch (e) {
    __crashLog("shortcut-toggle-failed", String((e && e.message) || e));
  }
}

function triggerSync() {
  const cfg = config.skillsSyncConfig();
  if (remotesync.isRunning()) return;
  if (!remotesync.configured(cfg)) {
    notify("AgentHub", "请先在「配置中心 · 数据存储」配置服务器地址和账号");
    return;
  }
  remotesync.run(cfg).catch(() => {});
}

function triggerUsageSync() {

  const p = usagesync.progress();
  if (p && (p.running || p.restoring)) {
    notify("AgentHub", p.restoring ? "正在恢复备份，请稍候" : "用量同步正在进行中");
    return;
  }
  const cfg = usageConfig.loadConfig();
  usagesync.run(cfg).catch((e) => {
    console.error("[usage-sync]", e);
    notify("AgentHub", `用量同步启动失败：${String((e && e.message) || e)}`);
  });
}


function usageTodaySummary() {
  try {
    const cfg = usageConfig.loadConfig();
    const s = usagedb.getSummary(cfg.totalMode || "full");

    return s && s.todayRecordCount > 0 ? s.todayTokens : null;
  } catch {
    return null;
  }
}


function formatNum(n) {
  if (!isFinite(n)) return "0";
  const abs = Math.abs(n);
  const units = [[1e10, "百亿"], [1e8, "亿"], [1e7, "千万"], [1e6, "百万"], [1e4, "万"], [1e3, "千"]];
  for (const [div, unit] of units) {
    if (abs >= div) {
      return (n / div).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + unit;
    }
  }
  return Math.round(n).toLocaleString("en-US");
}

function buildTrayMenu() {
  const cfg = config.loadConfig();
  const running = remotesync.isRunning();

  const on = (k) => {
    const m = (cfg.modules || {})[k];
    return !m || m.enabled !== false;
  };
  const usageToday = on("sync") ? usageTodaySummary() : null;
  const items = [];
  if (on("sync")) items.push({ label: usageToday != null ? `今日用量 ${formatNum(usageToday)} token` : "今日用量 —", enabled: false });
  if (items.length) items.push({ type: "separator" });
  const st = updater.getStatus();
  if (st.status === "available" || st.status === "downloaded") {
    items.push({ label: `发现新版本 v${st.latestVersion} →`, click: () => { showWindow(); focusSettingsUpdate(); } });
    items.push({ type: "separator" });
  }


  const lightOn = !!(cfg.schedule && cfg.schedule.lightweightMode);
  const trayOn = !!(cfg.schedule && cfg.schedule.minimizeToTray);
  const hasWindow = !!mainWindow && !mainWindow.isDestroyed();
  items.push(
    { label: "显示主界面", click: showWindow },
    {

      label: lightOn ? "轻量模式：已开启（关窗释放界面）" : "轻量模式：关窗释放界面",
      type: "checkbox",
      checked: lightOn,
      enabled: trayOn,
      click: () => { toggleLightweightMode(!lightOn); },
    },
    {

      label: hasWindow ? "立即释放界面内存" : "界面已释放（点上方可唤回）",
      enabled: hasWindow,
      click: () => { releaseWindowNow("tray-manual"); },
    },
    { type: "separator" },
    ...(on("skills") ? [{
      label: "立即同步技能",
      enabled: remotesync.configured(config.skillsSyncConfig(cfg)) && !running,
      click: triggerSync,
    }] : []),
    ...(on("sync") ? [{ label: "立即同步用量", click: triggerUsageSync }] : []),
    ...(on("skills") ? [{
      label: scheduler.isPaused() ? "恢复定时同步" : "暂停定时同步",
      enabled: remotesync.configured(config.skillsSyncConfig(cfg)) && !!(cfg.schedule && (cfg.schedule.hourly || cfg.schedule.daily)),
      click: () => { scheduler.setPaused(!scheduler.isPaused()); refreshTrayMenu(); },
    }] : []),
    ...(on("sync") ? [{
      label: usageScheduler.isPaused() ? "恢复用量定时同步" : "暂停用量定时同步",
      click: () => { usageScheduler.setPaused(!usageScheduler.isPaused()); refreshTrayMenu(); },
    }] : []),
    { type: "separator" },
    { label: "退出", click: () => { quitting = true; app.quit(); } },
  );
  return Menu.buildFromTemplate(items);
}

function registerModuleToggle() {
  ipcMain.handle("module_toggle", async (_e, args) => {
    try {
      const m = String((args && args.module) || "");
      const enabled = !!(args && args.enabled);
      if (!["skills", "sync", "proxy", "memory"].includes(m)) return { ok: false, message: "未知板块" };
      const cfg = config.loadConfig();
      const next = { ...cfg.modules, [m]: { ...((cfg.modules || {})[m] || {}), enabled } };
      if (!enabled && Object.values(next).every((x) => !x || x.enabled === false)) {
        return { ok: false, message: "至少保留一个启用的板块" };
      }
      cfg.modules = next;


      if (m === "memory") cfg.memory = { ...(cfg.memory || {}), enabled };
      config.saveConfig(cfg);
      ipc.refreshConfigCache();

      if (m === "skills") {
        if (enabled) { scheduler.start(); watch.start(); }
        else { scheduler.stop(); watch.stop(); }
      } else if (m === "sync") {
        if (enabled) usageScheduler.start();
        else {
          usageScheduler.stop();


          try { usagesync.cancel(); } catch {   }
          try { usagedb.close(); } catch {   }
        }
      } else if (m === "proxy") {

        await proxy.setRuntime(enabled);
      } else if (m === "memory") {
        if (enabled) await memory.boot().catch((e) => __crashLog("memory-boot-failed", __describe(e)));
        else await memory.shutdown().catch(() => {});
      }

      try {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send("app:event", { event: "module-toggled", module: m, enabled });
        }
      } catch {   }
      refreshTrayMenu();
      return { ok: true, message: enabled ? "已启用" : "已停用" };
    } catch (e) {
      return { ok: false, message: String((e && e.message) || e) };
    }
  });
}


function focusSettingsUpdate() {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send("app:event", { event: "focus-update" });
    }
  } catch {   }
}

function refreshTrayMenu() {
  if (tray) tray.setContextMenu(buildTrayMenu());
  if (tray) {
    try {
      const hasWindow = !!mainWindow && !mainWindow.isDestroyed();
      tray.setToolTip(hasWindow ? "AgentHub · Agent中控台" : "AgentHub · 界面已释放（点此唤回）");
    } catch {   }
  }
}

function releaseWindowNow(reason) {
  if (quitting || !mainWindow || mainWindow.isDestroyed()) return false;
  persistWindowBounds();
  __crashLog("lightweight-enter", `渲染进程释放（reason=${reason}）`);
  const w = mainWindow;
  mainWindow = null;
  setImmediate(() => {
    try { w.destroy(); } catch {   }
  });
  refreshTrayMenu();
  return true;
}


function toggleLightweightMode(next) {
  try {
    const cfg = config.loadConfig();
    cfg.schedule = cfg.schedule || {};
    cfg.schedule.lightweightMode = !!next;
    config.saveConfig(cfg);

    ipc.refreshConfigCache();
    try {
      const w = mainWindow;
      if (w && !w.isDestroyed()) w.webContents.send("app:event", { event: "config-changed" });
    } catch {   }
    __crashLog("lightweight-toggle", `lightweightMode=${cfg.schedule.lightweightMode}（来自托盘）`);
  } catch (e) {
    __crashLog("lightweight-toggle-failed", String((e && e.message) || e));
    notify("AgentHub", "轻量模式开关写入失败，请到「设置 · 通用」重试");
  }
  refreshTrayMenu();
}

function createTray() {
  try {
    const icon = iconPath("tray.png");
    tray = new Tray(icon.isEmpty() ? iconPath("icon.png") : icon);
    tray.setToolTip("AgentHub · Agent中控台");
    trayAvailable = true;
    hostPlatform.runtimeState.setTray({ available: true, reason: desktopSession.trayHint || "" });
    refreshTrayMenu();
    tray.on("double-click", showWindow);
    if (hostPlatform.isLinux()) tray.on("click", showWindow);
    return true;
  } catch (e) {
    tray = null;
    trayAvailable = false;
    const reason = `系统托盘不可用：${String((e && e.message) || e)}`;
    hostPlatform.runtimeState.setTray({ available: false, reason });
    __crashLog("tray-unavailable", reason);
    return false;
  }
}

let lastNotifiedOk = null;
function notifySync(okFlag, message) {
  try {
    refreshTrayMenu();
    if (!Notification.isSupported()) return;
    if (okFlag) {
      lastNotifiedOk = true;
      const cfg = config.loadConfig();
      if (!(cfg.schedule && cfg.schedule.notifyOnSuccess)) return;
    } else {

      if (lastNotifiedOk === false) return;
      lastNotifiedOk = false;
    }
    const n = new Notification({
      title: okFlag ? "WebDAV 同步完成" : "WebDAV 同步失败",
      body: message || (okFlag ? "中央仓库已与远端同步" : "请检查 WebDAV 配置与网络"),
      icon: iconPath("icon.png"),
    });
    n.show();
  } catch {

  }
}

function notify(title, body) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: iconPath("icon.png") });
  n.show();
}


let lastUsageNotifiedOk = null;
function notifyUsageSync(okFlag, message) {
  try {
    refreshTrayMenu();

    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send("app:event", { event: "usage-sync-finished", ok: !!okFlag });
    }
    if (!Notification.isSupported()) return;
    const cfg = usageConfig.loadConfig();
    if (okFlag) {
      lastUsageNotifiedOk = true;
      if (!(cfg.schedule && cfg.schedule.notifyOnSuccess)) return;
    } else {
      if (lastUsageNotifiedOk === false) return;
      lastUsageNotifiedOk = false;
    }
    const n = new Notification({
      title: okFlag ? "用量同步完成" : "用量同步失败",
      body: message || (okFlag ? "本机用量已上传并拉取最新数据" : "请检查用量同步的 WebDAV 配置"),
      icon: iconPath("icon.png"),
    });
    n.show();
  } catch {

  }
}


watch.setOnEvent(({ kind, summary, count }) => {
  refreshTrayMenu();
  if (kind === "conflict") {
    notify("AgentHub 技能仓库", `发现 ${count || 0} 个需要裁决的冲突，已跳过自动收纳`);
    return;
  }
  if (kind === "synced" && summary) {
    notify("AgentHub 技能仓库", `自动收纳完成：${summary.imported} 个新增 · 挂载 ${summary.mounted} 处 · 合并重复 ${summary.merged} 份`);
  }
});

const ALLOW_MULTI = process.env.AGENTHUB_ALLOW_MULTI === "1";
if (ALLOW_MULTI) {

  app.setPath("userData", path.join(app.getPath("appData"), "AgentHub-dev"));
}
const gotLock = ALLOW_MULTI ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  __crashLog("single-instance-lock-lost", "已有实例持有单实例锁，本次启动即退出（第二次启动的正常行为，不是崩溃）");
  app.quit();
} else {
  if (!ALLOW_MULTI) app.on("second-instance", () => showWindow());

  app.whenReady().then(() => {

    for (const [name, mod] of [["framework", config], ["usage", usageConfig]]) {
      try {
        const r = mod.protectSensitiveDataAtRest();
        if (r && r.changed) __crashLog("secure-storage-migration", `${name} migrated=${r.migrated} dropped=${r.dropped}`);
      } catch (e) {
        __crashLog("secure-storage-migration-failed", `${name}: ${__describe(e)}`);
      }
    }

    const bootCfg = config.loadConfig();


    try {
      const usageBoot = usageConfig.loadConfig();

      const hasEndpoint = (w) => !!(w && String(w.endpoint || "").trim());
      const hasAuth = (w) => !!(w && w.endpoint && w.username && w.password);
      __crashLog(
        "sync-config",
        `usage=${hasEndpoint(usageBoot.webdav) ? "yes" : "no"} skills=${hasAuth(config.moduleWebdav("skills")) ? "yes" : "no"} ` +
          `memory=${hasEndpoint(config.moduleWebdav("memory")) ? "yes" : "no"} pool=${hasAuth(config.moduleWebdav("proxy")) ? "yes" : "no"} ` +
          `usageMode=${usageBoot.mode || "auto"}`,
      );
    } catch (e) {
      __crashLog("sync-config-failed", __describe(e));
    }
    applyNativeTheme(bootCfg.theme);

    const on = (k) => {
      const m = (bootCfg.modules || {})[k];
      return !m || m.enabled !== false;
    };


    if (on("sync")) {
      usagedb.get();
      const usageCfg0 = usageConfig.loadConfig();
      const usageLocalId = usagesync.ensureLocalDeviceId(usageCfg0);
      usagedb.upsertDevice(usageLocalId, usageCfg0.deviceName || "这台电脑", usagesync.enabledSourceIds(usageCfg0).join(","), usagedb.getLastSyncAt(usageLocalId));
    }

    ipc.register({ ipcMain, app, shell, nativeTheme });
    registerModuleToggle();
    remotesync.setOnFinish(notifySync);
    usagesync.setOnFinish(notifyUsageSync);

    if (on("proxy")) proxy.boot().catch((e) => __crashLog("proxy-boot-failed", __describe(e)));


    memory.boot().catch((e) => __crashLog("memory-boot-failed", __describe(e)));

    createTray();
    createWindow();
    if (on("skills")) {
      scheduler.start();
      watch.start();
    }
    if (on("sync")) usageScheduler.start();
    updater.init({ onShowWindow: showWindow, onTrayRefresh: refreshTrayMenu });


    ipc.onConfigSaved((saved) => {
      try { applyNativeTheme(saved && saved.theme); } catch {   }
      try { setupShortcut(); } catch (e) { __crashLog("shortcut-reload-failed", __describe(e)); }
    });
    try { setupShortcut(); } catch (e) { __crashLog("shortcut-setup-failed", __describe(e)); }

    config.applyAutoStart(config.loadConfig());

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showWindow();
    });
  }).catch((e) => {


    __crashLog("whenReady-failed", __describe(e));

    try {
      require("electron").dialog.showErrorBox("AgentHub 启动异常", `初始化失败：${(e && e.message) || e}\n日志：${crashLogFile()}`);
    } catch {   }
    if (!mainWindow) app.exit(1);
  });

  app.on("before-quit", (e) => {

    const cleanup = () => {
      scheduler.stop();
      usageScheduler.stop();
      watch.stop();


      try { if (shortcutRegistrar) shortcutRegistrar.stop(); else shortcut.unregisterAll(globalShortcut); } catch {   }
      proxy.shutdown();
      memory.shutdown();
    };

    if (updater.pendingInstall()) {
      e.preventDefault();
      quitting = true;
      cleanup();
      updater.triggerInstall();
      return;
    }
    quitting = true;
    cleanup();
  });

  app.on("window-all-closed", () => {

    if (trayAvailable === false) app.quit();
  });
}
