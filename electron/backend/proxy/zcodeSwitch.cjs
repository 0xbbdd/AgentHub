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
const store = require("./store.cjs");
const config = require("../config.cjs");
const zcodeLocal = require("./zcodeLocal.cjs");


function liveDeviceMid() {
  const t = zcodeLocal.readJson(zcodeLocal.paths().telemetry);
  return String((t && t.deviceMid) || "");
}

let switchBusy = false;

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}


function backupRoot() {
  const dir = path.join(config.dataDir(), "proxy", "zcode-switch-backup");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}


function backupV2Files() {
  const p = zcodeLocal.paths();
  const dest = path.join(backupRoot(), String(Date.now()));
  fs.mkdirSync(dest, { recursive: true });
  for (const file of [p.credentials, p.config, p.telemetry, p.setting, p.planCache]) {
    try {
      if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dest, path.basename(file)));
    } catch {   }
  }

  try {
    const dirs = fs.readdirSync(backupRoot()).filter((n) => /^\d+$/.test(n)).sort();
    for (const n of dirs.slice(0, Math.max(0, dirs.length - 5))) {
      fs.rmSync(path.join(backupRoot(), n), { recursive: true, force: true });
    }
  } catch {   }
  return dest;
}


function rollbackFrom(backupDir) {
  const p = zcodeLocal.paths();
  const restored = [];
  for (const name of ["credentials.json", "config.json", "telemetry-state.json", "setting.json", "coding-plan-cache.json"]) {
    const src = path.join(backupDir, name);
    const dest = { "credentials.json": p.credentials, "config.json": p.config, "telemetry-state.json": p.telemetry, "setting.json": p.setting, "coding-plan-cache.json": p.planCache }[name];
    try {
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, dest);
        restored.push(name);
      }
    } catch {   }
  }
  return restored;
}

function syncBackLiveToPool(selfId) {
  const live = zcodeLocal.readLive();
  if (!live || !live.jwt) return { synced: false };
  const uid = zcodeLocal.uidFromJwt(live.jwt) || (live.codingPlanKeys[0] && live.codingPlanKeys[0].uid) || "";
  if (!uid) return { synced: false };
  const hit = store.listAccounts("zcode").find((a) => a.uid === uid && a.id !== selfId);
  if (!hit) return { synced: false, uid };
  const meta = { ...(hit.meta || {}) };
  meta.provider = live.provider || meta.provider || "zai";
  meta.sw = zcodeLocal.buildSwitchSnapshot(live, (meta.sw && zcodeLocal.unseal(meta.sw.relayPassHash)) || "", uid);

  const planKey = zcodeLocal.pickPlanKey(live.codingPlanKeys, null);
  store.updateAccount(hit.id, {
    token: live.jwt,
    ...(planKey.plain ? { refreshToken: planKey.plain } : {}),
    meta,
  });
  return { synced: true, uid, accountId: hit.id };
}

async function switchZcodeAccount(accountId, opts) {
  if (switchBusy) return { ok: false, channel: "zcode", message: "另一个切号操作正在进行中，请稍候" };
  switchBusy = true;
  try {
    return await doSwitch(accountId, opts || {});
  } finally {
    switchBusy = false;
  }
}

async function doSwitch(accountId, opts) {
  const acc = store.getAccount(accountId);
  if (!acc) throw new Error("账号不存在");
  if (acc.channel !== "zcode") return { ok: false, channel: acc.channel, message: "不是 zcode 渠道账号" };


  const target = zcodeLocal.readSwitchSnapshot(acc);
  if (!target) {
    return {
      ok: false,
      channel: "zcode",
      message: "该账号没有切号快照（缺少 oauth 凭据组），仅支持反代调用。请用「从本机软件导入」或「OAuth 登录」补全快照后再切号。",
    };
  }


  const p = zcodeLocal.paths();
  if (!fs.existsSync(p.credentials)) {
    return { ok: false, channel: "zcode", message: "未找到本机 ZCode 登录文件（~/.zcode/v2/credentials.json），请先安装并登录一次 ZCode 客户端" };
  }

  const exeFile = zcodeLocal.findZcodeExe();
  if (zcodeLocal.isZcodeRunning()) {
    if (!opts.confirmAck) {
      return {
        ok: true,
        channel: "zcode",
        needConfirm: true,
        probe: {
          channel: "zcode",
          clientName: "ZCode",
          file: p.credentials,
          exe: exeFile,
          running: true,
          relaunch: !!exeFile,
          note: "切号只写登录态：本机指纹与移动端远程连接保持原样不动。要在官方客户端里领周末套餐，请切号后再点该账号的「领取模式」。",
          warning: exeFile
            ? "客户端将被关闭，未保存的内容会丢失；切换完成后自动重新打开。"
            : "客户端将被关闭，未保存的内容会丢失；请稍后手动重新打开。",
        },
        message: exeFile
          ? "ZCode 客户端正在运行，切换需要先关闭它，切换完成后会自动重新打开。未保存的会话请先自行保存。确认关闭客户端并切换吗？"
          : "ZCode 客户端正在运行，切换需要先关闭它（未保存的会话请先自行保存）。确认关闭客户端并切换吗？",
      };
    }
    if (!zcodeLocal.killZcode(8000)) {
      return { ok: false, channel: "zcode", message: "ZCode 客户端未能在 8 秒内退出，已中止切换（未改动任何文件）。请手动关闭客户端后重试。" };
    }
  }


  const sync = syncBackLiveToPool(acc.id);

  const liveRaw = fs.readFileSync(p.credentials, "utf8");
  const liveJson = JSON.parse(liveRaw);
  const backup = backupV2Files();
  let relaunch = false;
  try {

    const beforeHash = sha256(liveRaw);
    const nowRaw = fs.readFileSync(p.credentials, "utf8");
    if (sha256(nowRaw) !== beforeHash) {
      return { ok: false, channel: "zcode", backup, message: "登录文件在切号准备期间被改写，已停止覆盖，请重试" };
    }


    const merged = zcodeLocal.mergeWriteCredentials(target, liveJson);
    zcodeLocal.atomicWriteJson(p.credentials, merged);


    zcodeLocal.alignFamilyDomain(target.provider);
    zcodeLocal.resetPlanCache();

    const verify = zcodeLocal.verifyCredentialsWritten(p.credentials, target, liveJson);
    if (!verify.ok) {
      const restored = rollbackFrom(backup);
      return {
        ok: false,
        channel: "zcode",
        backup,
        message: `写入校验未通过（${verify.message}），已自动回滚到切换前状态${restored.length ? `（恢复 ${restored.join("/")}）` : ""}`,
      };
    }

    const verifySetting = zcodeLocal.verifySettingWritten();
    if (!verifySetting.ok) {
      const restored = rollbackFrom(backup);
      return {
        ok: false,
        channel: "zcode",
        backup,
        message: `配置校验未通过（${verifySetting.message}），已自动回滚到切换前状态${restored.length ? `（恢复 ${restored.join("/")}）` : ""}`,
      };
    }


    const rel = zcodeLocal.launchZcode(exeFile || undefined);
    relaunch = !!rel.ok;


    try {
      const liveRelay = Object.entries(merged).find(([k]) => k === "web-remote-control:external-relay:pass_hash");
      const meta = typeof acc.meta === "string" ? (() => { try { return JSON.parse(acc.meta); } catch { return {}; } })() : { ...(acc.meta || {}) };
      if (liveRelay && meta.sw && !zcodeLocal.unseal(meta.sw.relayPassHash)) {
        meta.sw.relayPassHash = zcodeLocal.seal(String(liveRelay[1] || ""));
        store.updateAccount(acc.id, { meta });
      }
    } catch {   }

    return {
      ok: true,
      channel: "zcode",
      file: p.credentials,
      backup,
      probe: {
        relayKept: true,
        projectsKept: true,
        syncBack: !!sync.synced,
      },
      relaunched: relaunch,
      message: `已把「${acc.name || acc.uid}」写为本机 ZCode 当前登录态，本机指纹与移动端远程连接保持原样，所有项目与历史会话已共用保留（${relaunch ? "客户端已重启" : "请手动启动 ZCode 客户端"}）${sync.synced ? `；原登录账号的最新凭据已回存号池` : ""}。要在官方客户端里领周末套餐，请点该账号的「领取模式」`,
    };
  } catch (e) {

    try {
      rollbackFrom(backup);
    } catch {   }
    return { ok: false, channel: "zcode", backup, message: `切号失败：${(e && e.message) || e}（已回滚）` };
  }
}


function rollbackLatest() {
  const root = backupRoot();
  const dirs = fs
    .readdirSync(root)
    .filter((n) => /^\d+$/.test(n))
    .sort();
  if (!dirs.length) return { ok: false, message: "没有可回滚的切号备份" };
  if (zcodeLocal.isZcodeRunning()) {
    return { ok: false, message: "ZCode 客户端正在运行，请先关闭客户端再回滚" };
  }
  const latest = path.join(root, dirs[dirs.length - 1]);
  const restored = rollbackFrom(latest);
  if (!restored.length) return { ok: false, message: "最近一次备份里没有可恢复的文件" };
  return { ok: true, file: latest, message: `已从 ${new Date(Number(dirs[dirs.length - 1])).toLocaleString("zh-CN")} 的备份恢复：${restored.join(" / ")}` };
}

function deviceStatus() {
  const midState = zcodeLocal.remoteMidState();
  const liveMid = midState.liveMid;
  const live = zcodeLocal.readLive();
  const liveUid = live ? zcodeLocal.uidFromJwt(live.jwt) || (live.codingPlanKeys[0] && live.codingPlanKeys[0].uid) || "" : "";
  const accounts = store.listAccounts("zcode");
  const ownerByMid = new Map();
  const rows = [];
  for (const a of accounts) {
    const meta = typeof a.meta === "string" ? (() => { try { return JSON.parse(a.meta); } catch { return {}; } })() : a.meta || {};
    const mid = String(meta.deviceMid || "");
    const isLive = !!liveUid && a.uid === liveUid;
    const row = {
      id: a.id,
      name: a.name || "",
      uid: a.uid || "",
      deviceMid: mid,
      short: mid ? mid.slice(0, 8) : "（无）",
      isLive,
      conflictWith: [],
      liveShared: false,
      burnedLikely: false,
    };
    if (mid) {
      if (ownerByMid.has(mid)) {
        const firstIdx = ownerByMid.get(mid);
        row.conflictWith.push(firstIdx);
        if (!rows[firstIdx].conflictWith.includes(rows.length)) rows[firstIdx].conflictWith.push(rows.length);
      } else {
        ownerByMid.set(mid, rows.length);
      }
    }
    rows.push(row);
  }
  for (const row of rows) {

    row.liveShared = !!liveMid && row.deviceMid === liveMid && !row.isLive;
    if (row.liveShared) row.burnedLikely = true;

    if (row.conflictWith.length) row.burnedLikely = true;
  }
  return {
    ok: true,
    liveMid,

    anchorMid: midState.anchorMid,
    anchorSavedAt: midState.anchorSavedAt,
    claimMode: midState.claimMode,
    rows,
  };
}

function repairDeviceMid(opts) {
  const all = !!(opts && opts.all);
  const st = deviceStatus();
  const used = new Set(st.rows.map((r) => r.deviceMid).filter(Boolean));
  if (st.liveMid) used.add(st.liveMid);
  let repaired = 0;
  for (const row of st.rows) {
    const derived = !!row.uid && row.deviceMid === zcodeLocal.derivedDeviceMid(row.uid);
    const need = !row.deviceMid || row.conflictWith.length > 0 || row.burnedLikely || (all && derived && !row.isLive);
    if (!need) continue;
    let fresh = crypto.randomUUID();
    while (used.has(fresh)) fresh = crypto.randomUUID();
    used.add(fresh);
    try {
      const acc = store.getAccount(row.id);
      if (!acc) continue;
      const meta = typeof acc.meta === "string" ? (() => { try { return JSON.parse(acc.meta); } catch { return {}; } })() : { ...(acc.meta || {}) };
      meta.deviceMid = fresh;
      store.updateAccount(row.id, { meta });
      repaired++;
    } catch {   }
  }
  const finalSt = deviceStatus();
  return { ok: true, repaired, rows: finalSt.rows, liveMid: finalSt.liveMid };
}


function backupAnchorMidQuiet() {
  try {
    Promise.resolve(require("./poolsync.cjs").backupAnchorMid()).catch(() => {});
  } catch {   }
}

function claimProcessGate(opts, noteText) {
  const exeFile = zcodeLocal.findZcodeExe();
  if (zcodeLocal.isZcodeRunning()) {
    if (!opts || !opts.confirmAck) {
      return {
        needConfirm: true,
        probe: {
          channel: "zcode",
          clientName: "ZCode",
          file: zcodeLocal.paths().credentials,
          exe: exeFile,
          running: true,
          relaunch: !!exeFile,
          note: noteText,
          warning: exeFile
            ? "客户端将被关闭，未保存的内容会丢失；完成后自动重新打开。"
            : "客户端将被关闭，未保存的内容会丢失；请稍后手动重新打开。",
        },
      };
    }
    if (!zcodeLocal.killZcode(8000)) {
      return { fail: "ZCode 客户端未能在 8 秒内退出，已中止（未改动任何文件）。请手动关闭客户端后重试。" };
    }
  }
  return { exeFile };
}

async function enterClaimMode(accountId, opts) {
  const acc = store.getAccount(String(accountId || ""));
  if (!acc) return { ok: false, channel: "zcode", message: "账号不存在" };
  if (acc.channel !== "zcode") return { ok: false, channel: acc.channel, message: "不是 zcode 渠道账号" };
  const meta = typeof acc.meta === "string" ? (() => { try { return JSON.parse(acc.meta || "{}"); } catch { return {}; } })() : acc.meta || {};
  const mid = String(meta.deviceMid || "");
  if (!mid) {
    return { ok: false, channel: "zcode", message: "该账号还没有专属设备指纹，请先到「指纹诊断」为它重派一枚后再试" };
  }


  const anchor = zcodeLocal.getOrCreateAnchor();
  if (!anchor.remoteMid) {
    const liveMid = liveDeviceMid();
    if (!liveMid) return { ok: false, channel: "zcode", message: "本机 telemetry-state.json 没有 deviceMid，无法锚定本机指纹" };
    anchor.remoteMid = liveMid;
    anchor.remoteMidSavedAt = Date.now();
    zcodeLocal.saveAnchor(anchor);
  }

  const gate = claimProcessGate(opts, `本机指纹将临时换成「${acc.name || acc.uid}」的专属指纹（仅在官方客户端领取周末套餐用），领取期间手机远程连接不可用；领完回到号池页点「恢复本机指纹」即恢复。`);
  if (gate.needConfirm) {
    return {
      ok: true,
      channel: "zcode",
      needConfirm: true,
      probe: gate.probe,
      message: "ZCode 客户端正在运行，进入领取模式需要先关闭它（写完自动重新打开）。确认吗？",
    };
  }
  if (gate.fail) return { ok: false, channel: "zcode", message: gate.fail };

  if (liveDeviceMid() === mid) {
    return { ok: true, channel: "zcode", unchanged: true, to: mid, anchorMid: anchor.remoteMid, relaunched: false, message: "本机指纹已是该账号的专属指纹，无需变更（客户端未重启）" };
  }
  const r = zcodeLocal.applyDeviceMid({ deviceMid: mid, accountId: acc.id });
  if (!r.ok) return { ok: false, channel: "zcode", message: `领取指纹写入失败：${r.message}` };
  const rel = zcodeLocal.launchZcode(gate.exeFile || undefined);
  backupAnchorMidQuiet();
  return {
    ok: true,
    channel: "zcode",
    from: r.from,
    to: r.to,
    anchorMid: anchor.remoteMid,
    relaunched: !!rel.ok,
    message: `已进入领取模式：本机指纹换成「${acc.name || acc.uid}」的专属指纹，客户端${rel.ok ? "已重启" : "请手动启动"}。请在客户端完成周末套餐领取（人工滑块），然后回号池页点「恢复本机指纹」——期间手机远程不可用。`,
  };
}

async function restoreRemoteMid(opts) {
  const anchor = zcodeLocal.getOrCreateAnchor();
  const target = String(anchor.remoteMid || "");
  if (!target) return { ok: false, channel: "zcode", message: "还没有本机锚定指纹可恢复（从未锚定过）" };
  if (liveDeviceMid() === target) {
    return { ok: true, channel: "zcode", unchanged: true, anchorMid: target, relaunched: false, message: "本机指纹已是锚定值，无需恢复" };
  }

  const gate = claimProcessGate(opts, "本机指纹将恢复为锚定值，手机远程连接随之恢复；客户端需要先关闭并重新打开。");
  if (gate.needConfirm) {
    return {
      ok: true,
      channel: "zcode",
      needConfirm: true,
      probe: gate.probe,
      message: "ZCode 客户端正在运行，恢复本机指纹需要先关闭它（写完自动重新打开）。确认吗？",
    };
  }
  if (gate.fail) return { ok: false, channel: "zcode", message: gate.fail };

  const r = zcodeLocal.restoreRemoteMid();
  if (!r.ok) return { ok: false, channel: "zcode", message: r.message || "本机指纹恢复失败" };
  const rel = zcodeLocal.launchZcode(gate.exeFile || undefined);
  backupAnchorMidQuiet();
  return {
    ok: true,
    channel: "zcode",
    from: r.from,
    to: target,
    anchorMid: target,
    relaunched: !!rel.ok,
    message: `已恢复本机锚定指纹（${target.slice(0, 8)}…），客户端${rel.ok ? "已重启" : "请手动启动"}。手机远程连接回到锚定状态。`,
  };
}

function zcodeIdeStatus() {
  try {
    const live = zcodeLocal.readLive();
    const p = zcodeLocal.paths();
    return {
      installed: fs.existsSync(p.credentials),
      file: p.credentials,
      uid: live ? zcodeLocal.uidFromJwt(live.jwt) || (live.codingPlanKeys[0] && live.codingPlanKeys[0].uid) || "" : "",
      newGen: zcodeLocal.isNewGen(),
    };
  } catch {
    return { installed: false, file: "", uid: "", newGen: false };
  }
}

module.exports = { switchZcodeAccount, rollbackLatest, zcodeIdeStatus, syncBackLiveToPool, backupV2Files, rollbackFrom, backupRoot, deviceStatus, repairDeviceMid, enterClaimMode, restoreRemoteMid };
