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
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除声明。
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const webdav = require("../webdav.cjs");
const { unpackAsync, packFilesAsync } = require("../tarpack.cjs");
const profileCache = require("./profile-cache.cjs");
const { parseFrontmatter, parseDailySections, renderDailyFile } = require("./store.cjs");

function isDailyPath(rel) {
  const norm = String(rel || "").replace(/\\/g, "/");
  return norm.endsWith(".md") && (norm.includes("/l1/") || norm.startsWith("general/l1/") || norm.startsWith("projects/")) && /\d{4}-\d{2}-\d{2}\.md$/.test(norm);
}

function tryMergeDailyFiles(localPath, remotePath) {
  try {
    const localText = fs.readFileSync(localPath, "utf8");
    const remoteText = fs.readFileSync(remotePath, "utf8");
    const lParsed = parseFrontmatter(localText);
    const rParsed = parseFrontmatter(remoteText);
    const lSections = parseDailySections(lParsed.body);
    const rSections = parseDailySections(rParsed.body);

    const mergedSections = [];
    const sectionMap = new Map();
    for (const sec of lSections) {
      if (sec.id) sectionMap.set(sec.id, sec);
      else mergedSections.push(sec);
    }
    for (const rSec of rSections) {
      if (!rSec.id) {
        const exists = lSections.some((ls) => ls.body === rSec.body && ls.title === rSec.title);
        if (!exists) return { ok: false };
        continue;
      }
      const existing = sectionMap.get(rSec.id);
      if (existing) {
        if (existing.body.trim() !== rSec.body.trim() || existing.title !== rSec.title) {
          return { ok: false };
        }

        if (rSec.meta && Object.keys(rSec.meta).length) {
          existing.meta = { ...rSec.meta, ...(existing.meta || {}) };
          if (rSec.meta.tags && existing.meta.tags && rSec.meta.tags !== existing.meta.tags) {
            const mergedTags = [...new Set(`${existing.meta.tags},${rSec.meta.tags}`.split(",").map((s) => s.trim()).filter(Boolean))];
            existing.meta.tags = mergedTags.join(", ");
          }
          if (rSec.meta.supersededBy && !existing.meta.supersededBy) {
            existing.meta.supersededBy = rSec.meta.supersededBy;
          }
        }
      } else {
        sectionMap.set(rSec.id, rSec);
      }
    }
    const allSections = [...mergedSections, ...sectionMap.values()].sort((a, b) => {
      const ta = String(a.time || "00:00");
      const tb = String(b.time || "00:00");
      return ta.localeCompare(tb);
    });
    allSections.preamble = lSections.preamble || rSections.preamble || "";
    const mergedFm = { ...rParsed.fm, ...lParsed.fm };
    const content = renderDailyFile(mergedFm, allSections);
    return { ok: true, content };
  } catch {
    return { ok: false };
  }
}

const PACK_NAME = "memory-latest.tar.gz";


const HARD_LIMIT_MB = 512;
const STAGE_LABEL = {
  idle: "空闲",
  connect: "连接服务器",
  pull: "拉取远端包",
  merge: "三方合并",
  pack: "打包",
  push: "上传",
  done: "完成",
  cancelled: "已取消",
  error: "失败",
};


const { shouldSkip, isLocalOnly, EXCLUDE_FILES } = require("./manifest-core.cjs");

function hashOfFile(file) {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return "";
  }
}

function sha256File(file) {
  const buf = fs.readFileSync(file);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sameManifestEntry(x, y) {
  if (!x && !y) return true;
  if (!x || !y) return false;


  if (x.hash && y.hash) {
    if (x.hash !== y.hash) return false;
    const sx = Number(x.size);
    const sy = Number(y.size);
    return Number.isFinite(sx) && Number.isFinite(sy) ? sx === sy : true;
  }

  return JSON.stringify(x) === JSON.stringify(y);
}


function statEntry(file) {
  try {
    const st = fs.statSync(file);
    return { size: st.size, mtime: Math.round(st.mtimeMs), hash: sha256File(file) };
  } catch {
    return null;
  }
}


function pickEntry(e) {
  return e ? { size: e.size, mtime: e.mtime, hash: e.hash } : null;
}

const MANIFEST_WORKER_BOOT = `
const { parentPort, workerData } = require("node:worker_threads");
try {
  const mod = require(workerData.entry);
  parentPort.postMessage({ ok: true, result: mod.buildManifestSync(workerData.dir, workerData.opts) });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
}
`;

const MANIFEST_WORKER_TIMEOUT_MS = 300000;

function prepareManifestWorkerDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-manifest-"));
  try {
    fs.writeFileSync(path.join(dir, "manifest-core.cjs"), fs.readFileSync(path.join(__dirname, "manifest-core.cjs")));
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {   }
    throw e;
  }
  return dir;
}

function buildManifest(dir, opts = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let worker = null;
    let tmpDir = null;
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (worker) {
        worker.terminate();
        worker = null;
      }
      if (tmpDir) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {   }
        tmpDir = null;
      }
    };
    try {
      const { Worker } = require("node:worker_threads");
      tmpDir = prepareManifestWorkerDir();
      worker = new Worker(MANIFEST_WORKER_BOOT, {
        eval: true,
        workerData: { entry: path.join(tmpDir, "manifest-core.cjs"), dir, opts },
      });
      timer = setTimeout(() => {
        settled = true;
        cleanup();
        reject(new Error("本地清单构建超时（5 分钟）"));
      }, MANIFEST_WORKER_TIMEOUT_MS);
      worker.on("message", (msg) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (msg && msg.ok) resolve(msg.result);
        else reject(new Error((msg && msg.error) || "清单构建失败"));
      });
      worker.on("error", (e) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(e);
      });
      worker.on("exit", (code) => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error("清单构建 worker 异常退出（code " + code + "）"));
        }
      });
    } catch (e) {
      settled = true;
      cleanup();
      reject(e);
    }
  });
}

class MemorySync {
  constructor(opts) {
    this.deviceName = opts.deviceName || "";
    this.service = opts.service;
    this.getConfig = opts.getConfig;
    this.moduleWebdav = opts.moduleWebdav;
    this.emit = opts.emit || (() => {});
    this.rootDir = opts.rootDir;
    this.dataDir = opts.dataDir;
    this.stateFile = path.join(opts.dataDir, "memory-sync-state.json");
    this.conflictsFile = path.join(opts.dataDir, "memory-sync-conflicts.json");
    this.state = this._loadState();


    if (!this.state.deviceId) {
      const fallback = (opts.service && opts.service.deviceId) || opts.deviceId || "";
      if (fallback) {
        this.state.deviceId = fallback;
        this._saveState();
      }
    }


    this.state.conflicts = this._loadConflicts();
    this.running = false;
    this.cancelFlag = false;
    this._lastProgress = 0;
  }

  _loadState() {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
    } catch {
      return { deviceId: "", lastSyncAt: 0, lastHash: "", baseline: {}, tombstones: [], conflicts: [], logs: [], packs: [] };
    }
  }


  _localOnly() {
    const v = this.getConfig()["privacy.localOnlyProjects"];
    return Array.isArray(v) ? v.filter((s) => typeof s === "string" && s) : [];
  }

  _saveState() {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const { conflicts, ...rest } = this.state;
      fs.writeFileSync(this.stateFile, JSON.stringify(rest, null, 2), "utf8");
    } catch {   }
  }

  _loadConflicts() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.conflictsFile, "utf8"));
      return Array.isArray(parsed) ? parsed : [];
    } catch {

      return Array.isArray(this.state.conflicts) ? this.state.conflicts : [];
    }
  }

  _saveConflicts() {
    try {
      fs.mkdirSync(path.dirname(this.conflictsFile), { recursive: true });
      fs.writeFileSync(this.conflictsFile, JSON.stringify(this.state.conflicts || [], null, 2), "utf8");
    } catch {   }
  }


  _cfg() {
    if (typeof this.moduleWebdav === "function") return this.moduleWebdav("memory");
    return null;
  }

  configured() {
    const c = this._cfg();
    return !!(c && c.endpoint);
  }

  progress() {
    return {
      running: this.running,
      stage: this.state.stage || "idle",
      stageLabel: STAGE_LABEL[this.state.stage || "idle"],
      percent: this.state.percent || 0,
      detail: this.state.detail || "",
      lastSyncAt: this.state.lastSyncAt || 0,
      conflicts: (this.state.conflicts || []).length,
      tombstones: (this.state.tombstones || []).length,
    };
  }

  logs(limit) {
    return (this.state.logs || []).slice(-(limit || 50));
  }

  packs() {
    return (this.state.packs || []).slice(-20).reverse();
  }

  devices() {
    return this.state.devices || [];
  }


  async refreshDevices() {
    const c = this._cfg();
    if (!c || !c.endpoint) return this.devices();
    try {
      const items = await webdav.list(webdav.joinUrl(c.endpoint, c.root, "devices"), c);
      const files = (items || []).filter((x) => /\.json$/i.test(x.name || x.href || ""));
      const out = [];
      for (const f of files.slice(0, 20)) {

        const base = String(f.name || f.href || "").replace(/\\/g, "/").split("/").filter(Boolean).pop() || "";
        if (!base) continue;
        const url = webdav.joinUrl(c.endpoint, c.root, `devices/${base}`);
        try {
          const text = await webdav.getText(url, c);
          if (text) out.push(JSON.parse(text));
        } catch {   }
      }
      if (out.length) {
        this.state.devices = out.sort((a, b) => (b.lastSyncAt || 0) - (a.lastSyncAt || 0));
        this._saveState();
      }
    } catch {   }
    return this.devices();
  }

  _log(stage, detail) {
    const entry = { at: Date.now(), stage, detail };
    this.state.logs = [...(this.state.logs || []), entry].slice(-200);
    this.state.stage = stage;
    this.state.detail = detail;
    const base = { connect: 2, pull: 8, merge: 30, pack: 58, push: 88, done: 100, cancelled: 100, error: 100 };
    this.state.percent = base[stage] !== undefined ? base[stage] : this.state.percent || 0;
    this._saveState();
    this.emit({ type: "sync", stage, stageLabel: STAGE_LABEL[stage] || stage, percent: this.state.percent, detail, running: this.running });
  }

  cancel() {
    if (!this.running) return { ok: false, message: "没有正在进行的同步" };
    this.cancelFlag = true;

    if (this._abort) this._abort.abort();
    return { ok: true };
  }

  async run() {
    if (this.running) return { ok: false, message: "同步已在进行中" };
    const c = this._cfg();
    if (!c || !c.endpoint) return { ok: false, message: "未配置统一 WebDAV 服务器（设置 · 数据存储）" };
    const cfg = this.getConfig();
    if (cfg["sync.enabled"] === false) return { ok: false, message: "记忆中枢同步已关闭" };

    if (!webdav.tryBeginSync("memory")) return { ok: false, message: "其他模块的远端同步正在进行，本轮已跳过" };

    this.running = true;
    this.cancelFlag = false;
    this._abort = new AbortController();
    webdav.setActiveSignal(this._abort.signal);
    const result = { ok: false, uploaded: 0, downloaded: 0, conflicts: 0, merged: 0, tombstones: 0 };
    const stageDir = path.join(this.dataDir, "memory-sync-stage");
    try {
      this._log("connect", `连接 ${c.endpoint}`);
      const t = await webdav.test(c);
      if (!t.ok) throw new Error(t.message || "连接失败");

      this._log("connect", `确保远端目录 ${c.root || "/"}`);
      await webdav.ensureDir(webdav.joinUrl(c.endpoint, c.root, ""), c);

      const remoteUrl = webdav.joinUrl(c.endpoint, c.root, PACK_NAME);
      this._log("pull", `探测远端 ${PACK_NAME}`);
      let remoteBuf = null;
      try {
        remoteBuf = await webdav.get(remoteUrl, c);
      } catch (e) {

        throw new Error(`拉取远端包失败，本轮中止（为防覆盖远端未上传）：${String((e && e.message) || e)}`);
      }
      const remoteManifest = await this._readRemoteManifest(c);

      fs.rmSync(stageDir, { recursive: true, force: true });
      fs.mkdirSync(stageDir, { recursive: true });

      let remoteReady = false;
      if (remoteBuf && remoteBuf.length) {
        this._log("merge", "解包远端 → 三方合并");
        const file = path.join(stageDir, PACK_NAME);
        fs.writeFileSync(file, remoteBuf);
        try {
          await unpackAsync(file, path.join(stageDir, "remote"));
          remoteReady = true;
        } catch (e) {


          this._log("merge", `远端包损坏（${String(e.message || e).slice(0, 120)}），按首次上传处理，本轮跳过合并`);
        }
      }
      if (remoteReady) {

        const merged = await this.service.withWrite(async () => this._mergeRemote(path.join(stageDir, "remote"), remoteManifest));
        result.merged = merged.applied;
        result.conflicts = merged.conflicts;
        result.downloaded = merged.applied;
        try {
          profileCache.syncStoreToCache(this.service.store, this.dataDir);
        } catch {}
        this._saveState();
        if (merged.conflicts > 0) {
          this._log("done", `同步已暂停上传：检测到 ${merged.conflicts} 处文件冲突，为防覆盖远端数据已停止推送，请在「同步」页面解决冲突后再同步`);
          result.ok = false;
          result.message = `检测到 ${merged.conflicts} 处文件冲突，已停止覆盖远端，请裁决后再同步`;
          return result;
        }
      } else if (!remoteBuf || !remoteBuf.length) {
        this._log("merge", "远端没有包，本次为首次上传");
      }

      if (this.cancelFlag) {
        this._log("cancelled", "用户取消");
        this.running = false;
        return { ok: false, cancelled: true, message: "已取消" };
      }

      this._log("pack", "打包本地记忆");

      try {
        profileCache.restoreIfMissing(this.service.store, this.dataDir, (rel) => this.service.reindexFile(rel));
      } catch {}
      const packFile = path.join(stageDir, PACK_NAME);
      const localOnly = this._localOnly();
      await packMemoryTree(this.rootDir, packFile, { includeIndex: cfg["sync.excludeIndex"] === false, localOnly });
      const localManifest = await buildManifest(this.rootDir, { localOnly });
      const packBytes = fs.statSync(packFile).size;

      const limitMB = Number(cfg["sync.packSizeLimitMB"] || 0) || HARD_LIMIT_MB;
      if (packBytes > limitMB * 1048576) {
        const isHard = !Number(cfg["sync.packSizeLimitMB"] || 0);
        throw new Error(`同步包 ${(packBytes / 1048576).toFixed(1)}MB 超过${isHard ? "绝对上限" : "上限"} ${limitMB}MB${isHard ? "（可在设置调大「单包体积上限」）" : "：请清理仓库或调大「单包体积上限」"}`);
      }

      this._log("push", `上传 ${PACK_NAME}（${(packBytes / 1048576).toFixed(1)}MB）`);
      await webdav.put(remoteUrl, c, fs.readFileSync(packFile));

      await webdav.put(webdav.joinUrl(c.endpoint, c.root, "memory-manifest.json"), c, JSON.stringify({
        at: Date.now(),
        deviceId: this.state.deviceId || "",
        pack: PACK_NAME,
        packBytes,
        manifest: localManifest,
      }));

      try {
        await webdav.ensureDir(webdav.joinUrl(c.endpoint, c.root, "devices"), c);
        await webdav.put(webdav.joinUrl(c.endpoint, c.root, `devices/${this.state.deviceId || "local"}.json`), c, JSON.stringify({
          deviceId: this.state.deviceId || "local",
          name: this.deviceName || "",
          lastSyncAt: Date.now(),
          files: Object.keys(localManifest).length,
        }));
      } catch (e) {
        this._log("push", `设备登记失败（不影响本次同步）：${String(e.message || e)}`);
      }
      result.uploaded = 1;

      this.state.lastSyncAt = Date.now();
      this.state.lastHash = sha256File(packFile);
      this.state.baseline = localManifest;
      this.state.packs = [...(this.state.packs || []), { at: Date.now(), bytes: packBytes, files: Object.keys(localManifest).length, dir: "upload" }].slice(-20);
      this._log("done", `同步完成：上传 ${(packBytes / 1048576).toFixed(1)}MB · 冲突 ${result.conflicts} 条`);
      result.ok = true;
      this.service.index.setMeta("lastSyncAt", String(Date.now()));
      return result;
    } catch (e) {
      this._log("error", String(e.message || e));
      return { ok: false, message: String(e.message || e), ...result };
    } finally {
      webdav.endSync();
      this.running = false;
      webdav.setActiveSignal(null);
      this._abort = null;
      this._saveState();
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {   }
      this.emit({ type: "sync", stage: this.state.stage, running: false, percent: this.state.percent, detail: this.state.detail });
    }
  }

  async _readRemoteManifest(c) {

    try {
      const url = webdav.joinUrl(c.endpoint, c.root, "memory-manifest.json");
      const raw = await webdav.getText(url, c);
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed.manifest === "object" ? parsed.manifest : null;
    } catch {
      return null;
    }
  }

  async _mergeRemote(remoteDir, remoteManifest) {
    const localOnly = this._localOnly();
    const baseline = this.state.baseline || {};
    const localManifest = await buildManifest(this.rootDir, { localOnly });
    const remote = remoteManifest || (await buildManifest(remoteDir, { localOnly }));
    let applied = 0;
    let conflicts = 0;
    const conflictList = [...(this.state.conflicts || [])];

    const allFiles = new Set([...Object.keys(localManifest), ...Object.keys(remote), ...Object.keys(baseline)]);

    const APPLY_BATCH = 25;
    let pendingApply = [];
    const failedDetail = [];


    let applySession = null;
    let applySessionBroken = false;

    const concurrentLocalWrite = (job) => {
      const now = statEntry(path.join(this.rootDir, job.rel));
      if (!now) return null;
      return job.expectHash ? (now.hash !== job.expectHash ? now : null) : now;
    };
    const flushApply = async () => {
      if (!pendingApply.length) return;
      const batch = pendingApply;
      pendingApply = [];
      const safe = [];
      for (const job of batch) {
        const stale = concurrentLocalWrite(job);
        if (stale) {
          conflictList.push({
            kind: "memory", path: job.rel, local: stale, remote: job.remoteEntry || null,
            localText: capText(readText(path.join(this.rootDir, job.rel))),
            remoteText: job.src ? capText(readText(job.src)) : capText(String(job.content || "")),
            detectedAt: Date.now(), note: "同步期间本地又被修改",
          });
          conflicts++;
          continue;
        }
        safe.push(job);
      }
      let written = [];
      let needFallback = applySessionBroken;
      if (!applySessionBroken && safe.length) {
        try {
          if (!applySession) {
            const { openApplySession } = require("./sync-apply-worker.cjs");
            applySession = openApplySession({ rootDir: this.rootDir, timeoutMs: 5 * 60 * 1000 });
          }
          const r = await applySession.applyBatch(safe);
          written = r.applied.map((a) => a.rel);
          for (const f of r.failed) failedDetail.push(f);
        } catch (e) {

          applySessionBroken = true;
          needFallback = true;
          try { if (applySession) applySession.close(); } catch {   }
          applySession = null;
          this.emit({ type: "sync", stage: this.state.stage || "merge", detail: `落地 worker 不可用（${String((e && e.message) || e).slice(0, 80)}），改用主线程落地`, running: true, percent: this.state.percent });
        }
      }
      if (needFallback) {
        for (const j of safe) {
          try {
            const text = typeof j.content === "string" ? j.content : fs.readFileSync(j.src, "utf8");
            this.service.store.writeAtomic(j.rel, text, { backup: true });
            written.push(j.rel);
          } catch (err) {

            failedDetail.push({ rel: j.rel, message: String((err && err.message) || err) });
          }
        }
      }
      applied += written.length;
      for (const rel of written) {
        try {
          this.service.index.removeByPath(rel);
          this.service.reindexFile(rel);
        } catch (e) {

          failedDetail.push({ rel, message: String((e && e.message) || e) });
          this.emit({ type: "sync", stage: this.state.stage || "merge", detail: `索引更新失败（文件已落地，可重建索引恢复）：${rel}`, running: true, percent: this.state.percent });
        }
      }

      await new Promise((r) => setImmediate(r));
    };

    const decide = (rel) => {
      if (shouldSkip(rel, localOnly)) return;
      const b = baseline[rel];
      const l = localManifest[rel];
      const r = remote[rel];
      const localChanged = !sameManifestEntry(l, b);
      const remoteChanged = !sameManifestEntry(r, b);

      if (!remoteChanged && !localChanged) return;

      const remoteFile = path.join(remoteDir, rel);
      const localFile = path.join(this.rootDir, rel);


      if (remoteChanged && !localChanged) {
        if (!r) {


          if (l && fs.existsSync(localFile)) {
            this.service.store.moveToTrash(rel);
            this.service.index.removeByPath(rel);
          }
          this.state.tombstones = [...(this.state.tombstones || []), { rel, at: Date.now(), by: "remote" }].slice(-500);
          applied++;
          return;
        }
        if (fs.existsSync(remoteFile)) {


          pendingApply.push({ rel, src: remoteFile, expectHash: l ? l.hash : null, remoteEntry: r });
        }
        return;
      }

      if (r && localChanged && remoteChanged) {
        const liveHash = hashOfFile(localFile);
        if (liveHash && l && liveHash !== l.hash) {
          conflictList.push({
            kind: "memory", path: rel, local: { ...l, hash: liveHash }, remote: r,
            localText: capText(readText(localFile)), remoteText: capText(readText(remoteFile)),
            detectedAt: Date.now(), note: "同步期间本地又被修改",
          });
          conflicts++;
          return;
        }
      }


      if (remoteChanged && localChanged) {
        const same = l && r && l.hash === r.hash;
        if (same) return;
        if (!l && r) {


          conflictList.push({
            kind: "memory", path: rel, local: null, remote: r,
            localText: "", remoteText: capText(readText(remoteFile)),
            detectedAt: Date.now(), note: "远端新增 / 本地不存在",
          });
          conflicts++;
          return;
        }
        if (l && !r) {
          conflictList.push({
            kind: "memory", path: rel, local: l, remote: null,
            localText: capText(readText(localFile)), remoteText: "",
            detectedAt: Date.now(), note: "本地有 / 远端已删",
          });
          conflicts++;
          return;
        }
        if (isDailyPath(rel) && fs.existsSync(localFile) && fs.existsSync(remoteFile)) {
          const autoMerged = tryMergeDailyFiles(localFile, remoteFile);
          if (autoMerged.ok) {


            pendingApply.push({ rel, content: autoMerged.content, expectHash: l ? l.hash : null, remoteEntry: r });
            return;
          }
        }
        conflictList.push({
          kind: "memory",
          path: rel,
          local: l,
          remote: r,
          localText: capText(readText(localFile)),
          remoteText: capText(readText(remoteFile)),
          detectedAt: Date.now(),
          note: "双方都改了",
        });
        conflicts++;
      }
    };

    try {
      for (const rel of allFiles) {
        if (pendingApply.length >= APPLY_BATCH) await flushApply();
        decide(rel);
      }
    } finally {
      try { await flushApply(); } catch {   }
      if (applySession) { try { applySession.close(); } catch {   } applySession = null; }
    }


    const MAX_CONFLICTS = 200;
    if (conflictList.length > MAX_CONFLICTS) {
      const overflow = conflictList.length - MAX_CONFLICTS;
      this._log("merge", `冲突达 ${conflictList.length} 条，仅保留最近 ${MAX_CONFLICTS} 条（另有 ${overflow} 条未入队）`);
      this.state.conflicts = conflictList.slice(-MAX_CONFLICTS);
      this.state.conflictOverflow = overflow;
    } else {
      this.state.conflicts = conflictList;
      this.state.conflictOverflow = 0;
    }
    this._saveConflicts();
    if (conflicts) this.emit({ type: "conflict", count: conflicts });
    if (failedDetail.length) this.emit({ type: "sync", stage: this.state.stage || "merge", detail: `本轮有 ${failedDetail.length} 个文件落地/索引更新失败（${failedDetail.slice(0, 3).map((f) => f.rel).join("、")}${failedDetail.length > 3 ? " 等" : ""}），将随下次同步重试`, running: false, percent: this.state.percent });
    return { applied, conflicts, applyFailed: failedDetail.length };
  }

  conflictsList() {
    return (this.state.conflicts || []).map((c, i) => ({ index: i, ...c }));
  }

  dropConflicts(paths) {
    const wanted = new Set((Array.isArray(paths) ? paths : [])
      .map((p) => String(p || "").toLowerCase()).filter(Boolean));
    if (!wanted.size) return 0;
    const list = this.state.conflicts || [];
    const kept = list.filter((c) => !wanted.has(String((c && c.path) || "").toLowerCase()));
    const removed = list.length - kept.length;
    if (removed) {
      this.state.conflicts = kept;
      this._saveConflicts();
      this.emit({ type: "conflict", count: kept.length });
    }
    return removed;
  }

  conflictDiff(index) {
    const c = (this.state.conflicts || [])[index];
    if (!c) return { ok: false, message: "冲突不存在" };
    return {
      ok: true,
      path: c.path,
      note: c.note,
      local: c.local || null,
      remote: c.remote || null,
      localText: c.localText || (c.local ? readText(path.join(this.rootDir, c.path)) : ""),
      remoteText: c.remoteText || "",
    };
  }


  async resolve(index, decision, mergedText) {
    const list = [...(this.state.conflicts || [])];
    const c = list[index];
    if (!c) return { ok: false, message: "冲突不存在" };
    const localFile = path.join(this.rootDir, c.path);
    try {
      if (decision === "keepLocal") {

        archiveConflict(c, this.rootDir);
      } else if (decision === "keepRemote") {


        if (c.remote === null) {
          await this.service.withWrite(async () => {
            this.service.store.moveToTrash(c.path);
            this.service.index.removeByPath(c.path);
          });
        } else {
          const remoteText = typeof c.remoteText === "string" ? c.remoteText : "";

          if (!remoteText && c.remote && Number(c.remote.size) > 0) {
            return { ok: false, message: "远端内容缺失，无法保留远端版本；请重新同步后再裁决" };
          }
          await this.service.withWrite(() => {
            this.service.store.writeAtomic(c.path, remoteText, { backup: true });
            this.service.index.removeByPath(c.path);
            this.service.reindexFile(c.path);
          });
        }
      } else if (decision === "keepBoth") {
        if (c.remote) {


          const alt = c.path.endsWith(".md")
            ? c.path.replace(/\.md$/, `.remote-${Date.now()}.md`)
            : `${c.path}.remote-${Date.now()}`;
          const remoteText = typeof c.remoteText === "string" ? c.remoteText : "";
          if (!remoteText && c.remote && Number(c.remote.size) > 0) {
            return { ok: false, message: "远端内容缺失，无法保留远端版本；请重新同步后再裁决" };
          }
          await this.service.withWrite(() => {
            this.service.store.writeAtomic(alt, remoteText);
            this.service.reindexFile(alt);
          });
        }
      } else if (decision === "merge" && typeof mergedText === "string") {
        await this.service.withWrite(() => {
          this.service.store.writeAtomic(c.path, mergedText, { backup: true });
          this.service.reindexFile(c.path);
        });
      } else {
        return { ok: false, message: "未知裁决" };
      }
    } catch (e) {
      return { ok: false, message: String(e.message || e) };
    }

    await this.service.withWrite(() => {

      const current = this.state.conflicts || [];
      let removed = false;
      this.state.conflicts = current.filter((item) => {
        if (!removed && (item === c || (item && item.path === c.path && item.detectedAt === c.detectedAt))) {
          removed = true;
          return false;
        }
        return true;
      });
      this._saveConflicts();

      this.state.baseline[c.path] = decision === "keepRemote" ? statEntry(localFile) : pickEntry(c.remote);
      this._saveState();
    });
    this.emit({ type: "sync", stage: this.state.stage || "idle", detail: `冲突已裁决：${c.path}`, running: false, percent: this.state.percent });
    return { ok: true };
  }

  async resolveMany(items) {
    const list = Array.isArray(items) ? items : [];
    const resolved = [];
    const failed = [];
    for (const it of list) {
      const rel = String((it && it.path) || "");
      const decision = it && it.decision;
      if (!rel || (decision !== "keepLocal" && decision !== "keepRemote")) {
        failed.push({ path: rel, message: "裁决参数不完整" });
        continue;
      }
      const idx = (this.state.conflicts || []).findIndex((c) => c.path === rel);
      if (idx === -1) {
        failed.push({ path: rel, message: "队列已变化，本条已被处理" });
        continue;
      }
      const r = await this.resolve(idx, decision);
      if (r && r.ok) resolved.push(rel);
      else failed.push({ path: rel, message: (r && r.message) || "裁决失败" });
    }
    return { ok: true, total: list.length, resolved: resolved.length, paths: resolved, failed };
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}


function capText(s, max = 256 * 1024) {
  const t = String(s || "");
  return t.length <= max ? t : t.slice(0, max) + "\n…（过长已截断）";
}

function archiveConflict(c, rootDir) {
  try {
    const dir = path.join(rootDir, "reports");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `conflict-${Date.now()}.md`);
    fs.writeFileSync(
      file,
      `# 同步冲突留档\n\n路径：${c.path}\n说明：${c.note || ""}\n裁决：保留本地\n\n## 远端版本（未采用）\n\n${c.remoteText || "（无内容）"}\n`,
      "utf8",
    );
  } catch {   }
}

async function packMemoryTree(rootDir, outFile, opts = {}) {
  const exclude = new Set([".trash", "_import", "node_modules"]);
  if (!opts.includeIndex) exclude.add("index");
  const localOnly = opts.localOnly || [];
  const files = [];
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (exclude.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      const rel = path.relative(rootDir, abs).replace(/\\/g, "/");

      if (isLocalOnly(rel + (e.isDirectory() ? "/" : ""), localOnly)) continue;
      if (e.isDirectory()) {
        walk(abs);
      } else if (e.isFile()) {
        if (/\.bak(\.\d+)?$/.test(e.name) || /\.old(\.\d+)?$/.test(e.name) || /\.tmp(\.\d+)?$/.test(e.name)) continue;
        if (EXCLUDE_FILES.includes(e.name)) continue;
        files.push({ rel, abs });
      }
    }
  };
  walk(rootDir);
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  await packFilesAsync(files, outFile);
  return outFile;
}

module.exports = { MemorySync, STAGE_LABEL, buildManifest, shouldSkip, packMemoryTree };
