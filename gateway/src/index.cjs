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
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PROJECT_ROOT = path.join(__dirname, "..", "..");
const PROXY_DIR = path.join(PROJECT_ROOT, "electron", "backend", "proxy");
const BACKEND_DIR = path.join(PROJECT_ROOT, "electron", "backend");


process.env.AGENTHUB_DATA_DIR = process.env.AGENTHUB_DATA_DIR || path.join(process.cwd(), "data");

if (!process.env.AGENTHUB_SECRET_KEY && process.env.AGENTHUB_ALLOW_PLAINTEXT !== "1") {
  console.error("[AgentHub Gateway] 拒绝启动：未设置 AGENTHUB_SECRET_KEY，凭据无法加密落盘。");
  console.error("  生产部署：AGENTHUB_SECRET_KEY=$(openssl rand -base64 32)");
  console.error("  仅本地调试需要明文：设 AGENTHUB_ALLOW_PLAINTEXT=1");
  process.exit(1);
}

const express = require("express");
const config = require(path.join(BACKEND_DIR, "config.cjs"));
const { collectCommands, modeOf, DENY } = require("./commands.cjs");
const platform = require(path.join(PROXY_DIR, "platform", "index.cjs"));
const store = require(path.join(PROXY_DIR, "store.cjs"));
const server = require(path.join(PROXY_DIR, "server.cjs"));
const pool = require(path.join(PROXY_DIR, "pool.cjs"));
const adapters = require(path.join(PROXY_DIR, "adapters.cjs"));
const discovery = require(path.join(PROXY_DIR, "discovery.cjs"));
const poolsync = require(path.join(PROXY_DIR, "poolsync.cjs"));
const proxyIndex = require(path.join(PROXY_DIR, "index.cjs"));

const PORT = Number(process.env.AGENTHUB_PROXY_PORT) || 9527;
const BIND = process.env.AGENTHUB_HOST || "0.0.0.0";
const ADMIN_PORT = Number(process.env.AGENTHUB_ADMIN_PORT) || 9528;
const ADMIN_TOKEN = String(process.env.AGENTHUB_ADMIN_TOKEN || "");

const ADMIN_READONLY_TOKEN = String(process.env.AGENTHUB_ADMIN_READONLY_TOKEN || "");

const ADMIN_BIND = process.env.AGENTHUB_ADMIN_HOST || (ADMIN_TOKEN || ADMIN_READONLY_TOKEN ? "0.0.0.0" : "127.0.0.1");


const PUBLIC_PATHS = new Set(["/api/livez", "/api/readyz", "/api/capabilities"]);
const BODY_LIMIT = "4mb";
const DRAIN_TIMEOUT_MS = 15000;

const UI_DIR = process.env.AGENTHUB_UI_DIR || path.join(__dirname, "..", "public");

let adminServer = null;
let lockFile = null;
let commandTable = null;


function gatewaySettings() {
  return Object.assign({}, config.loadConfig().proxy, { port: PORT, bind: BIND });
}


function adminTokenOk(token, expected) {
  const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();
  return crypto.timingSafeEqual(digest(token), digest(expected));
}


function requireFull(req, res) {
  if (req.adminScope === "full") return true;
  res.status(403).json({ ok: false, message: "只读令牌不能执行该操作（需要完整管理 token）" });
  return false;
}

function acquireLock() {
  const file = path.join(process.env.AGENTHUB_DATA_DIR, "gateway.lock");
  try {
    if (fs.existsSync(file)) {
      const [host, pidStr] = String(fs.readFileSync(file, "utf8")).trim().split(":");
      const pid = Number(pidStr);
      if (host === os.hostname() && Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        let alive = false;
        try {
          process.kill(pid, 0);
          alive = true;
        } catch (e) {
          alive = e.code !== "ESRCH";
        }
        if (alive) {
          console.error(`[AgentHub Gateway] 拒绝启动：数据目录已被本机 pid ${pid} 占用（${file}）`);
          process.exit(1);
        }
      }
    }
    fs.writeFileSync(file, `${os.hostname()}:${process.pid}`);
    return file;
  } catch (e) {
    platform.log("warn", "[gateway] 锁文件不可用，跳过单实例检查", { message: String((e && e.message) || e) });
    return null;
  }
}

async function main() {
  lockFile = acquireLock();
  console.log(`[AgentHub Gateway] 启动中 platform=${platform.form()} version=${platform.version()}`);
  console.log(`[AgentHub Gateway] 数据目录 ${process.env.AGENTHUB_DATA_DIR}`);
  console.log(`[AgentHub Gateway] 凭据加密 ${process.env.AGENTHUB_SECRET_KEY ? "AES-256-GCM (AGENTHUB_SECRET_KEY)" : "无（AGENTHUB_ALLOW_PLAINTEXT=1 已放行明文）"}`);

  const cfg = config.loadConfig();
  if (cfg.proxy.restoreOnLaunch || cfg.proxy.channelEnabled.qoder !== false || cfg.proxy.channelEnabled.qoder_intl !== false) {
    cfg.proxy.restoreOnLaunch = false;
    cfg.proxy.channelEnabled = Object.assign({}, cfg.proxy.channelEnabled, { qoder: false, qoder_intl: false });
    config.saveConfig(cfg);
  }

  await proxyIndex.boot();
  commandTable = collectCommands();

  const started = await server.start(gatewaySettings);
  if (!started.ok) {
    console.error("[AgentHub Gateway] 反代网关启动失败:", started.message);
    process.exit(1);
  }
  console.log(`✅ [AgentHub Gateway] 反代网关已监听 ${BIND}:${PORT}/v1（chat/completions · messages · responses · models）`);

  adminServer = startAdmin();
  const authDesc = ADMIN_TOKEN && ADMIN_READONLY_TOKEN
    ? "Bearer token + 只读 token 鉴权"
    : ADMIN_TOKEN
      ? "Bearer token 鉴权"
      : ADMIN_READONLY_TOKEN
        ? "仅只读 token 鉴权"
        : "未设 token，仅回环可达";
  console.log(`✅ [AgentHub Gateway] 管理 API 已监听 ${ADMIN_BIND}:${ADMIN_PORT}（${authDesc}）`);
}

function handle(fn) {
  const fail = (res, e) => {
    if (!res.headersSent) res.status(500).json({ ok: false, message: String((e && e.message) || e) });
  };
  return (req, res) => {
    try {
      const out = fn(req, res);
      if (out && typeof out.then === "function") out.catch((e) => fail(res, e));
      return out;
    } catch (e) {
      fail(res, e);
    }
  };
}

function adminAuth(req, res, next) {


  const lowerPath = String(req.path || "").toLowerCase();
  if (!lowerPath.startsWith("/api/")) return next();
  if (PUBLIC_PATHS.has(lowerPath)) return next();
  if (!ADMIN_TOKEN && !ADMIN_READONLY_TOKEN) {
    req.adminScope = "full";
    return next();
  }
  const hdr = String(req.headers.authorization || "");
  const bearer = hdr.startsWith("Bearer ") ? hdr.slice(7) : "";
  const token = bearer || String(req.headers["x-admin-token"] || "");
  if (token && ADMIN_TOKEN && adminTokenOk(token, ADMIN_TOKEN)) {
    req.adminScope = "full";
    return next();
  }
  if (token && ADMIN_READONLY_TOKEN && adminTokenOk(token, ADMIN_READONLY_TOKEN)) {
    req.adminScope = "read";
    return next();
  }
  res.status(401).json({ ok: false, message: "管理 token 缺失或错误（Authorization: Bearer <AGENTHUB_ADMIN_TOKEN>）" });
}

function registerProbes(app) {

  app.get("/api/livez", (req, res) => res.json({ ok: true }));
  app.get("/api/readyz", (req, res) => {
    let ready = false;
    try {
      const chList = typeof store.channelList === "function" ? store.channelList() : store.CHANNELS;
      ready = chList.some((c) => adapters.channelOn(c.id) && pool.poolSummary(c.id).onlineCount > 0);
    } catch {   }
    res.status(ready ? 200 : 503).json({ ok: ready });
  });
  app.get("/api/status", (req, res) => {
    res.json({
      ok: true,
      gateway: server.status(),

      today: store.statsToday(),
      channels: store.CHANNELS.filter((c) => adapters.channelOn(c.id)).map((c) => ({
        id: c.id,
        display: c.display,
        ...pool.poolSummary(c.id),
      })),
      keyCount: store.listKeys().length,
      platform: platform.form(),
      version: platform.version(),
      dataDir: process.env.AGENTHUB_DATA_DIR,
      encryption: process.env.AGENTHUB_SECRET_KEY ? "aes-256-gcm" : "plaintext",
      adminAuth:
        !ADMIN_TOKEN && !ADMIN_READONLY_TOKEN
          ? "loopback-only"
          : [ADMIN_TOKEN && "token", ADMIN_READONLY_TOKEN && "readonly"].filter(Boolean).join("+"),
    });
  });
}

function registerKeyRoutes(app) {
  app.get("/api/keys", handle((req, res) => {
    res.json({ ok: true, keys: store.listKeys().map((k) => Object.assign({}, k, { secret: undefined })) });
  }));
  app.post("/api/keys", (req, res) => {
    if (!requireFull(req, res)) return;
    try {
      const { name, route, routeOrder, dailyQuota, rateLimit, allowedChannels, allowedModels } = req.body || {};
      const r = store.createKey({ name, route, routeOrder, dailyQuota, rateLimit, allowedChannels, allowedModels });
      res.status(201).json({ ok: true, id: r.id, secret: r.secret });
    } catch (e) {
      res.status(400).json({ ok: false, message: String((e && e.message) || e) });
    }
  });
}

function registerPoolRoutes(app) {
  app.get("/api/accounts", handle((req, res) => {
    res.json({ ok: true, accounts: store.listAccounts() });
  }));

  app.post("/api/accounts/import", handle((req, res) => {
    if (!requireFull(req, res)) return;
    const body = req.body || {};

    if (!Array.isArray(body) && body.format === "agenthub-accounts") {
      res.status(400).json({
        ok: false,
        imported: 0,
        total: Array.isArray(body.accounts) ? body.accounts.length : 0,
        message: proxyIndex.METADATA_ONLY_MESSAGE,
        results: [],
      });
      return;
    }
    const list = Array.isArray(body) ? body : Array.isArray(body.accounts) ? body.accounts : [body.candidate || body];
    const channel = Array.isArray(body) ? "" : String(body.channel || "");
    const results = list.map((c) => {
      try {
        const r = discovery.importCandidate(c, channel || undefined);
        return { ok: true, id: r.id, updated: !!r.updated };
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) };
      }
    });
    const okCount = results.filter((r) => r.ok).length;
    res.status(okCount ? 200 : 400).json({ ok: okCount > 0, imported: okCount, total: list.length, results });
  }));
  app.get("/api/channels", handle((req, res) => {
    res.json({
      ok: true,
      channels: store.CHANNELS.map((c) => ({
        id: c.id,
        display: c.display,
        domain: c.domain || "",
        costTier: c.costTier || "",
        enabled: adapters.channelOn(c.id),
        pool: pool.poolSummary(c.id),
      })),
    });
  }));
  app.get("/api/models", handle((req, res) => {
    res.json({ ok: true, models: adapters.listableModels(config.loadConfig().proxy) });
  }));
}

function registerConfigRoutes(app) {
  app.get("/api/config", handle((req, res) => {
    res.json({ ok: true, config: JSON.parse(JSON.stringify(config.loadConfig().proxy)) });
  }));
  app.get("/api/config/webdav", handle((req, res) => {
    res.json({ ok: true, webdav: config.maskedSharedWebdav() });
  }));

  app.put("/api/config/webdav", handle((req, res) => {
    if (!requireFull(req, res)) return;
    const r = config.saveSharedWebdav(req.body || {});
    res.status(r.ok ? 200 : 400).json(r.ok ? { ok: true, webdav: config.maskedSharedWebdav() } : r);
  }));

  app.get("/api/backup", handle((req, res) => {
    if (!requireFull(req, res)) return;
    const target = path.join(os.tmpdir(), `agenthub-stats-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.db`);
    try {
      store.vacuumInto(target);
      res.download(target, "stats.db", () => { try { fs.unlinkSync(target); } catch {   } });
    } catch (e) {
      try { fs.unlinkSync(target); } catch {   }
      throw e;
    }
  }));
}

function registerRpcRoutes(app) {
  app.get("/api/capabilities", (req, res) => {
    res.json({
      ok: true,
      platform: platform.form(),
      version: platform.version(),
      modules: ["proxy"],
      features: { serviceControl: false, sse: true, fileDialog: false },

      commands: Object.fromEntries(
        [...commandTable.keys()].map((cmd) => {
          const mode = modeOf(cmd);
          return [cmd, mode === "deny" ? { mode, reason: DENY[cmd] } : { mode }];
        })
      ),
    });
  });

  app.post("/api/rpc", handle(async (req, res) => {
    const cmd = String((req.body || {}).cmd || "");
    const handler = commandTable.get(cmd);
    if (!handler) {
      res.status(404).json({ ok: false, message: `未知命令：${cmd || "(空)"}` });
      return;
    }
    if (modeOf(cmd) === "deny") {
      res.status(403).json({ ok: false, message: DENY[cmd] });
      return;
    }
    if (req.adminScope === "read" && modeOf(cmd) !== "read") {
      res.status(403).json({ ok: false, message: "只读令牌只能执行监视类命令（需要完整管理 token）" });
      return;
    }

    const out = await handler(null, req.body.args || {});

    if (req.adminScope === "read" && cmd === "proxy_keys_list" && Array.isArray(out)) {
      res.json(out.map((k) => (k && typeof k === "object" ? Object.assign({}, k, { secret: undefined }) : k)));
      return;
    }
    res.json(out);
  }));
}

const sseClients = new Set();
function registerEventRoutes(app) {
  app.get("/api/events", (req, res) => {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    res.write(": connected\n\n");
    sseClients.add(res);
    const off = platform.onEmit((payload) => {
      try {
        res.write(`data: ${JSON.stringify({ event: "proxy", ...payload })}\n\n`);
      } catch {

      }
    });
    const keepAlive = setInterval(() => {
      try {
        res.write(": ka\n\n");
      } catch {

      }
    }, 25000);
    req.on("close", () => {
      clearInterval(keepAlive);
      off();
      sseClients.delete(res);
    });
  });
}

function registerUiRoutes(app) {
  const indexFile = path.join(UI_DIR, "index.html");
  if (!fs.existsSync(indexFile)) {
    console.log(`[AgentHub Gateway] 未内置 Web UI（${UI_DIR}/index.html 不存在），仅提供管理 API`);
    return;
  }
  app.use(express.static(UI_DIR, { index: false }));

  app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(indexFile));
  console.log(`[AgentHub Gateway] Web UI 已挂载：${UI_DIR}`);
}

function startAdmin() {
  const app = express();
  app.set("case sensitive routing", true);
  app.use(express.json({ limit: BODY_LIMIT }));
  app.use(adminAuth);
  registerProbes(app);
  registerKeyRoutes(app);
  registerPoolRoutes(app);
  registerConfigRoutes(app);
  registerRpcRoutes(app);
  registerEventRoutes(app);
  registerUiRoutes(app);

  const srv = app.listen(ADMIN_PORT, ADMIN_BIND);

  srv.on("error", (e) => {
    console.error(`[AgentHub Gateway] 管理 API 监听 ${ADMIN_BIND}:${ADMIN_PORT} 失败:`, e.message);
    process.exit(1);
  });
  return srv;
}


let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[AgentHub Gateway] 收到 ${signal}，开始停机…`);
  try { if (adminServer) adminServer.close(); } catch {   }
  for (const c of sseClients) { try { c.end(); } catch {   } }
  try { proxyIndex.stopTimers(); } catch {   }
  try { await poolsync.cancel(); } catch {   }
  const drained = await server.drainAndStop({ timeoutMs: DRAIN_TIMEOUT_MS });
  console.log(`[AgentHub Gateway] 反代网关已停（在途 ${drained.active}，${drained.drained ? "已排空" : "超时强断"}）`);
  try { store.close(); } catch {   }
  if (lockFile) { try { fs.unlinkSync(lockFile); } catch {   } }
  process.exit(0);
}
process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
process.on("SIGINT", () => { void shutdown("SIGINT"); });

main().catch((e) => {
  console.error("[AgentHub Gateway] 启动失败:", (e && e.stack) || e);
  process.exit(1);
});
