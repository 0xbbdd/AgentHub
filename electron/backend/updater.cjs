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
const { app, BrowserWindow, Notification, nativeImage, shell, net, session } = require("electron");
const config = require("./config.cjs");
const { classifyUpdateError, updaterCacheCandidates } = require("./update-utils.cjs");

const GITHUB_REPO_URL = "https://github.com/0xbbdd/AgentHub";
const GITHUB_RELEASES_URL = GITHUB_REPO_URL + "/releases";

const LATEST_YML_URL = GITHUB_RELEASES_URL + "/latest/download/latest.yml";
const FIRST_CHECK_DELAY_MS = Math.max(500, Number(process.env.AGENTHUB_UPDATE_FIRST_CHECK_MS) || 60 * 1000);
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const UPDATE_TEST_URL = String(process.env.AGENTHUB_UPDATE_URL || "").trim();
const UPDATE_SMOKE_RESULT_FILE = String(process.env.AGENTHUB_UPDATE_SMOKE_RESULT_FILE || "").trim();
const MANUAL_COOLDOWN_MS = 30 * 1000;
const FETCH_TIMEOUT_MS = 15 * 1000;

const PROXY_CANDIDATES = [
  "http://127.0.0.1:7890",
  "http://127.0.0.1:7897",
  "http://127.0.0.1:10809",
  "socks5://127.0.0.1:10808",
  "http://127.0.0.1:8118",
];

let autoUpdater = null;
try {
  ({ autoUpdater } = require("electron-updater"));
} catch {

}

let status = idleStatus();
let lastManualCheckAt = 0;
let installTriggered = false;
let currentCheckIsManual = false;
let timer = null;
let showWindow = null;
let onTrayRefresh = null;

function isPortable() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return true;


  try {
    const fs = require("node:fs");
    const path2 = require("node:path");
    if (app.isPackaged && fs.existsSync(path2.join(path2.dirname(app.getPath("exe")), "portable.flag"))) return true;
  } catch {   }
  return false;
}

function idleStatus() {
  return {
    status: "idle",
    isPortable: isPortable(),
    currentVersion: app.getVersion(),
    latestVersion: "",
    percent: 0,
    notes: "",
    message: "",
  };
}

function notifyIcon() {
  try {
    const p = app.isPackaged
      ? path.join(process.resourcesPath, "build", "icon.png")
      : path.join(__dirname, "..", "..", "build", "icon.png");
    return nativeImage.createFromPath(p);
  } catch {
    return nativeImage.createEmpty();
  }
}

function notify(title, body) {
  if (UPDATE_SMOKE_RESULT_FILE) return;
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: notifyIcon() });
  n.on("click", () => {
    broadcast({ event: "focus-update" });
    if (showWindow) showWindow();
  });
  n.show();
}

function broadcast(payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("app:event", payload);
  }
}

function smokeLog(message) {
  if (UPDATE_SMOKE_RESULT_FILE) console.log(`[update-smoke] ${message}`);
}

function reportSmokeStatus() {
  if (!UPDATE_SMOKE_RESULT_FILE) return;
  try {
    const fs = require("node:fs");
    fs.writeFileSync(UPDATE_SMOKE_RESULT_FILE, JSON.stringify({
      at: Date.now(),
      status: status.status,
      currentVersion: status.currentVersion,
      latestVersion: status.latestVersion,
      percent: status.percent,
      message: status.message,
    }, null, 2), "utf8");
  } catch {   }
}

function setState(state, extra = {}) {
  status = { ...status, ...extra, status: state };
  broadcast({ event: "state", ...status });
  reportSmokeStatus();
  if (onTrayRefresh) {
    try { onTrayRefresh(); } catch {   }
  }
}


function autoCheckEnabled() {
  try {
    const cfg = config.loadConfig();
    return !!(cfg.update && cfg.update.autoCheck);
  } catch {
    return true;
  }
}


function updaterSession() {
  try {
    return session.fromPartition("electron-updater", { cache: false });
  } catch {
    return null;
  }
}


function setUpdaterProxy(rule) {
  const ses = updaterSession();
  if (!ses) return Promise.resolve();
  return ses.setProxy(rule ? { proxyRules: rule } : { mode: "system" }).catch(() => {});
}

let proxyTried = -1;
let checkInFlight = false;


async function tryNextProxy() {
  const idx = proxyTried + 1;
  if (idx >= PROXY_CANDIDATES.length) return false;
  proxyTried = idx;
  await setUpdaterProxy(PROXY_CANDIDATES[idx]);
  return true;
}


function isNetworkError(e) {
  const s = String((e && e.message) || e || "");
  return /net::ERR_|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ERR_PROXY|socket hang up|请求超时/i.test(s);
}

function compareVersions(a, b) {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function htmlToText(html) {
  let s = String(html);
  s = s.replace(/\r\n?/g, "\n");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<h[1-6][^>]*>/gi, "\n");
  s = s.replace(/<\/(h[1-6]|p|div|blockquote|pre|ul|ol|table|tr|li)>/gi, "\n");
  s = s.replace(/<li[^>]*>/gi, "· ");
  s = s.replace(/<[^>]+>/g, "");
  s = s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&hellip;/g, "…")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&amp;/g, "&");
  return s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function toNotes(releaseNotes) {
  if (typeof releaseNotes === "string") return htmlToText(releaseNotes);
  if (Array.isArray(releaseNotes)) {
    return htmlToText(
      releaseNotes
        .map((r) => (r && typeof r.note === "string" ? r.note : ""))
        .filter(Boolean)
        .join("\n")
    );
  }
  return "";
}

function parseYmlReleaseNotes(yml) {
  const lines = String(yml).split("\n");
  const idx = lines.findIndex((l) => /^releaseNotes:/.test(l));
  if (idx < 0) return "";
  const inline = lines[idx].slice("releaseNotes:".length).trim();

  if (/^[|>]/.test(inline)) {
    const block = [];
    for (let i = idx + 1; i < lines.length; i++) {
      const l = lines[i];
      if (l.trim() === "") block.push("");
      else if (/^[ \t]/.test(l)) block.push(l);
      else break;
    }
    while (block.length && block[block.length - 1] === "") block.pop();
    if (!block.length) return "";
    const indents = block.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)[0].length);
    const pad = Math.min(...indents);
    return block.map((l) => l.slice(pad)).join("\n");
  }


  if (/^".*"$/s.test(inline)) {
    return inline
      .slice(1, -1)
      .replace(/\\(.)/g, (m, c) => (c === "n" ? "\n" : c === "r" ? "" : c))
      .trim();
  }
  if (/^'.*'$/s.test(inline)) {
    return inline.slice(1, -1).replace(/''/g, "'").trim();
  }
  return inline.trim();
}


function notifyAvailable(version) {
  if (config.getUpdateNotified() === version) return;
  config.setUpdateNotified(version);
  if (isPortable()) {
    notify("检测到新版本 " + version, "便携版不支持自动更新，请前往 GitHub 手动下载");
  } else {
    notify("发现新版本 " + version, "点击查看更新内容，可在更新中心下载");
  }
}

async function onUpdateError(e) {
  const msg = e && e.message ? e.message : String(e || "未知错误");


  if (isNetworkError(e) && (status.status === "checking" || status.status === "downloading")) {
    if (await tryNextProxy()) {
      if (status.status === "downloading") {
        setState("available", { percent: 0, message: "" });
        download();
      } else {
        startCheck();
      }
      return;
    }
  }
  const action =
    status.status === "checking" ? "检查更新失败" :
    status.status === "downloading" ? "下载更新失败" : "更新失败";
  const classified = classifyUpdateError(e);
  if (["checksum", "signature", "permission", "disk"].includes(classified.kind)) {
    setState("error", { percent: 0, message: `${action}：${classified.hint}` });
    return;
  }

  const hint = isNetworkError(e) ? "已自动尝试本机常见代理仍不可用，" : "";
  setState("error", { percent: 0, message: `${action}：${msg}。${hint}请前往 GitHub 手动下载更新` });
}

function checkInstalled() {
  if (!app.isPackaged) {
    setState("up-to-date", { latestVersion: "", notes: "", percent: 0, message: "开发模式不检查更新" });
    return status;
  }
  if (!autoUpdater) {
    setState("error", { percent: 0, message: "更新组件缺失，请前往 GitHub 手动下载更新" });
    return status;
  }
  startCheck();
  return status;
}

function startCheck() {
  setState("checking");

  autoUpdater.checkForUpdates().catch(() => {});
}

function netFetch(url, redirectsLeft) {
  return new Promise((resolve, reject) => {
    const opts = { url };
    const ses = updaterSession();
    if (ses) opts.session = ses;
    const req = net.request(opts);
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer2);
      fn(v);
    };
    const timer2 = setTimeout(() => {
      if (done) return;
      done = true;
      try { req.abort(); } catch {}
      reject(new Error("请求超时"));
    }, FETCH_TIMEOUT_MS);
    req.on("response", (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.on("data", () => {});
        res.on("end", () => {
          try {
            const next = new URL(res.headers.location, url).toString();
            finish(() => netFetch(next, redirectsLeft - 1).then(resolve, reject));
          } catch (e) {
            finish(reject, e);
          }
        });
        return;
      }
      if (res.statusCode !== 200) {
        res.on("data", () => {});
        res.on("end", () => finish(reject, new Error("HTTP " + res.statusCode)));
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => finish(resolve, Buffer.concat(chunks).toString("utf8")));
    });
    req.on("error", (e) => finish(reject, e));
    req.end();
  });
}

async function checkPortable() {
  setState("checking");
  let lastErr = null;
  for (;;) {
    try {
      const text = await netFetch(LATEST_YML_URL, 5);
      const m = text.match(/^version:\s*([^\s]+)/m);
      if (!m) throw new Error("版本信息格式异常");
      const latest = m[1].trim();
      if (compareVersions(latest, app.getVersion()) > 0) {
        setState("available", { latestVersion: latest, notes: parseYmlReleaseNotes(text), percent: 0, message: "" });
        if (!currentCheckIsManual) notifyAvailable(latest);
      } else {
        setState("up-to-date", { latestVersion: "", notes: "", percent: 0, message: "" });
      }
      return status;
    } catch (e) {
      lastErr = e;

      if (!isNetworkError(e) || !(await tryNextProxy())) break;
    }
  }
  onUpdateError(lastErr);
  return status;
}

async function check(manual) {


  if (checkInFlight || status.status === "checking" || status.status === "downloading" || status.status === "downloaded") return status;
  if (manual) {
    const now = Date.now();
    if (now - lastManualCheckAt < MANUAL_COOLDOWN_MS) {
      if (status.status !== "error") {
        setState(status.status, { message: "刚刚检查过，请稍后再试" });
      }
      return status;
    }
    lastManualCheckAt = now;
  }
  currentCheckIsManual = !!manual;
  checkInFlight = true;
  try {

    proxyTried = -1;
    await setUpdaterProxy(null);
    return isPortable() ? await checkPortable() : checkInstalled();
  } finally {
    checkInFlight = false;
  }
}

function download() {
  smokeLog(`download called status=${status.status} portable=${isPortable()} updater=${!!autoUpdater}`);
  if (isPortable() || status.status !== "available" || !autoUpdater) return status;
  setStatus({ status: "downloading", progress: 0, error: "" });
  autoUpdater.downloadUpdate().catch((error) => smokeLog(`downloadUpdate rejected: ${(error && error.message) || error}`));
  return status;
}

function triggerInstall() {
  if (installTriggered || !autoUpdater || status.status !== "downloaded") return status;
  installTriggered = true;

  config.setUpdateNotified("");
  autoUpdater.quitAndInstall(true, true);


  setTimeout(() => {
    if (installTriggered) {
      installTriggered = false;
      onUpdateError(new Error("安装程序未能启动"));
    }
  }, 10 * 1000);
  return status;
}

function pendingInstall() {
  return !installTriggered && status.status === "downloaded" && !!autoUpdater && !isPortable();
}


function clearUpdateCache() {
  if (status.status === "downloading") return status;
  const fs = require("node:fs");
  let cachePath = "";
  try { cachePath = app.getPath("cache"); } catch {   }
  const dirs = updaterCacheCandidates({ cachePath, name: app.getName(), productName: app.name });
  for (const dir of dirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {   }
  }
  setState("idle", { percent: 0, latestVersion: "", notes: "", message: "更新缓存已清理，可重新检查更新" });
  return status;
}

function openReleases() {
  shell.openExternal(GITHUB_RELEASES_URL);
}

function openRepo() {
  shell.openExternal(GITHUB_REPO_URL);
}

function bindUpdaterEvents() {
  autoUpdater.on("checking-for-update", () => setState("checking"));
  autoUpdater.on("update-available", (info) => {
    setState("available", { latestVersion: info.version, notes: toNotes(info.releaseNotes), percent: 0, message: "" });
    if (process.env.AGENTHUB_UPDATE_AUTO_DOWNLOAD === "1") {
      smokeLog(`auto download scheduled version=${info.version}`);
      setTimeout(() => { smokeLog("auto download fired"); download(); }, 100);
    }
    if (!currentCheckIsManual) notifyAvailable(info.version);
  });
  autoUpdater.on("update-not-available", () => setState("up-to-date", { latestVersion: "", notes: "", percent: 0, message: "" }));
  autoUpdater.on("download-progress", (p) => {
    setState("downloading", { percent: Number.isFinite(p.percent) ? Math.round(p.percent) : 0, message: "" });
  });
  autoUpdater.on("update-downloaded", () => {
    setState("downloaded", { percent: 100, message: "" });
    notify("新版本已就绪", "退出应用时自动安装，也可在更新中心立即重启安装");
    if (process.env.AGENTHUB_UPDATE_AUTO_INSTALL === "1") setTimeout(() => triggerInstall(), 500);
  });
  autoUpdater.on("error", (e) => onUpdateError(e));
}

function init(opts) {
  showWindow = (opts && opts.onShowWindow) || null;
  onTrayRefresh = (opts && opts.onTrayRefresh) || null;
  status = idleStatus();
  if (autoUpdater) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    if (UPDATE_TEST_URL) {
      try {
        const parsed = new URL(UPDATE_TEST_URL);
        if (!/^https?:$/.test(parsed.protocol)) throw new Error(`不支持更新测试协议：${parsed.protocol}`);
        autoUpdater.setFeedURL({ provider: "generic", url: parsed.toString() });
      } catch (error) {
        onUpdateError(error);
      }
    }
    bindUpdaterEvents();
  }
  if (app.isPackaged) timer = setTimeout(tick, FIRST_CHECK_DELAY_MS);
}

function tick() {
  if (autoCheckEnabled() && status.status !== "downloading" && status.status !== "downloaded") {
    check(false);
  }
  timer = setTimeout(tick, CHECK_INTERVAL_MS);
}

function getStatus() {
  return status || idleStatus();
}

module.exports = { init, check, download, triggerInstall, pendingInstall, clearUpdateCache, getStatus, openReleases, openRepo, isPortable };
