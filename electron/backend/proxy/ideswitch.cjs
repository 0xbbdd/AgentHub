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
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const store = require("./store.cjs");
const discovery = require("./discovery.cjs");
const util = require("./util.cjs");
const adapters = require("./adapters.cjs");
const raccoonAuth = require("./raccoonAuth.cjs");
const raccoonClient = require("./raccoonClient.cjs");
const zcodeSwitch = require("./zcodeSwitch.cjs");
const zcodeLocal = require("./zcodeLocal.cjs");
const wbClient = require("./wbClient.cjs");
const { roamingAppData } = require("../platform-paths.cjs");
const hostPlatform = require("../platform/index.cjs");
const wbCrypto = require("./wbCrypto.cjs");


const WB_AUTH_FILES = {
  workbuddy: "workbuddy-desktop.info",
  workbuddy_ai: "workbuddy-desktop-ai.info",
};

const WB_ROOT_KEYS = ["account", "auth", "accounts", "allAccounts"];

function wbAuthFile(channel) {
  const name = WB_AUTH_FILES[channel];
  return name ? path.join(discovery.wbAuthDir(), name) : "";
}

const RACCOON_AUTH_KEYS = raccoonAuth.AUTH_KEYS;
function raccoonAuthFile() {
  return raccoonAuth.authFile();
}


function getRaccoonDeviceIdentity(acc) {
  const meta = (acc && acc.meta) || {};
  if (meta.deviceId && typeof meta.deviceId === "string" && meta.deviceId.trim()) {
    return meta.deviceId.trim();
  }
  const seed = crypto.createHash("sha256").update(`agenthub:raccoon:${(acc && (acc.uid || acc.id)) || "anon"}`).digest("hex");
  return `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-a${seed.slice(17, 20)}-${seed.slice(20, 32)}`;
}

function writeRaccoonDeviceIdentity(deviceId) {
  if (!deviceId) return false;
  const userDataDir = path.join(roamingAppData(), "office-raccoon");
  try { fs.mkdirSync(userDataDir, { recursive: true }); } catch {}
  const targetFile = path.join(userDataDir, "desktop-device-identity.json");
  const payload = {
    schemaVersion: 1,
    clientDeviceId: String(deviceId).trim(),
    createdAt: new Date().toISOString(),
  };
  const tmp = `${targetFile}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, targetFile);
    return true;
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    return false;
  }
}

function cleanRaccoonRendererState() {
  const userDataDir = path.join(roamingAppData(), "office-raccoon");
  if (!fs.existsSync(userDataDir)) return;


  const networkDir = path.join(userDataDir, "Network");
  if (fs.existsSync(networkDir)) {
    for (const f of ["Cookies", "Cookies-journal", "Network Persistent State"]) {
      try {
        fs.rmSync(path.join(networkDir, f), { force: true });
      } catch {}
    }
  }


  const sessionDir = path.join(userDataDir, "Session Storage");
  if (fs.existsSync(sessionDir)) {
    try {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    } catch {}
  }


  const localDir = path.join(userDataDir, "Local Storage");
  if (fs.existsSync(localDir)) {
    try {
      fs.rmSync(localDir, { recursive: true, force: true });
    } catch {}
  }


  const relayDir = path.join(userDataDir, "mobile-relay");
  if (fs.existsSync(relayDir)) {
    try {
      fs.rmSync(relayDir, { recursive: true, force: true });
    } catch {}
  }


  const idbDir = path.join(userDataDir, "IndexedDB");
  if (fs.existsSync(idbDir)) {
    try {
      fs.rmSync(idbDir, { recursive: true, force: true });
    } catch {}
  }


  for (const dirName of ["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache"]) {
    const d = path.join(userDataDir, dirName);
    if (fs.existsSync(d)) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }
}

async function switchRaccoonAccount(acc, opts) {
  opts = opts || {};
  const file = raccoonAuthFile();
  const secrets = store.accountSecrets(acc);
  if (!secrets.token) throw new Error("该账号没有凭据");

  const run = raccoonClient.isRaccoonRunning();
  let relaunchExe = "";
  if (run.running) {
    if (!opts.confirmAck) {

      return {
        ok: true,
        channel: acc.channel,
        needConfirm: true,
        probe: run,
        message: `小浣熊${run.main ? "客户端" : "后台运行时"}正在运行：它内存里持有当前登录态，运行期间会把旧凭据回写覆盖（实测掉登录根因），切换前需要先关闭它${run.acp ? "；若有正在进行的会话请先保存" : ""}。确认关闭并切换吗？`,
      };
    }

    if (run.main) relaunchExe = raccoonClient.findRaccoonExe();
    if (!raccoonClient.killRaccoon(8000)) {
      return { ok: false, channel: acc.channel, message: "小浣熊客户端未能在 8 秒内退出，已中止切换（未改动任何文件）。请手动关闭客户端后重试。" };
    }
  }


  let raw = "";
  let json = {};
  let exist = false;
  try {
    exist = fs.existsSync(file);
    if (exist) {
      raw = fs.readFileSync(file, "utf8");
      json = JSON.parse(raw);
    }
  } catch (e) {
    return { ok: false, channel: acc.channel, message: `登录文件解析失败：${(e && e.message) || e}` };
  }
  if (exist && (!json || typeof json !== "object" || Array.isArray(json))) {
    return { ok: false, channel: acc.channel, message: "登录文件结构异常（非对象），已停止覆盖" };
  }

  if (exist && json && json.access_token) {
    try {
      const currentUid = raccoonAuth.tokenUid(json.access_token);
      const raccoonAccounts = store.listAccounts("raccoon");

      const oldAcc = raccoonAccounts.find((a) => {
        if (a.id === acc.id) return false;
        if (currentUid && a.uid && String(a.uid).toLowerCase() === String(currentUid).toLowerCase()) return true;
        const s = store.accountSecrets(a);
        return (s.token && s.token === json.access_token) || (s.refreshToken && s.refreshToken === json.refresh_token);
      });
      if (oldAcc) {
        const oldSecrets = store.accountSecrets(oldAcc);
        const hasNewToken = json.access_token && json.access_token !== oldSecrets.token;
        const hasNewRefresh = json.refresh_token && json.refresh_token !== oldSecrets.refreshToken;
        if (hasNewToken || hasNewRefresh) {
          store.updateAccount(oldAcc.id, {
            token: json.access_token,
            ...(json.refresh_token ? { refreshToken: json.refresh_token } : {}),
            status: "online",
            coolUntil: 0,
            coolReason: "",
          });
          store.clearError(oldAcc.id);
        }
      }
    } catch {   }
  }

  const beforeHash = exist ? sha256(raw) : "";


  let backup = "";
  if (exist) {
    backup = `${file}.bak-${Date.now()}`;
    try {
      fs.copyFileSync(file, backup);
    } catch (e) {
      return { ok: false, channel: acc.channel, message: `创建登录文件备份失败：${(e && e.message) || e}，已停止覆盖` };
    }
  }


  const workspacesFile = path.join(path.dirname(file), "workspaces.json");
  let workspacesBackup = "";
  if (fs.existsSync(workspacesFile)) {
    try {
      workspacesBackup = `${workspacesFile}.bak-${Date.now()}`;
      fs.copyFileSync(workspacesFile, workspacesBackup);
    } catch {}
  }


  try {
    const dir = path.dirname(file);
    const base = path.basename(file) + ".bak-";
    const olds = fs.readdirSync(dir).filter((n) => n.startsWith(base)).sort();
    for (const n of olds.slice(0, Math.max(0, olds.length - 5))) fs.rmSync(path.join(dir, n), { force: true });
  } catch {   }


  if (exist) {
    let nowRaw;
    try {
      nowRaw = fs.readFileSync(file, "utf8");
    } catch (e) {
      return { ok: false, channel: acc.channel, message: `读取登录文件失败：${(e && e.message) || e}` };
    }
    if (sha256(nowRaw) !== beforeHash) {
      return { ok: false, channel: acc.channel, message: "登录信息在切号期间被官方客户端更新，已停止覆盖，请稍后重试" };
    }
  }

  const merged = { ...json, access_token: secrets.token };
  if (secrets.refreshToken) merged.refresh_token = secrets.refreshToken;
  const identity = resultOfficeIdentity(acc);
  if (identity) merged.office_identity = identity;
  else merged.office_identity = "";


  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {   }
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {   }
    return { ok: false, channel: acc.channel, message: `写入登录文件失败：${(e && e.message) || e}` };
  }

  const verify = verifyRaccoonWritten(file, secrets.token, Object.keys(json));
  if (!verify.ok) {
    try {
      if (exist && backup) fs.copyFileSync(backup, file);
      else fs.rmSync(file, { force: true });
    } catch {   }
    return { ok: false, channel: acc.channel, backup, file, message: `写入校验未通过（${verify.message}），已自动回滚到切换前状态` };
  }


  if (workspacesBackup && !fs.existsSync(workspacesFile)) {
    try { fs.copyFileSync(workspacesBackup, workspacesFile); } catch {}
  }


  cleanRaccoonRendererState();


  const targetDeviceId = getRaccoonDeviceIdentity(acc);
  writeRaccoonDeviceIdentity(targetDeviceId);


  try {
    if (typeof discovery.bindRaccoonDevice === "function") {
      await discovery.bindRaccoonDevice(secrets.token, targetDeviceId).catch(() => {});
    }
  } catch {}


  store.updateAccount(acc.id, { status: "online", coolUntil: 0, coolReason: "" });
  store.clearError(acc.id);


  const rel = relaunchExe ? raccoonClient.launchRaccoon(relaunchExe) : { ok: false };

  const label = acc.name || acc.uid || acc.id;
  const rebuilt = exist ? "" : "（原登录文件缺失，已按号池凭据重建）";
  const restart = rel.ok
    ? "客户端已重新启动，稍候即为新账号登录态。"
    : "请打开小浣熊客户端使用新账号。";
  const warn = "换号请再用本功能切换，切勿在客户端里点「退出登录」——那会向服务端吊销凭据，号池中该账号也会一并失效。";
  return {
    ok: true,
    channel: acc.channel,
    file,
    backup,
    relaunched: !!rel.ok,
    message: `已把「${label}」写为「商汤小浣熊」本地登录态${rebuilt}。${restart}${warn}${backup ? `原文件已备份：${path.basename(backup)}` : ""}`,
  };
}


function resultOfficeIdentity(acc) {
  const meta = (acc && acc.meta) || {};
  return String(meta.officeIdentity || "").trim();
}


function verifyRaccoonWritten(file, token, beforeKeys) {
  let json;
  try {
    json = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return { ok: false, message: `回读解析失败 ${(e && e.message) || e}` };
  }
  if (String(json.access_token || "") !== String(token)) return { ok: false, message: "access_token 与写入值不一致" };
  const missing = (beforeKeys || RACCOON_AUTH_KEYS).filter((k) => !(k in json));
  if (missing.length) return { ok: false, message: `原有根键丢失：${missing.join(" / ")}` };
  return { ok: true, message: "" };
}


function hasEncryptedWrapper(node, depth = 0) {
  if (!node || typeof node !== "object" || depth > 6) return false;
  if (Object.prototype.hasOwnProperty.call(node, "$wbEncrypted")) return true;
  return Object.values(node).some((v) => (v && typeof v === "object" ? hasEncryptedWrapper(v, depth + 1) : false));
}

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function mergeAuthFields(json, account, secrets) {
  const out = { ...json };

  if ("accessToken" in out || !("access_token" in out)) out.accessToken = secrets.token;
  if ("access_token" in out) out.access_token = secrets.token;
  if ("refreshToken" in out || !("refresh_token" in out)) out.refreshToken = secrets.refreshToken || "";
  if ("refresh_token" in out) out.refresh_token = secrets.refreshToken || "";
  if (account.uid) {
    if ("uid" in out || !("userId" in out)) out.uid = account.uid;
    if ("userId" in out) out.userId = account.uid;
  }
  if (account.name) {
    if ("nickname" in out) out.nickname = account.name;
    if ("displayName" in out) out.displayName = account.name;
  }
  if (account.expiresAt) {
    if ("expiresAtMs" in out) out.expiresAtMs = account.expiresAt;
    if ("expiresAt" in out) out.expiresAt = account.expiresAt;
  }

  if (out.auth && typeof out.auth === "object") {
    out.auth = {
      ...out.auth,
      accessToken: secrets.token,
      ...(secrets.refreshToken ? { refreshToken: secrets.refreshToken } : {}),
      ...(account.tokenType ? { tokenType: account.tokenType } : {}),
      ...(account.expiresAt ? { expiresAt: account.expiresAt } : {}),
      lastRefreshTime: Date.now(),
    };
  }
  if (out.account && typeof out.account === "object" && account.uid) {
    out.account = {
      ...out.account,
      uid: account.uid,
      ...(account.name ? { nickname: account.name } : {}),
      ...(account.uin ? { uin: account.uin } : {}),
    };
  }

  for (const key of ["accounts", "allAccounts"]) {
    const list = out[key];
    if (!list || typeof list !== "object") continue;
    const next = { ...list };
    for (const [k, v] of Object.entries(next)) {
      if (v && typeof v === "object" && (!account.uid || !v.uid || v.uid === account.uid)) {
        next[k] = { ...v, ...(account.uid ? { uid: account.uid } : {}), ...(account.name ? { nickname: account.name } : {}) };
      }
    }
    out[key] = next;
  }
  return out;
}

function mergeAuthFieldsEncrypted(json, account, secrets) {

  const wasWrapped = {
    authAccess: wbCrypto.isEncryptedWrapper(json.auth && json.auth.accessToken),
    authRefresh: wbCrypto.isEncryptedWrapper(json.auth && json.auth.refreshToken),
    accountNick: wbCrypto.isEncryptedWrapper(json.account && json.account.nickname),
    listNick: new Set(),
  };
  for (const listKey of ["accounts", "allAccounts"]) {
    const list = json[listKey];
    if (!list || typeof list !== "object") continue;
    Object.keys(list).forEach((k, i) => {
      if (wbCrypto.isEncryptedWrapper(list[k] && list[k].nickname)) wasWrapped.listNick.add(`${listKey}:${k}`);
    });
  }

  const merged = mergeAuthFields(json, account, secrets);


  delete merged.accessToken;
  delete merged.access_token;
  delete merged.refreshToken;
  delete merged.refresh_token;
  delete merged.uid;
  delete merged.userId;


  const seal = (container, key, plainText, force) => {
    if (!force || !container) return;
    if (typeof plainText === "string" && plainText) container[key] = wbCrypto.encryptField(plainText);
  };
  if (merged.auth && typeof merged.auth === "object") {
    seal(merged.auth, "accessToken", secrets.token, wasWrapped.authAccess);
    seal(merged.auth, "refreshToken", secrets.refreshToken || "", wasWrapped.authRefresh);
  }
  if (account.name) {
    seal(merged.account, "nickname", account.name, wasWrapped.accountNick);
    for (const listKey of ["accounts", "allAccounts"]) {
      const list = merged[listKey];
      if (!list || typeof list !== "object") continue;
      for (const [k, v] of Object.entries(list)) {
        if (v && typeof v === "object" && wasWrapped.listNick.has(`${listKey}:${k}`)) {
          v.nickname = wbCrypto.encryptField(account.name);
        }
      }
    }
  }
  return merged;
}

function safeSyncDirIncremental(src, dest) {
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dest, { recursive: true });
  let copied = 0;
  try {
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);
      if (entry.isDirectory()) {
        copied += safeSyncDirIncremental(srcPath, destPath);
      } else if (entry.isFile()) {
        if (!fs.existsSync(destPath)) {
          try {
            fs.copyFileSync(srcPath, destPath);
            copied++;
          } catch {}
        }
      }
    }
  } catch {}
  return copied;
}

function wbDataDir() {
  const dirs = [];
  if (process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, "CodeBuddyExtension", "Data"));
  }
  if (hostPlatform.isMac()) {
    dirs.push(path.join(os.homedir(), "Library", "Application Support", "CodeBuddyExtension", "Data"));
  }
  if (hostPlatform.isLinux()) {
    if (process.env.XDG_DATA_HOME) dirs.push(path.join(process.env.XDG_DATA_HOME, "CodeBuddyExtension", "Data"));
    dirs.push(path.join(os.homedir(), ".local", "share", "CodeBuddyExtension", "Data"));
    if (process.env.XDG_CONFIG_HOME) dirs.push(path.join(process.env.XDG_CONFIG_HOME, "CodeBuddyExtension", "Data"));
    dirs.push(path.join(os.homedir(), ".config", "CodeBuddyExtension", "Data"));
  }
  dirs.push(path.join(os.homedir(), "AppData", "Local", "CodeBuddyExtension", "Data"));
  for (const d of dirs) {
    try {
      if (fs.existsSync(d)) return d;
    } catch {}
  }
  return dirs[0];
}

function syncWorkBuddySessions(targetUid, currentUid) {
  if (!targetUid) return { synced: false, count: 0 };
  const base = wbDataDir();
  if (!fs.existsSync(base)) return { synced: false, count: 0 };

  const targetIdeDir = path.join(base, targetUid, "CodeBuddyIDE");


  let sourceIdeDir = "";
  if (currentUid && currentUid !== targetUid) {
    const cand = path.join(base, currentUid, "CodeBuddyIDE");
    if (fs.existsSync(cand)) sourceIdeDir = cand;
  }
  if (!sourceIdeDir) {
    let maxFiles = 0;
    try {
      const dirs = fs.readdirSync(base);
      for (const d of dirs) {
        if (d === targetUid || d === "Public" || d === "default") continue;
        const ideDir = path.join(base, d, "CodeBuddyIDE");
        if (fs.existsSync(ideDir)) {
          let count = 0;
          try {
            for (const sub of ["plan-task", "genie-cache"]) {
              const sp = path.join(ideDir, sub);
              if (fs.existsSync(sp)) count += fs.readdirSync(sp).length;
            }
          } catch {}
          if (count > maxFiles) {
            maxFiles = count;
            sourceIdeDir = ideDir;
          }
        }
      }
    } catch {}
  }

  if (!sourceIdeDir || sourceIdeDir === targetIdeDir) return { synced: false, count: 0 };


  let totalCopied = 0;
  try {
    for (const sub of ["plan-task", "genie-cache"]) {
      const s = path.join(sourceIdeDir, sub);
      const d = path.join(targetIdeDir, sub);
      if (fs.existsSync(s)) {
        totalCopied += safeSyncDirIncremental(s, d);
      }
    }
    return { synced: true, count: totalCopied, sourceUid: path.basename(path.dirname(sourceIdeDir)) };
  } catch (e) {
    return { synced: false, count: totalCopied, error: String(e) };
  }
}


const TRAE_UNSUPPORTED =
  "Trae 本地登录态为 ByteCrypto 加密信封（绑定设备密钥），无官方密钥无法构造合法信封，暂不支持直接写回；请在 Trae SOLO CN 客户端内重新登录该账号。号池侧对话转发不受影响。";


const CLIENT_LABELS = { workbuddy: "WorkBuddy CN", workbuddy_ai: "WorkBuddy AI", raccoon: "商汤小浣熊", zcode: "ZCode" };

function confirmMessage(probe) {
  if (probe.running) {
    const tail = probe.relaunch ? "切换完成后会自动重新打开" : "关闭后需要你手动打开";
    return `${probe.clientName} 正在运行，切换需要先关闭它，${tail}。未保存的内容请先保存。确认继续吗？`;
  }
  return `${probe.clientName} 当前未运行。将把该账号写为其登录态，原有项目与历史记录保持不变。确认继续吗？`;
}


function probeResult(probe) {
  if (probe.running) {
    probe.warning = probe.relaunch
      ? "客户端将被关闭，未保存的内容会丢失；切换完成后自动重新打开。"
      : "客户端将被关闭，未保存的内容会丢失；请稍后手动重新打开。";
  }
  return { supported: true, probe, message: confirmMessage(probe) };
}

function precheckSwitch(acc) {
  const channel = acc.channel;
  const probe = {
    channel,
    clientName: CLIENT_LABELS[channel] || channel,
    file: "",
    exe: "",
    running: false,
    relaunch: false,
    note: "",
    warning: "",
  };
  if (channel === "trae") return { supported: false, reason: TRAE_UNSUPPORTED };

  if (channel === "zcode") {

    if (!zcodeLocal.readSwitchSnapshot(acc)) {
      return { supported: false, reason: "该账号没有切号快照（缺少 oauth 凭据组），仅支持反代调用。请用「从本机软件导入」或「OAuth 登录」补全快照后再切号。" };
    }
    const p = zcodeLocal.paths();
    if (!fs.existsSync(p.credentials)) {
      return { supported: false, reason: "未找到本机 ZCode 登录文件（~/.zcode/v2/credentials.json），请先安装并登录一次 ZCode 客户端" };
    }
    probe.file = p.credentials;
    probe.running = zcodeLocal.isZcodeRunning();
    probe.exe = zcodeLocal.findZcodeExe();
    probe.relaunch = probe.running && !!probe.exe;
    probe.note = "切换后移动端远程连接地址保持不变，设备指纹同步换为该账号专属指纹（保障周末套餐领取资格）。";
    return probeResult(probe);
  }

  if (channel === "raccoon") {

    probe.file = raccoonAuthFile();
    const secrets = store.accountSecrets(acc);
    if (!secrets.token) return { supported: false, reason: "该账号没有凭据，无法写回本地客户端" };
    const run = raccoonClient.isRaccoonRunning();
    probe.running = !!run.running;
    probe.exe = raccoonClient.findRaccoonExe();

    probe.relaunch = probe.running && !!run.main && !!probe.exe;
    probe.note = "切勿在客户端里点「退出登录」——那会向服务端吊销凭据，号池中该账号也会一并失效；换号请继续用本功能。";
    return probeResult(probe);
  }


  const file = wbAuthFile(channel);
  if (!file) return { supported: false, reason: `渠道 ${channel} 不支持写回本地客户端` };
  const exist = fs.existsSync(file);
  const exe = wbClient.findWorkbuddyExe(channel);

  if (!exist && !exe && !fs.existsSync(path.dirname(file))) {
    return { supported: false, reason: "未检测到本机安装了对应客户端（未找到程序且未找到配置目录）" };
  }
  let json = {};
  if (exist) {
    try {
      json = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      return { supported: false, reason: `登录文件解析失败：${(e && e.message) || e}` };
    }
  }

  if (exist && hasEncryptedWrapper(json) && !wbCrypto.protectorKey()) {
    return {
      supported: false,
      reason: "当前登录文件包含官方加密字段（$wbEncrypted），但本机客户端加密方案已变更（保护密钥失效），已停止覆盖以避免破坏登录状态。请升级客户端后在客户端内手动切换账号，或联系号池工具更新密钥。",
    };
  }
  if (!store.accountSecrets(acc).token) return { supported: false, reason: "该账号没有凭据，无法写回本地客户端" };
  probe.file = file;
  probe.running = wbClient.isWorkbuddyRunning(channel).running;
  probe.exe = exe;

  if (probe.running && !probe.exe) {
    return {
      supported: false,
      reason: `${probe.clientName} 正在运行，但未能定位到它的可执行文件。为避免关闭后无法重新打开，已停止本次切换（未改动任何文件）；请手动关闭客户端后重试。`,
    };
  }
  probe.relaunch = probe.running;
  probe.note = exist ? "原登录文件自动备份、可回滚；所有项目与历史会话跨账号共用保留。" : "原登录文件未找到，将按号池凭据初始化重建登录态。";
  return probeResult(probe);
}

async function switchIdeAccount(accountId, opts) {
  opts = opts || {};
  const acc = store.getAccount(accountId);
  if (!acc) throw new Error("账号不存在");
  if (!opts.confirmAck) {
    const pre = precheckSwitch(acc);
    if (!pre.supported) return { ok: false, channel: acc.channel, message: pre.reason };

    return { ok: true, channel: acc.channel, needConfirm: true, probe: pre.probe, message: pre.message };
  }

  if (acc.channel === "zcode") return zcodeSwitch.switchZcodeAccount(accountId, opts);

  if (acc.channel === "raccoon") return await switchRaccoonAccount(acc, opts);
  if (acc.channel === "trae") return { ok: false, channel: acc.channel, message: TRAE_UNSUPPORTED };
  return switchWorkbuddyAccount(acc, opts);
}

function switchWorkbuddyAccount(acc, opts) {
  const file = wbAuthFile(acc.channel);
  if (!file) return { ok: false, channel: acc.channel, message: `渠道 ${acc.channel} 不支持写回本地客户端` };
  const secrets = store.accountSecrets(acc);
  if (!secrets.token) throw new Error("该账号没有凭据");

  return wbProbeThenSwitch(acc, opts, secrets, file);
}


async function wbProbeThenSwitch(acc, opts, secrets, file) {
  const adapter = adapters.get(acc.channel);
  if (adapter && typeof adapter.probeChat === "function") {
    const probe = await adapter
      .probeChat(acc, secrets)
      .catch((e) => ({ ok: false, inconclusive: true, message: String((e && e.message) || e) }));
    if (probe && probe.blocked) {
      return {
        ok: false,
        channel: acc.channel,
        message:
          `该账号已被上游风控拦截（403 request illegal / code 11140）：模型调用被上游整体拒绝，` +
          `与提问内容无关。切到本地客户端后同样用不了，已中止切换（未改动任何文件）。` +
          `请改用其它账号；若仍要用它，请在客户端内重新登录该账号以更换会话后再试。`,
      };
    }
  }
  return wbSwitchWrite(acc, opts, secrets, file);
}

function wbSwitchWrite(acc, opts, secrets, file) {


  const run = wbClient.isWorkbuddyRunning(acc.channel);
  let relaunchExe = "";
  if (run.running) {
    if (!opts.confirmAck) {


      return {
        ok: true,
        channel: acc.channel,
        needConfirm: true,
        message: `${CLIENT_LABELS[acc.channel] || acc.channel} 正在运行，切换需要先关闭它。确认关闭客户端并切换吗？`,
      };
    }
    relaunchExe = wbClient.findWorkbuddyExe(acc.channel);
    if (!relaunchExe) {
      return { ok: false, channel: acc.channel, message: "客户端正在运行但未能定位其可执行文件，为避免关闭后无法重新打开，已中止切换（未改动任何文件）。请手动关闭客户端后重试。" };
    }
    if (!wbClient.killWorkbuddy(acc.channel, 8000)) {
      return { ok: false, channel: acc.channel, message: "客户端未能在 8 秒内退出，已中止切换（未改动任何文件）。请手动关闭客户端后重试。" };
    }
  }


  const exist = fs.existsSync(file);
  let raw = "";
  let json = {};
  if (exist) {
    try {
      raw = fs.readFileSync(file, "utf8");
      json = JSON.parse(raw);
    } catch (e) {
      return { ok: false, channel: acc.channel, message: `登录文件解析失败：${(e && e.message) || e}` };
    }
  } else {
    json = {
      account: { uid: acc.uid, nickname: acc.name || "" },
      auth: { accessToken: secrets.token, refreshToken: secrets.refreshToken || "", lastRefreshTime: Date.now() },
      accounts: {},
      allAccounts: {},
    };
    raw = JSON.stringify(json, null, 2);
  }

  const encrypted = exist && hasEncryptedWrapper(json);
  if (encrypted && !wbCrypto.protectorKey()) {
    return {
      ok: false,
      channel: acc.channel,
      message: "当前登录文件包含官方加密字段（$wbEncrypted），但本机客户端加密方案已变更（保护密钥失效），已停止覆盖以避免破坏登录状态。请升级客户端后在客户端内手动切换账号，或联系号池工具更新密钥。",
    };
  }

  const currentUid = String((json.account && json.account.uid) || (json.auth && json.auth.uid) || "");
  const beforeHash = exist ? sha256(raw) : "";

  let backup = "";
  if (exist) {
    backup = `${file}.bak-${Date.now()}`;
    try {
      fs.copyFileSync(file, backup);
    } catch (e) {
      return { ok: false, channel: acc.channel, message: `创建备份文件失败：${(e && e.message) || e}` };
    }
  }


  try {
    const dir = path.dirname(file);
    const base = path.basename(file) + ".bak-";
    const olds = fs.readdirSync(dir).filter((n) => n.startsWith(base)).sort();
    for (const n of olds.slice(0, Math.max(0, olds.length - 5))) {
      fs.rmSync(path.join(dir, n), { force: true });
    }
  } catch {   }


  if (exist) {
    let nowRaw;
    try {
      nowRaw = fs.readFileSync(file, "utf8");
    } catch (e) {
      return { ok: false, channel: acc.channel, message: `读取登录文件失败：${(e && e.message) || e}` };
    }
    if (sha256(nowRaw) !== beforeHash) {
      return { ok: false, channel: acc.channel, message: "登录信息在切号期间被官方客户端更新，已停止覆盖，请稍后重试" };
    }
  }

  const accountFor = { uid: acc.uid, name: acc.name, expiresAt: acc.expires_at, tokenType: acc.meta && acc.meta.tokenType };
  const merged = encrypted ? mergeAuthFieldsEncrypted(json, accountFor, secrets) : mergeAuthFields(json, accountFor, secrets);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {}


  const tmp = `${file}.tmp.${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {   }
    return { ok: false, channel: acc.channel, message: `写入登录文件失败：${(e && e.message) || e}` };
  }

  const verify = verifyWritten(file, secrets.token, acc.uid, encrypted ? WB_ROOT_KEYS : Object.keys(json));
  if (!verify.ok) {
    try {
      if (exist && backup) fs.copyFileSync(backup, file);
      else fs.rmSync(file, { force: true });
    } catch {   }
    return { ok: false, channel: acc.channel, backup, file, message: `写入校验未通过（${verify.message}），已自动回滚到切换前状态` };
  }


  const syncInfo = syncWorkBuddySessions(acc.uid, currentUid);


  const rel = relaunchExe ? wbClient.launchWorkbuddy(relaunchExe) : { ok: false };

  const label = acc.channel === "workbuddy_ai" ? "WorkBuddy AI" : "WorkBuddy CN";
  const encNote = encrypted ? "（含官方加密字段已同步重封）" : "";
  const rebuiltNote = exist ? "" : "（原登录文件未找到，已按号池凭据初始化创建）";
  const restart = rel.ok
    ? "客户端已重新启动，稍候即为新账号登录态。"
    : relaunchExe
      ? "客户端未能自动重新打开，请手动启动。"
      : "请启动该客户端使用新账号。";
  const backupText = backup ? `原文件已备份：${path.basename(backup)}` : "";
  return {
    ok: true,
    channel: acc.channel,
    file,
    backup,
    relaunched: !!rel.ok,
    message: `已把「${acc.name}」写为${label}本地登录态${rebuiltNote}${encNote}，所有项目与历史会话已共用保留${syncInfo.synced ? `（已增量同步 ${syncInfo.count} 项历史会话）` : ""}。${restart}${backupText}`,
  };
}

function verifyWritten(file, token, uid, beforeKeys) {
  let json;
  try {
    json = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return { ok: false, message: `回读解析失败 ${(e && e.message) || e}` };
  }

  const resolveToken = (v) => (wbCrypto.isEncryptedWrapper(v) ? wbCrypto.decryptField(v) || "" : v);
  const flat = resolveToken(json.accessToken) || json.access_token || "";
  const nested = resolveToken(json.auth && json.auth.accessToken) || "";
  if (flat !== token && nested !== token) return { ok: false, message: "accessToken 与写入值不一致" };
  const missing = (beforeKeys || WB_ROOT_KEYS).filter((k) => !(k in json));
  if (missing.length) return { ok: false, message: `原有根键丢失：${missing.join(" / ")}` };
  if (uid && json.account && json.account.uid && String(json.account.uid) !== String(uid)) {
    return { ok: false, message: "account.uid 与目标账号不一致" };
  }
  return { ok: true, message: "" };
}

function ideSwitchStatus() {
  const out = {
    traeInstalled: false, workbuddyInstalled: false, workbuddyAiInstalled: false, raccoonInstalled: false, zcodeInstalled: false,
    qoderInstalled: false, qoderIntlInstalled: false, lobsterInstalled: false, modelscopeInstalled: false,
    currentUid: "", channels: {},
  };

  try {
    const qoderAuth = require("./qoderAuth.cjs");
    const qDetect = qoderAuth.detectAll();
    const enabled = (id) => store.CHANNELS.some((c) => c.id === id);
    out.qoderInstalled = enabled("qoder") && !!qDetect.qoder;
    out.qoderIntlInstalled = enabled("qoder_intl") && !!qDetect.qoder_intl;
    for (const p of ["qoder", "qoder_intl"]) {
      const paths = qoderAuth.pathsOf(p);
      out.channels[p] = { file: paths ? paths.authFile : "", installed: enabled(p) && !!qDetect[p], uid: "" };
    }
  } catch {   }
  for (const [channel, name] of Object.entries(WB_AUTH_FILES)) {
    const file = path.join(discovery.wbAuthDir(), name);
    let uid = "";
    try {
      const json = JSON.parse(fs.readFileSync(file, "utf8"));
      uid = String((json.account && json.account.uid) || (json.auth && json.auth.uid) || "");
    } catch {   }
    if (channel === "workbuddy") {
      out.workbuddyInstalled = !!uid || fs.existsSync(file);
      out.currentUid = uid;
    } else {
      out.workbuddyAiInstalled = !!uid || fs.existsSync(file);
    }
    out.channels[channel] = { file, installed: fs.existsSync(file), uid };
  }

  try {
    out.traeInstalled = discovery.traeStoragePaths(["TRAE SOLO CN"]).length > 0;
  } catch {   }
  out.channels.trae = { installed: out.traeInstalled, file: "", uid: "" };

  try {
    const rf = raccoonAuthFile();
    const home = path.dirname(path.dirname(rf));
    let ruid = "";
    try {
      const rjson = JSON.parse(fs.readFileSync(rf, "utf8"));
      if (rjson && rjson.access_token) {
        const p = String(rjson.access_token).split(".");
        const payload = p.length >= 2 ? JSON.parse(Buffer.from(p[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) : null;
        ruid = String((payload && (payload.sub || payload.uid || payload.id || payload.iss)) || "");
      }
    } catch {   }
    out.raccoonInstalled = fs.existsSync(rf) || fs.existsSync(home);
    out.channels.raccoon = { file: rf, installed: out.raccoonInstalled, uid: ruid };
  } catch {   }

  try {
    const zs = zcodeSwitch.zcodeIdeStatus();
    out.zcodeInstalled = zs.installed;
    out.channels.zcode = { file: zs.file, installed: zs.installed, uid: zs.uid, newGen: zs.newGen };
  } catch {   }

  try {
    const enabled = store.CHANNELS.some((c) => c.id === "lobster");
    out.lobsterInstalled = enabled;
    out.channels.lobster = { file: "", installed: enabled, uid: "" };
  } catch {   }


  try {
    const enabled = store.CHANNELS.some((c) => c.id === "modelscope");
    out.modelscopeInstalled = enabled;
    out.channels.modelscope = { file: "", installed: enabled, uid: "" };
  } catch {   }
  return out;
}

module.exports = { switchIdeAccount, precheckSwitch, ideSwitchStatus, WB_AUTH_FILES, syncWorkBuddySessions, wbDataDir };
