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
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const config = require("./config.cjs");
const hub = require("./hub.cjs");
const scanner = require("./scanner.cjs");
const syncer = require("./syncer.cjs");
const webdav = require("./webdav.cjs");
const tarpack = require("./tarpack.cjs");
const report = require("./report.cjs");

const PACK_EXT = ".tar.gz";

const STAGE_LABEL = {
  idle: "空闲",
  connect: "连接检查",
  pull: "拉取清单",
  download: "下载技能",
  upload: "上传技能",
  push: "推送台账",
  done: "同步完成",
  cancelled: "已取消",
  error: "同步失败",
};


const STAGE_BASE = { connect: 2, pull: 8, download: 26, upload: 58, push: 90, done: 100 };

let state = { running: false, stage: "idle", pct: 0, detail: "", lastError: "", lastSyncAt: "" };
let logs = [];
let cancelSignal = null;
let onFinish = null;

function setOnFinish(cb) {
  onFinish = typeof cb === "function" ? cb : null;
}

function log(text) {
  logs.push({ at: new Date().toISOString(), text });
  if (logs.length > 200) logs = logs.slice(-200);
}

function broadcast(payload) {
  try {
    const { BrowserWindow } = require("electron");
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send("app:event", { event: "webdav", ...payload });
    }
  } catch {   }
}

function setStage(stage, detail, pct) {
  state.stage = stage;
  state.detail = detail || "";
  if (pct != null) state.pct = Math.min(100, Math.max(0, Math.round(pct)));
  else if (STAGE_BASE[stage] != null) state.pct = STAGE_BASE[stage];
  log(`[${STAGE_LABEL[stage] || stage}] ${detail || ""}`);
  throttledBroadcast({ stage, detail: state.detail, pct: state.pct, running: state.running });
}

let lastBroadcastAt = 0;
let lastBroadcastStage = "";
const FINAL_STAGES = new Set(["done", "error", "cancelled"]);

function throttledBroadcast(payload) {
  const now = Date.now();
  const urgent = payload.stage !== lastBroadcastStage || FINAL_STAGES.has(payload.stage) || payload.running === false;
  if (!urgent && now - lastBroadcastAt < 150) return;
  lastBroadcastAt = now;
  lastBroadcastStage = payload.stage;
  broadcast(payload);
}

function hashCacheFile() {
  return path.join(config.hubDir(), ".hash-cache.json");
}

let hashCache = null;
let hashCacheDirty = false;

function loadHashCache() {
  if (hashCache) return hashCache;
  try {
    const c = JSON.parse(fs.readFileSync(hashCacheFile(), "utf-8"));
    hashCache = c && typeof c === "object" && !Array.isArray(c) ? c : {};
  } catch {
    hashCache = {};
  }
  return hashCache;
}

function saveHashCache() {
  if (!hashCacheDirty || !hashCache) return;

  for (const name of Object.keys(hashCache)) {
    if (!fs.existsSync(path.join(hub.skillsDir(), name))) delete hashCache[name];
  }
  try {
    config.ensureHub();
    fs.writeFileSync(hashCacheFile(), JSON.stringify(hashCache), "utf-8");
  } catch {   }
  hashCacheDirty = false;
}


function dirSig(dir) {
  let count = 0, size = 0, maxM = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.isFile()) continue;
      try {
        const st = fs.statSync(abs);
        count++; size += st.size; if (st.mtimeMs > maxM) maxM = st.mtimeMs;
      } catch {   }
    }
  };
  walk(dir);
  return count ? `${count}:${size}:${Math.round(maxM)}` : "";
}


function cachedTreeHash(dir) {
  const sig = dirSig(dir);
  if (!sig) return null;
  const name = path.basename(dir);
  const cache = loadHashCache();
  const hit = cache[name];
  if (hit && hit.sig === sig && hit.hash) return hit.hash;
  const hash = scanner.treeHash(dir);
  cache[name] = { sig, hash };
  hashCacheDirty = true;
  return hash;
}

const yieldLoop = () => new Promise((r) => setImmediate(r));

let manifestChain = Promise.resolve();
function withManifestLock(fn) {
  const p = manifestChain.then(fn);
  manifestChain = p.catch(() => {});
  return p;
}


const IO_CONCURRENCY = 4;


async function mapPool(items, worker, onDone) {
  let idx = 0, done = 0;
  const lanes = Array.from({ length: Math.min(IO_CONCURRENCY, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      checkAborted();
      await worker(items[i], i);
      done++;
      if (onDone) onDone(done, items.length);
      await yieldLoop();
    }
  });
  await Promise.all(lanes);
}

function isRunning() {
  return state.running;
}

function progress() {
  return { ...state, stageLabel: STAGE_LABEL[state.stage] || state.stage };
}

function recentLogs() {
  return logs;
}

function cancel() {
  if (cancelSignal) cancelSignal.abort();
  return { ok: true };
}

function stateFile() {
  return path.join(config.hubDir(), "remote-state.json");
}

function loadRemoteState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), "utf-8"));
    return { lastSyncAt: "", base: {}, sched: {}, ...s };
  } catch {
    return { lastSyncAt: "", base: {}, sched: {} };
  }
}

function saveRemoteState(s) {
  config.ensureHub();
  fs.writeFileSync(stateFile(), JSON.stringify(s, null, 2), "utf-8");
}

function remoteUrl(cfg, ...segs) {
  return webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, segs.join("/"));
}

function configured(cfg) {
  const w = cfg.webdav || {};
  return !!(w.endpoint && w.username && w.password);
}


function stripForRemote(entry) {
  return {
    name: entry.name,
    version: entry.version || "",
    description: entry.description || "",
    treeHash: entry.treeHash,
    skillName: entry.skillName || entry.name,
    sources: entry.sources || [],
    mergeHistory: entry.mergeHistory || [],
    health: entry.health || [],
  };
}

async function uploadSkillDir(cfg, localDir, remoteRel) {
  const name = remoteRel.split("/").pop();

  const tmpPkg = path.join(config.hubDir(), ".remote-tmp", `${name}${PACK_EXT}`);
  fs.mkdirSync(path.dirname(tmpPkg), { recursive: true });
  const n = tarpack.packDir(localDir, tmpPkg);
  try {
    await webdav.put(remoteUrl(cfg, `${remoteRel}${PACK_EXT}`), cfg.webdav, fs.readFileSync(tmpPkg));
  } finally {
    fs.rmSync(tmpPkg, { force: true });
  }


  try {
    await webdav.remove(remoteUrl(cfg, remoteRel), cfg.webdav);
  } catch (e) {
    log(`旧散目录 ${remoteRel} 清理失败：${e.message}`);
  }
  return n;
}


async function downloadLooseDir(cfg, remoteRel, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = await webdav.list(remoteUrl(cfg, remoteRel), cfg.webdav);
  let n = 0;
  for (const e of entries) {
    if (e.isDir) {
      n += await downloadLooseDir(cfg, `${remoteRel}/${e.name}`, path.join(destDir, e.name));
      continue;
    }
    const buf = await webdav.get(remoteUrl(cfg, remoteRel, e.name), cfg.webdav);
    if (buf == null) throw new Error(`远端文件缺失：${remoteRel}/${e.name}`);
    fs.writeFileSync(path.join(destDir, e.name), buf);
    n++;
  }
  return n;
}

async function downloadSkillDir(cfg, remoteRel, destDir, expectHash) {
  const name = remoteRel.split("/").pop();
  fs.mkdirSync(destDir, { recursive: true });
  const pkg = await webdav.get(remoteUrl(cfg, `${remoteRel}${PACK_EXT}`), cfg.webdav);
  if (pkg != null) {
    const tmpPkg = path.join(config.hubDir(), ".remote-tmp", `${name}${PACK_EXT}`);
    fs.mkdirSync(path.dirname(tmpPkg), { recursive: true });
    fs.writeFileSync(tmpPkg, pkg);
    try {
      const n = tarpack.unpack(tmpPkg, destDir);
      if (!expectHash || scanner.treeHash(destDir) === expectHash) return n;

      const looseProbe = path.join(config.hubDir(), ".remote-tmp", `${name}-probe`);
      fs.rmSync(looseProbe, { recursive: true, force: true });
      try {
        fs.mkdirSync(looseProbe, { recursive: true });
        const loose = await downloadLooseDir(cfg, remoteRel, looseProbe);
        if (loose > 0 && scanner.treeHash(looseProbe) === expectHash) {
          fs.rmSync(destDir, { recursive: true, force: true });
          fs.mkdirSync(destDir, { recursive: true });
          fs.cpSync(looseProbe, destDir, { recursive: true });
          return loose;
        }
      } finally {
        fs.rmSync(looseProbe, { recursive: true, force: true });
      }
      log(`${name} 压缩包与台账哈希不符（散目录也非台账版本），按包内容收录并对齐台账`);
      return n;
    } finally {
      fs.rmSync(tmpPkg, { force: true });
    }
  }
  const loose = await downloadLooseDir(cfg, remoteRel, destDir);
  if (loose > 0 && (!expectHash || scanner.treeHash(destDir) === expectHash)) return loose;
  if (loose > 0) fs.rmSync(destDir, { recursive: true, force: true });
  throw new Error(`远端技能内容不一致且无压缩包可用：${name}`);
}

async function run(cfg) {
  if (state.running) throw new Error("同步已在进行中");
  if (!configured(cfg)) throw new Error("WebDAV 未配置完整（服务器地址 / 账号 / 密码）");

  if (!webdav.tryBeginSync("skills")) throw new Error("其他模块的远端同步正在进行，本轮已跳过");

  state = { running: true, stage: "connect", pct: STAGE_BASE.connect, detail: "", lastError: "", lastSyncAt: state.lastSyncAt };
  cancelSignal = new AbortController();
  webdav.setActiveSignal(cancelSignal.signal);
  broadcast({ stage: "connect", pct: state.pct, running: true });

  const deviceId = cfg.webdav.deviceId;
  const deviceName = cfg.webdav.deviceName || "这台电脑";
  const result = {
    device: deviceName,
    endpoint: `${cfg.webdav.endpoint}${cfg.webdav.root}`,
    downloads: [], uploads: [], conflicts: [], deletions: [], orphans: [],
    summary: { downloaded: 0, uploaded: 0, conflicts: 0, deletedRemote: 0, deletedLocal: 0, skipped: 0 },
  };
  const rstate = loadRemoteState();
  let aborted = false;

  try {

    setStage("connect", "检查远端连接…");
    const t = await webdav.test(cfg.webdav);
    if (!t.ok) throw new Error(t.message);
    await webdav.ensureDir(remoteUrl(cfg, "skills"), cfg.webdav);
    await webdav.ensureDir(remoteUrl(cfg, "devices"), cfg.webdav);

    reconcileManifest();


    setStage("pull", "拉取远端台账…");
    const manifestText = await webdav.getText(remoteUrl(cfg, "manifest.json"), cfg.webdav);
    let remoteManifest = null;
    if (manifestText != null) {
      try { remoteManifest = JSON.parse(manifestText); } catch { remoteManifest = null; }
    }
    if (!remoteManifest || typeof remoteManifest !== "object") remoteManifest = { version: 1, skills: {}, deleted: {} };
    if (!remoteManifest.skills || typeof remoteManifest.skills !== "object") remoteManifest.skills = {};
    if (!remoteManifest.deleted || typeof remoteManifest.deleted !== "object") remoteManifest.deleted = {};

    const localManifest = hub.loadManifest();

    const remoteSkills = [];
    for (const e of await webdav.list(remoteUrl(cfg, "skills"), cfg.webdav)) {
      const name = e.isDir ? e.name : e.name.endsWith(PACK_EXT) ? e.name.slice(0, -PACK_EXT.length) : "";
      if (name && !remoteSkills.includes(name)) remoteSkills.push(name);
    }
    setStage("pull", `远端台账 ${Object.keys(remoteManifest.skills).length} 个技能，本机 ${Object.keys(localManifest.skills).length} 个`, 16);

    const plan = await computePlan(localManifest, remoteManifest, remoteSkills, rstate);
    for (const a of plan.realigns) {
      rstate.base[a.name] = a.hash;
    }
    log(`计划：下载 ${plan.downloads.length} · 上传 ${plan.uploads.length} · 冲突 ${plan.conflicts.length} · 删远端 ${plan.deleteRemote.length} · 删本机 ${plan.deleteLocal.length}`);


    for (let ci = 0; ci < plan.conflicts.length; ci++) {
      const c = plan.conflicts[ci];
      setStage("pull", `检出冲突 ${c.name}（远端版暂存中）`, 18 + ((ci + 1) / plan.conflicts.length) * 8);
      const staging = stagingDir(c.name);
      fs.rmSync(staging, { recursive: true, force: true });


      try {
        await downloadSkillDir(cfg, `skills/${c.name}`, staging, c.remoteHash);
        syncer.upsertConflict({
          id: `remote:${c.name}`,
          kind: "remote",
          skill: c.name,
          title: `${c.name} 本机与远端内容冲突`,
          detail: c.reason,
          localHash: c.localHash,
          remoteHash: c.remoteHash,
        });
        result.conflicts.push(c.name);
        result.summary.conflicts++;
        log(`${c.name} 冲突已入队（远端版已暂存，去「去重与冲突」页裁决）`);
      } catch (e) {
        log(`${c.name} 远端版暂存失败：${e.message}，本次按跳过处理`);
        result.summary.skipped++;
      }
    }


    if (plan.downloads.length) setStage("download", `待下载 ${plan.downloads.length} 个技能`);
    await mapPool(plan.downloads, async (d) => {
      setStage("download", `下载 ${d.name}（${d.reason}）`);
      const tmp = path.join(config.hubDir(), ".remote-tmp", d.name);
      fs.rmSync(tmp, { recursive: true, force: true });
      try {
        await downloadSkillDir(cfg, `skills/${d.name}`, tmp, d.entry ? d.entry.treeHash : null);
        const hash = scanner.treeHash(tmp);
        await withManifestLock(() => deployDownload(d, tmp, hash, remoteManifest, result));
        rstate.base[d.name] = hash;
      } catch (e) {
        log(`${d.name} 下载失败：${e.message}，跳过`);
        result.summary.skipped++;
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }, (done, total) => setStage("download", `下载进度 ${done}/${total}`, 26 + (done / total) * 30));


    if (plan.uploads.length) setStage("upload", `待上传 ${plan.uploads.length} 个技能`);
    await mapPool(plan.uploads, async (u) => {
      setStage("upload", `上传 ${u.name}（${u.reason}）`);
      try {
        const localDir = path.join(hub.skillsDir(), u.name);
        const n = await uploadSkillDir(cfg, localDir, `skills/${u.name}`);
        result.uploads.push({ name: u.name, reason: u.reason, files: n });
        result.summary.uploaded++;


        const realHash = scanner.treeHash(localDir);
        await withManifestLock(() => {
          const m = hub.loadManifest();
          if (m.skills[u.name]) {
            m.skills[u.name].treeHash = realHash;
            hub.saveManifest(m);
          }
        });
        rstate.base[u.name] = realHash;
      } catch (e) {
        log(`${u.name} 上传失败：${e.message}，跳过`);
        result.summary.skipped++;
      }
    }, (done, total) => setStage("upload", `上传进度 ${done}/${total}`, 58 + (done / total) * 24));


    for (let ri = 0; ri < plan.deleteRemote.length; ri++) {
      const name = plan.deleteRemote[ri];
      checkAborted();
      setStage("upload", `删除远端 ${name}（本机已删除）`, 82 + ((ri + 1) / plan.deleteRemote.length) * 4);
      try {

        await webdav.remove(remoteUrl(cfg, "skills", `${name}${PACK_EXT}`), cfg.webdav);
        await webdav.remove(remoteUrl(cfg, "skills", name), cfg.webdav);
        result.deletions.push({ name, side: "远端" });
        result.summary.deletedRemote++;
      } catch (e) {
        log(`远端 ${name} 删除失败：${e.message}`);
      }
    }


    for (let li = 0; li < plan.deleteLocal.length; li++) {
      const name = plan.deleteLocal[li];
      checkAborted();
      setStage("push", `本机 ${name} 移入回收站（远端已删除）`, 86 + ((li + 1) / plan.deleteLocal.length) * 4);
      try {
        const dir = path.join(hub.skillsDir(), name);
        if (fs.existsSync(dir)) hub.toTrash(dir, name);
        const m = hub.loadManifest();
        delete m.skills[name];
        m.deleted[name] = remoteManifest.deleted[name];
        hub.saveManifest(m);
        delete rstate.base[name];
        result.deletions.push({ name, side: "本机" });
        result.summary.deletedLocal++;
      } catch (e) {
        log(`本机 ${name} 删除失败：${e.message}`);
      }
    }


    checkAborted();
    setStage("push", "合并台账并推送…");

    const landed = new Set([...result.uploads.map((u) => u.name), ...result.downloads.map((d) => d.name)]);
    const merged = mergeManifests(hub.loadManifest(), remoteManifest, landed);
    const remotePayload = JSON.stringify(merged, null, 2);
    const oldRemoteText = manifestText || "";
    const oldRemoteNoStamp = oldRemoteText.replace(/"updatedAt"\s*:\s*"[^"]*"/, "");
    const newRemoteNoStamp = remotePayload.replace(/"updatedAt"\s*:\s*"[^"]*"/, "");
    if (oldRemoteNoStamp.trim() !== newRemoteNoStamp.trim()) {
      await webdav.put(remoteUrl(cfg, "manifest.json"), cfg.webdav, remotePayload);
    } else {
      log("远端台账无变化，跳过推送");
    }
    await webdav.put(remoteUrl(cfg, "devices", `${deviceId}.json`), cfg.webdav,
      JSON.stringify({ name: deviceName, appVersion: appVersion(), lastSyncAt: new Date().toISOString() }));


    rstate.lastSyncAt = new Date().toISOString();
    saveRemoteState(rstate);
    state.lastSyncAt = rstate.lastSyncAt;
    result.reportFile = report.writeRemoteSyncReport(result);
    result.summary.downloaded = result.downloads.length;
    result.summary.uploaded = result.uploads.length;

    state.running = false;
    setStage("done", `下载 ${result.summary.downloaded} · 上传 ${result.summary.uploaded} · 冲突 ${result.summary.conflicts} · 跳过 ${result.summary.skipped}`);
    if (onFinish) onFinish(true, state.detail);
    return { ok: true, ...result };
  } catch (e) {
    state.running = false;
    if (e && e.name === "AbortError") {
      aborted = true;
      state.stage = "cancelled";
      state.detail = "同步已取消";
      log("同步已取消");
      broadcast({ stage: "cancelled", running: false });
    } else {
      state.stage = "error";
      state.lastError = (e && e.message) || String(e);
      state.detail = state.lastError;
      log(`同步失败：${state.lastError}`);
      broadcast({ stage: "error", running: false, detail: state.lastError });
    }
    if (onFinish && !aborted) onFinish(false, state.lastError);
    return { ok: false, cancelled: aborted, message: aborted ? "同步已取消" : state.lastError };
  } finally {
    webdav.endSync();
    saveHashCache();
    cancelSignal = null;
    webdav.setActiveSignal(null);
  }
}

function checkAborted() {
  if (cancelSignal && cancelSignal.signal.aborted) {
    throw Object.assign(new Error("同步已取消"), { name: "AbortError" });
  }
}

function appVersion() {
  try { return require("electron").app.getVersion(); } catch { return ""; }
}

function stagingDir(name) {
  return path.join(config.hubDir(), ".remote-staging", name);
}

function localSkillNames() {
  const dir = hub.skillsDir();
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

function reconcileManifest() {
  const m = hub.loadManifest();
  let changed = false;
  for (const name of localSkillNames()) {
    if (m.skills[name]) continue;
    const dir = path.join(hub.skillsDir(), name);
    let info = { name: "", description: "", version: "" };
    try { info = scanner.parseSkillMd(dir).info; } catch {   }
    m.skills[name] = {
      name,
      version: info.version || "",
      description: info.description || "",
      treeHash: cachedTreeHash(dir) || "",
      skillName: info.name || name,
      sources: [{ tool: "local", originalName: name, firstSeen: new Date().toISOString() }],
      mounts: [],
      mergeHistory: [{ at: new Date().toISOString(), action: "remote-import", detail: "本机目录对账补录（无台账记录）" }],
      health: [],
    };
    changed = true;
  }
  if (changed) hub.saveManifest(m);
}

async function computePlan(localManifest, remoteManifest, remoteSkills, rstate) {

  const names = new Set([
    ...localSkillNames(),
    ...Object.keys(localManifest.skills),
    ...Object.keys(remoteManifest.skills),
    ...remoteSkills,
  ]);

  const tombstones = localManifest.deleted || {};

  const plan = { downloads: [], uploads: [], conflicts: [], deleteRemote: [], deleteLocal: [], realigns: [] };
  for (const name of names) {
    const localDir = path.join(hub.skillsDir(), name);
    const localHash = fs.existsSync(localDir) ? cachedTreeHash(localDir) : null;
    await yieldLoop();
    const baseHash = rstate.base[name] || null;
    const remoteEntry = remoteManifest.skills[name];
    const remoteHash = remoteEntry ? remoteEntry.treeHash : null;

    if (localHash && !remoteHash) {

      if (baseHash && remoteManifest.deleted[name] && remoteManifest.deleted[name].treeHash === baseHash) {
        plan.deleteLocal.push(name);
      } else {
        plan.uploads.push({ name, reason: baseHash ? "远端台账缺失，推回本机版" : "本机新技能" });
      }
      continue;
    }
    if (!localHash && remoteHash) {

      if (tombstones[name] && tombstones[name].treeHash === remoteHash) {
        plan.deleteRemote.push(name);
      } else {
        plan.downloads.push({ name, reason: "远端新技能", entry: remoteEntry });
      }
      continue;
    }
    if (localHash && remoteHash) {
      if (localHash === remoteHash) {
        if (baseHash !== localHash) plan.realigns.push({ name, hash: localHash });
        continue;
      }
      if (!baseHash) {
        plan.conflicts.push({ name, localHash, remoteHash, reason: "本机与远端都有同名技能但内容不同" });
      } else if (localHash === baseHash) {
        plan.downloads.push({ name, reason: "远端有更新，本机未改动", entry: remoteEntry });
      } else if (remoteHash === baseHash) {
        plan.uploads.push({ name, reason: "本机有更新，远端未改动" });
      } else {
        plan.conflicts.push({ name, localHash, remoteHash, reason: "两台电脑都修改了该技能" });
      }
      continue;
    }

  }

  for (const name of remoteSkills) {
    if (!remoteManifest.skills[name] && !localManifest.skills[name] && !plan.downloads.some((d) => d.name === name)) {
      plan.downloads.push({ name, reason: "远端孤儿目录，自愈收录", entry: null, orphan: true });
    }
  }
  return plan;
}


function deployDownload(d, tmpDir, hash, remoteManifest, result) {
  const dest = path.join(hub.skillsDir(), d.name);
  const m = hub.loadManifest();
  if (fs.existsSync(dest)) {
    const backed = hub.toTrash(dest, d.name);
    log(`本机旧版已备份 → .trash/${path.basename(backed)}`);
  }
  fs.cpSync(tmpDir, dest, { recursive: true });
  const remoteEntry = remoteManifest.skills[d.name] || {};
  m.skills[d.name] = {
    name: d.name,
    version: remoteEntry.version || "",
    description: remoteEntry.description || "",
    treeHash: hash,
    skillName: remoteEntry.skillName || d.name,
    sources: [...(remoteEntry.sources || []), { tool: "webdav", originalName: d.name, firstSeen: new Date().toISOString() }],
    mounts: [],
    mergeHistory: [...(remoteEntry.mergeHistory || []), { at: new Date().toISOString(), action: "remote-import", detail: `从 WebDAV 拉取${d.orphan ? "（孤儿自愈）" : ""}` }],
    health: remoteEntry.health || [],
  };

  if (m.deleted[d.name] && m.deleted[d.name].treeHash !== hash) delete m.deleted[d.name];
  hub.saveManifest(m);
  result.downloads.push({ name: d.name, reason: d.reason, hash: hash.slice(0, 12) });
}


function mergeManifests(localManifest, remoteManifest, landed) {
  const merged = {
    version: 1,
    skills: { ...remoteManifest.skills },
    deleted: { ...remoteManifest.deleted },
    updatedAt: new Date().toISOString(),
  };

  for (const [name, t] of Object.entries(localManifest.deleted || {})) {
    const old = merged.deleted[name];
    if (!old || !old.deletedAt || !t.deletedAt || t.deletedAt > old.deletedAt) merged.deleted[name] = t;
  }

  for (const name of Object.keys(merged.deleted)) {
    if (!localManifest.skills[name]) delete merged.skills[name];
  }
  for (const [name, entry] of Object.entries(localManifest.skills)) {

    const actual = entry.treeHash;

    const t = merged.deleted[name];
    if (t && t.treeHash === actual) continue;
    const remoteEntry = merged.skills[name];
    if (remoteEntry) {


      if (actual === remoteEntry.treeHash || landed.has(name)) {
        merged.skills[name] = { ...stripForRemote(entry), treeHash: actual };
      }
    } else if (landed.has(name)) {

      merged.skills[name] = { ...stripForRemote(entry), treeHash: actual };
    }
  }
  return merged;
}

function settleBase(name, remoteHash) {
  if (!remoteHash) return;
  const s = loadRemoteState();
  s.base[name] = remoteHash;
  saveRemoteState(s);
}

function resolveRemoteConflict(item, choice, cfg) {
  const name = item.skill;
  const staging = stagingDir(name);
  if (choice === "keepLocal") {
    fs.rmSync(staging, { recursive: true, force: true });
    settleBase(name, item.remoteHash);
    hub.noteHistory(name, "跨设备冲突裁决：保留本机版，下次同步推送到远端");
    return { ok: true, message: "已保留本机版，下次同步将推送到远端" };
  }
  if (choice === "keepRemote") {
    if (!fs.existsSync(staging)) return { ok: false, message: "远端版暂存不存在，请重新同步后再裁决" };
    const dest = path.join(hub.skillsDir(), name);
    if (fs.existsSync(dest)) hub.toTrash(dest, name);
    fs.cpSync(staging, dest, { recursive: true });
    const hash = scanner.treeHash(dest);
    const m = hub.loadManifest();
    const old = m.skills[name];
    if (old) {
      old.treeHash = hash;
      old.mergeHistory.push({ at: new Date().toISOString(), action: "conflict-resolved", detail: "跨设备冲突裁决：采用远端版覆盖本机" });
    } else {
      m.skills[name] = {
        name, version: "", description: "", treeHash: hash, skillName: name,
        sources: [{ tool: "webdav", originalName: name, firstSeen: new Date().toISOString() }],
        mounts: [], mergeHistory: [{ at: new Date().toISOString(), action: "remote-import", detail: "跨设备冲突裁决：采用远端版" }], health: [],
      };
    }
    hub.saveManifest(m);
    fs.rmSync(staging, { recursive: true, force: true });
    settleBase(name, item.remoteHash);
    return { ok: true, message: "已采用远端版覆盖本机（旧版进回收站）" };
  }
  if (choice === "keepBoth") {
    if (!fs.existsSync(staging)) return { ok: false, message: "远端版暂存不存在，请重新同步后再裁决" };
    const newName = `${name}-remote`;
    const r = hub.importSkill({
      name: newName,
      dir: staging,
      skillName: newName,
      description: "",
      version: "",
      treeHash: scanner.treeHash(staging),
      health: [],
      sources: [{ tool: "webdav", name, dir: staging }],
    });
    if (r.action !== "imported") return { ok: false, message: r.message || "改名收纳失败" };
    fs.rmSync(staging, { recursive: true, force: true });
    settleBase(name, item.remoteHash);
    hub.noteHistory(name, `跨设备冲突裁决：双保留，远端版收纳为 ${newName}，本机版下次同步推送`);
    return { ok: true, message: `本机版保留，远端版已收纳为 ${newName}` };
  }
  return { ok: false, message: "未知裁决选项：" + choice };
}


function runningHint() {
  return state.running ? "WebDAV 跨设备同步进行中，请等它结束再执行本机同步" : "";
}

module.exports = {
  run, cancel, progress, recentLogs, isRunning, configured, runningHint,
  resolveRemoteConflict, stagingDir, setOnFinish,
  loadRemoteState, saveRemoteState, computePlan, mergeManifests, STAGE_LABEL,
};
