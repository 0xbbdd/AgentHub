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
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */

"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");

const PROTOCOL_FALLBACK = "2024-11-05";
const SERVER_INFO = { name: "agenthub-memory", version: "1.0.0" };

function log(...args) {
  try { process.stderr.write(`[agenthub-memory] ${args.join(" ")}\n`); } catch {   }
}

const CONFIG_DIR_NAMES = ["agenthub", "AgentHub"];

function runtimeFileCandidates() {
  const out = [];
  const push = (file) => { if (file && !out.includes(file)) out.push(file); };
  if (process.env.AGENTHUB_MEMORY_RUNTIME) push(process.env.AGENTHUB_MEMORY_RUNTIME);

  if (process.env.AGENTHUB_DATA_DIR) push(path.join(process.env.AGENTHUB_DATA_DIR, "memory-runtime.json"));
  const appDataDirs = [
    process.env.APPDATA,
    path.join(os.homedir(), "AppData", "Roaming"),
    path.join(os.homedir(), "Library", "Application Support"),
    process.env.XDG_CONFIG_HOME,
    path.join(os.homedir(), ".config"),
  ];
  for (const dir of appDataDirs) {
    if (!dir) continue;
    for (const name of CONFIG_DIR_NAMES) push(path.join(dir, name, "memory-runtime.json"));
  }
  push(path.join(os.homedir(), ".agenthub", "memory-runtime.json"));
  return out;
}

let loggedMiss = false;
let lastLoggedFile = "";

function readRuntime() {
  const files = runtimeFileCandidates();
  for (const file of files) {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!data || !data.port || !data.token) continue;

      if (data.pid) {
        try { process.kill(data.pid, 0); } catch { continue; }
      }


      if (lastLoggedFile !== file) {
        lastLoggedFile = file;
        log(`已采用 runtime：${file}（port ${data.port}）`);
      }
      return { ...data, file };
    } catch {   }
  }

  if (!loggedMiss) {
    loggedMiss = true;
    log(`未找到可用的 memory-runtime.json，已查找：${files.join(" | ")}`);
  }
  return null;
}

const OFFLINE_MESSAGE = "AgentHub 未运行：请先启动 AgentHub 桌面端（记忆中枢随主进程提供本地服务）";

function callLocal(tool, args, isRetry = false) {
  return new Promise((resolve, reject) => {
    const rt = readRuntime();
    if (!rt) return reject(new Error(OFFLINE_MESSAGE));
    const safeAgent = String(process.env.AGENTHUB_AGENT || "mcp-bridge").slice(0, 64).replace(/[^A-Za-z0-9_.-]/g, "_") || "mcp-bridge";
    const body = JSON.stringify({ tool, args, agent: safeAgent });
    const req = http.request({
      host: "127.0.0.1",
      port: rt.port,
      path: "/call",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        Authorization: `Bearer ${rt.token}`,
      },
      timeout: 120000,
    }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { raw += c; });
      res.on("end", () => {
        if (res.statusCode === 401) {
          if (!isRetry) {
            return resolve(callLocal(tool, args, true));
          }
          return reject(new Error("本地服务鉴权失败，请重启 AgentHub 后重试"));
        }
        let parsed;
        try { parsed = JSON.parse(raw); } catch { return reject(new Error("本地服务返回了非 JSON 响应")); }
        if (!parsed.ok) return reject(new Error(parsed.message || "本地服务返回失败"));
        resolve(parsed.result);
      });
    });
    req.on("timeout", () => { req.destroy(new Error("本地服务响应超时")); });
    req.on("error", (e) => {
      if (e && (e.code === "ECONNREFUSED" || e.code === "ECONNRESET")) {
        if (!isRetry) {
          return setTimeout(() => resolve(callLocal(tool, args, true)), 300);
        }
        reject(new Error(OFFLINE_MESSAGE));
      } else {
        reject(e);
      }
    });
    req.write(body);
    req.end();
  });
}

let buffer = "";
let writeChain = Promise.resolve();

function send(payload) {
  const line = JSON.stringify(payload) + "\n";
  writeChain = writeChain.then(() => new Promise((resolve) => {
    const ok = process.stdout.write(line);
    if (ok) resolve();
    else process.stdout.once("drain", resolve);
  })).catch(() => {});
  return writeChain;
}

function reply(id, result) { return send({ jsonrpc: "2.0", id, result }); }
function replyError(id, code, message) { return send({ jsonrpc: "2.0", id, error: { code, message } }); }

const TOOL_SCHEMA = [
  { name: "memory_core", description: "取核心记忆：用户画像 + 项目汇总（会话开局调用一次）", inputSchema: { type: "object", properties: { project: { type: "string" } } }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "memory_digest", description: "取全局索引概览（≤200 行）", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "memory_search", description: "检索记忆，返回摘要索引行（默认排除已失效）", inputSchema: { type: "object", properties: { query: { type: "string" }, project: { type: "string" }, agent: { type: "string" }, layer: { type: "string" }, type: { type: "string" }, tag: { type: "string" }, starred: { type: "boolean" }, pinned: { type: "boolean" }, limit: { type: "number" }, includeSuperseded: { type: "boolean" } }, required: ["query"] }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "memory_get", description: "按 id 取全文（截断）+ 相关记忆", inputSchema: { type: "object", properties: { id: { type: "string" }, ids: { type: "array", items: { type: "string" } } } }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "memory_timeline", description: "取事实演化链", inputSchema: { type: "object", properties: { id: { type: "string" }, topic: { type: "string" } } }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "memory_write", description: "写入记忆（归类自动判定，可声明 supersedes 与关联 files）", inputSchema: { type: "object", properties: { content: { type: "string" }, title: { type: "string" }, type: { type: "string" }, project: { type: "string" }, tags: { type: "array", items: { type: "string" } }, importance: { type: "number" }, supersedes: { type: "array", items: { type: "string" } }, files: { type: "array", items: { type: "string" } }, session: { type: "string" }, cwd: { type: "string" } }, required: ["content"] }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "memory_update", description: "更新记忆内容", inputSchema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, body: { type: "string" }, tags: { type: "array", items: { type: "string" } }, importance: { type: "number" } }, required: ["id"] }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "memory_recent", description: "取最近 N 天记忆", inputSchema: { type: "object", properties: { project: { type: "string" }, agent: { type: "string" }, days: { type: "number" } } }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "memory_projects", description: "列出项目", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: "memory_forget", description: "删除记忆（进回收站，可恢复）", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } },
  { name: "memory_status", description: "状态自检", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
];

const INSTRUCTIONS = [
  "本服务提供 AgentHub「记忆中枢」的本机项目记忆读写。",
  "会话开始或需要背景时先调 memory_core；用户提到「之前/上次/怎么定的」时先 memory_search，再按需 memory_get 精读。",
  "完成任务或做出重要决策后调 memory_write 记录，注明项目与标签。",
  "不要一次性读取全部记忆：memory_search 返回摘要，精读用 memory_get。",
  "与团队记忆（TD）分工：本服务管本机项目记忆，团队/组织级历史请用 tdai 的记忆工具。",
].join(" ").slice(0, 512);

async function handleMessage(msg) {
  const { id, method, params } = msg || {};
  if (method === "initialize") {


    const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
    const want = params && params.protocolVersion;
    const protocolVersion = SUPPORTED.includes(want) ? want : PROTOCOL_FALLBACK;
    return reply(id, {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions: INSTRUCTIONS,
    });
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") return undefined;
  if (method === "ping") return reply(id, {});
  if (method === "tools/list") return reply(id, { tools: TOOL_SCHEMA });
  if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    if (!TOOL_SCHEMA.some((t) => t.name === name)) {
      return reply(id, { content: [{ type: "text", text: `未知工具：${name}` }], isError: true });
    }
    try {
      const result = await callLocal(name, args);
      const text = typeof result === "string" ? result : (result && result.text) || JSON.stringify(result, null, 2);

      const structuredContent = Array.isArray(result)
        ? { items: result }
        : (result && typeof result === "object" ? result : { value: result });
      return reply(id, { content: [{ type: "text", text }], structuredContent, isError: false });
    } catch (e) {
      return reply(id, { content: [{ type: "text", text: String(e && e.message || e) }], isError: true });
    }
  }
  if (id !== undefined && id !== null) {
    return replyError(id, -32601, `不支持的方法：${method}`);
  }
  return undefined;
}

const inflight = new Set();

function onLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { log("丢弃无法解析的行"); return; }
  const p = Promise.resolve(handleMessage(msg))
    .catch((e) => log("处理失败", String(e && e.message || e)))
    .finally(() => inflight.delete(p));
  inflight.add(p);
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;

  if (buffer.length > 8 * 1024 * 1024) {
    log("单行消息超过 8MB，桥主动退出");
    process.exit(2);
  }
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    onLine(line);
  }
});

function shutdown(code) {
  Promise.allSettled([...inflight])
    .then(() => writeChain)
    .finally(() => process.exit(code));
}
process.stdin.on("end", () => {
  log("stdin 关闭，退出");
  shutdown(0);
});
process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
process.on("uncaughtException", (e) => log("未捕获异常", String(e && e.stack || e)));
