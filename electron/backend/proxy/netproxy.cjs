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
const store = require("./store.cjs");
const config = require("../config.cjs");
const oplog = require("./oplog.cjs");
const util = require("./util.cjs");


const FILE_NAME = "netproxy.json";

const DEFAULT_TEST_URL = "https://api.deepseek.com/";

const IP_ECHO_URL = "https://api.ipify.org?format=json";

const DEFAULT_TIMEOUT_MS = 15000;

const IP_LOOKUP_MAX_MS = 6000;

const MAX_DISPATCHERS = 24;

const MAX_NAME = 60;
const MAX_HOST = 255;
const MAX_USER = 200;
const MAX_TEST_URL = 500;

const MODES = new Set(["off", "fixed", "rotate"]);
const PROTOCOLS = new Set(["http", "socks5"]);


function emptyState() {
  return {
    version: 1,
    mode: "off",
    fixedId: "",
    settings: { testUrl: "", timeoutMs: DEFAULT_TIMEOUT_MS },
    items: [],
  };
}

function filePath() {
  return path.join(store.proxyDir(), FILE_NAME);
}

let cache = { mtimeMs: -1, size: -1, state: null };


function readState() {
  const p = filePath();
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    cache = { mtimeMs: -1, size: -1, state: emptyState() };
    return cache.state;
  }
  if (cache.state && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.state;
  let state = emptyState();
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    if (raw && typeof raw === "object") {
      state = {
        version: 1,
        mode: MODES.has(String(raw.mode)) ? String(raw.mode) : "off",
        fixedId: typeof raw.fixedId === "string" ? raw.fixedId : "",
        settings: {
          testUrl: typeof raw.settings?.testUrl === "string" ? raw.settings.testUrl : "",
          timeoutMs: clampTimeout(raw.settings?.timeoutMs),
        },
        items: Array.isArray(raw.items) ? raw.items.filter((it) => it && typeof it === "object") : [],
      };
    }
  } catch {

  }
  cache = { mtimeMs: st.mtimeMs, size: st.size, state };
  return state;
}


function writeState(state) {
  const p = filePath();
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, p);
  cache = { mtimeMs: -1, size: -1, state: null };
}

function clampTimeout(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(120000, Math.max(1000, Math.round(n)));
}

function text(v, max) {
  const s = v == null ? "" : String(v).trim();
  return s.length > max ? s.slice(0, max) : s;
}


function normalizeDraft(raw) {
  const name = text(raw.name, MAX_NAME);
  if (!name) throw new Error("请填写代理名称");
  const host = text(raw.host, MAX_HOST);
  if (!host) throw new Error("请填写代理主机地址");
  const port = Number(raw.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("代理端口必须是 1-65535 的整数");
  const protocol = String(raw.protocol || "http").toLowerCase();
  if (!PROTOCOLS.has(protocol)) throw new Error("代理协议只支持 http 或 socks5");
  return {
    name,
    protocol,
    host,
    port,
    username: text(raw.username, MAX_USER),
    enabled: raw.enabled !== false,
  };
}


function describe(item) {
  return {
    id: item.id,
    name: item.name || "",
    protocol: item.protocol === "socks5" ? "socks5" : "http",
    host: item.host || "",
    port: Number(item.port) || 0,
    username: item.username || "",
    hasPassword: !!item.passwordEnc,
    enabled: item.enabled !== false,
    lastTest: item.lastTest && typeof item.lastTest === "object" ? item.lastTest : null,
    createdAt: Number(item.createdAt) || 0,
    updatedAt: Number(item.updatedAt) || 0,
  };
}


function proxyUri(item) {
  const port = Number(item && item.port);
  if (!item || !item.host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const protocol = item.protocol === "socks5" ? "socks5" : "http";
  const user = item.username ? encodeURIComponent(item.username) : "";
  const pass = item.passwordEnc ? encodeURIComponent(config.decryptSecret(item.passwordEnc) || "") : "";
  const auth = user ? `${user}${pass ? `:${pass}` : ""}@` : "";
  const rawHost = String(item.host).trim();
  const host = rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost;
  return `${protocol}://${auth}${host}:${port}`;
}


function cacheKey(item) {
  const credHash = item && (item.username || item.passwordEnc)
    ? crypto.createHash("sha256").update(`${item.username || ""}\0${item.passwordEnc || ""}`).digest("hex").slice(0, 12)
    : "";
  return `${item.protocol === "socks5" ? "socks5" : "http"}://${item.host}:${Number(item.port)}#${credHash}`;
}

function evictAgent(item) {
  if (!item) return;
  const key = cacheKey(item);
  const hit = agents.get(key);
  if (hit) {
    agents.delete(key);
    try { hit?.agent?.close?.(); } catch {   }
  }
}

let rotateCursor = 0;


function pickEgress() {
  const state = readState();
  if (state.mode === "off") return null;
  if (state.mode === "fixed") {
    const hit = state.items.find((it) => it.id === state.fixedId && it.enabled !== false);
    return hit && proxyUri(hit) ? hit : null;
  }

  const usable = state.items.filter((it) => it.enabled !== false && proxyUri(it));
  if (!usable.length) return null;
  const item = usable[rotateCursor % usable.length];
  rotateCursor = (rotateCursor + 1) % 1e9;
  return item;
}

const agents = new Map();

function agentFor(item) {
  const key = cacheKey(item);
  const hit = agents.get(key);
  if (hit) {
    agents.delete(key);
    agents.set(key, { at: Date.now(), agent: hit.agent });
    return hit.agent;
  }
  const uri = proxyUri(item);
  if (!uri) return null;


  const { ProxyAgent } = require("undici");
  const agent = new ProxyAgent(uri);
  agents.set(key, { at: Date.now(), agent });
  while (agents.size > MAX_DISPATCHERS) {
    const oldest = agents.keys().next().value;
    const dead = agents.get(oldest);
    agents.delete(oldest);
    try { dead?.agent?.close?.(); } catch {   }
  }
  return agent;
}


function closeAll() {
  for (const { agent } of agents.values()) {
    try { agent?.close?.(); } catch {   }
  }
  agents.clear();
}

async function fetchThrough(url, opts) {
  const item = pickEgress();
  if (!item) return fetch(url, opts);
  const agent = agentFor(item);
  if (!agent) return fetch(url, opts);
  const { fetch: undiciFetch } = require("undici");
  try {
    return await undiciFetch(url, { ...(opts || {}), dispatcher: agent });
  } catch (e) {

    if (e && typeof e === "object") {
      e.netproxy = { id: item.id, name: item.name, protocol: item.protocol, host: item.host, port: item.port };
    }
    throw e;
  }
}

function describeError(e) {
  const parts = [];
  let cur = e;
  for (let i = 0; i < 5 && cur; i++) {
    const t = String(cur.message || cur);
    if (t && !parts.includes(t)) parts.push(t);
    cur = cur.cause;
  }
  return parts.join(" → ") || "连接失败";
}

async function testEgress(item, settings) {
  const uri = proxyUri(item);
  if (!uri) return { success: false, status: null, ip: "", durationMs: 0, error: "代理地址不完整" };
  const timeoutMs = clampTimeout(settings && settings.timeoutMs);
  const target = text(settings && settings.testUrl, MAX_TEST_URL) || DEFAULT_TEST_URL;
  const started = Date.now();
  let agent;
  try {
    const { ProxyAgent, fetch: undiciFetch } = require("undici");
    agent = new ProxyAgent(uri);
    const resp = await undiciFetch(target, {
      dispatcher: agent,
      headers: { Accept: "application/json, */*" },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const durationMs = Date.now() - started;

    try { await resp.body?.cancel?.(); } catch {   }
    const ip = await readExitIp(agent, Math.min(timeoutMs, IP_LOOKUP_MAX_MS));
    return { success: true, status: resp.status, ip, durationMs, error: "" };
  } catch (e) {
    const timedOut = e && (e.name === "TimeoutError" || e.name === "AbortError" || e.code === "UND_ERR_CONNECT_TIMEOUT");
    return {
      success: false,
      status: null,
      ip: "",
      durationMs: Date.now() - started,
      error: timedOut ? `连接超时（${Math.round(timeoutMs / 1000)} 秒）` : describeError(e),
    };
  } finally {
    try { await agent?.close?.(); } catch {   }
  }
}


async function readExitIp(agent, timeoutMs) {
  try {
    const { fetch: undiciFetch } = require("undici");
    const resp = await undiciFetch(IP_ECHO_URL, {
      dispatcher: agent,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) return "";
    const data = await resp.json().catch(() => null);
    return data && typeof data.ip === "string" ? data.ip : "";
  } catch {
    return "";
  }
}

function list() {
  const state = readState();
  return {
    ok: true,
    mode: state.mode,
    fixedId: state.fixedId,
    settings: {
      testUrl: state.settings.testUrl,
      timeoutMs: state.settings.timeoutMs,
      defaultTestUrl: DEFAULT_TEST_URL,
      defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
    },
    items: state.items.map(describe),
  };
}


function save(raw) {
  const state = readState();
  const fields = normalizeDraft(raw || {});
  const id = text(raw && raw.id, 64);
  const now = Date.now();
  if (id) {
    const idx = state.items.findIndex((it) => it.id === id);
    if (idx < 0) throw new Error("代理不存在（可能已被删除）");
    const cur = state.items[idx];
    const next = { ...cur, ...fields, updatedAt: now };

    if (raw.clearPassword === true) next.passwordEnc = "";
    if (typeof raw.password === "string" && raw.password !== "") next.passwordEnc = config.encryptSecret(raw.password);
    state.items[idx] = next;
    writeState(state);
    evictAgent(cur);
    evictAgent(next);
    oplog.log("info", "网络代理", `已更新出口「${fields.name}」（${fields.protocol} ${fields.host}:${fields.port}）`);
    return { ok: true, item: describe(next) };
  }
  const item = {
    id: util.uuid(),
    ...fields,
    passwordEnc: typeof raw.password === "string" && raw.password ? config.encryptSecret(raw.password) : "",
    lastTest: null,
    createdAt: now,
    updatedAt: now,
  };
  state.items.push(item);
  writeState(state);
  oplog.log("info", "网络代理", `已新增出口「${fields.name}」（${fields.protocol} ${fields.host}:${fields.port}）`);
  return { ok: true, item: describe(item) };
}

function remove(raw) {
  const state = readState();
  const id = text(raw && raw.id, 64);
  const idx = state.items.findIndex((it) => it.id === id);
  if (idx < 0) throw new Error("代理不存在（可能已被删除）");
  const [gone] = state.items.splice(idx, 1);

  if (state.fixedId === id) {
    state.fixedId = "";
    if (state.mode === "fixed") state.mode = "off";
  }
  writeState(state);
  evictAgent(gone);
  oplog.log("info", "网络代理", `已删除出口「${gone.name || id}」`);
  return { ok: true };
}

function toggle(raw) {
  const state = readState();
  const id = text(raw && raw.id, 64);
  const item = state.items.find((it) => it.id === id);
  if (!item) throw new Error("代理不存在（可能已被删除）");
  item.enabled = raw.enabled !== false;
  item.updatedAt = Date.now();
  writeState(state);
  oplog.log("info", "网络代理", `${item.enabled ? "已启用" : "已停用"}出口「${item.name || id}」`);
  return { ok: true, item: describe(item) };
}


async function test(raw) {
  const state = readState();
  const id = text(raw && raw.id, 64);
  if (id) {
    const item = state.items.find((it) => it.id === id);
    if (!item) throw new Error("代理不存在（可能已被删除）");
    const result = await testEgress(item, state.settings);

    const latest = readState();
    const idx = latest.items.findIndex((it) => it.id === id);
    if (idx >= 0) {
      latest.items[idx] = { ...latest.items[idx], lastTest: { ...result, at: Date.now() } };
      writeState(latest);
    }
    oplog.log(result.success ? "info" : "warn", "网络代理",
      `测试出口「${item.name || id}」${result.success ? `通过（HTTP ${result.status}${result.ip ? ` · 出口 ${result.ip}` : ""} · ${result.durationMs}ms）` : `失败：${result.error}`}`);
    return { ok: true, ...result };
  }
  const draft = raw && raw.draft;
  if (!draft || typeof draft !== "object") throw new Error("缺少要测试的代理");
  const fields = normalizeDraft(draft);
  const probe = {
    ...fields,
    passwordEnc: typeof draft.password === "string" && draft.password ? config.encryptSecret(draft.password) : "",
  };
  const result = await testEgress(probe, state.settings);
  return { ok: true, ...result };
}


function saveSettings(raw) {
  const state = readState();
  if (raw && raw.mode != null) {
    const mode = String(raw.mode);
    if (!MODES.has(mode)) throw new Error("出口策略只支持 off / fixed / rotate");
    state.mode = mode;
  }
  if (raw && raw.fixedId != null) {
    const fixedId = text(raw.fixedId, 64);
    if (fixedId && !state.items.some((it) => it.id === fixedId)) throw new Error("指定的固定出口不存在");
    state.fixedId = fixedId;
  }
  if (state.mode === "fixed" && !state.fixedId) throw new Error("选择「固定出口」时必须指定一条出口");
  if (raw && raw.testUrl != null) {
    const url = text(raw.testUrl, MAX_TEST_URL);
    if (url && !/^https?:\/\//i.test(url)) throw new Error("测试网址要以 http:// 或 https:// 开头");
    state.settings.testUrl = url;
  }
  if (raw && raw.timeoutMs != null) state.settings.timeoutMs = clampTimeout(raw.timeoutMs);
  writeState(state);
  oplog.log("info", "网络代理", `出口策略已更新：${state.mode === "off" ? "直连" : state.mode === "fixed" ? `固定出口（${state.fixedId}）` : "轮询启用出口"}`);
  return list();
}

module.exports = {
  list, save, remove, toggle, test, saveSettings,
  fetchThrough, closeAll,

  currentEgress: () => {
    const it = pickEgress();
    return it ? { id: it.id, name: it.name, protocol: it.protocol, host: it.host, port: it.port } : null;
  },
  DEFAULT_TEST_URL,
  DEFAULT_TIMEOUT_MS,
};
