/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-21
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
const config = require("../config.cjs");
const platform = require("./platform/index.cjs");
const store = require("./store.cjs");
const rules = require("./rules.cjs");
const pool = require("./pool.cjs");
const adapters = require("./adapters.cjs");
const provider = require("./provider.cjs");
const discovery = require("./discovery.cjs");
const credits = require("./credits.cjs");
const server = require("./server.cjs");
const events = require("./events.cjs");
const util = require("./util.cjs");
const ideswitch = require("./ideswitch.cjs");
const poolsync = require("./poolsync.cjs");
const poolsched = require("./poolsched.cjs");
const ccswitch = require("./ccswitch.cjs");
const oplog = require("./oplog.cjs");

const netproxy = require("./netproxy.cjs");
const xlsx = require("./xlsx.cjs");
const zcodeLocal = require("./zcodeLocal.cjs");
const zip = require("../zip.cjs");

const wakeGuard = require("../wakeGuard.cjs");

const CHECKIN_TICK_MS = 60000;

adapters.setModelScopeRefresh(discovery.refreshModelScopeToken);

function looseJson(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  try {
    const j = JSON.parse(value);
    return j && typeof j === "object" && !Array.isArray(j) ? j : null;
  } catch {
    return null;
  }
}

function normalizeZcodeSnapshot(raw) {
  const snap = raw.snapshot && typeof raw.snapshot === "object" ? raw.snapshot : raw;
  const credJson = looseJson(snap.credentials);
  if (!credJson) return null;
  const keys = Object.keys(credJson);
  if (!keys.some((k) => k === "zcodejwttoken" || k.startsWith("oauth:") || k.startsWith("account-provider:"))) return null;
  const parsed = zcodeLocal.parseCredentials(credJson);
  const configJson = looseJson(snap.config);
  const configKeys = zcodeLocal.extractConfigApiKeys(configJson);
  const label = (raw.meta && (raw.meta.label || raw.meta.email || raw.meta.name)) || snap.label || snap.name || snap.email || "";
  const record = zcodeLocal.accountRecord(parsed, {
    profileApiKeys: { ...configKeys, ...(looseJson(snap.provider_api_keys) || {}) },
    jwtFallback: configKeys["builtin:zai-start-plan"] || configKeys["builtin:bigmodel-start-plan"] || "",
    name: String(label || snap.name || ""),
    email: String((raw.meta && raw.meta.email) || snap.email || ""),
  });
  if (!record.token && !record.refreshToken) return null;
  return { channel: "zcode", ...record, expiresAt: 0, source: "json" };
}


function normalizeAccountJson(raw, fallbackChannel) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const snap = normalizeZcodeSnapshot(raw);
  if (snap) return snap;
  const channel = adapters.get(raw.channel) ? String(raw.channel) : fallbackChannel;
  let token = String(raw.token ?? raw.accessToken ?? raw.access_token ?? raw.jwt ?? raw.JWT ?? raw.zcodeJwtToken ?? raw.zcodejwttoken ?? "").trim();
  token = token.replace(/^Cloud-IDE-JWT\s+/i, "").replace(/^Bearer\s+/i, "");
  let refreshToken = String(raw.refreshToken ?? raw.refresh_token ?? raw.apiKey ?? raw.codingPlanKey ?? "").trim();

  if (channel === "zcode") {
    if (token && !refreshToken && /^[a-f0-9]{32}\.[a-zA-Z0-9_-]+$/i.test(token)) {
      refreshToken = token;
      token = "";
    }
    if (!token && !refreshToken) return null;
  } else if (!token) {
    return null;
  }


  if (channel === "catpaw") {
    token = require("./catpaw/credentials.cjs").passportTokenOf(token);
    if (!token) return null;
  }
  const dec = util.jwtDecode(token);
  let uid = String(raw.uid ?? raw.userId ?? raw.user_id ?? dec.uid ?? "").trim();
  if (!uid && refreshToken) {
    uid = crypto.createHash("sha256").update(refreshToken).digest("hex").slice(0, 16);
  }
  const out = {
    channel,
    uid,
    name: String(raw.name ?? raw.remark ?? "").trim(),
    token,
    refreshToken,
    expiresAt: Number(raw.expiresAt ?? raw.expires_at ?? 0) || 0,
    source: "json",
  };

  if (channel === "zcode" && (raw.provider || raw.email)) {
    out.meta = { provider: String(raw.provider || "zai"), email: String(raw.email || "") };
  }
  return out;
}


function parseAccountsJson(text, fallbackChannel) {
  let parsed;
  try {
    parsed = JSON.parse(String(text || ""));
  } catch {
    throw new Error("JSON 解析失败：内容不是合法 JSON");
  }


  if (parsed && parsed.format === "agenthub-accounts") {
    return { list: [], invalid: Array.isArray(parsed.accounts) ? parsed.accounts.length : 0, reason: "metadata-only" };
  }
  const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.accounts) ? parsed.accounts : [parsed];
  const list = [];
  let invalid = 0;
  for (const item of arr) {
    const acc = normalizeAccountJson(item, fallbackChannel);
    if (acc) list.push(acc);
    else invalid++;
  }
  return { list, invalid };
}


const METADATA_ONLY_MESSAGE =
  "这是旧版桌面端导出的账号元数据（不含 token），不能用于灌号。请改用：① 号池同步（推荐）；" +
  "② 粘贴含 token/refreshToken 的凭据 JSON（新版桌面端号池「导出」按钮的产物已含明文凭据）；" +
  "③ 管理 API POST /api/accounts/import";


function importAccounts(list) {
  const existing = store.listAccounts();
  let added = 0, dup = 0;
  for (const acc of list) {
    if (acc.uid && existing.some((a) => a.channel === acc.channel && a.uid === acc.uid)) {
      dup++;
      continue;
    }
    const id = store.addAccount(acc);
    credits.refreshAccount(id).catch(() => {});
    added++;
  }
  return { added, dup };
}


function settings() {
  return config.loadConfig().proxy;
}


function channelOn(channel) {
  const v = (settings().channelEnabled || {})[channel];
  return v !== false;
}

let booted = false;

let checkinBusy = false;
async function checkinBatch({ channel, accountId, action, interactive }) {
  const acts = ["status", "checkin", "trial"];
  const act = acts.includes(String(action)) ? String(action) : "checkin";
  if (checkinBusy && act !== "status") return { ok: false, action: act, total: 0, okCount: 0, rows: [], message: "签到进行中" };
  if (act !== "status") checkinBusy = true;
  try {
    const accounts = store.listAccounts().filter(
      (a) =>
        (!channel || a.channel === channel) &&
        (!accountId || a.id === accountId) &&
        a.hasToken &&
        a.status !== "disabled"
    );
    const rows = [];
    for (const acc of accounts) {

      if (act !== "status" && accounts.length > 1 && rows.length > 0) {
        const jitter = 800 + Math.floor(Math.random() * 1200);
        await new Promise((r) => setTimeout(r, jitter));
      }
      const ad = adapters.get(acc.channel);


      if (!ad) {
        rows.push({ accountId: acc.id, channel: acc.channel, name: acc.name, uid: acc.uid, ok: false, message: `未知渠道 ${acc.channel}（适配器未注册）` });
        continue;
      }
      const useAct = act === "checkin" && acc.channel === "workbuddy_ai" ? "trial" : act;
      let secrets = store.accountSecrets(store.getAccount(acc.id));
      try {

        const tokenBefore = secrets.token;
        if (useAct !== "status") secrets = await credits.ensureFreshSecrets(acc, secrets);
        let r;
        if (useAct === "status") r = await ad.checkinStatus(acc, secrets);
        else if (useAct === "checkin") {
          r = await ad.checkin(acc, secrets);

          if (r && r.authError && secrets.token === tokenBefore) {
            const rr = await adapters.refreshTokenLocked(acc.channel, acc, secrets).catch(() => ({ ok: false }));
            if (rr.ok) {
              secrets = { ...secrets, token: rr.token, refreshToken: rr.refreshToken };
              r = await ad.checkin(acc, secrets);
            }
          }

          if (r && r.needCaptcha && r.captcha && r.captcha.sceneId && typeof ad.checkin === "function") {
            if (interactive) {
              const cap = await platform.solveCaptcha(r.captcha);
              if (cap.ok) {
                r = await ad.checkin(acc, secrets, { captcha: { verifyParam: cap.verifyParam, region: cap.region || r.captcha.region, sceneId: r.captcha.sceneId }, planId: r.planId });
              } else {
                r = { ok: false, needCaptcha: true, message: cap.message || "人机校验未完成" };
              }
            } else {
              r = { ok: false, needCaptcha: true, skipped: true, message: "领取奖励需要完成一次人机校验，请到号池页手动点「一键领取」" };
            }
          }
        } else r = typeof ad.trial === "function" ? await ad.trial(acc, secrets) : { ok: false, message: "该渠道没有加油包" };

        if (useAct === "trial" && r && r.ok !== false && typeof ad.dailyActivity === "function") {
          try {
            const da = await ad.dailyActivity(acc, secrets);
            r.dailyActivity = da;
            if (da && da.message) r.message = `${r.message || ""}${r.message ? " · " : ""}每日活跃：${da.message}`.slice(0, 400);
          } catch (e) {
            r.dailyActivity = { ok: false, message: String((e && e.message) || e) };
          }
        }

        if (useAct === "checkin" && acc.channel === "raccoon" && r.ok && typeof ad.claimOnboarding === "function") {
          try {
            const ob = await ad.claimOnboarding(acc, secrets);

            if (ob && ob.settled && Object.keys(ob.settled).length) {
              store.noteOnboardingGrant(acc.id, ob.settled);
            }
            if (ob && (ob.claimed > 0 || ob.failed > 0)) {
              r.onboarding = { claimed: ob.claimed, already: ob.already, failed: ob.failed, points: ob.claimedPoints };
              const parts = [];
              if (ob.claimed > 0) parts.push(`首登奖励领取 ${ob.claimed} 项（+${ob.claimedPoints}）`);
              if (ob.already > 0) parts.push(`${ob.already} 项此前已领`);
              if (ob.failed > 0) parts.push(`${ob.failed} 项领取失败（下次签到自动重试）`);
              if (parts.length) r.message = `${r.message || "签到成功"} · ${parts.join("，")}`;
            }
          } catch {   }
        }
        rows.push({ accountId: acc.id, channel: acc.channel, name: acc.name, uid: acc.uid, ok: !!r.ok, ...r });

        if (useAct !== "status") {
          oplog.log(r && r.needCaptcha ? "warn" : r && r.ok ? "info" : "error", "签到",
            String(r.message || (r.ok ? "签到完成" : "签到失败")).slice(0, 400),
            { channel: acc.channel, target: acc.name || acc.uid || acc.id, detail: r && r.error ? String(r.error).slice(0, 400) : "" });
        }

        if (useAct !== "status") {
          try { store.noteCheckin(acc.id, r, useAct); } catch {   }
        }

        if (useAct !== "status" && r.ok && !r.unavailable && !r.already) {
          credits.refreshAccount(acc.id).catch(() => {});
        }
      } catch (e) {
        const msg = String((e && e.message) || e);
        rows.push({ accountId: acc.id, channel: acc.channel, name: acc.name, uid: acc.uid, ok: false, message: msg });
        if (useAct !== "status") {
          oplog.log("error", "签到", msg.slice(0, 400), { channel: acc.channel, target: acc.name || acc.uid || acc.id });
        }
        if (useAct !== "status") {
          try { store.noteCheckin(acc.id, { ok: false, message: msg }, useAct); } catch {   }
        }
      }
    }
    const okCount = rows.filter((r) => r.ok).length;


    if (act !== "status") events.emit({ type: "credits" });


    const deferredRetryAt = rows.reduce((n, x) => Math.max(n, (x && x.deferred && Number(x.retryAt)) || 0), 0);
    return { ok: true, action: act, total: rows.length, okCount, rows, ...(deferredRetryAt ? { deferredRetryAt } : {}) };
  } finally {
    if (act !== "status") checkinBusy = false;
  }
}

let checkinTimer = null;

let lastAutoCheckinDay = {};


let autoDeferredUntil = {};

let autoRunning = false;

function checkinJitterOffset(day, channel, jitterMin) {
  const j = Math.max(0, Math.min(180, Math.round(Number(jitterMin) || 0)));
  if (!j) return 0;
  let h = 2166136261;
  const s = `${day}|${channel}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % (j * 60000 + 1);
}


function checkinPlannedAt(day, channel, rule) {
  const [Y, M, D] = String(day).split("-").map(Number);
  const [h, m] = String((rule && rule.time) || "09:00").split(":").map((x) => Number(x) || 0);
  const d = new Date(Y || 1970, (M || 1) - 1, D || 1, h, m, 0, 0);
  return d.getTime() + checkinJitterOffset(day, channel, rule && rule.jitterMin);
}

function checkinDueKey(now, day, prevDay, channel, rule, lastKey, deferredUntil) {
  if (!rule || !rule.enabled) return "";
  if (lastKey === day) return "";
  if (now < (Number(deferredUntil) || 0)) return "";
  if (now >= checkinPlannedAt(day, channel, rule)) return day;
  const midnightToday = new Date(now);
  midnightToday.setHours(0, 0, 0, 0);
  const prevPlanned = checkinPlannedAt(prevDay, channel, rule);
  if (lastKey !== prevDay && prevPlanned >= midnightToday.getTime() && now >= prevPlanned) return prevDay;
  return "";
}

function checkinAutoTick() {
  try {
    const cfg = settings();

    wakeGuard.noteTick("checkin-auto", CHECKIN_TICK_MS);
    if (!wakeGuard.checkinAllowed()) return;
    const rules = cfg.checkinAutoRules || {};
    const now = new Date();
    const day = store.dayStr(now.getTime());
    const prevDay = store.dayStr(now.getTime() - 86400000);
    const due = [];
    for (const [channel, rule] of Object.entries(rules)) {

      if (!channelOn(channel)) continue;
      const dueKey = checkinDueKey(now.getTime(), day, prevDay, channel, rule, lastAutoCheckinDay[channel], autoDeferredUntil[channel]);
      if (dueKey) due.push({ channel, dueKey });
    }
    if (!due.length || autoRunning) return;
    autoRunning = true;
    void (async () => {
      try {
        for (const { channel, dueKey } of due) {
          if (Date.now() < (autoDeferredUntil[channel] || 0)) continue;
          lastAutoCheckinDay[channel] = dueKey;
          let res = null;
          try {
            res = await checkinBatch({ channel, action: "checkin" });
          } catch {   }

          if (!res || res.ok === false) {
            lastAutoCheckinDay[channel] = "";
            continue;
          }

          oplog.log("info", "自动签到", `定时触发 · 成功 ${res.okCount}/${res.total}`, { channel });

          if (res.deferredRetryAt && res.deferredRetryAt > Date.now()) {
            lastAutoCheckinDay[channel] = "";


            const endOfDay = new Date(now);
            endOfDay.setHours(24, 0, 0, 0);
            autoDeferredUntil[channel] = Math.min(res.deferredRetryAt, endOfDay.getTime());
          }
        }
      } finally {
        autoRunning = false;
      }
    })();
  } catch {

  }
}
function startCheckinAuto() {
  stopCheckinAuto();
  checkinTimer = setInterval(checkinAutoTick, CHECKIN_TICK_MS);
}
function stopCheckinAuto() {
  if (checkinTimer) clearInterval(checkinTimer);
  checkinTimer = null;
}

async function boot() {
  if (booted) return;
  booted = true;
  rules.init();
  store.open();

  try {
    const zs = require("./zcodeSwitch.cjs");
    const ds = zs.deviceStatus();
    if (ds.rows.some((r) => r.conflictWith.length || r.burnedLikely || !r.deviceMid)) {
      zs.repairDeviceMid({});
    }
  } catch {   }
  credits.startScheduler(() => settings().creditsRefreshMin);
  startCheckinAuto();
  poolsched.start();

  try {
    const ps = require("./poolsync.cjs");
    const zl = require("./zcodeLocal.cjs");
    void (async () => {
      const st = zl.remoteMidState();
      if (!st.anchorMid) await ps.restoreAnchorMidFromRemote();
      await ps.backupAnchorMid();
    })().catch(() => {});
  } catch {   }
  if (settings().restoreOnLaunch) {
    server.start(settings).then(() => events.emit({ type: "status" })).catch(() => {});
  }
}

function stopTimers() {
  credits.stopScheduler();
  stopCheckinAuto();
  poolsched.stop();
  discovery.cancelOAuth();
}

function shutdown() {
  stopTimers();
  server.stop();

  netproxy.closeAll();
}

function setRuntime(on) {
  if (on) {
    if (!booted) return boot();
    credits.startScheduler(() => settings().creditsRefreshMin);
    startCheckinAuto();
    poolsched.start();
    events.emit({ type: "status" });
    return Promise.resolve();
  }
  credits.stopScheduler();
  stopCheckinAuto();
  poolsched.stop();
  discovery.cancelOAuth();
  server.stop();
  try { poolsync.cancel(); } catch {   }
  try { store.close(); } catch {   }
  events.emit({ type: "status" });
  return Promise.resolve();
}

function ok(data) {
  return { ok: true, ...data };
}
function fail(message) {
  return { ok: false, message: String((message && message.message) || message) };
}
function handle(fn) {
  return async (_event, args) => {
    try {
      return await fn(args || {});
    } catch (e) {
      return fail(e);
    }
  };
}

let localLoginsCache = { at: 0, map: {}, refreshing: false };
const LOCAL_LOGINS_TTL_MS = 60000;
function refreshLocalLoginsNow() {
  let map = {};
  try {
    map = discovery.currentLocalLogins() || {};
  } catch {   }
  localLoginsCache = { at: Date.now(), map, refreshing: false };
  return map;
}
function currentLocalLogins() {
  const now = Date.now();
  if (localLoginsCache.at && now - localLoginsCache.at < LOCAL_LOGINS_TTL_MS) return localLoginsCache.map;

  if (localLoginsCache.at) {
    if (!localLoginsCache.refreshing) {
      localLoginsCache.refreshing = true;
      setImmediate(refreshLocalLoginsNow);
    }
    return localLoginsCache.map;
  }

  if (!localLoginsCache.refreshing) {
    localLoginsCache.refreshing = true;
    setImmediate(refreshLocalLoginsNow);
  }
  return localLoginsCache.map;
}

function openAuthWindow(opts) {
  const { BrowserWindow } = require("electron");
  let win;
  try {
    win = new BrowserWindow({
      width: 460,
      height: 720,
      show: false,
      center: true,
      alwaysOnTop: true,
      autoHideMenuBar: true,
      title: String(opts.title || "授权登录"),
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: `oauth-${Date.now()}`,
      },
    });
  } catch (e) {
    return { ok: false, message: `授权窗口创建失败：${(e && e.message) || e}` };
  }
  let fired = false;
  const capture = (url) => {
    if (fired || !/^office-raccoon:\/\//i.test(String(url || ""))) return;
    fired = true;
    try { opts.onCaptured(String(url)); } catch {   }
  };
  const isAuthPage = (u) => /^https?:\/\//i.test(String(u || ""));

  try {
    win.webContents.session.webRequest.onBeforeRequest({ urls: ["office-raccoon://*"] }, (details, callback) => {
      capture(details.url);
      callback({ cancel: true });
    });
  } catch {   }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^office-raccoon:\/\//i.test(url)) capture(url);
    else if (isAuthPage(url)) platform.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (ev, url) => {
    if (/^office-raccoon:\/\//i.test(url)) {
      ev.preventDefault();
      capture(url);
    }
  });
  win.webContents.on("will-redirect", (ev, url) => {
    if (/^office-raccoon:\/\//i.test(url)) {
      ev.preventDefault();
      capture(url);
    }
  });
  win.webContents.on("did-fail-load", (_ev, code, _desc, validatedURL) => {

    capture(validatedURL);
  });
  win.on("closed", () => {
    try { opts.onClosed(); } catch {   }
  });
  win.once("ready-to-show", () => {
    try { win.show(); win.focus(); } catch {   }
  });
  win.loadURL(String(opts.url)).catch((e) => {

    if (!win.isDestroyed()) win.webContents.executeJavaScript(`document.title=${JSON.stringify(`加载失败：${String((e && e.message) || e)}`)}`).catch(() => {});
  });
  return {
    ok: true,
    close: () => {
      try { if (!win.isDestroyed()) win.destroy(); } catch {   }
    },

    collectCookie: async (domains) => {
      try {
        const sess = win.webContents.session;
        const all = await sess.cookies.get({});
        const allow = (domains && domains.length ? domains : ["modelscope.cn"]);
        const hit = all.filter((c) => allow.some((d) => String(c.domain || "").replace(/^\./, "").endsWith(d)));
        if (!hit.length) return "";


        return hit.map((c) => `${c.name}=${c.value}`).join("; ");
      } catch {
        return "";
      }
    },
  };
}


function poolView(opts) {
  const all = !!(opts && opts.all);
  const cfg = settings();
  const channelEnabled = cfg.channelEnabled || {};
  const isChannelEnabled = (id) => channelEnabled[id] !== false;
  const checkinRules = cfg.checkinAutoRules || {};
  const agents = store.listAgents();
  const agentById = new Map(agents.map((a) => [a.id, a]));
  const localLogins = currentLocalLogins();
  const health = server.channelHealthSnapshot();
  const now = Date.now();


  pool.setExpiringSoonDays(cfg.expiringSoonDays);

  const accountsByChannel = pool.poolAccountsByChannel();
  const modelCoolByAcc = pool.allModelCooldownsByAccount(now);
  const packagesByAccount = store.listAllCreditPackages();
  return store.CHANNELS.filter((c) => all || isChannelEnabled(c.id)).map((c) => {
    const rawAccounts = accountsByChannel.get(c.id) || [];
    const summary = pool.summarizeAccounts(c.id, rawAccounts, now);
    const localUid = String((localLogins[c.id] && localLogins[c.id].uid) || "");
    const accounts = rawAccounts.map((a) => ({
      ...a,
      modelCool: modelCoolByAcc.get(String(a.id).toLowerCase()) || [],

      packages: pool.decoratePackageStates(packagesByAccount.get(a.id) || [], now),

      liveHere: !!(localUid && a.uid && String(a.uid) === localUid),
    }));
    const agent = agentById.get(c.id) || {};
    const rule = checkinRules[c.id];
    return {
      ...c,

      costTier: agent.costTier || c.costTier || "",
      poolStrategy: agent.poolStrategy || "expire_first",

      checkinAuto: { enabled: !!(rule && rule.enabled), time: (rule && rule.time) || "09:00", jitterMin: Number((rule && rule.jitterMin) || 0) },

      enabled: isChannelEnabled(c.id),
      summary,
      accounts,
      health: health[c.id] || null,
    };
  });
}

function gatewayStatus() {
  const s = server.status();
  const cfg = settings();
  const channelEnabled = cfg.channelEnabled || {};
  const isChannelEnabled = (id) => channelEnabled[id] !== false;
  const healthMap = server.channelHealthSnapshot();
  const now = Date.now();
  pool.setExpiringSoonDays(cfg.expiringSoonDays);
  const accountsByChannel = pool.poolAccountsByChannel();
  return {
    ...s,
    port: s.running ? s.port : cfg.port,
    bind: s.running ? s.bind : cfg.bind,
    baseUrl: `http://${s.running ? s.bind : cfg.bind}:${s.running ? s.port : cfg.port}/v1`,
    today: store.statsToday(),

    channels: store.CHANNELS.filter((c) => isChannelEnabled(c.id)).map((c) => ({
      id: c.id,
      display: c.display,
      ...pool.summarizeAccounts(c.id, accountsByChannel.get(c.id) || [], now),
      health: healthMap[c.id] || null,
    })),
    keyCount: store.countKeys(),
    vaultOk: vaultOk(),
    dbDriver: store.driver(),
  };
}

function vaultOk() {
  try {
    if (typeof config.secureStorageStatus === "function") {
      return !!config.secureStorageStatus().encrypted;
    }
    const ss = require("electron").safeStorage;
    return !!(ss && ss.isEncryptionAvailable());
  } catch {
    return false;
  }
}

function rememberRunning(running) {
  try {
    const cfg = config.loadConfig();
    if (cfg.proxy.restoreOnLaunch === running) return;
    cfg.proxy.restoreOnLaunch = running;
    config.saveConfig(cfg);
  } catch {

  }
}

function register(ipcMain) {

  store.setUsageRetention(settings().usageRetentionDays);

  ipcMain.handle("proxy_status", handle(() => gatewayStatus()));
  ipcMain.handle("proxy_start", handle(async () => {
    const r = await server.start(settings);
    if (r.ok) rememberRunning(true);
    oplog.log(r.ok ? "info" : "error", "网关启停", r.ok ? `网关已启动（${r.already ? "本就运行中，" : ""}端口 ${r.port}）` : r.message || "启动失败");
    events.emit({ type: "status" });
    return r.ok ? ok({ port: r.port, already: !!r.already }) : fail(r.message);
  }));
  ipcMain.handle("proxy_stop", handle(() => {
    server.stop();
    rememberRunning(false);
    oplog.log("info", "网关启停", "网关已停止");
    events.emit({ type: "status" });
    return ok({});
  }));

  ipcMain.handle("proxy_restart", handle(async () => {
    await server.stopAsync();
    const r = await server.start(settings);
    if (r.ok) rememberRunning(true);
    credits.startScheduler(() => settings().creditsRefreshMin);
    oplog.log(r.ok ? "info" : "error", "网关启停", r.ok ? `网关已重启（端口 ${r.port}）` : r.message || "重启失败");
    events.emit({ type: "status" });
    return r.ok ? ok({ port: r.port }) : fail(r.message);
  }));


  ipcMain.handle("proxy_keys_list", handle(() => store.listKeys()));
  ipcMain.handle("proxy_key_create", handle(({ name, route, routeOrder, dailyQuota, rateLimit, allowedChannels, allowedModels }) => {
    const r = store.createKey({ name, route, routeOrder, dailyQuota, rateLimit, allowedChannels, allowedModels });
    const row = store.listKeys().find((k) => k.id === r.id);
    oplog.log("info", "API Key", `新建 Key「${row && row.name ? row.name : name || r.id}」（路由 ${route || "auto"}）`, { target: r.id });

    return { ...row, secret: r.secret };
  }));
  ipcMain.handle("proxy_key_update", handle(({ id, name, route, routeOrder, dailyQuota, rateLimit, enabled, allowedChannels, allowedModels }) => {
    if (!store.updateKey(id, { name, route, routeOrder, dailyQuota, rateLimit, enabled, allowedChannels, allowedModels })) return fail("Key 不存在");
    oplog.log("info", "API Key", `修改 Key「${name || id}」${enabled === false ? "（已停用）" : enabled === true ? "（已启用）" : ""}`, { target: id });
    return ok({});
  }));
  ipcMain.handle("proxy_key_delete", handle(({ id }) => {
    if (!store.deleteKey(id)) return fail("Key 不存在");
    try { poolsync.noteKeyRemoved(id); } catch {   }
    oplog.log("info", "API Key", `删除 Key ${id}`, { target: id });
    return ok({});
  }));

  ipcMain.handle("proxy_keys_delete", handle(({ ids }) => {
    const list = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
    if (!list.length) return fail("未选择 Key");
    let removed = 0;
    let missing = 0;
    for (const id of list) {
      if (!store.deleteKey(id)) { missing++; continue; }
      try { poolsync.noteKeyRemoved(id); } catch {   }
      removed++;
    }
    if (removed) oplog.log("info", "API Key", `批量删除 ${removed} 个 Key（选择 ${list.length} 个${missing ? `，${missing} 个已不存在` : ""}）`, {});
    return ok({ removed, missing });
  }));


  ipcMain.handle("proxy_pool", handle(() => poolView()));


  ipcMain.handle("proxy_channel_list", handle(() => poolView({ all: true })));
  ipcMain.handle("proxy_channel_toggle", handle(({ channel, enabled }) => {
    if (!store.CHANNELS.some((c) => c.id === channel)) return fail("渠道不存在");
    try {
      const cfg = config.loadConfig();
      const map = { ...(cfg.proxy.channelEnabled || {}) };

      if (enabled === false) map[channel] = false;
      else delete map[channel];
      cfg.proxy.channelEnabled = map;
      config.saveConfig(cfg);
    } catch (e) {
      return fail(String((e && e.message) || e));
    }
    oplog.log("info", "网关配置", `${store.channelDisplay(channel)} ${enabled === false ? "已关闭" : "已启用"}（上游启闭）`, { channel });
    events.emit({ type: "status" });
    return ok({ channel, enabled: enabled !== false });
  }));
  ipcMain.handle("proxy_pool_strategy", handle(({ channel, strategy }) => {
    if (!store.setPoolStrategy(channel, strategy)) return fail("不支持的调度策略");
    oplog.log("info", "网关配置", `${store.channelDisplay(channel)} 调度策略改为 ${strategy}`, { channel });
    return ok({});
  }));
  ipcMain.handle("proxy_pool_tier", handle(({ channel, tier }) => {
    if (!store.setAgentCostTier(channel, tier)) return fail("不支持的成本档位");
    oplog.log("info", "网关配置", `${store.channelDisplay(channel)} 成本档位改为 ${tier || "未标注"}`, { channel });
    return ok({});
  }));

  ipcMain.handle("proxy_account_add", handle(({ channel, name, token, refreshToken, uid }) => {
    if (!adapters.get(channel)) return fail("未知渠道");
    if (!String(token || "").trim()) return fail("请粘贴 token / JWT");

    if (channel === "modelscope") {
      return discovery.importModelScopeToken(String(token).trim()).then((r) => {
        if (!r.ok) return fail(r.message);
        credits.refreshAccount(r.id).catch(() => {});

        checkinBatch({ accountId: r.id, action: "checkin" }).catch(() => {});
        return ok({ id: r.id, uid: r.uid, updated: r.updated, message: r.message });
      }).catch((e) => fail(String((e && e.message) || e)));
    }
    const clean = String(token).trim().replace(/^Cloud-IDE-JWT\s+/i, "").replace(/^Bearer\s+/i, "");
    const dec = util.jwtDecode(clean);
    const id = store.addAccount({
      channel,
      uid: String(uid || dec.uid || ""),
      name: String(name || "").trim() || (dec.uid ? `账号 ${dec.uid.slice(-6)}` : "手动添加"),
      token: clean,
      refreshToken: String(refreshToken || "").trim(),
      source: "paste",
    });
    credits.refreshAccount(id).catch(() => {});
    oplog.log("info", "号池账号", `手动添加 ${store.channelDisplay(channel)} 账号（uid ${String(uid || dec.uid || "-")}）`, { channel });
    return ok({ id });
  }));
  ipcMain.handle("proxy_account_remove", handle(({ id }) => {
    const acc = store.getAccount(id);
    if (!acc) return fail("账号不存在");

    poolsync.noteRemoved(poolsync.accountKeyOf(acc));
    if (!store.removeAccount(id)) return fail("账号不存在");


    try { require("./catpaw/registry.cjs").registry.clearAccount(id); } catch {   }
    oplog.log("info", "号池账号", `移除 ${store.channelDisplay(acc.channel)} 账号「${acc.name}」`, { channel: acc.channel, target: acc.name });
    return ok({});
  }));

  ipcMain.handle("proxy_account_remove_batch", handle(({ ids }) => {
    const list = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
    if (!list.length) return fail("未选择账号");
    let removed = 0;
    let missing = 0;
    for (const id of list) {
      const acc = store.getAccount(id);
      if (!acc) { missing++; continue; }
      poolsync.noteRemoved(poolsync.accountKeyOf(acc));
      if (store.removeAccount(id)) removed++;
      try { require("./catpaw/registry.cjs").registry.clearAccount(id); } catch {   }
    }
    if (removed) oplog.log("info", "号池账号", `批量删除 ${removed} 个账号（选择 ${list.length} 个${missing ? `，${missing} 个已不存在` : ""}）`, {});
    return ok({ removed, missing });
  }));

  ipcMain.handle("proxy_account_export_plain", handle(({ ids }) => {
    const list = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
    if (!list.length) return fail("未选择账号");
    const views = new Map(store.listAccounts().map((v) => [v.id, v]));
    const accounts = [];
    const missing = [];
    for (const id of list) {
      const view = views.get(id);
      const row = view ? store.getAccount(id) : null;
      if (!view || !row) { missing.push(id); continue; }
      const secrets = store.accountSecrets(row);
      accounts.push({

        channel: view.channel,
        uid: view.uid || "",
        name: view.name || "",
        note: view.note || "",
        token: secrets.token || "",
        refreshToken: secrets.refreshToken || "",

        tokenExp: Number(util.jwtDecode(secrets.token).exp || 0) * 1000,
        expiresAt: view.expiresAt || 0,
        credits: view.credits || 0,
        status: view.status,
        source: view.source || "",
        createdAt: view.createdAt || 0,
        updatedAt: view.updatedAt || 0,


        meta: poolsync.prepareMetaForExport(secrets.meta, view.channel),
      });
    }
    if (!accounts.length) return fail("选中账号都已不存在");

    oplog.log("warn", "号池账号", `导出 ${accounts.length} 个账号的明文凭据（供外部软件使用）`, {
      channel: accounts[0].channel,
      detail: accounts.map((a) => a.name || a.uid).join(", ").slice(0, 200),
    });
    return ok({ accounts, missing, exportedAt: Date.now() });
  }));
  ipcMain.handle("proxy_account_toggle", handle(({ id, enabled }) => {
    const acc = store.getAccount(id);
    if (!acc) return fail("账号不存在");
    store.updateAccount(id, enabled
      ? { status: "online", coolUntil: 0, coolReason: "" }
      : { status: "disabled" });

    if (!enabled) {
      try { require("./catpaw/registry.cjs").registry.clearAccount(id); } catch {   }
    }
    oplog.log("info", "号池账号", `${enabled ? "启用" : "停用"} ${store.channelDisplay(acc.channel)} 账号「${acc.name}」`, { channel: acc.channel, target: acc.name });
    return ok({});
  }));

  ipcMain.handle("proxy_account_rename", handle(({ id, name }) => {
    const acc = store.getAccount(id);
    if (!acc) return fail("账号不存在");
    store.updateAccount(id, { name: String(name || "").trim() });
    oplog.log("info", "号池账号", `重命名「${acc.name}」为「${String(name || "").trim()}」`, { channel: acc.channel, target: acc.name });
    return ok({});
  }));

  ipcMain.handle("proxy_account_note", handle(({ id, note }) => {
    const acc = store.getAccount(id);
    if (!acc) return fail("账号不存在");
    if (!store.noteAccount(id, note)) return fail("账号不存在");
    const text = String(note || "").trim();
    oplog.log("info", "号池账号", `${text ? "设置备注" : "清除备注"}「${acc.name}」${text ? `：${text.slice(0, 50)}${text.length > 50 ? "…" : ""}` : ""}`, { channel: acc.channel, target: acc.name });
    return ok({});
  }));

  ipcMain.handle("proxy_account_cool_off", handle(({ id }) => {
    const r = pool.releaseCool(String(id || ""));
    if (r.ok) {
      const acc = store.getAccount(id);
      oplog.log("info", "冷却与风控", `解除冷却${acc ? `「${acc.name}」` : ""}${r.releasedModels ? `（含 ${r.releasedModels} 条模型级负缓存）` : ""}`, { target: acc && acc.name });
    }
    return r.ok ? ok({ releasedModels: r.releasedModels }) : fail(r.message);
  }));
  ipcMain.handle("proxy_account_refresh", handle(({ id }) => credits.refreshAccount(id)));

  ipcMain.handle("proxy_credits_refresh_channel", handle(({ channel }) => {
    if (!channel) return fail("缺少渠道参数");
    return credits.refreshChannel(String(channel));
  }));

  ipcMain.handle("proxy_checkin_status", handle(({ channel, accountId }) => checkinBatch({ channel, accountId, action: "status" })));
  ipcMain.handle("proxy_checkin_run", handle(({ channel, accountId, action }) => checkinBatch({ channel, accountId, action: action || "checkin", interactive: true })));


  ipcMain.handle("proxy_checkin_auto_set", handle(({ channel, enabled, time, jitterMin }) => {
    if (!store.CHANNELS.some((c) => c.id === channel)) return fail("渠道不存在");
    const cfg = config.loadConfig();
    const rules = { ...(cfg.proxy.checkinAutoRules || {}) };
    rules[channel] = { enabled: !!enabled, time: config.normalizeHm(time), jitterMin: config.normalizeJitter(jitterMin) };
    cfg.proxy.checkinAutoRules = rules;
    config.saveConfig(cfg);
    oplog.log("info", "网关配置", `${store.channelDisplay(channel)} 自动签到改为${enabled ? `每天 ${config.normalizeHm(time)}${Number(jitterMin) ? `（抖动 ${Number(jitterMin)} 分钟）` : ""}` : "关闭"}`, { channel });
    return ok({ channel, ...rules[channel] });
  }));


  ipcMain.handle("proxy_scan", handle(({ channel } = {}) => {
    const found = discovery.scanAll(channel);
    const existing = store.listAccounts();
    return found.map((c) => ({
      ...c,
      token: "",
      refreshToken: "",
      imported: !!(c.uid && existing.some((a) => a.channel === c.channel && a.uid === c.uid)),
    }));
  }));


  ipcMain.handle("proxy_scan_import", handle(({ index, channel, file, uid }) => {
    const found = discovery.scanAll(channel);
    let c = found[Number(index)];
    if (file || uid) {

      const hit = found.find((x) => (file && x.file === file) || (uid && x.uid === uid && (!channel || x.channel === channel)));
      if (!hit) return fail("候选已变化（本地登录态可能刚被更新），请重新扫描后再导入");
      c = hit;
    }
    if (!c) return fail("候选不存在，请重新扫描");
    const r = discovery.importCandidate(c, channel || undefined);
    credits.refreshAccount(r.id).catch(() => {});
    return ok({ id: r.id, updated: r.updated });
  }));
  ipcMain.handle("proxy_oauth_begin", handle(async ({ channel, captchaVerifyParam, vendor }) => {
    const ch = adapters.get(channel) ? String(channel) : store.CHANNELS[0].id;
    const r = await discovery.beginOAuth(ch, (result) => {
      if (result.ok) {
        credits.refreshAccount(result.id).catch(() => {});

        checkinBatch({ accountId: result.id, action: "checkin" }).catch(() => {});
      }
      oplog.log(result.ok ? "info" : "error", "OAuth 登录", result.ok ? `${store.channelDisplay(ch)} 授权登录成功` : result.message || `${store.channelDisplay(ch)} 授权登录失败`, { channel: ch });
      events.emit({ type: "oauth-done", channel: ch, ...result });
    }, { openAuthWindow }, { captchaVerifyParam, vendor });


    if (r.ok && r.url) await platform.openExternal(r.url);

    return r.ok ? ok({ url: r.url, mode: r.mode, port: r.port, userCode: r.userCode }) : fail(r.message);
  }));
  ipcMain.handle("proxy_oauth_cancel", handle(() => ok({ cancelled: discovery.cancelOAuth() })));

  ipcMain.handle("proxy_autoclaw_sms_send", handle(async ({ channel, phone }) => {
    const ch = String(channel || "autoclaw");
    if (!adapters.get(ch)) return fail(`未知渠道 ${ch}`);
    const login = require("./autoclaw/login.cjs");
    const r = await login.sendSmsCode({ cfg: (rules.get("headers.json") || {})[ch] || {}, httpJson: adapters.httpJson, phone });
    if (r.ok) oplog.log("info", "AutoClaw 发码", `${store.channelDisplay(ch)} 验证码已发送（${r.phoneTail || r.phone}）`, { channel: ch });
    return r.ok ? ok(r) : fail(r.message);
  }));
  ipcMain.handle("proxy_autoclaw_sms_login", handle(async ({ channel, phone, code, deviceId }) => {
    const ch = String(channel || "autoclaw");
    if (!adapters.get(ch)) return fail(`未知渠道 ${ch}`);
    const login = require("./autoclaw/login.cjs");
    const r = await login.smsLogin({ cfg: (rules.get("headers.json") || {})[ch] || {}, httpJson: adapters.httpJson, phone, code, deviceId });
    if (!r.ok) return fail(r.message);
    try {
      const saved = await discovery.saveAutoclawAccount(ch, r, r.deviceId);
      credits.refreshAccount(saved.id).catch(() => {});
      checkinBatch({ accountId: saved.id, action: "checkin" }).catch(() => {});
      oplog.log("info", "AutoClaw 登录", `${store.channelDisplay(ch)} 短信登录成功`, { channel: ch });
      events.emit({ type: "oauth-done", channel: ch, ok: true, id: saved.id, uid: saved.uid });
      return ok({ id: saved.id, uid: saved.uid, updated: saved.updated });
    } catch (e) {
      return fail(String((e && e.message) || e));
    }
  }));
  ipcMain.handle("proxy_autoclaw_captcha_config", handle(async ({ channel }) => {
    const ch = String(channel || "autoclaw_intl");
    if (!adapters.get(ch)) return fail(`未知渠道 ${ch}`);
    const login = require("./autoclaw/login.cjs");
    const r = await login.oauthCaptchaConfig({ cfg: (rules.get("headers.json") || {})[ch] || {}, httpJson: adapters.httpJson });
    return r.ok ? ok(r) : fail(r.message);
  }));

  ipcMain.handle("proxy_loomy_sms_send", handle(async ({ phone }) => {
    if (!adapters.get("loomy")) return fail("未知渠道 loomy");
    try {
      const r = await discovery.loomySendCode(phone);
      oplog.log("info", "Loomy 发码", `验证码已发送（${r.phoneTail || ""}）`, { channel: "loomy" });
      return ok(r);
    } catch (e) {
      return fail(String((e && e.message) || e));
    }
  }));
  ipcMain.handle("proxy_loomy_sms_login", handle(async ({ phone, code, msgid }) => {
    if (!adapters.get("loomy")) return fail("未知渠道 loomy");
    try {
      const saved = await discovery.loomyLoginWithCode(phone, code, msgid);
      credits.refreshAccount(saved.id).catch(() => {});
      checkinBatch({ accountId: saved.id, action: "checkin" }).catch(() => {});
      oplog.log("info", "Loomy 登录", "短信登录成功", { channel: "loomy" });
      events.emit({ type: "oauth-done", channel: "loomy", ok: true, id: saved.id, uid: saved.uid });
      return ok({ id: saved.id, uid: saved.uid });
    } catch (e) {
      return fail(String((e && e.message) || e));
    }
  }));

  ipcMain.handle("proxy_codearts_welfare_preview", handle(async ({ accountId }) => {
    const ad = adapters.get("codearts");
    if (!ad || typeof ad.previewWelfare !== "function") return fail("CodeArts 适配器未就绪");
    const rawRows = accountId ? [store.getAccount(accountId)] : store.accountRows("codearts");
    const pairs = rawRows
      .filter(Boolean)
      .map((raw) => ({ view: store.accountView(raw), secrets: store.accountSecrets(raw) }))
      .filter((p) => p.view.hasToken);
    if (!pairs.length) return fail("该渠道还没有可用账号");
    const rows = [];
    for (const { view, secrets } of pairs) {
      const r = await ad.previewWelfare(view, secrets).catch((e) => ({ ok: false, message: String((e && e.message) || e) }));
      rows.push({ name: view.name, ok: r.ok !== false, message: r.message || "" });
    }
    return ok({ rows, message: rows.map((r) => `${r.name}：${r.message}`).join("；") });
  }));

  ipcMain.handle("proxy_oauth_submit_callback", handle(async ({ channel, url }) => {
    const r = await discovery.submitCallbackUrl(url, channel);

    if (r && r.ok && r.id && String(channel || "") === "lobster") {
      credits.refreshAccount(r.id).catch(() => {});
      checkinBatch({ accountId: r.id, action: "checkin" }).catch(() => {});
      events.emit({ type: "oauth-done", channel: String(channel || ""), ok: true, id: r.id, uid: r.uid });
    }
    return r;
  }));


  ipcMain.handle("proxy_account_import_json", handle(({ channel, json }) => {
    const fallback = adapters.get(channel) ? String(channel) : store.CHANNELS[0].id;
    const { list, invalid, reason } = parseAccountsJson(json, fallback);
    if (reason === "metadata-only") return fail(METADATA_ONLY_MESSAGE);
    if (!list.length) return fail(invalid ? `没有可导入的账号（${invalid} 条记录缺 token）` : "没有可导入的账号");
    const r = importAccounts(list);
    const parts = [`成功导入 ${r.added} 个账号`];
    if (r.dup) parts.push(`${r.dup} 个同 UID 已存在跳过`);
    if (invalid) parts.push(`${invalid} 条记录缺 token 忽略`);
    const message = parts.join("，");
    oplog.log("info", "号池账号", `粘贴 JSON 导入：${message}`, { channel });
    return ok({ ...r, invalid, message });
  }));

  ipcMain.handle("proxy_account_import_file", handle(async ({ channel }) => {
    const fallback = adapters.get(channel) ? String(channel) : store.CHANNELS[0].id;
    const { dialog, BrowserWindow } = require("electron");
    const r = await dialog.showOpenDialog(BrowserWindow.getAllWindows()[0], {
      title: "选择账号 JSON / ZIP 文件",
      properties: ["openFile"],
      filters: [
        { name: "账号文件（JSON / ZIP）", extensions: ["json", "zip"] },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    if (r.canceled || !r.filePaths.length) return ok({ canceled: true });
    const file = r.filePaths[0];
    const buf = fs.readFileSync(file);
    let texts = [];
    if (/\.zip$/i.test(file)) {
      const entries = zip.readZip(buf).filter((e) => /\.json$/i.test(e.name));
      if (!entries.length) return fail("压缩包里没有 .json 文件");
      texts = entries.map((e) => e.data.toString("utf8"));
    } else {
      texts = [buf.toString("utf8")];
    }
    let added = 0, dup = 0, invalid = 0, metaOnly = 0;
    for (const text of texts) {
      let parsed;
      try {
        parsed = parseAccountsJson(text, fallback);
      } catch {
        invalid++;
        continue;
      }
      if (parsed.reason === "metadata-only") {
        metaOnly += parsed.invalid;
        continue;
      }
      invalid += parsed.invalid;
      const r2 = importAccounts(parsed.list);
      added += r2.added;
      dup += r2.dup;
    }
    if (!added && !dup && metaOnly) return fail(METADATA_ONLY_MESSAGE);
    if (!added && !dup) return fail(`没有可导入的账号（${invalid ? `${invalid} 条记录无效` : "文件为空"}）`);
    const parts = [`成功导入 ${added} 个账号`];
    if (dup) parts.push(`${dup} 个同 UID 已存在跳过`);
    if (invalid) parts.push(`${invalid} 条记录无效忽略`);
    if (metaOnly) parts.push(`${metaOnly} 条元数据（无凭据）已跳过`);
    const message = parts.join("，");
    oplog.log("info", "号池账号", `文件导入（${path.basename(file)}）：${message}`);
    return ok({ added, dup, invalid, metaOnly, file: path.basename(file), message });
  }));

  ipcMain.handle("proxy_models", handle(() => {
    const cfg = settings();
    const channelModelIds = Object.fromEntries(
      Object.keys(adapters.ADAPTERS).map((channel) => [channel, adapters.channelModelIds(channel)])
    );
    return adapters.mergedModels(cfg).map((m, index) => {
      const item = {
        ...m,
        enabled: !(cfg.disabledModels || []).includes(m.id),
        override: (cfg.modelOverrides || {})[m.id] || "",
        fallback: (cfg.modelFallback || {})[m.id] || "",
        custom: (cfg.modelCustom || {})[m.id] || undefined,
      };

      if (index === 0) item.channelModelIds = channelModelIds;
      return item;
    });
  }));

  ipcMain.handle("proxy_models_sync", handle(async ({ channel }) => {
    const ch = String(channel || "");
    const adapter = adapters.get(ch);
    if (!adapter || typeof adapter.fetchModels !== "function") return fail(`未知渠道 "${ch}"`);


    const needAuth = adapter.modelsNeedAuth !== false;
    const acc = needAuth ? pool.poolAccounts(ch).find((a) => a.status === "online" && a.hasToken) : null;
    if (needAuth && !acc) return fail(`${store.channelDisplay(ch)}号池无可用账号，无法拉取模型目录`);
    const secrets = acc ? store.accountSecrets(store.getAccount(acc.id)) : null;
    const r = await adapter.fetchModels(acc, secrets);
    if (!r || !r.ok || !Array.isArray(r.models) || !r.models.length) {
      oplog.log("error", "模型目录", `${store.channelDisplay(ch)} 模型目录拉取失败：${(r && r.message) || "返回为空"}`, { channel: ch });
      return fail((r && r.message) || "目录拉取失败");
    }
    const file = path.join(rules.rulesDir(), "catalog.json");
    const cur = JSON.parse(JSON.stringify(rules.get("catalog.json") || {}));
    cur[ch] = { syncedAt: Date.now(), models: r.models };
    fs.writeFileSync(file, JSON.stringify(cur, null, 2), "utf8");
    rules.reload("catalog.json");
    const withRate = r.models.filter((m) => m && m.rate != null).length;
    oplog.log("info", "模型目录", `${store.channelDisplay(ch)} 模型目录已同步（${r.models.length} 个模型）`, { channel: ch });
    return ok({ channel: ch, count: r.models.length, withRate });
  }));

  ipcMain.handle("proxy_provider_list", handle(() => ok({ providers: provider.list() })));
  ipcMain.handle("proxy_provider_create", handle(({ keys, ...input }) => {
    const r = provider.create(input);
    if (!r.ok) return r;


    const added = [];
    for (const k of Array.isArray(keys) ? keys : []) {
      const a = provider.addKey(r.provider.id, typeof k === "string" ? { key: k } : k);
      if (a.ok) added.push(a.id);
    }
    return ok({ provider: r.provider, keyIds: added });
  }));
  ipcMain.handle("proxy_provider_update", handle((input) => provider.update(input.id, input)));
  ipcMain.handle("proxy_provider_delete", handle(({ id }) => provider.remove(id)));
  ipcMain.handle("proxy_provider_add_key", handle(({ id, name, key }) => provider.addKey(id, { name, key })));
  ipcMain.handle("proxy_provider_remove_key", handle(({ accountId }) => provider.removeKey(accountId)));


  ipcMain.handle("proxy_provider_test", handle((input) => provider.probe(input)));
  ipcMain.handle("proxy_provider_fetch_models", handle(({ id }) => provider.fetchModels(id)));


  ipcMain.handle("proxy_ccswitch_status", handle(() => ccswitch.status()));
  ipcMain.handle("proxy_ccswitch_register", handle(({ appType, apiKey, model, port }) => {
    const r = ccswitch.register({ appType, apiKey, model, port });
    oplog.log(r && r.ok === false ? "error" : "info", "生态接入",
      r && r.ok ? `CC Switch 已注册（${String(appType || "")}，${r.action === "updated" ? "更新条目" : "新增条目"}）` : r && r.message || "注册失败",
      { target: String(appType || "") });
    return r;
  }));

  ipcMain.handle("proxy_ide_switch", handle(async ({ accountId, confirmAck }) => {
    const r = await ideswitch.switchIdeAccount(accountId, { confirmAck: !!confirmAck });

    if (r && r.ok && r.needConfirm) return r;
    const acc = store.getAccount(accountId);
    oplog.log(r && r.ok === false ? "error" : "info", "切换账号",
      r && r.ok ? `IDE 切号${acc ? `至「${acc.name}」` : ""}${r.relaunched ? "，客户端已重启" : ""}` : r && r.message || "IDE 切号失败",
      { target: acc && acc.name });
    return r;
  }));
  ipcMain.handle("proxy_ide_status", handle(() => ideswitch.ideSwitchStatus()));

  ipcMain.handle("proxy_zcode_switch_rollback", handle(() => require("./zcodeSwitch.cjs").rollbackLatest()));

  ipcMain.handle("proxy_zcode_device_status", handle(() => require("./zcodeSwitch.cjs").deviceStatus()));

  ipcMain.handle("proxy_zcode_device_repair", handle(({ all } = {}) => require("./zcodeSwitch.cjs").repairDeviceMid({ all: !!all })));


  ipcMain.handle("proxy_zcode_claim_mode", handle(({ accountId, confirmAck } = {}) =>
    require("./zcodeSwitch.cjs").enterClaimMode(String(accountId || ""), { confirmAck: !!confirmAck })));

  ipcMain.handle("proxy_zcode_restore_mid", handle(({ confirmAck } = {}) =>
    require("./zcodeSwitch.cjs").restoreRemoteMid({ confirmAck: !!confirmAck })));

  ipcMain.handle("proxy_zcode_solve_captcha", handle(async ({ accountId }) => {
    if (!accountId) return fail("缺少账号 ID");
    const rawAcc = store.getAccount(accountId);
    if (!rawAcc) return fail("未找到指定账号");
    const acc = store.accountView(rawAcc);
    if (acc.channel !== "zcode") return fail("该渠道不支持此人机校验");
    const secrets = store.accountSecrets(rawAcc);
    const ad = adapters.get("zcode");
    if (!ad || typeof ad.solveCaptcha !== "function") return fail("适配器不支持人机校验");
    const r = await ad.solveCaptcha(acc, secrets);
    if (r.ok) {
      pool.releaseCool(acc.id);
      store.clearError(acc.id);
      store.updateAccount(acc.id, { status: "online", coolUntil: 0, coolReason: "" });
      events.emit({ type: "credits" });
      credits.refreshAccount(acc.id).catch(() => {});
    }
    return r;
  }));


  ipcMain.handle("proxy_oplog_list", handle(({ from, to, level, op, limit, offset }) =>
    oplog.list({ from, to, level, op, limit, offset })));
  ipcMain.handle("proxy_oplog_ops", handle(() => oplog.listOps()));
  ipcMain.handle("proxy_oplog_export", handle(({ from, to, level, op }) => {
    const rows = oplog.exportRows({ from, to, level, op });
    const { app } = require("electron");
    const dir = app.getPath("downloads");

    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
    const file = path.join(dir, `proxy-oplog-${stamp}.xlsx`);
    const p2 = (n) => String(n).padStart(2, "0");
    const fmtTs = (ts) => {
      const d = new Date(ts);
      return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
    };
    const buf = xlsx.buildXlsx({
      sheetName: "操作日志",
      headers: ["时间", "等级", "操作", "渠道", "对象", "内容", "详情"],
      rows: rows.map((r) => [fmtTs(r.ts), r.level, r.op, r.channel, r.target, r.message, r.detail]),
      widths: [20, 8, 12, 16, 22, 60, 40],
    });
    fs.writeFileSync(file, buf);
    return ok({ path: file, count: rows.length, message: rows.length ? `导出成功（${rows.length} 条记录）：${file}` : "导出成功，但当前筛选条件下没有任何记录" });
  }));

  ipcMain.handle("proxy_netproxy_list", handle(() => netproxy.list()));
  ipcMain.handle("proxy_netproxy_save", handle((args) => netproxy.save(args)));
  ipcMain.handle("proxy_netproxy_remove", handle((args) => netproxy.remove(args)));
  ipcMain.handle("proxy_netproxy_toggle", handle((args) => netproxy.toggle(args)));
  ipcMain.handle("proxy_netproxy_test", handle(async (args) => netproxy.test(args)));
  ipcMain.handle("proxy_netproxy_settings", handle((args) => netproxy.saveSettings(args)));

  ipcMain.handle("proxy_stats_overview", handle(({ from, to, granularity }) =>
    store.statsOverview({ from, to, granularity })));
  ipcMain.handle("proxy_stats_detail", handle(({ from, to, page, pageSize, channel, keyId, key, model, status }) =>
    store.statsDetail({ from, to, page, pageSize, channel, keyId, key, model, status })));


  ipcMain.handle("proxy_stats_cleanup", handle(({ days, all }) => {
    const r = store.cleanupUsage(Math.round(Number(days)) || Number(settings().usageRetentionDays) || 90, !!all);
    oplog.log("info", "用量统计", all ? `手动清空全部请求流水（${r.deleted} 条）` : `按保留期手动清理请求流水（${r.deleted} 条）`, { target: "usage_requests" });
    return r;
  }));
  ipcMain.handle("proxy_recent", handle(({ limit }) => store.recentRequests(limit)));


  ipcMain.handle("proxy_rules_list", handle(() => rules.list()));
  ipcMain.handle("proxy_open_rules_dir", handle(async () => {
    await platform.openPath(rules.rulesDir());
    return ok({});
  }));
  ipcMain.handle("proxy_open_data_dir", handle(async () => {
    await platform.openPath(store.proxyDir());
    return ok({});
  }));
  ipcMain.handle("proxy_vault_status", handle(() => ({
    encrypted: vaultOk(),
    driver: store.driver(),
    dataDir: store.proxyDir(),
  })));

  ipcMain.handle("proxy_poolsync_status", handle(() => poolsync.progress()));
  ipcMain.handle("proxy_poolsync_run", handle(async ({ channel }) => {
    if (poolsync.progress().running) return fail("号池同步已在进行中");

    const r = await poolsync.run({ channel: channel ? String(channel) : "" });
    oplog.log(r && r.ok === false ? "error" : "info", "号池同步",
      r && r.message ? String(r.message) : `号池同步完成${channel ? `（${store.channelDisplay(channel)}）` : ""}`,
      { channel: channel ? String(channel) : "", detail: r && r.lastError ? String(r.lastError) : "" });
    return r;
  }));
  ipcMain.handle("proxy_poolsync_cancel", handle(() => {
    const r = poolsync.cancel();
    oplog.log("info", "号池同步", "号池同步已取消");
    return r;
  }));
}


module.exports = { boot, shutdown, stopTimers, setRuntime, register, settings, checkinJitterOffset, checkinPlannedAt, checkinDueKey, parseAccountsJson, normalizeAccountJson, METADATA_ONLY_MESSAGE };
