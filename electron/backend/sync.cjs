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
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const fs = require("node:fs");
const path = require("node:path");
const db = require("./db.cjs");
const adapter = require("./sync-adapter.cjs");
const webdav = require("./webdav.cjs");
const billing = require("./billing.cjs");
const config = require("./sync-config.cjs");
const zip = require("./zip.cjs");


const RESCAN_WINDOW_MS = 24 * 60 * 60 * 1000;


const BOOT_ID = crypto.randomUUID();

const DEVICES_DIR = "usage-tracker/devices";
const DATA_DIR = "usage-tracker/data";

const STAGE_LABEL = {
  idle: "空闲",
  extract: "抽取",
  package: "打包备份",
  upload: "上传",
  download: "拉取",
  merge: "合并",
  done: "完成",
  cancelled: "已取消",
  error: "失败",
};

let state = {
  running: false,
  cancelled: false,
  stage: "idle",
  percent: 0,
  message: "",
  lastSyncAt: null,
  localOnly: false,
  backupOnly: false,
  restoring: false,
};


let onFinish = null;


let localBusy = false;

function isBusy() {
  return state.running || state.restoring || localBusy;
}


function broadcastLocalDone() {
  try {
    const { BrowserWindow } = require("electron");
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send("app:event", { event: "usage-local-synced", at: Date.now() });
    }
  } catch {

  }
}

function emit(partial) {
  Object.assign(state, partial);
}

function setOnFinish(fn) {
  onFinish = fn;
}

function log(kind, level, message, detail) {
  db.addLog(kind, level, message, detail || "");
}


function ensureLocalDeviceId(cfg = null) {
  let id = db.getLocalDeviceId();
  if (id) return id;
  for (const src of adapter.sources) {
    const sourceCfg = (cfg?.sources || []).find((item) => item.source === src.id);
    const dir = sourceCfg?.dataDir || src.detect();
    if (!dir) continue;
    const detected = src.getDeviceId(dir);
    if (detected) {
      id = detected;
      break;
    }
  }
  if (!id) id = crypto.randomUUID();
  db.setLocalDeviceId(id);
  return id;
}

function sha1(buf) {
  return crypto.createHash("sha1").update(buf).digest("hex");
}


function encodeShard(records) {
  const lines = records.map((r) => JSON.stringify(r)).join("\n");
  return zlib.gzipSync(Buffer.from(lines, "utf8"));
}


function decodeShard(buf, name) {
  if (!buf || buf.length === 0) return [];
  let text;
  if (name.endsWith(".gz")) {
    try {
      text = zlib.gunzipSync(buf).toString("utf8");
    } catch {
      text = buf.toString("utf8");
    }
  } else {
    text = buf.toString("utf8");
  }
  const recs = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      recs.push(JSON.parse(line));
    } catch {

    }
  }
  return recs;
}

const sourceEnabled = config.sourceEnabled;

function enabledSourceIds(cfg) {
  return adapter.sources.filter((src) => sourceEnabled(cfg, src.id)).map((src) => src.id);
}


function webdavReady(cfg) {
  const wd = cfg && cfg.webdav;
  if (!wd || typeof wd !== "object") return false;
  const endpoint = typeof wd.endpoint === "string" ? wd.endpoint.trim() : "";
  return endpoint.length > 0;
}


let currentAbort = null;

async function ensureRoots(wd) {
  await webdav.ensureDir(webdav.joinUrl(wd.endpoint, wd.root, `${DEVICES_DIR}`), wd);
  await webdav.ensureDir(webdav.joinUrl(wd.endpoint, wd.root, `${DATA_DIR}`), wd);
}

async function packageBackup(cfg, { quiet = false } = {}) {
  if (!quiet) emit({ stage: "package", percent: 30, message: "正在生成本机备份…" });
  log("package", "info", "开始生成备份压缩包");
  const dir = config.resolveBackupDir(cfg);
  fs.mkdirSync(dir, { recursive: true });

  db.setMeta("local_backup_at", String(Date.now()));
  db.close();
  if (!quiet && state.cancelled) throw new Error("已取消");
  const entries = [{ name: "dosage-sync.sqlite", data: fs.readFileSync(config.dbPath()) }];
  const configFile = config.configPath();
  if (fs.existsSync(configFile)) entries.push({ name: "config.json", data: fs.readFileSync(configFile) });
  const zipBuf = zip.createZip(entries);
  const target = path.join(dir, config.BACKUP_FILE);


  const tmp = `${target}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, zipBuf);
  fs.renameSync(tmp, target);
  log("package", "ok", `备份压缩包已生成：${target}`, `${entries.length} 个文件 · ${(zipBuf.length / 1048576).toFixed(2)} MB`);
  if (!quiet) emit({ percent: 55, message: "备份压缩包已生成" });
}


function describeBackupError(e) {
  const code = e && e.code;
  const where = e && e.path ? `（${path.basename(String(e.path))}）` : "";
  if (code === "EACCES" || code === "EPERM") return `备份目录或压缩包不可写${where}，请检查目录权限，或确认压缩包未被其他程序占用`;
  if (code === "ENOSPC") return "磁盘空间不足，无法生成备份压缩包";
  if (code === "EEXIST" || code === "ENOTDIR" || code === "EISDIR") return "备份目录配置无效（指向了文件或非法路径），请在设置中重新选择备份目录";
  if (code === "ENOENT") return "备份目录不存在且无法创建，请在设置中重新选择备份目录";
  return e.message;
}


function rollBackRestore(backups) {
  const failed = [];
  for (const b of backups) {
    try { fs.rmSync(b.src, { force: true }); fs.renameSync(b.dst, b.src); } catch { failed.push(b.src); }
  }
  return failed;
}

function rollbackOrThrow(backups, cause) {
  db.close();
  const failed = rollBackRestore(backups);
  if (failed.length > 0) {
    throw new Error(`恢复失败（${cause.message}），且自动回滚未完成：原数据保留在 ${failed.map((f) => path.basename(f) + ".restore-bak").join("、")}，请关闭应用后到数据目录手动恢复`);
  }
  try { db.get(); } catch (e) { throw new Error(`恢复失败已回滚（${cause.message}），但原库重开失败：${e.message}`); }
  throw new Error(`恢复失败，已回滚到原数据：${cause.message}`);
}

async function startRestore(zipPath) {
  if (state.running) throw new Error("同步正在进行中，请稍后再恢复");
  if (state.restoring) throw new Error("恢复正在进行中");
  state.restoring = true;
  try {
    const entries = zip.readZip(fs.readFileSync(zipPath));
    const dbEntry = entries.find((e) => e.name === "dosage-sync.sqlite");
    if (!dbEntry || dbEntry.data.length === 0) throw new Error("不是有效的备份压缩包（缺少汇总库文件）");

    if (dbEntry.data.length < 16 || dbEntry.data.subarray(0, 16).toString("latin1") !== "SQLite format 3\0") {
      throw new Error("备份压缩包内的汇总库文件已损坏，无法恢复");
    }
    const cfgEntry = entries.find((e) => e.name === "config.json") || null;

    const dataDir = config.dataDir();
    const dbPath = config.dbPath();
    const cfgPath = config.configPath();
    const bakSuffix = ".restore-bak";

    db.close();

    const backups = [];
    try {
      for (const name of ["dosage-sync.sqlite", "dosage-sync.sqlite-wal", "dosage-sync.sqlite-shm", "config.json"]) {
        const src = path.join(dataDir, name);
        if (!fs.existsSync(src)) continue;
        const dst = src + bakSuffix;
        fs.rmSync(dst, { force: true });
        fs.renameSync(src, dst);
        backups.push({ src, dst });
      }
    } catch (e) {
      rollbackOrThrow(backups, e);
    }

    try {
      fs.writeFileSync(dbPath, dbEntry.data);
      if (cfgEntry) fs.writeFileSync(cfgPath, cfgEntry.data);
    } catch (e) {
      rollbackOrThrow(backups, e);
    }


    try {
      db.get();
    } catch (e) {
      rollbackOrThrow(backups, e);
    }

    for (const b of backups) { try { fs.rmSync(b.dst, { force: true }); } catch {   } }
    const message = cfgEntry ? "恢复完成：数据与设置已还原到备份时点" : "恢复完成：数据已还原（压缩包内未含设置文件）";
    log("package", "ok", `已从备份压缩包恢复：${zipPath}`, message);
    return { ok: true, message, restoredConfig: !!cfgEntry };
  } finally {
    state.restoring = false;
  }
}

const CODEX_ARCHIVE_INDEX_KEY = "codex_archived_index";
const DSH_SESSIONS_INDEX_KEY = "dsh_sessions_index";

async function collectLocal(cfg, opts = {}) {
  const quiet = !!opts.quiet;
  const deviceId = ensureLocalDeviceId(cfg);
  const deviceName = cfg.deviceName || "这台电脑";
  const activeSources = enabledSourceIds(cfg);
  const deviceSources = activeSources.join(",");
  if (!quiet) emit({ stage: "extract", percent: 5, message: "正在抽取本地用量…" });
  log("extract", "info", "开始获取本地数据");
  if (activeSources.length === 0) log("extract", "info", "没有启用的数据源，跳过抽取");
  for (let sourceIndex = 0; sourceIndex < activeSources.length; sourceIndex++) {

    if (!quiet && state.cancelled) return { deviceId, deviceName, deviceSources };
    const sourceId = activeSources[sourceIndex];
    const src = adapter.byId(sourceId);
    const sourceCfg = (cfg.sources || []).find((item) => item.source === sourceId);
    if (!src) continue;
    if (!quiet) {
      emit({
        percent: 5 + Math.floor((sourceIndex / Math.max(activeSources.length, 1)) * 20),
        message: `正在抽取 ${src.name} 用量…`,
      });
    }

    try {
      const dir = sourceCfg?.dataDir || src.detect();
      if (!dir || !src.validate(dir)) {
        log("extract", "info", `未检测到 ${src.name} 数据，跳过抽取`);
      } else {
        const anchor = db.getAnchor(sourceId);


        const sinceMs = anchor > 0 ? anchor - RESCAN_WINDOW_MS : 0;

        const records = await src.extract(dir, deviceId, deviceName, sinceMs);
        db.insertRecords(records);

        if (typeof records.onInserted === "function") records.onInserted();

        let maxTs = anchor;
        for (const r of records) {
          if (r && db.isValidTs(r.startedAt)) maxTs = Math.max(maxTs, r.startedAt);
        }
        db.setAnchor(sourceId, maxTs);
        log("extract", "info", `${src.name} 获取完成：${records.length} 条记录（since=${sinceMs}）`);
      }
    } catch (e) {
      log("extract", "error", `${src.name} 抽取失败，已跳过该源继续同步`, e.message);
    }
  }


  if (activeSources.includes("codex")) {
    await collectCodexArchived(cfg, deviceId, deviceName);
  }

  if (activeSources.includes("dsh")) {
    await collectDshSessions(cfg, deviceId, deviceName);
  }

  return { deviceId, deviceName, deviceSources };
}


async function collectCodexArchived(cfg, deviceId, deviceName) {
  const src = adapter.byId("codex");
  if (!src || !src.extractArchived) return;
  const sourceCfg = (cfg.sources || []).find((item) => item.source === "codex");
  const dir = sourceCfg?.dataDir || src.detect();
  if (!dir) return;
  try {
    let index = null;
    try {
      const raw = db.getMeta(CODEX_ARCHIVE_INDEX_KEY);
      if (raw) index = JSON.parse(raw);
    } catch {
      index = null;
    }
    const records = src.extractArchived(dir, deviceId, deviceName, index);
    if (records.length) {
      db.insertRecords(records);
      log("extract", "info", `Codex 归档会话补充入库：${records.length} 条记录`);
    }
    db.setMeta(CODEX_ARCHIVE_INDEX_KEY, JSON.stringify(src.buildArchivedIndex(dir)));
  } catch (e) {
    log("extract", "error", "Codex 归档会话扫描失败，已跳过", e.message);
  }
}


async function collectDshSessions(cfg, deviceId, deviceName) {
  const src = adapter.byId("dsh");
  if (!src || !src.extractSessions) return;
  const sourceCfg = (cfg.sources || []).find((item) => item.source === "dsh");
  const dir = sourceCfg?.dataDir || src.detect();
  if (!dir || !src.validate(dir)) return;
  try {
    let index = null;
    try {
      const raw = db.getMeta(DSH_SESSIONS_INDEX_KEY);
      if (raw) index = JSON.parse(raw);
    } catch {
      index = null;
    }
    const { records, settledFiles } = await src.extractSessions(dir, deviceId, deviceName, index);
    if (records.length) {
      db.insertRecords(records);
      log("extract", "info", `DeepSeek Harness 会话流水补充入库：${records.length} 条记录`);
    }


    const fresh = src.buildSessionsIndex(dir);
    const files = {};
    for (const [rel, meta] of Object.entries(fresh.files)) {
      if (settledFiles.has(rel)) files[rel] = settledFiles.get(rel);
      else if (index && index.files && index.files[rel]) files[rel] = index.files[rel];
    }
    db.setMeta(DSH_SESSIONS_INDEX_KEY, JSON.stringify({ v: 1, files }));
  } catch (e) {
    log("extract", "error", "DeepSeek Harness 会话流水扫描失败，已跳过", e.message);
  }
}


async function pushRemote(cfg, deviceId, deviceName, deviceSources) {

  emit({ stage: "upload", percent: 30, message: "正在上传…" });
  log("upload", "info", "开始上传到 WebDAV");
  log("upload", "info", `WebDAV 上传目标：${cfg.webdav.endpoint}${cfg.webdav.root || ""}`);
  log("upload", "info", "创建 WebDAV 业务目录");
  await ensureRoots(cfg.webdav);

      try {
        const priceAction = await billing.syncPrices(cfg.webdav, deviceName);
        if (priceAction.action === "downloaded") {
          log("merge", "info", `价格表已更新（${priceAction.count} 条，来自「${priceAction.remoteBy}」），费用按新价格重算`);
        } else if (priceAction.action === "uploaded" || priceAction.action === "created") {
          log("upload", "info", "价格表已上传到 WebDAV（多设备共享）");
        }
      } catch (e) {
        log("upload", "warn", "价格表同步失败（不影响数据同步）", e.message);
      }

      try {
        const rp = cfg.billing && cfg.billing.remotePricing;
        if (rp && rp.enabled && rp.url) {
          const intervalMs = Math.max(1, Number(rp.intervalHours) || 24) * 3600000;
          const lastAt = Number(db.getMeta("remote_pricing_at") || 0);
          if (Date.now() - lastAt > intervalMs) {
            const r = await billing.pullRemotePricing({ ...rp, proxy: cfg.billing.importProxy || "" });
            if (r.action === "updated") {
              log("merge", "info", `远程价格源已更新：新增 ${r.added} · 调价 ${r.updated} · 未变 ${r.skipped}（本地 ${r.models} 个模型命中）`);
            }
          }
        }
      } catch (e) {
        log("upload", "warn", "远程价格源拉取失败（不影响数据同步，下轮重试）", e.message);
      }


      try {
        const na = cfg.billing && cfg.billing.newApi;
        if (na && na.enabled && na.baseUrl) {
          const intervalMs = Math.max(1, Number(na.intervalHours) || 24) * 3600000;
          const lastAt = Number(db.getMeta("newapi_pricing_at") || 0);
          if (Date.now() - lastAt > intervalMs && !billing.newApiInCooldown()) {
            const r = await billing.pullNewApiPricing({
              baseUrl: na.baseUrl, token: na.token, group: na.group,
              proxy: (cfg.billing && cfg.billing.importProxy) || "",
            });
            if (r.action === "updated") {
              log("merge", "info", `New API 价格已更新：新增 ${r.added} · 调价 ${r.updated} · 未变 ${r.same}（命中 ${r.models}/${r.total} 个模型，分组 ${r.group || "default"} ×${r.groupRatio}）`
                + (r.shadowed ? `；${r.shadowed} 个已有手动价，New API 价暂不生效` : ""));
            } else if (r.action === "empty") {
              log("upload", "warn", `New API 价格未匹配到本地模型（站点 ${r.total} 个），已保留原价格`);
            }
          }
        }
      } catch (e) {

        try {
          db.setMeta("newapi_pricing_error", e.message);
          db.setMeta("newapi_pricing_error_at", String(Date.now()));
        } catch {   }
        log("upload", "warn", "New API 价格拉取失败（不影响数据同步，下轮重试）", e.message);
      }

      const devFileUrl = webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${DEVICES_DIR}/${deviceId}.json`);
      let remoteMeta = null;
      try {
        const remoteText = await webdav.getText(devFileUrl, cfg.webdav);
        remoteMeta = remoteText ? JSON.parse(remoteText) : null;
      } catch {
        remoteMeta = null;
      }
      if (remoteMeta && typeof remoteMeta.bootId === "string"
        && remoteMeta.bootId !== BOOT_ID && remoteMeta.bootId !== db.getMeta("uploaded_boot")) {
        log("upload", "warn", `设备 ID ${deviceId} 疑似被多台电脑同时使用，双方日分片会互相覆盖；` +
          `若你最近迁移/复制过本工具数据目录，本条告警可忽略`, `远端实例标识：${remoteMeta.bootId.slice(0, 8)}…`);
      }
      const devMeta = { deviceId, deviceName, source: deviceSources, lastSyncAt: Date.now(), bootId: BOOT_ID };
      await webdav.put(devFileUrl, cfg.webdav, JSON.stringify(devMeta));
      db.setMeta("uploaded_boot", BOOT_ID);
      log("upload", "info", "设备信息上传完成");

      const uploadPrefix = `uploaded:${cfg.webdav.endpoint}${cfg.webdav.root || ""}:`;
      const days = db.getRecordDays(deviceId);
      await webdav.ensureDir(webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${DATA_DIR}/${deviceId}`), cfg.webdav);
      const manifest = {};
      let uploadedCount = 0;
      for (let i = 0; i < days.length; i++) {
        const day = days[i];
        if (state.cancelled) return;
        const dayRecs = db.getRecordsByDay(deviceId, day);
        const fileName = `${day}.jsonl.gz`;
        const payload = encodeShard(dayRecs);
        const hash = sha1(payload);
        manifest[fileName] = hash;
        const uploadedKey = `${uploadPrefix}${fileName}`;
        if (db.getMeta(uploadedKey) !== hash) {

          if (days.length <= 20) log("upload", "info", `上传日分片 ${day}：${dayRecs.length} 条记录`);
          await webdav.put(
            webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${DATA_DIR}/${deviceId}/${fileName}`),
            cfg.webdav,
            payload
          );
          db.setMeta(uploadedKey, hash);
          uploadedCount++;
        }
        emit({ percent: 30 + Math.floor(((i + 1) / Math.max(days.length, 1)) * 20) });
      }
      await webdav.put(
        webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${DATA_DIR}/${deviceId}/manifest.json`),
        cfg.webdav,
        JSON.stringify({ v: 1, shards: manifest })
      );
      log("upload", "info", `分片上传完成：${uploadedCount}/${days.length} 个有变化（其余内容未变化已跳过）`);

  if (state.cancelled) return;


  emit({ stage: "download", percent: 55, message: "正在拉取其他设备…" });
  log("download", "info", "开始拉取远端数据");
  const devDir = webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${DEVICES_DIR}/`);
      const devList = await webdav.list(devDir, cfg.webdav);
      const deviceFiles = devList
        .filter((e) => !e.isDir && e.name.endsWith(".json"))
        .map((e) => e.name.replace(/\.json$/, ""));

      const pending = [];
      for (const other of deviceFiles) {
        if (other === deviceId) continue;
        const dataBase = webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${DATA_DIR}/${other}`);
        let manifest = null;
        try {
          const manifestText = await webdav.getText(`${dataBase}/manifest.json`, cfg.webdav);
          manifest = manifestText ? JSON.parse(manifestText) : null;
        } catch {
          manifest = null;
        }
        if (manifest && manifest.shards && typeof manifest.shards === "object") {
          for (const [fileName, hash] of Object.entries(manifest.shards)) {
            if (typeof hash !== "string") continue;
            if (db.getMeta(`merged:${other}:${fileName}`) === hash) continue;
            pending.push({ other, name: fileName, url: `${dataBase}/${fileName}`, hash });
          }
        } else {
          const files = await webdav.list(`${dataBase}/`, cfg.webdav);
          for (const f of files) {
            if (f.isDir || !/\.jsonl(\.gz)?$/.test(f.name)) continue;
            pending.push({
              other,
              name: f.name,
              url: webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${DATA_DIR}/${other}/${f.name}`),
              hash: null,
            });
          }
        }
      }

      let merged = 0;
      let fileCount = 0;
      const mergedDevices = new Set();
      for (let idx = 0; idx < pending.length; idx++) {
        if (state.cancelled) return;
        const p = pending[idx];
        const buf = await webdav.get(p.url, cfg.webdav);
        if (!buf) continue;
        const recs = decodeShard(buf, p.name);

        const validRecs = recs.filter(
          (r) => r && typeof r.id === "string" && r.id && typeof r.deviceId === "string"
            && typeof r.deviceName === "string" && typeof r.source === "string" && r.source
            && typeof r.providerId === "string" && typeof r.modelId === "string"
            && Number.isFinite(r.startedAt) && r.startedAt > 0
        );

        if (recs.length > validRecs.length) {
          log("download", "warn", `分片 ${p.other}/${p.name} 跳过 ${recs.length - validRecs.length} 条字段缺失或时间戳异常的记录`);
        }
        if (validRecs.length > 0) {
          db.insertRecords(validRecs);


          db.setMeta(`merged:${p.other}:${p.name}`, p.hash || sha1(buf));
        }
        fileCount++;
        if (!mergedDevices.has(p.other)) mergedDevices.add(p.other);
        emit({ percent: 55 + Math.floor((idx + 1) / Math.max(pending.length, 1) * 30) });
      }

      if (pending.length === 0) emit({ percent: 85 });


      for (const other of deviceFiles) {
        if (other === deviceId) continue;
        if (state.cancelled) return;
        const metaUrl = webdav.joinUrl(cfg.webdav.endpoint, cfg.webdav.root, `${DEVICES_DIR}/${other}.json`);
        const metaText = await webdav.getText(metaUrl, cfg.webdav);
        let devName = other;
        let devSources = "";
        let lastSyncAt = null;
        if (metaText) {
          try {
            const meta = JSON.parse(metaText);
            devName = meta.deviceName || other;
            devSources = typeof meta.source === "string" ? meta.source : "";
            lastSyncAt = meta.lastSyncAt ?? null;
          } catch {

          }
        }
        db.upsertDevice(other, devName, devSources, lastSyncAt);
        merged++;
      }
      log("download", "info", `已合并 ${mergedDevices.size} 台其他设备（${fileCount} 个分片）`);
}


async function run(cfg, opts = {}) {

  if (state.restoring) throw new Error("正在恢复备份，请稍后再同步");
  if (state.running) throw new Error("同步正在进行中");
  if (localBusy) throw new Error("本地统计进行中");

  const remoteRun = webdavReady(cfg) && !((opts && opts.mode) === "backup");
  if (remoteRun && !webdav.tryBeginSync("usage")) throw new Error("其他模块的远端同步正在进行，本轮已跳过");
  state = { running: true, cancelled: false, stage: "extract", percent: 0, message: "准备抽取", lastSyncAt: state.lastSyncAt || null, localOnly: false, backupOnly: false, restoring: false };
  currentAbort = new AbortController();


  if (remoteRun) webdav.setActiveSignal(currentAbort.signal);

  try {


    const backupOnly = !!(opts && opts.mode === "backup");
    const localOnly = !webdavReady(cfg) || backupOnly;
    if (localOnly) {
      emit({ localOnly: true, backupOnly });
      log("extract", "info", backupOnly
        ? "本次为手动本机备份：仅抽取本机数据并重新生成备份压缩包"
        : "未配置 WebDAV 存储，本次仅同步本机（本地）数据并生成备份压缩包，跳过远程上传/拉取");
    }


    const ctx = await collectLocal(cfg, { quiet: false });

    if (state.cancelled) return finish("cancelled");

    if (localOnly) {
      if (state.cancelled) return finish("cancelled");
      try {
        await packageBackup(cfg);
      } catch (e) {
        if (state.cancelled) return finish("cancelled");
        if (backupOnly) throw new Error(describeBackupError(e));
        log("package", "error", "备份压缩包生成失败（不影响本次同步的数据）", describeBackupError(e));
      }
    }


    if (!localOnly) {
      await pushRemote(cfg, ctx.deviceId, ctx.deviceName, ctx.deviceSources);
    }

    if (state.cancelled) return finish("cancelled");


    emit({ stage: "merge", percent: 90, message: "正在合并…" });
    db.upsertDevice(ctx.deviceId, ctx.deviceName, ctx.deviceSources, Date.now());
    log("merge", "info", "合并去重完成");

    return finish("completed");
  } catch (e) {

    if (state.cancelled) return finish("cancelled");

    const msg = webdav.isNetworkError(e) ? webdav.describeFailure("同步", e) : e.message;
    log("error", "error", state.backupOnly ? "备份失败" : "同步失败", msg);
    state.running = false;
    state.stage = "error";
    state.message = msg;
    if (onFinish) onFinish(false, msg);
    return { ok: false, error: msg };
  } finally {

    if (remoteRun) {
      webdav.endSync();
      webdav.setActiveSignal(null);
    }
    currentAbort = null;
  }
}

async function runLocal(cfg) {
  if (state.restoring) throw new Error("正在恢复备份，本地统计已跳过");
  if (state.running) throw new Error("同步正在进行中，本地统计已跳过");
  if (localBusy) throw new Error("本地统计进行中");
  localBusy = true;
  try {
    await collectLocal(cfg, { quiet: true });

    if (!webdavReady(cfg)) {
      try {
        await packageBackup(cfg, { quiet: true });
      } catch (e) {
        log("package", "error", "备份压缩包生成失败（不影响本地统计）", describeBackupError(e));
      }
    }
    log("extract", "info", "本地统计完成");
    try { db.pruneLogs(); } catch {   }
    broadcastLocalDone();
    return { ok: true };
  } catch (e) {
    log("error", "error", "本地统计失败", e.message);
    return { ok: false, error: e.message };
  } finally {
    localBusy = false;
  }
}


async function runRemote(cfg) {
  if (state.restoring) throw new Error("正在恢复备份，请稍后再同步");
  if (state.running) throw new Error("同步正在进行中");
  if (localBusy) throw new Error("本地统计进行中，远程同步已跳过");

  if (!webdav.tryBeginSync("usage")) throw new Error("其他模块的远端同步正在进行，本轮已跳过");
  state = { running: true, cancelled: false, stage: "upload", percent: 0, message: "准备上传", lastSyncAt: state.lastSyncAt || null, localOnly: false, backupOnly: false, restoring: false };
  currentAbort = new AbortController();
  webdav.setActiveSignal(currentAbort.signal);
  try {
    const deviceId = ensureLocalDeviceId(cfg);
    const deviceName = cfg.deviceName || "这台电脑";
    const deviceSources = enabledSourceIds(cfg).join(",");
    await pushRemote(cfg, deviceId, deviceName, deviceSources);
    if (state.cancelled) return finish("cancelled");
    emit({ stage: "merge", percent: 90, message: "正在合并…" });
    db.upsertDevice(deviceId, deviceName, deviceSources, Date.now());
    log("merge", "info", "合并去重完成");
    return finish("completed");
  } catch (e) {

    if (state.cancelled) return finish("cancelled");

    const msg = webdav.isNetworkError(e) ? webdav.describeFailure("同步", e) : e.message;
    log("error", "error", "同步失败", msg);
    state.running = false;
    state.stage = "error";
    state.message = msg;
    if (onFinish) onFinish(false, msg);
    return { ok: false, error: msg };
  } finally {
    webdav.endSync();
    webdav.setActiveSignal(null);
    currentAbort = null;
  }
}

function finish(result) {
  state.running = false;
  if (result === "completed") {
    state.stage = "done";
    state.percent = 100;
    state.message = state.backupOnly ? "备份完成" : state.localOnly ? "同步完成（仅本机数据）" : "同步完成";
    state.lastSyncAt = Date.now();
    log("done", "ok", state.backupOnly ? "备份完成" : state.localOnly ? "同步完成（仅本机数据，未配置 WebDAV）" : "同步完成");
    try { db.pruneLogs(); } catch {   }
    if (onFinish) onFinish(true, state.message);
    return { ok: true };
  }
  state.cancelled = false;
  state.stage = "cancelled";
  state.message = "已取消";
  log("done", "info", "同步已取消");
  return { ok: false, cancelled: true };
}

function cancel() {
  if (!state.running) return;
  state.cancelled = true;
  if (currentAbort) currentAbort.abort();
  emit({ message: "正在取消…" });
}

function progress() {
  if (!state.lastSyncAt) {
    try { state.lastSyncAt = db.getLastSyncAt(db.getLocalDeviceId()); } catch {   }
  }
  return {
    running: state.running,
    restoring: !!state.restoring,
    stage: state.stage,
    stageLabel: STAGE_LABEL[state.stage] || state.stage,
    percent: state.percent,
    message: state.message,
    lastSyncAt: state.lastSyncAt,
    localOnly: !!state.localOnly,
    backupOnly: !!state.backupOnly,
  };
}

module.exports = { run, runLocal, runRemote, isBusy, cancel, progress, startRestore, setOnFinish, ensureLocalDeviceId, enabledSourceIds, RESCAN_WINDOW_MS, DEVICES_DIR, DATA_DIR };
