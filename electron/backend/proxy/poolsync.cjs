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
const path = require("path");
const crypto = require("node:crypto");
const config = require("../config.cjs");
const store = require("./store.cjs");
const webdav = require("../webdav.cjs");
const rules = require("./rules.cjs");
const oplog = require("./oplog.cjs");
const zip = require("../zip.cjs");
const events = require("./events.cjs");
const util = require("./util.cjs");
const platform = require("./platform/index.cjs");

const POOL_DIR = "pool";
const ZIP_ENTRY = "accounts.json";
const KDF_SALT = "agenthub-proxy-pool-v1";
const FILE_FORMAT = "agenthub-proxy-pool@1";

const STAGE_LABEL = {
  idle: "空闲",
  connect: "连接检查",
  pull: "拉取",
  merge: "合并",
  upload: "上传",
  done: "完成",
  cancelled: "已取消",
  error: "失败",
};


const STAGE_PERCENT = {
  idle: 0,
  connect: 5,
  pull: 25,
  merge: 55,
  upload: 80,
  done: 100,
  cancelled: 100,
  error: 100,
};

let state = { running: false, stage: "idle", detail: "", lastError: "", lastSyncAt: 0, lastSummary: "", percent: 0, channel: "" };
let cancelSignal = null;

function stateFile() {
  return path.join(store.proxyDir(), "sync-state.json");
}

function loadPersisted() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    return {
      lastSyncAt: Number(s.lastSyncAt) || 0,
      uploadedHash: typeof s.uploadedHash === "string" ? s.uploadedHash : "",
      uploadedFor: typeof s.uploadedFor === "string" ? s.uploadedFor : "",
      merged: s.merged && typeof s.merged === "object" ? s.merged : {},
      keyChangeAt: Number(s.keyChangeAt) || 0,
      uploadedAnchorHash: typeof s.uploadedAnchorHash === "string" ? s.uploadedAnchorHash : "",
      uploadedAnchorFor: typeof s.uploadedAnchorFor === "string" ? s.uploadedAnchorFor : "",

      sharedAppliedAt: Number(s.sharedAppliedAt) || 0,
      sharedHash: typeof s.sharedHash === "string" ? s.sharedHash : "",
    };
  } catch {
    return { lastSyncAt: 0, uploadedHash: "", uploadedFor: "", merged: {}, keyChangeAt: 0, uploadedAnchorHash: "", uploadedAnchorFor: "", sharedAppliedAt: 0, sharedHash: "" };
  }
}

function savePersisted(s) {
  try {
    fs.writeFileSync(stateFile(), JSON.stringify(s, null, 2), "utf8");
  } catch {   }
}

function progress() {
  const p = loadPersisted();
  return {
    running: state.running,
    stage: state.stage,
    stageLabel: STAGE_LABEL[state.stage] || state.stage,
    detail: state.detail,
    lastError: state.lastError,
    lastSyncAt: state.lastSyncAt || p.lastSyncAt || 0,
    lastSummary: state.lastSummary,
    percent: state.percent ?? (STAGE_PERCENT[state.stage] ?? 0),
    channel: state.channel || "",
    configured: configured(),
    deviceId: deviceId(),
    deviceName: deviceName(),
  };
}

function setStage(stage, detail) {
  state.stage = stage;
  state.detail = detail || "";
  state.percent = STAGE_PERCENT[stage] ?? state.percent ?? 0;
  events.emit({ type: "poolsync", stage, detail: state.detail, running: state.running, percent: state.percent });
}

function cancel() {
  if (cancelSignal) cancelSignal.abort();
  return { ok: true };
}

function wd() {
  return config.moduleWebdav("proxy");
}

function configured() {
  const w = wd();
  return !!(w.endpoint && w.username && w.password);
}


function deviceId() {
  return config.loadConfig().webdav.deviceId;
}
function deviceName() {
  return config.loadConfig().webdav.deviceName || "这台电脑";
}

function remoteUrl(w, ...segs) {
  return webdav.joinUrl(w.endpoint, w.root, segs.join("/"));
}

function accountKeyOf(a) {
  return `${a.channel}:${a.uid || "name:" + (a.name || "")}`;
}

function prepareMetaForExport(meta, channel) {
  if (!meta || typeof meta !== "object") return {};
  const cloned = JSON.parse(JSON.stringify(meta));
  if (channel === "zcode" && cloned.sw && typeof cloned.sw === "object") {
    try {
      const zl = require("./zcodeLocal.cjs");
      cloned.sw = {
        accessToken: zl.unseal(cloned.sw.accessToken),
        refreshToken: zl.unseal(cloned.sw.refreshToken),
        userInfo: zl.unseal(cloned.sw.userInfo),
        codingPlanKeys: zl.unseal(cloned.sw.codingPlanKeys),
        relayPassHash: zl.unseal(cloned.sw.relayPassHash),
        _plain: true,
      };
    } catch {   }
  }

  for (const secretKey of ["msCookie", "oauthClientSecret"]) {
    if (typeof cloned[secretKey] === "string" && cloned[secretKey] && config.isEncrypted(cloned[secretKey])) {
      const plain = config.decryptSecret(cloned[secretKey]);
      if (plain) cloned[secretKey] = plain;
    }
  }
  return cloned;
}


function restoreMetaForLocal(meta, channel) {
  if (!meta || typeof meta !== "object") return {};
  const cloned = JSON.parse(JSON.stringify(meta));
  if (channel === "zcode" && cloned.sw && typeof cloned.sw === "object") {
    try {
      const zl = require("./zcodeLocal.cjs");
      const sw = cloned.sw;

      const needsSeal = sw._plain || (!String(sw.accessToken || "").startsWith("ZCV1:enc:v1:") && (sw.accessToken || sw.refreshToken || sw.codingPlanKeys));
      if (needsSeal) {
        cloned.sw = {
          accessToken: zl.seal(sw.accessToken),
          refreshToken: zl.seal(sw.refreshToken),
          userInfo: zl.seal(sw.userInfo),
          codingPlanKeys: zl.seal(sw.codingPlanKeys),
          relayPassHash: zl.seal(sw.relayPassHash),
        };
      }
    } catch {   }
  }
  for (const secretKey of ["msCookie", "oauthClientSecret"]) {
    if (typeof cloned[secretKey] === "string" && cloned[secretKey] && !config.isEncrypted(cloned[secretKey])) {
      try { cloned[secretKey] = config.encryptSecret(cloned[secretKey]); } catch {   }
    }
  }
  return cloned;
}

function exportPool(channel) {

  const packagesByAccount = store.listAllCreditPackages();
  const accounts = store
    .listAccounts()
    .map((view) => {
      if (channel && view.channel !== channel) return null;
      const row = store.getAccount(view.id);
      if (!row) return null;
      const secrets = store.accountSecrets(row);
      if (!secrets.token) return null;
      const rawUpdatedAt = row.updated_at || view.updatedAt || Math.max(view.creditsAt || 0, view.lastUsed || 0, view.createdAt || 0);
      return {
        key: accountKeyOf(view),
        channel: view.channel,
        uid: view.uid || "",
        name: view.name || "",
        token: secrets.token || "",
        refreshToken: secrets.refreshToken || "",
        expiresAt: view.expiresAt || 0,
        credits: view.credits || 0,
        creditsAt: view.creditsAt || 0,

        packages: packagesByAccount.get(view.id) || [],
        source: view.source || "paste",
        meta: prepareMetaForExport(view.meta, view.channel),
        updatedAt: rawUpdatedAt,


        tokenAt: Number(view.tokenAt) || rawUpdatedAt,

        tokenExp: Number(util.jwtDecode(secrets.token).exp || 0) * 1000,
      };
    })
    .filter(Boolean);
  return { format: FILE_FORMAT, deviceId: deviceId(), deviceName: deviceName(), exportedAt: Date.now(), channel: channel || "", accounts };
}

function encodeArchive(snapshot, password) {
  return encodeEnvelope(snapshot, password);
}

function decodeArchive(buf, password) {

  const snap = decodeEnvelope(buf, password);
  if (!snap || snap.format !== FILE_FORMAT || !Array.isArray(snap.accounts)) throw new Error("快照格式不识别");
  return snap;
}

function sha1(buf) {
  return crypto.createHash("sha1").update(buf).digest("hex");
}


function keyFingerprint(password) {

  return crypto.scryptSync(String(password || ""), KDF_SALT + "|fingerprint", 32).toString("hex").slice(0, 16);
}

function mergeSnapshot(snap, channel, opts) {
  const tombstones = readLocalTombstones();
  const preferKeys = (opts && opts.preferKeys) || null;
  let added = 0;
  let updated = 0;
  let skipped = 0;
  const now = Date.now();
  const localByKey = new Map(store.listAccounts().map((a) => [accountKeyOf(a), a]));

  const localRowsById = new Map(store.accountRows().map((r) => [r.id, r]));

  for (const ra of snap.accounts) {
    if (!ra || typeof ra.key !== "string" || !ra.key) continue;
    if (channel && ra.channel !== channel) continue;
    const raUpdatedAt = Number(ra.updatedAt || 0);

    const raTokenAt = Number(ra.tokenAt || 0) || raUpdatedAt;
    const raTokenExp = Number(ra.tokenExp || 0) || Number(ra.expiresAt || 0);

    const local = localByKey.get(ra.key);
    if (!local) {
      if (tombstones[ra.key] && Number(tombstones[ra.key]) >= raUpdatedAt) continue;

      if (!ra.token) {
        skipped++;
        continue;
      }
      const newId = store.addAccount({
        channel: ra.channel,
        uid: ra.uid || "",
        name: ra.name || "",
        token: ra.token || "",
        refreshToken: ra.refreshToken || "",
        source: ra.source || "paste",
        expiresAt: ra.expiresAt || 0,
        meta: restoreMetaForLocal(ra.meta, ra.channel),
        updatedAt: raUpdatedAt || now,
        tokenAt: raTokenAt || now,
      });


      if (Array.isArray(ra.packages)) store.setCreditPackages(newId, ra.channel, ra.packages);
      added++;
      continue;
    }


    const localRow = localRowsById.get(local.id) || null;
    const localSecrets = localRow ? store.accountSecrets(localRow) : { token: "", refreshToken: "" };
    const localUpdatedAt = Number(local.updatedAt || local.creditsAt || local.lastUsed || local.createdAt || 0);
    const localTokenAt = Number(local.tokenAt || 0) || localUpdatedAt;


    const tokenDiffers = (ra.token || "") !== (localSecrets.token || "") || (ra.refreshToken || "") !== (localSecrets.refreshToken || "");

    const localCredExp = Number(util.jwtDecode(localSecrets.token).exp || 0) * 1000 || Number(local.expiresAt || 0);
    const localHasToken = !!local.hasToken && !!localSecrets.token;
    const localExpired = localCredExp > 0 && localCredExp <= now;
    const localInvalid = !localHasToken || localExpired || local.status === "relogin";

    const remoteHasToken = !!ra.token;
    const remoteExpired = raTokenExp > 0 && raTokenExp <= now;
    const remoteValid = remoteHasToken && !remoteExpired;

    let adoptRemoteCreds = false;
    if (tokenDiffers && remoteHasToken) {
      if (preferKeys && preferKeys.has(ra.key) && (remoteValid || raTokenAt > localTokenAt)) {

        adoptRemoteCreds = true;
      } else if (localInvalid && remoteValid) {

        adoptRemoteCreds = true;
      } else if (!remoteValid && !localInvalid) {

        adoptRemoteCreds = false;
      } else {

        const useTokenAt = Number(ra.tokenAt || 0) > 0 && Number(local.tokenAt || 0) > 0;
        const raCmp = useTokenAt ? raTokenAt : raUpdatedAt;
        const localCmp = useTokenAt ? localTokenAt : localUpdatedAt;
        if (raCmp > localCmp) {
          adoptRemoteCreds = true;
        }
      }
    }

    const patch = {};

    if (adoptRemoteCreds) {
      patch.token = ra.token;
      patch.refreshToken = ra.refreshToken || "";
      patch.expiresAt = ra.expiresAt || 0;

      const localMeta = local.meta || {};

      patch.meta = restoreMetaForLocal(
        { ...localMeta, ...(ra.meta || {}), note: localMeta.note, renamedAt: localMeta.renamedAt, noteAt: localMeta.noteAt },
        ra.channel
      );
      patch.updatedAt = raUpdatedAt || now;

      patch.tokenAt = raTokenAt || now;


      if (remoteValid) {
        patch.coolUntil = 0;
        patch.coolReason = "";
        if (local.status === "relogin" || local.status === "cooling") {
          patch.status = "online";
        }
        store.clearError(local.id);
      }
    } else {

      if (ra.channel === "zcode" && ra.meta && ra.meta.sw) {
        const localMeta = local.meta || {};
        if (!localMeta.sw || !localMeta.sw.accessToken) {
          patch.meta = restoreMetaForLocal({ ...localMeta, sw: ra.meta.sw, deviceMid: localMeta.deviceMid || ra.meta.deviceMid }, ra.channel);
        }
      }
    }


    if (Number(ra.creditsAt || 0) > Number(local.creditsAt || 0)) {
      patch.credits = ra.credits;
      patch.creditsAt = ra.creditsAt;


      if (Array.isArray(ra.packages)) store.setCreditPackages(local.id, ra.channel || local.channel, ra.packages);
      if (adoptRemoteCreds) patch.expiresAt = ra.expiresAt;
    }

    const remoteNameAt = Number(ra.meta && ra.meta.renamedAt) || raUpdatedAt;
    const localNameAt = Number(local.meta && local.meta.renamedAt) || localUpdatedAt;
    if (typeof ra.name === "string" && ra.name && ra.name !== local.name && remoteNameAt > localNameAt) {
      patch.name = ra.name;


      patch.renamedAt = remoteNameAt;
    }

    const remoteNote = ra.meta && typeof ra.meta.note === "string" ? ra.meta.note.trim() : null;


    const localNote = local.meta && typeof local.meta.note === "string" ? local.meta.note.trim() : "";
    if (remoteNote !== null && remoteNote !== localNote) {
      const remoteNoteAt = Number(ra.meta.noteAt) || raUpdatedAt;
      const localNoteAt = Number(local.meta && local.meta.noteAt) || localUpdatedAt;
      if (remoteNoteAt > localNoteAt) {
        patch.meta = { ...(patch.meta || local.meta || {}), note: remoteNote, noteAt: remoteNoteAt };
      }
    }

    if (Object.keys(patch).length) {
      store.updateAccount(local.id, patch);
      updated++;
    }
  }
  return { added, updated, skipped };
}


function applyTombstones(remote, channel) {
  let removed = 0;
  const accounts = store.listAccounts();
  for (const [key, at] of Object.entries(remote || {})) {
    if (channel && !key.startsWith(`${channel}:`)) continue;
    const local = accounts.find((a) => accountKeyOf(a) === key);
    if (!local) continue;

    if (Number(local.creditsAt || local.createdAt || 0) > Number(at)) continue;
    if (store.removeAccount(local.id)) removed++;
  }
  return removed;
}

function tombstoneFile() {
  return path.join(store.proxyDir(), "pool-tombstones.json");
}

function readLocalTombstones() {
  try {
    const s = JSON.parse(fs.readFileSync(tombstoneFile(), "utf8"));
    return s && typeof s === "object" ? s : {};
  } catch {
    return {};
  }
}

function writeLocalTombstones(t) {
  try {
    fs.writeFileSync(tombstoneFile(), JSON.stringify(t, null, 2), "utf8");
  } catch {   }
}


function noteRemoved(accountKey) {
  if (!accountKey) return;
  const t = readLocalTombstones();
  t[accountKey] = Date.now();
  writeLocalTombstones(t);
}

function keyTombstoneFile() {
  return path.join(store.proxyDir(), "pool-keys-tombstones.json");
}

function readKeyTombstones() {
  try {
    const s = JSON.parse(fs.readFileSync(keyTombstoneFile(), "utf8"));
    return s && typeof s === "object" ? s : {};
  } catch {
    return {};
  }
}


function writeKeyTombstones(t) {
  try {
    fs.writeFileSync(keyTombstoneFile(), JSON.stringify(t, null, 2), "utf8");
    return true;
  } catch {
    return false;
  }
}

function noteKeyRemoved(keyId) {
  if (!keyId) return;
  const t = readKeyTombstones();
  t[String(keyId)] = Date.now();

  if (!writeKeyTombstones(t)) {
    oplog.log("error", "API Key", "删除墓碑写入失败（该 Key 的删除将无法同步到其他设备）");
  }
}

async function pullChannel(channel, opts) {
  const o = opts || {};
  const w = wd();
  const empty = { devices: 0, added: 0, updated: 0, skipped: 0 };
  if (!configured()) return { ok: false, ...empty, message: "WebDAV 未配置" };
  if (!o.holdLock && !webdav.tryBeginSync("proxy-pull")) return { ok: false, ...empty, message: "其他同步进行中" };
  try {
    const myId = deviceId();
    const archDir = remoteUrl(w, POOL_DIR, "archives");
    const archList = (await webdav.list(archDir, w)).filter((e) => !e.isDir && e.name.endsWith(".zip"));
    const res = { ok: true, ...empty };
    for (const e of archList) {
      checkAborted();
      const devId = e.name.replace(/\.zip$/, "");
      if (devId === myId) continue;
      const buf = await webdav.get(remoteUrl(w, POOL_DIR, "archives", e.name), w);
      if (!buf) continue;
      const hash = sha1(buf);
      const mergeKey = devId + (channel ? `|${channel}` : "");
      if (o.merged && o.merged[mergeKey] === hash) continue;
      try {
        const snap = decodeArchive(buf, w.passphrase);
        const m = mergeSnapshot(snap, channel, o);
        res.devices++;
        res.added += m.added;
        res.updated += m.updated;
        res.skipped += m.skipped || 0;
        if (o.merged) o.merged[mergeKey] = hash;
      } catch (err) {

        if (o.onDeviceError) o.onDeviceError(devId, String((err && err.message) || err));
      }
    }
    return res;
  } catch (e) {

    return { ok: false, ...empty, message: String((e && e.message) || e), error: e };
  } finally {
    if (!o.holdLock) webdav.endSync();
  }
}

const PUSH_DEBOUNCE_MS = Number(process.env.AGENTHUB_POOL_PUSH_DEBOUNCE_MS) > 0
  ? Number(process.env.AGENTHUB_POOL_PUSH_DEBOUNCE_MS)
  : 60 * 1000;
let pushTimer = null;

function pushSoon() {
  if (pushTimer) return;
  if (!configured()) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;


    if (state.running || webdav.syncBusyTag()) return pushSoon();

    run({ uploadOnly: true }).catch(() => {   });
  }, PUSH_DEBOUNCE_MS);
}

async function run(opts) {
  const uploadOnly = !!(opts && opts.uploadOnly);
  if (state.running) throw new Error("号池同步已在进行中");
  const channel = String((opts && opts.channel) || "");
  if (channel && !store.CHANNELS.some((c) => c.id === channel)) throw new Error(`未知渠道 "${channel}"`);
  const w = wd();
  if (!configured()) throw new Error("WebDAV 未配置完整：请先在「设置 · 数据存储」配置统一服务器");

  if (!w.password) throw new Error("请先在「设置 · 数据存储」配置服务器与密码（S3 模式为 SecretKey）");

  if (!uploadOnly && String(w.passphrase).length < 8) {
    oplog.log("warn", "号池同步", "号池压缩包加密口令不足 8 位：短口令在远端可被离线爆破，建议改用更长密码或设置独立加密口令");
  }

  if (!webdav.tryBeginSync("proxy")) throw new Error("其他模块的远端同步正在进行，本轮已跳过");

  try {
    state = { ...state, running: true, stage: "connect", detail: "", lastError: "", percent: 0, channel };
    cancelSignal = new AbortController();
    webdav.setActiveSignal(cancelSignal.signal);
    const persisted = loadPersisted();
    const myId = deviceId();
    const myName = deviceName();
    const result = { pulled: 0, added: 0, updated: 0, removed: 0, skipped: 0, uploaded: false, skippedUpload: false };


    setStage("connect", "检查远端连接…");
    const t = await webdav.test(w);
    if (!t.ok) throw new Error(t.message);
    await webdav.ensureDir(remoteUrl(w, POOL_DIR, "devices"), w);
    await webdav.ensureDir(remoteUrl(w, POOL_DIR, "archives"), w);


    if (!uploadOnly) setStage("pull", channel ? `拉取远端号池（仅 ${store.channelDisplay(channel)}）…` : "拉取远端号池…");
    const remoteTombText = uploadOnly ? "" : await webdav.getText(remoteUrl(w, POOL_DIR, "tombstones.json"), w);
    let remoteTomb = {};
    try { remoteTomb = remoteTombText ? JSON.parse(remoteTombText) : {}; } catch { remoteTomb = {}; }


    if (!uploadOnly) {
      const pulled = await pullChannel(channel, {
        holdLock: true,
        merged: persisted.merged,
        onDeviceError: (devId, message) => {
          events.emit({ type: "poolsync", stage: state.stage, detail: `跳过「${devId.slice(0, 8)}」的号池包：${message}`, running: true, percent: state.percent });
        },
      });
      if (!pulled.ok) throw pulled.error || new Error(pulled.message || "拉取远端号池失败");
      result.pulled = pulled.devices;
      result.added = pulled.added;
      result.updated = pulled.updated;
      result.skipped = pulled.skipped;
    }

    if (!uploadOnly) {
      setStage("merge", "合并删除墓碑…");
      result.removed = applyTombstones(remoteTomb, channel);
      const localTomb = readLocalTombstones();
      const mergedTomb = { ...remoteTomb };
      let tombDirty = false;
      for (const [k, at] of Object.entries(localTomb)) {
        if (!mergedTomb[k] || Number(at) > Number(mergedTomb[k])) {
          mergedTomb[k] = at;
          tombDirty = true;
        }
      }

      const cutoff = Date.now() - 30 * 86400000;
      for (const [k, at] of Object.entries(mergedTomb)) {
        if (Number(at) < cutoff) {
          delete mergedTomb[k];
          delete localTomb[k];
          tombDirty = true;
        }
      }
      writeLocalTombstones(localTomb);
      if (tombDirty || !remoteTombText) {
        await webdav.put(remoteUrl(w, POOL_DIR, "tombstones.json"), w, JSON.stringify(mergedTomb));
      }
    }


    setStage("upload", uploadOnly
      ? "回传本机号池（刷新后凭据已轮换）…"
      : (channel ? `打包上传本机号池（仅 ${store.channelDisplay(channel)}）…` : "打包上传本机号池…"));
    checkAborted();

    const snapshot = exportPool();

    const hash = sha1(Buffer.from(JSON.stringify({ accounts: snapshot.accounts })));
    const fp = keyFingerprint(w.passphrase);
    const remoteKey = `${w.endpoint}|${w.root}|*|${fp}`;

    if (persisted.uploadedHash === hash && persisted.uploadedFor === remoteKey && persisted.lastSyncAt >= persisted.keyChangeAt) {
      result.skippedUpload = true;
    } else {
      const zipBuf = encodeArchive(snapshot, w.passphrase);
      await webdav.put(remoteUrl(w, POOL_DIR, "archives", `${myId}.zip`), w, zipBuf);
      persisted.uploadedHash = hash;
      persisted.uploadedFor = remoteKey;
      result.uploaded = true;
    }

    await webdav.put(remoteUrl(w, POOL_DIR, "devices", `${myId}.json`), w,
      JSON.stringify({ name: myName, appVersion: appVersion(), accountCount: snapshot.accounts.length, channel: channel || "", lastSyncAt: new Date().toISOString() }));

    if (!uploadOnly) await runSharedSync(w, persisted, result);
    persisted.lastSyncAt = Date.now();
    savePersisted(persisted);
    state.lastSyncAt = persisted.lastSyncAt;
    state.lastSummary = uploadOnly
      ? `${channel ? store.channelDisplay(channel) + " · " : ""}仅回传本机号池（刷新后凭据已轮换）· ${result.uploaded ? "已上传" : "本机无变化"}`
      : `${channel ? store.channelDisplay(channel) + " · " : ""}拉取 ${result.pulled} 台设备 · 新增 ${result.added} · 刷新 ${result.updated} · 移除 ${result.removed} · ${result.uploaded ? "已上传" : "本机无变化"}`;
    state.running = false;
    if (result.sharedSummary) state.lastSummary += " | " + result.sharedSummary;
    setStage("done", state.lastSummary);
    events.emit({ type: "poolsync", stage: "done", detail: state.lastSummary, running: false, percent: 100 });
    events.emit({ type: "status" });
    return { ok: true, ...result, summary: state.lastSummary };
  } catch (e) {
    state.running = false;
    if (e && e.name === "AbortError") {
      state.stage = "cancelled";
      state.detail = "同步已取消";
      events.emit({ type: "poolsync", stage: "cancelled", running: false, detail: state.detail, percent: 100 });
      return { ok: false, cancelled: true, message: "同步已取消" };
    }
    state.stage = "error";
    state.lastError = webdav.isNetworkError(e) ? webdav.describeFailure("号池同步", e) : String((e && e.message) || e);
    state.detail = state.lastError;
    events.emit({ type: "poolsync", stage: "error", running: false, detail: state.lastError, percent: 100 });
    return { ok: false, message: state.lastError };
  } finally {
    webdav.endSync();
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
  return platform.version();
}


function onSharedPasswordMaybeChanged() {
  const p = loadPersisted();
  p.keyChangeAt = Date.now();
  savePersisted(p);
}

const ANCHOR_REMOTE_DIR = "anchors";


async function backupAnchorMid() {
  if (!configured()) return { action: "skipped", reason: "未配置 WebDAV" };
  const zl = require("./zcodeLocal.cjs");
  const anchor = zl.getOrCreateAnchor();
  const mid = String(anchor.remoteMid || "");
  if (!mid) return { action: "skipped", reason: "锚定指纹未初始化" };
  const w = wd();
  const stableAnchor = { v: 1, deviceMid: mid, deviceName: deviceName(), appVersion: appVersion() };
  const hash = sha1(Buffer.from(JSON.stringify(stableAnchor)));
  const st = loadPersisted();
  const forRemote = `${w.endpoint}${w.root}`;
  if (st.uploadedAnchorHash === hash && st.uploadedAnchorFor === forRemote) {
    return { action: "unchanged" };
  }
  const payload = JSON.stringify({ ...stableAnchor, updatedAt: Date.now() });
  await webdav.ensureDir(remoteUrl(w, POOL_DIR, ANCHOR_REMOTE_DIR), w);
  await webdav.put(remoteUrl(w, POOL_DIR, ANCHOR_REMOTE_DIR, `${deviceId() || "local"}.json`), w, payload);
  savePersisted({ ...st, uploadedAnchorHash: hash, uploadedAnchorFor: forRemote });
  return { action: "uploaded", deviceMid: mid };
}


async function restoreAnchorMidFromRemote() {
  if (!configured()) return { action: "skipped", reason: "未配置 WebDAV" };
  const zl = require("./zcodeLocal.cjs");
  const anchor = zl.getOrCreateAnchor();
  if (anchor.remoteMid) return { action: "skipped", reason: "本地已有锚定指纹" };
  const w = wd();
  const text = await webdav.getText(remoteUrl(w, POOL_DIR, ANCHOR_REMOTE_DIR, `${deviceId() || "local"}.json`), w);
  if (!text) return { action: "skipped", reason: "远端没有本机的指纹备份" };
  let remote = null;
  try { remote = JSON.parse(text); } catch { remote = null; }
  const mid = remote && typeof remote === "object" ? String(remote.deviceMid || "").trim() : "";
  if (!mid) return { action: "skipped", reason: "远端备份内容无效" };
  anchor.remoteMid = mid;
  anchor.remoteMidSavedAt = Date.now();
  zl.saveAnchor(anchor);
  return { action: "restored", deviceMid: mid };
}

module.exports = { run, cancel, progress, configured, noteRemoved, noteKeyRemoved, onSharedPasswordMaybeChanged, accountKeyOf, backupAnchorMid, restoreAnchorMidFromRemote,

  pullChannel, pushSoon,

  exportPool, mergeSnapshot,


  prepareMetaForExport,

  exportShared, applyShared, encodeEnvelope, decodeEnvelope, runSharedSync,

  encodeArchive, decodeArchive };
const SHARED_FILE = "shared-config.json";
const SHARED_FORMAT = "agenthub-proxy-shared@1";

const SHARED_CONFIG_KEYS = ["modelAliases", "modelReverseAliases", "modelCustom",
  "modelOverrides", "modelFallback", "disabledModels"];

const SHARED_ARRAY_KEYS = new Set(["disabledModels"]);
const shapeOk = (v, wantArray) => (wantArray ? Array.isArray(v) : !!v && typeof v === "object" && !Array.isArray(v));


function exportShared() {
  const cfg = config.loadConfig();
  const p = cfg.proxy || {};
  const conf = {};
  for (const k of SHARED_CONFIG_KEYS) {
    const v = p[k];
    conf[k] = Array.isArray(v) ? v.slice() : (v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : {});
  }
  const keys = store.listKeys()
    .filter((k) => k.secret)
    .map((k) => ({
      id: k.id, name: k.name, secret: k.secret, route: k.route, routeOrder: k.routeOrder || "",
      dailyQuota: k.dailyQuota, rateLimit: k.rateLimit,
      allowedChannels: Array.isArray(k.allowedChannels) ? k.allowedChannels : [],
      allowedModels: Array.isArray(k.allowedModels) ? k.allowedModels : [],
      enabled: k.enabled, createdAt: k.createdAt,
      updatedAt: k.updatedAt || 0,
    }));


  let catalog = {};
  try { catalog = JSON.parse(JSON.stringify(rules.get("catalog.json") || {})); } catch { catalog = {}; }
  return {
    format: SHARED_FORMAT,
    exportedAt: Date.now(),
    deviceId: deviceId(),
    deviceName: deviceName(),
    config: conf,
    keys,
    catalog,
  };
}

function mergeSharedMap(local, remote) {
  if (Array.isArray(local) || Array.isArray(remote)) {
    const a = Array.isArray(local) ? local : [];
    const b = Array.isArray(remote) ? remote : [];
    const out = [];
    const seen = new Set();
    for (const v of a.concat(b)) {
      const k = JSON.stringify(v);
      if (!seen.has(k)) { seen.add(k); out.push(v); }
    }
    return { out, changed: JSON.stringify(out) === JSON.stringify(a) ? 0 : 1 };
  }
  const out = Object.assign({}, local || {});
  let changed = 0;
  for (const [k, v] of Object.entries(remote || {})) {
    if (JSON.stringify(out[k]) !== JSON.stringify(v)) { out[k] = v; changed++; }
  }
  return { out, changed };
}

function mergeSharedCatalog(localCat, remoteCat) {
  const out = Object.assign({}, localCat || {});
  let added = 0, updated = 0;
  for (const [ch, sec] of Object.entries(remoteCat || {})) {
    if (!sec || typeof sec !== "object" || !Array.isArray(sec.models)) continue;
    const cur = out[ch];
    if (!cur || typeof cur !== "object") { out[ch] = JSON.parse(JSON.stringify(sec)); added++; continue; }
    if ((Number(sec.syncedAt) || 0) > (Number(cur.syncedAt) || 0)) {
      out[ch] = JSON.parse(JSON.stringify(sec));
      updated++;
    }
  }
  return { out, added, updated };
}

function applyShared(snap) {
  const none = { applied: false, configChanged: 0, keyAdded: 0, keyUpdated: 0, catalogAdded: 0, catalogUpdated: 0 };
  if (!snap || snap.format !== SHARED_FORMAT) return none;
  const out = { applied: true, configChanged: 0, keyAdded: 0, keyUpdated: 0, catalogAdded: 0, catalogUpdated: 0 };
  const cfg = config.loadConfig();
  cfg.proxy = cfg.proxy || {};
  for (const k of SHARED_CONFIG_KEYS) {
    const remote = (snap.config || {})[k];
    const wantArray = SHARED_ARRAY_KEYS.has(k);


    if (!shapeOk(remote, wantArray)) continue;
    const localVal = cfg.proxy[k];
    const r = mergeSharedMap(shapeOk(localVal, wantArray) ? localVal : (wantArray ? [] : {}), remote);
    if (r.changed) { cfg.proxy[k] = r.out; out.configChanged += r.changed; }
  }
  if (out.configChanged) config.saveConfig(cfg);
  const keyTomb = readKeyTombstones();
  for (const kk of Array.isArray(snap.keys) ? snap.keys : []) {
    if (!kk || !kk.id) continue;

    const tombAt = Number(keyTomb[kk.id]) || 0;
    if (tombAt && tombAt >= (Number(kk.updatedAt) || 0)) continue;
    const r = store.importKey(kk);
    if (r.ok) { if (r.updated) out.keyUpdated++; else out.keyAdded++; }
  }

  if (snap.catalog && typeof snap.catalog === "object" && Object.keys(snap.catalog).length) {
    let cur = {};
    try { cur = JSON.parse(JSON.stringify(rules.get("catalog.json") || {})); } catch { cur = {}; }
    const r = mergeSharedCatalog(cur, snap.catalog);
    if (r.added || r.updated) {
      fs.writeFileSync(path.join(rules.rulesDir(), "catalog.json"), JSON.stringify(r.out, null, 2), "utf8");
      rules.reload("catalog.json");
      out.catalogAdded = r.added;
      out.catalogUpdated = r.updated;
    }
  }
  return out;
}


function encodeEnvelope(snapshot, password) {


  if (!password) throw new Error("号池加密口令为空，拒绝打包上传（请检查统一服务器配置）");
  const plain = Buffer.from(JSON.stringify(snapshot), "utf8");
  const key = crypto.scryptSync(String(password), KDF_SALT, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([Buffer.from("AHPPOOL1", "latin1"), iv, tag, enc]);
  return zip.createZip([{ name: ZIP_ENTRY, data: payload }]);
}


function decodeEnvelope(buf, password) {
  const entries = zip.readZip(buf);
  const entry = entries.find((e) => e.name === ZIP_ENTRY);
  if (!entry) throw new Error("不是号池同步压缩包（缺少 accounts.json）");
  const d = entry.data;
  if (d.length < 36 || d.subarray(0, 8).toString("latin1") !== "AHPPOOL1") throw new Error("压缩包封套损坏或版本不识别");
  const key = crypto.scryptSync(String(password || ""), KDF_SALT, 32);
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, d.subarray(8, 20));
    decipher.setAuthTag(d.subarray(20, 36));
    const plain = Buffer.concat([decipher.update(d.subarray(36)), decipher.final()]);
    return JSON.parse(plain.toString("utf8"));
  } catch (e) {
    throw new Error("解密失败：WebDAV 密码与打包时不一致，或压缩包已损坏");
  }
}

async function runSharedSync(w, persisted, result) {


  const phrase = w.passphrase || w.password;
  if (!phrase) throw new Error("号池加密口令为空，拒绝共享配置同步（请检查统一服务器配置）");

  let remoteReadOk = false;
  try {
    const got = await webdav.get(remoteUrl(w, POOL_DIR, SHARED_FILE), w);
    remoteReadOk = true;
    if (got) {
      let snap = null;
      try {
        snap = decodeEnvelope(got, phrase);
      } catch (e) {
        result.sharedDecodeError = String((e && e.message) || e);
      }
      if (snap && snap.format === SHARED_FORMAT && Number(snap.exportedAt) > Number(persisted.sharedAppliedAt || 0)) {
        const ap = applyShared(snap);
        persisted.sharedAppliedAt = Number(snap.exportedAt);
        result.sharedFrom = snap.deviceName || snap.deviceId || "";
        result.sharedConfigChanged = ap.configChanged;
        result.sharedKeyAdded = ap.keyAdded;
        result.sharedKeyUpdated = ap.keyUpdated;
        result.sharedCatalogAdded = ap.catalogAdded;
        result.sharedCatalogUpdated = ap.catalogUpdated;
      }
    }
  } catch (e) { result.sharedPullError = String((e && e.message) || e);   }

  try {
    const ktText = await webdav.getText(remoteUrl(w, POOL_DIR, "keys-tombstones.json"), w);
    let remoteKT = {};
    try { remoteKT = ktText ? JSON.parse(ktText) : {}; } catch { remoteKT = {}; }
    if (!remoteKT || typeof remoteKT !== "object" || Array.isArray(remoteKT)) remoteKT = {};
    const localKT = readKeyTombstones();
    const merged = { ...remoteKT };
    let dirty = false;
    for (const [id, at] of Object.entries(localKT)) {
      if (!merged[id] || Number(at) > Number(merged[id])) { merged[id] = at; dirty = true; }
    }

    const keyById = new Map(store.listKeys().map((x) => [x.id, x]));
    for (const [id, at] of Object.entries(merged)) {
      const k = keyById.get(id);
      if (k && Number(at) >= (k.updatedAt || 0)) {
        store.deleteKey(id);
        result.sharedKeyRemoved = (result.sharedKeyRemoved || 0) + 1;
      }
    }

    const kcut = Date.now() - 30 * 86400000;
    for (const [id, at] of Object.entries(merged)) {
      if (Number(at) < kcut) { delete merged[id]; delete localKT[id]; dirty = true; }
    }
    writeKeyTombstones(localKT);


    if ((dirty || ktText == null) && Object.keys(merged).length) {
      await webdav.put(remoteUrl(w, POOL_DIR, "keys-tombstones.json"), w, JSON.stringify(merged));
    }
  } catch (e) { result.sharedKeyTombError = String((e && e.message) || e);   }
  try {
    const shared = exportShared();

    const sharedRemoteKey = `${w.endpoint}|${w.root}|${keyFingerprint(phrase)}`;
    const stable = sha1(Buffer.from(JSON.stringify({ config: shared.config, keys: shared.keys, catalog: shared.catalog, remote: sharedRemoteKey })));
    if (!remoteReadOk) {
      result.sharedUploadSkipped = true;
    } else if (persisted.sharedHash !== stable || persisted.lastSyncAt < persisted.keyChangeAt) {
      await webdav.put(remoteUrl(w, POOL_DIR, SHARED_FILE), w, encodeEnvelope(shared, phrase));
      persisted.sharedHash = stable;
      result.sharedUploaded = true;
    }
  } catch (e) { result.sharedUploadError = String((e && e.message) || e);   }
  const parts = [
    result.sharedFrom ? "配置取自 " + result.sharedFrom : "",
    result.sharedConfigChanged ? "改 " + result.sharedConfigChanged + " 项" : "",
    result.sharedKeyAdded ? "补 Key " + result.sharedKeyAdded : "",
    result.sharedKeyUpdated ? "更新 Key " + result.sharedKeyUpdated : "",
    result.sharedKeyRemoved ? "删 Key " + result.sharedKeyRemoved : "",
    result.sharedCatalogAdded ? "增清单渠道 " + result.sharedCatalogAdded : "",
    result.sharedCatalogUpdated ? "更新清单渠道 " + result.sharedCatalogUpdated : "",
    result.sharedUploadSkipped ? "共享配置本轮未上传（远端读取失败，等下轮）" : "",
    result.sharedUploaded ? "共享配置已上传" : "",
  ].filter(Boolean);
  result.sharedSummary = parts.join(" · ");
}
