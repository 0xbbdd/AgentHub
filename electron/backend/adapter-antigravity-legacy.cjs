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
const http = require("node:http");
const net = require("node:net");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const { rmTempDir, sweepStale } = require("./temp-util.cjs");
const { roamingAppData, localAppData } = require("./platform-paths.cjs");
const { homeDir, num } = require("./adapter-utils.cjs");

const CONV_DIR_NAME = "conversations";
const LEGACY_SOURCE_ID = "antigravity-legacy";
const LEGACY_SOURCE_NAME = "Antigravity 老数据恢复";
const LS_HTTP_PORT = 56499;
const LS_START_MS = 25_000;
const LS_RPC_TIMEOUT_MS = 30_000;
const LS_POLL_MS = 500;
const LEGACY_TMP_PREFIX = "dosage-sync-ag-legacy";
const MAX_SANDBOX_PB = 400;
const META_STATE_KEY = "antigravity-legacy:state";


const LS_CANDIDATES = [
  "%LOCALAPPDATA%/Programs/Antigravity/resources/bin/language_server.exe",
  "%APPDATA%/Antigravity/resources/bin/language_server.exe",
  path.join(homeDir(), "Applications", "Antigravity.app", "Contents", "Resources", "bin", "language_server"),
  path.join(homeDir(), ".local", "share", "Antigravity", "resources", "bin", "language_server"),
  path.join(homeDir(), ".gemini", "antigravity", "bin", "language_server.exe"),
  path.join(homeDir(), ".gemini", "antigravity", "bin", "language_server"),
];


const MIGRATION_SOURCES = [

  path.join(homeDir(), ".gemini", "antigravity-backup", "conversations"),

  path.join(homeDir(), ".gemini", "antigravity", "conversations"),

];

function expandExternal(p) {
  const s = String(p || "").trim();
  if (!s) return "";
  const home = homeDir();
  const appdata = roamingAppData(home);
  const localAppdata = localAppData(home);
  const upper = s.toUpperCase();
  if (upper.startsWith("%APPDATA%")) return path.join(appdata, s.slice(9));
  if (upper.startsWith("%LOCALAPPDATA%")) return path.join(localAppdata, s.slice(14));
  return path.isAbsolute(s) ? s : path.join(home, s);
}

function findLanguageServer() {
  for (const cand of LS_CANDIDATES) {
    const p = expandExternal(cand);
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function computeFingerprint() {
  const entries = [];
  for (const srcDir of MIGRATION_SOURCES) {
    if (!fs.existsSync(srcDir)) continue;
    let files;
    try { files = fs.readdirSync(srcDir, { withFileTypes: true }); } catch { continue; }
    for (const e of files) {
      if (!e.isFile() || !e.name.endsWith(".pb")) continue;
      try {
        const st = fs.statSync(path.join(srcDir, e.name));
        entries.push(`${e.name}:${st.size}:${Math.floor(st.mtimeMs)}`);
      } catch {   }
    }
  }
  if (!entries.length) return null;
  entries.sort();
  const hash = crypto.createHash("sha256").update(entries.join("\n")).digest("hex");
  return { hash, fileCount: entries.length, totalBytes: entries.reduce((a, s) => a + Number(s.split(":")[1]), 0) };
}

function readState() {
  try {
    const raw = require("./db.cjs").getMeta(META_STATE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeState(state) {
  try {
    require("./db.cjs").setMeta(META_STATE_KEY, JSON.stringify(state));
  } catch {   }
}

function buildSandbox() {
  const sandbox = path.join(os.tmpdir(), `${LEGACY_TMP_PREFIX}-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  const convDir = path.join(sandbox, ".gemini", "antigravity", CONV_DIR_NAME);
  fs.mkdirSync(convDir, { recursive: true });

  let copied = 0;
  const sourceHints = [];
  for (const srcDir of MIGRATION_SOURCES) {
    if (!fs.existsSync(srcDir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(srcDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".pb"));
    } catch { continue; }
    for (const e of entries) {
      if (+copied >= MAX_SANDBOX_PB) break;
      const src = path.join(srcDir, e.name);
      const dst = path.join(convDir, e.name);
      try {
        fs.copyFileSync(src, dst);
        copied++;
      } catch {   }
    }
    if (entries.length) sourceHints.push(`${srcDir}（${entries.length} 个 .pb）`);
  }

  return { sandbox, convDir, copied, sourceHints };
}

function cleanupSandbox(dir) {
  if (!dir) return;
  rmTempDir(dir);
}

function httpPostJson(port, rpcPath, body, timeoutMs = LS_RPC_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const payload = Buffer.from(JSON.stringify(body || {}), "utf8");
    const req = http.request({
      host: "127.0.0.1", port, path: `/${rpcPath}`, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": payload.length },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode || 0, text });
      });
    });
    req.on("error", () => resolve({ status: 0, text: "" }));
    req.setTimeout(timeoutMs, () => req.destroy());
    req.end(payload);
  });
}

async function waitForServer(port, deadlineMs, isDead) {
  const t0 = Date.now();
  while (Date.now() - t0 < deadlineMs) {
    if (typeof isDead === "function" && isDead()) return false;
    const r = await httpPostJson(port, "exa.language_server_pb.LanguageServerService/Heartbeat", {}, 3000);
    if (r.status === 200 && r.text) return true;
    await new Promise((r2) => setTimeout(r2, LS_POLL_MS));
  }
  return false;
}


async function probeFreePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.on("error", () => resolve(LS_HTTP_PORT));
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address() && srv.address().port;
      srv.close(() => resolve(port || LS_HTTP_PORT));
    });
  });
}

function sanitizeConversation(rec, deviceId, deviceName, nowTs) {
  if (!rec.cascadeId) return [];
  const out = [];
  (rec.generatorMetadata || []).forEach((m, idx) => {
    const u = m.chatModel?.usage;
    if (!u) return;
    const inputTokens = num(u.inputTokens);
    const outputTokens = num(u.outputTokens) + num(u.responseOutputTokens);
    const reasoningTokens = num(u.thinkingOutputTokens);
    let credits = null;
    if (u.credits != null) {
      const c = Number(u.credits);
      if (Number.isFinite(c) && c >= 0) credits = c;
    }
    const created = millisecondsFromUsage(m.chatModel?.chatStartMetadata?.createdAt, nowTs);
    out.push({
      id: `${deviceId}:${LEGACY_SOURCE_ID}:${rec.cascadeId}:${idx}`,
      deviceId,
      deviceName,
      source: LEGACY_SOURCE_ID,
      providerId: "Google",
      modelId: u.model || m.chatModel?.model || "unknown",
      sessionId: rec.cascadeId,
      inputTokens, outputTokens, reasoningTokens,
      cacheCreationTokens: 0, cacheReadTokens: 0,
      credits,
      startedAt: created,
      completedAt: created,
      status: "success",
    });
  });
  return out;
}

function millisecondsFromUsage(iso, fallback) {
  const n = Date.parse(iso || "");
  if (Number.isFinite(n) && n > 0) return Math.round(n);
  return fallback;
}

async function extractLegacy(dir, deviceId, deviceName, sinceMs, log) {

  const fp = computeFingerprint();
  if (!fp) {
    log("extract", "info", `${LEGACY_SOURCE_NAME}：没有找到任何 .pb 老数据（备份 / 现行全量未下过），跳过`);
    return [];
  }

  if (sinceMs > 0) {
    const state = readState();
    if (state && state.done && state.fingerprint === fp.hash) {
      log("extract", "info", `${LEGACY_SOURCE_NAME}：老数据已恢复且无变化（${fp.fileCount} 个 .pb），跳过`);
      return [];
    }
  }


  sweepLegacyLs();
  sweepStale(LEGACY_TMP_PREFIX);

  const lsPath = findLanguageServer();
  if (!lsPath) {
    log("extract", "warn", `${LEGACY_SOURCE_NAME}：未找到 language_server.exe（未安装 Antigravity？），跳过`);
    return [];
  }

  const { sandbox, convDir, copied, sourceHints } = buildSandbox();
  if (!copied) {
    log("extract", "info", `${LEGACY_SOURCE_NAME}：沙盒没有可恢复的 .pb，跳过`);
    cleanupSandbox(sandbox);
    return [];
  }
  log("extract", "info", `${LEGACY_SOURCE_NAME}：沙盒准备就绪，共 ${copied} 个 .pb（${sourceHints.join("；")}）`);

  const lsPort = await probeFreePort();
  let lsProc = null;
  let lsDead = false;
  try {
    lsProc = spawn(lsPath, [
      `-gemini_dir=${path.join(sandbox, ".gemini")}`,
      `-app_data_dir=antigravity`,
      "-disable_telemetry",
      `-http_server_port=${lsPort}`,
      `-https_server_port=${lsPort + 1}`,
    ], { stdio: ["pipe", "ignore", "ignore"] });
    lsProc.on("exit", () => { lsDead = true; });
    lsProc.on("error", () => { lsDead = true; });


    lsProc.stdin.write(Buffer.from([0x10, 0x01]), () => { try { lsProc.stdin.end(); } catch {   } });

    const ok = await waitForServer(lsPort, LS_START_MS, () => lsDead);
    if (!ok) {
      log("extract", "error",
        lsDead
          ? `${LEGACY_SOURCE_NAME}：language_server 启动后立即退出（被杀软拦截？），请重试或加白名单`
          : `${LEGACY_SOURCE_NAME}：language_server 启动超过 ${LS_START_MS / 1000}s 未就绪（被 360/防病毒拦截？），请重试`);
      throw new Error("language_server 未就绪");
    }


    const ids = fs.readdirSync(convDir)
      .filter((f) => f.endsWith(".pb"))
      .map((f) => f.replace(/\.pb$/, ""));

    let totalMeta = 0, totalUnread = 0, totalCalls = 0;
    const allRecords = [];
    for (let i = 0; i < ids.length; i += 10) {
      const chunk = ids.slice(i, i + 10);
      const chunkResults = await Promise.all(chunk.map((id) => (async () => {
        const r = await httpPostJson(lsPort, "exa.language_server_pb.LanguageServerService/GetCascadeTrajectoryGeneratorMetadata", { cascadeId: id });
        if (r.status !== 200) return { cascadeId: id, unreadable: true, err: r.text.slice(0, 120) };
        let parsed;
        try { parsed = JSON.parse(r.text); } catch { return { cascadeId: id, unreadable: true, err: "bad json" }; }
        const steps = parsed?.generatorMetadata && Array.isArray(parsed.generatorMetadata) ? parsed.generatorMetadata.length : 0;
        return { cascadeId: id, generatorMetadata: parsed.generatorMetadata || [], steps };
      })()));
      for (const cr of chunkResults) {
        if (cr.unreadable) { totalUnread++; continue; }
        totalMeta++;
        totalCalls += cr.steps;
        allRecords.push(...sanitizeConversation(cr, deviceId, deviceName, Date.now()));
      }
    }
    log("extract", "info", `${LEGACY_SOURCE_NAME}：读取完成 ${totalMeta} 个会话（不可用 ${totalUnread}，总调用 ${totalCalls}），生成 ${allRecords.length} 条用量记录`);


    if (totalUnread === 0) {
      writeState({ done: true, fingerprint: fp.hash, lastRunAt: Date.now() });
    } else {
      log("extract", "warn", `${LEGACY_SOURCE_NAME}：${totalUnread} 个会话未读出（implicit 轨迹 / 杀软拦截），下次同步会重试`);
    }
    return allRecords;
  } catch (e) {
    log("extract", "error", `${LEGACY_SOURCE_NAME}：恢复失败`, String(e && (e.stack || e.message || e)));
    return [];
  } finally {
    if (lsProc && !lsProc.killed) {
      try { lsProc.kill(); } catch {   }
      lsProc = null;
    }
    cleanupSandbox(sandbox);
  }
}

function sweepLegacyLs() {
  const tmpScript = path.join(os.tmpdir(), `${LEGACY_TMP_PREFIX}-sweep-${process.pid}.ps1`);
  try {
    const { execSync } = require("node:child_process");
    const script = [
      `$prefix = '${LEGACY_TMP_PREFIX}'`,
      `Get-CimInstance Win32_Process -Filter "Name='language_server.exe'" -ErrorAction SilentlyContinue |`,
      `  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($prefix) } |`,
      `  ForEach-Object { Write-Output $_.ProcessId }`,
    ].join("\n");
    fs.writeFileSync(tmpScript, script, "utf8");
    const out = execSync(
      `powershell -NoProfile -ExecutionPolicy Bypass -File "${tmpScript}"`,
      { maxBuffer: 2 * 1024 * 1024, timeout: 15000, stdio: ["ignore", "pipe", "ignore"] },
    ).toString("utf8");
    for (const line of out.split(/\r?\n/)) {
      const pid = parseInt(line.trim(), 10);
      if (!pid || pid === process.pid) continue;
      try { process.kill(pid, "SIGTERM"); } catch {   }
    }
  } catch {   } finally {
    try { fs.rmSync(tmpScript, { force: true }); } catch {   }
  }
}

function makeLog() {
  return (kind, level, message, detail) => {
    try {
      require("./db.cjs").addLog(kind, level, message, detail);
    } catch {   }
  };
}

function makeLegacyAdapter() {
  function getDeviceId() {
    const base = path.join(homeDir(), ".gemini", "antigravity");
    try {
      const text = fs.readFileSync(path.join(base, "antigravity_state.pbtxt"), "utf8");
      const m = text.match(/installation_uuid:\s*"?([-0-9a-fA-F]{8,})"?/);
      if (m && m[1]) return m[1];
    } catch {   }
    return "local";
  }

  return {
    id: LEGACY_SOURCE_ID,
    name: LEGACY_SOURCE_NAME,
    detect() {

      for (const src of MIGRATION_SOURCES) {
        if (!fs.existsSync(src)) continue;
        try {
          if (fs.readdirSync(src).some((f) => f.endsWith(".pb"))) return src;
        } catch {   }
      }
      return null;
    },
    validate(dir) {
      if (!dir || !fs.existsSync(dir)) return false;
      try {
        return fs.readdirSync(dir).some((f) => f.endsWith(".pb"));
      } catch {
        return false;
      }
    },
    getDeviceId,
    extract(dir, deviceId, deviceName, sinceMs) {
      return extractLegacy(dir, deviceId || getDeviceId(), deviceName || "这台电脑", sinceMs, makeLog());
    },
  };
}

module.exports = makeLegacyAdapter();
