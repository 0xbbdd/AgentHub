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

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const hostPlatform = require("../platform/index.cjs");

const agents = require("./agents.cjs");
const inject = require("./inject.cjs");
const { localAppData } = require("../platform-paths.cjs");


function bridgeCandidates(appPath, resourcesPath) {
  const out = [];
  if (resourcesPath) out.push(path.join(resourcesPath, "mcp", "mcp-memory-server.cjs"));
  if (appPath) out.push(path.join(path.dirname(appPath), "resources", "mcp", "mcp-memory-server.cjs"));

  out.push(path.resolve(__dirname, "..", "..", "..", "tools", "mcp-memory-server.cjs"));
  return out;
}

function resolveBridge(appPath, resourcesPath) {
  for (const c of bridgeCandidates(appPath, resourcesPath)) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function resolveHostExe(appPath) {

  const candidates = [appPath, process.execPath].filter(Boolean);
  if (hostPlatform.isWindows()) {
    candidates.push(
      path.join(localAppData(), "Programs", "AgentHub", "AgentHub.exe"),
      path.join(process.env.ProgramFiles || "C:\\Program Files", "AgentHub", "AgentHub.exe"),
    );
  }
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return appPath || process.execPath || null;
}

function connectionCommand(opts) {
  const host = resolveHostExe(opts.appPath);
  const bridge = resolveBridge(opts.appPath, opts.resourcesPath);
  const env = { ELECTRON_RUN_AS_NODE: "1" };
  if (opts.agentId) env.AGENTHUB_AGENT = opts.agentId;
  return {
    command: host,
    args: bridge ? [bridge] : [],
    env,
    hostExists: !!(host && fs.existsSync(host)),
    bridgeExists: !!(bridge && fs.existsSync(bridge)),
    candidates: bridgeCandidates(opts.appPath, opts.resourcesPath),
  };
}

function renderSnippet(adapter, cmd, format) {
  const fmt = format || (adapter.format === "toml-mcp_servers" ? "toml" : adapter.format === "yaml-cordis-patch" ? "yaml" : "json");

  const pub = { command: cmd.command, args: cmd.args, env: cmd.env };
  if (fmt === "yaml") {
    return inject.cordisPatchBlock(pub.command, pub.args, pub.env);
  }
  if (fmt === "toml") {
    const envPairs = Object.entries(pub.env || {}).map(([k, v]) => `${k} = ${inject.tomlString(v)}`).join(", ");
    return [
      `[mcp_servers.${inject.SERVER_KEY}]`,
      `command = ${inject.tomlString(pub.command)}`,
      `args = [${pub.args.map(inject.tomlString).join(", ")}]`,
      `env = { ${envPairs} }`,
      `startup_timeout_sec = 20`,
    ].join("\n");
  }
  if (fmt === "cli") {
    return `${pub.command} ${pub.args.join(" ")}`;
  }
  if (adapter.id === "zcode") {
    return JSON.stringify({ mcp: { servers: { [inject.SERVER_KEY]: { type: "stdio", ...pub, enabled: true } } } }, null, 2);
  }
  return JSON.stringify({ mcpServers: { [inject.SERVER_KEY]: { type: "stdio", ...pub } } }, null, 2);
}

function verifyConfig(adapter) {
  const result = { level: "config", ok: false, message: "", detail: {} };
  if (!adapter.configExists) {
    result.message = "配置文件不存在";
    return result;
  }
  if (adapter.format === "toml-mcp_servers") {
    if (!inject.tomlHasEntry(adapter)) {
      result.message = "配置文件中没有 agenthub-memory 条目";
      return result;
    }
    result.ok = true;
    result.message = "已配置";
    return result;
  }
  if (adapter.format === "yaml-cordis-patch") {
    const has = inject.yamlCordisPatchHasEntry(adapter);
    if (!has || !has.present) {
      result.message = "cordis.patch.yml 中没有 agenthub-memory 行";
      return result;
    }
    if (has.disabled) {
      result.message = "条目存在但 disabled=true";
      return result;
    }
    result.ok = true;
    result.message = "已配置";
    result.detail.entry = has;
    return result;
  }
  const has = inject.jsonHasEntry(adapter);
  if (!has || !has.present) {
    result.message = "配置文件中没有 agenthub-memory 条目";
    return result;
  }
  if (has.disabled) {
    result.message = "条目存在但 enabled=false";
    return result;
  }
  result.ok = true;
  result.message = "已配置";
  result.detail.entry = has;
  return result;
}

function handshake(cmd, timeoutMs) {
  return new Promise((resolve) => {
    if (!cmd.hostExists || !cmd.bridgeExists) {
      return resolve({ ok: false, message: "启动路径不可达（exe 或桥脚本缺失）" });
    }
    const t0 = Date.now();
    let child;
    try {
      child = spawn(cmd.command, cmd.args, {
        env: { ...process.env, ...cmd.env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (e) {
      return resolve({ ok: false, message: `桥启动失败：${e.message}` });
    }
    let buffer = "";
    let stdoutMeta = "{}";
    let settled = false;
    let timer = null;
    const finish = (payload) => {
      if (settled) return;
      settled = true;

      if (timer) clearTimeout(timer);
      try { child.kill(); } catch {   }
      resolve(payload);
    };
    timer = setTimeout(() => finish({ ok: false, message: "握手超时（20 秒）" }), timeoutMs || 20000);
    child.on("error", (e) => finish({ ok: false, message: `桥进程错误：${e.message}` }));

    child.on("exit", (code) => { if (!settled) finish({ ok: false, message: `桥进程退出（code ${code}）` }); });
    if (child.stdin) child.stdin.on("error", () => {   });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === "h1" && msg.result) {
          stdoutMeta = msg.result.serverInfo ? JSON.stringify(msg.result.serverInfo) : "{}";
          try {
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: "h2", method: "tools/list" }) + "\n");
          } catch { finish({ ok: false, message: "桥进程不可写（tools/list）" }); }
        } else if (msg.id === "h2") {
          const count = msg.result && Array.isArray(msg.result.tools) ? msg.result.tools.length : 0;
          if (!count) finish({ ok: false, message: "握手成功但工具清单为空" });
          else finish({ ok: true, latencyMs: Date.now() - t0, tools: count, serverInfo: safeParse(stdoutMeta) });
        }
      }
    });
    try {
      child.stdin.write(JSON.stringify({
        jsonrpc: "2.0", id: "h1", method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "agenthub-verify", version: "1.0.0" } },
      }) + "\n");
    } catch (e) {
      finish({ ok: false, message: `桥进程不可写：${e.message}` });
    }
  });
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return {}; }
}

async function verifyAgent(adapter, opts) {
  const cmd = connectionCommand(opts || {});
  const config = verifyConfig(adapter);
  const beat = opts && opts.beats ? opts.beats.find((b) => b.agent === adapter.id) : null;
  const real = beat && beat.last_call
    ? { ok: true, lastCall: beat.last_call, calls: beat.calls, lastTool: beat.last_tool, writes: beat.writes, searches: beat.searches, errors: beat.errors }
    : { ok: false, message: "尚未观察到真实调用" };
  const hs = opts && opts.skipHandshake ? { ok: false, message: "未执行握手（配置态与真实态已足够）" } : await handshake(cmd, opts && opts.timeoutMs);

  let level = "none";
  if (config.ok && hs.ok && real.ok) level = "verified";
  else if (config.ok && hs.ok) level = "handshaked";
  else if (config.ok) level = "configured";
  else if (adapter.configExists) level = "detected";
  return {
    agent: adapter.id,
    name: adapter.name,
    level,
    config,
    handshake: hs,
    real,
    command: cmd,
    configPath: adapter.configPath,
    instructionPath: adapter.instruction && adapter.instruction.path,
    instructionInjected: adapter.instruction && adapter.instruction.path ? inject.hasBlock(adapter.instruction.path) : false,
  };
}

async function verifyAll(opts) {
  const cfgAgents = opts && opts.cfg ? opts.cfg : {};
  const list = agents.list(cfgAgents).filter((a) => a.enabled);
  const beats = opts && opts.beats ? opts.beats : [];
  const out = [];


  const CONCURRENCY = 4;
  for (let i = 0; i < list.length; i += CONCURRENCY) {
    const batch = list.slice(i, i + CONCURRENCY);
    const results = await Promise.all(batch.map((a) => verifyAgent(a, { ...(opts || {}), beats })));
    out.push(...results);
  }
  return out;
}

module.exports = { verifyAgent, verifyAll, verifyConfig, handshake, connectionCommand, renderSnippet, resolveBridge, resolveHostExe, bridgeCandidates };
