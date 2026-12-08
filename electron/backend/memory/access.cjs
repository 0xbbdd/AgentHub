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

const os = require("os");
const fs = require("fs");
const path = require("path");
const agents = require("./agents.cjs");
const inject = require("./inject.cjs");
const verify = require("./verify.cjs");

function realResolve(p) {
  const abs = path.resolve(String(p || ""));
  const real = (target) => (typeof fs.realpathSync.native === "function" ? fs.realpathSync.native(target) : fs.realpathSync(target));
  try {
    return real(abs);
  } catch {

    const tail = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        return path.join(real(cur), ...tail);
      } catch {   }
    }
  }
}

function inHome(p) {
  const resolved = realResolve(p);
  const home = realResolve(os.homedir());
  return resolved === home || resolved.startsWith(home + path.sep);
}

class AgentAccess {
  constructor(opts) {
    this.appPath = opts.appPath;
    this.resourcesPath = opts.resourcesPath;
  }

  connection() {
    return verify.connectionCommand({ appPath: this.appPath, resourcesPath: this.resourcesPath });
  }

  list(cfgAgents, beats) {
    const cmd = this.connection();
    return agents.list(cfgAgents).map((a) => {
      const config = verify.verifyConfig(a);
      const beat = (beats || []).find((b) => b.agent === a.id) || null;
      return {
        id: a.id,
        name: a.name,
        custom: !!a.custom,
        optional: !!a.optional,
        enabled: a.enabled,
        note: a.note || "",
        configPath: a.configPath,
        configExists: a.configExists,
        format: a.format,
        snippetHint: a.snippetHint || "",
        instructionPath: a.instruction ? a.instruction.path : "",
        instructionExists: a.instruction ? a.instruction.exists : false,
        injected: config.ok,
        verifyConfig: config,
        beat: beat ? { lastCall: beat.last_call, calls: beat.calls, writes: beat.writes, searches: beat.searches, errors: beat.errors, lastTool: beat.last_tool } : null,
        pathReady: cmd.hostExists && cmd.bridgeExists,
      };
    });
  }

  injectOne(id, cfgAgents) {
    const adapter = agents.list(cfgAgents).find((a) => a.id === id);
    if (!adapter) return { ok: false, message: `未知 Agent：${id}` };
    const cmd = verify.connectionCommand({ appPath: this.appPath, resourcesPath: this.resourcesPath, agentId: adapter.id });
    if (!cmd.hostExists || !cmd.bridgeExists) {
      return {
        ok: false,
        message: "启动路径不可达：请先确认 AgentHub 安装目录与 resources/mcp/mcp-memory-server.cjs 存在",
        command: cmd,
      };
    }
    const steps = [];
    if (adapter.format === "toml-mcp_servers") {
      steps.push(inject.injectTomlConfig(adapter, cmd.command, cmd.args, cmd.env));
    } else if (adapter.format === "yaml-cordis-patch") {
      steps.push(inject.injectYamlCordisPatch(adapter, cmd.command, cmd.args, cmd.env));
    } else {
      steps.push(inject.injectJsonConfig(adapter, cmd.command, cmd.args, cmd.env));
    }

    if (cfgAgents && cfgAgents.injectAgentsMd === false) {
      steps.push({ ok: true, action: "skipped-block", file: adapter.instruction ? adapter.instruction.path : "", reason: "已关闭指令注入（agents.injectAgentsMd）" });
    } else if (adapter.instruction && adapter.instruction.path) {
      steps.push(inject.injectBlock(adapter.instruction.path, inject.INSTRUCTION_BLOCK, {
        createHeader: "# 全局规则\n\n",
      }));
    }


    const failed = steps.find((s) => !s.ok);
    if (failed) return { ok: false, message: failed.message || "MCP 配置写入失败", steps };
    return { ok: true, command: cmd, steps, configPath: adapter.configPath, instructionPath: adapter.instruction ? adapter.instruction.path : "" };
  }

  uninjectOne(id, cfgAgents) {
    const adapter = agents.list(cfgAgents).find((a) => a.id === id);
    if (!adapter) return { ok: false, message: `未知 Agent：${id}` };
    const steps = [];
    if (adapter.format === "toml-mcp_servers") steps.push(inject.uninjectTomlConfig(adapter));
    else if (adapter.format === "yaml-cordis-patch") steps.push(inject.uninjectYamlCordisPatch(adapter));
    else steps.push(inject.uninjectJsonConfig(adapter));
    if (adapter.instruction && adapter.instruction.path) steps.push(inject.removeBlock(adapter.instruction.path));

    const failed = steps.find((s) => !s.ok);
    if (failed) return { ok: false, message: failed.message || "卸载失败", steps };
    return { ok: true, steps };
  }

  async verifyOne(id, cfgAgents, beats, opts = {}) {
    const adapter = agents.list(cfgAgents).find((a) => a.id === id);
    if (!adapter) return { ok: false, message: `未知 Agent：${id}` };
    return verify.verifyAgent(adapter, {
      appPath: this.appPath,
      resourcesPath: this.resourcesPath,
      beats,
      skipHandshake: opts.skipHandshake,
    });
  }

  async verifyAll(cfgAgents, beats) {
    return verify.verifyAll({
      cfg: cfgAgents,
      beats,
      appPath: this.appPath,
      resourcesPath: this.resourcesPath,
    });
  }

  snippet(id, cfgAgents, format) {
    const adapter = agents.list(cfgAgents).find((a) => a.id === id);
    if (!adapter) return { ok: false, message: `未知 Agent：${id}` };
    const cmd = verify.connectionCommand({ appPath: this.appPath, resourcesPath: this.resourcesPath, agentId: adapter.id });

    if (!cmd.hostExists || !cmd.bridgeExists) {
      return { ok: false, message: "启动路径不可达：请先确认 AgentHub 安装目录与 resources/mcp/mcp-memory-server.cjs 存在", command: cmd };
    }
    return {
      ok: true,
      json: verify.renderSnippet(adapter, cmd, "json"),
      toml: verify.renderSnippet(adapter, cmd, "toml"),
      yaml: verify.renderSnippet(adapter, cmd, "yaml"),
      cli: verify.renderSnippet(adapter, cmd, "cli"),
      instruction: inject.INSTRUCTION_BLOCK,
      command: cmd,
      configPath: adapter.configPath,
      instructionPath: adapter.instruction ? adapter.instruction.path : "",
      hint: adapter.snippetHint || "",
      format: format || adapter.format,
    };
  }

  saveCustom(list, entry) {
    if (!entry || !entry.name || !entry.path) return { ok: false, message: "自定义 Agent 需要名称与配置文件路径" };
    if (!inHome(entry.path)) return { ok: false, message: "配置文件路径必须位于用户主目录内" };
    if (entry.instructionPath && !inHome(entry.instructionPath)) return { ok: false, message: "指令文件路径必须位于用户主目录内" };

    const id = entry.id || `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const next = (Array.isArray(list) ? list : []).filter((x) => x.id !== id).concat([{
      id, name: entry.name, path: entry.path,
      format: entry.format || "json-mcpServers",
      instructionPath: entry.instructionPath || "",
    }]);
    return { ok: true, id, list: next };
  }

  toolsTable() {
    const tools = require("./tools.cjs");
    return tools.listSchema().map((t) => ({
      name: t.name,
      description: t.description,
      readOnly: !!t.annotations.readOnlyHint,
      destructive: !!t.annotations.destructiveHint,
      idempotent: !!t.annotations.idempotentHint,
      openWorld: !!t.annotations.openWorldHint,
    }));
  }

}

module.exports = { AgentAccess };
