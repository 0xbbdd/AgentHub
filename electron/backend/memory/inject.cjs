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
const yaml = require("js-yaml");

const DSH_YAML_SCHEMA = yaml.DEFAULT_SCHEMA.extend([
  new yaml.Type("tag:yaml.org,2002:js", { kind: "scalar", construct: (data) => ({ __dshJs: data }) }),
  new yaml.Type("tag:yaml.org,2002:js", { kind: "sequence", construct: (data) => ({ __dshJs: data }) }),
  new yaml.Type("tag:yaml.org,2002:js", { kind: "mapping", construct: (data) => ({ __dshJs: data }) }),
]);

const BLOCK_BEGIN = "<!-- agenthub-memory:begin -->";
const BLOCK_END = "<!-- agenthub-memory:end -->";
const YAML_BLOCK_BEGIN = "# agenthub-memory:begin";
const YAML_BLOCK_END = "# agenthub-memory:end";
const SERVER_KEY = "agenthub-memory";
const DSH_MCP_CLIENT = "@deepseek-ai/dsh-mcp-client";
const DSH_PORTABLE_COMMAND = "!!js process.execPath";
const DSH_PORTABLE_ARGS = [
  "!!js \"(process.env.AGENTHUB_ROOT || ((process.env.HOME || process.env.USERPROFILE || '') + '/AgentHub')) + '/tools/mcp-memory-server.cjs'\"",
];

const INSTRUCTION_BLOCK = `${BLOCK_BEGIN}
## 记忆中枢（AgentHub · 本机项目记忆）
- 适用：**本机项目**的上下文、决策意图、踩坑记录与规范（存在本地磁盘，随项目走）。
- **唯一事实源铁律（Code-First）**：
  1. **磁盘物理代码是唯一的绝对现实**；记忆仅是历史参考、意图说明或避坑指南，**绝不代表当前代码现状**。
  2. 针对任何具体页面、组件或文件的修改，**必须先阅读磁盘当前最新代码（Read-Before-Write）**。
  3. 当记忆内容与当前磁盘代码存在版本/结构冲突时，**无条件以当前磁盘代码为准**，严禁依据旧记忆将现有代码反向回退！
  4. 若发现旧记忆（如第一版）已被新代码彻底推翻，在完成修改后，调用 \`memory_write(..., supersedes: ['旧记忆ID'])\` 主动淘汰过时记忆。
- 会话开始或需要了解背景时，先调用 \`memory_core\`。
- 用户提到「之前/上次/这个项目怎么定的」时，先 \`memory_search\`，基于结果回答并标注来源。
- 完成任务或做出重要决策后，调用 \`memory_write\` 记录（记录决策动机、架构与避坑，**不要堆砌大段易变的代码实现细节**；可附带 \`files\` 字段锚定关联文件）。
- 不要一次性读取全部记忆（\`memory_search\` 返回摘要，精读用 \`memory_get\`；注意带有 \`[⚠️时效预警]\` 的记忆）。
- **与团队记忆（TD）的分工**：本工具管**本机项目记忆**；涉及**团队/组织级**的历史与规范，
  请用 TD 的 \`tdai.memory_search\`。两者不要混用同一问题。
${BLOCK_END}`;

function backupFile(file) {
  try {
    if (!fs.existsSync(file)) return null;
    const bak = `${file}.bak.${Date.now()}`;
    fs.copyFileSync(file, bak);
    return bak;
  } catch {
    return null;
  }
}

function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, content, "utf8");
  if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  fs.renameSync(tmp, file);
}

function squeezeSeam(head, mid, tail) {
  return head.replace(/\n{3,}$/, "\n\n") + mid + tail.replace(/^\n{3,}/, "\n\n");
}

function injectBlock(file, block, { createHeader = "# 全局规则\n\n" } = {}) {
  let text = "";
  let created = false;
  if (fs.existsSync(file)) {
    text = fs.readFileSync(file, "utf8");
  } else {
    text = createHeader;
    created = true;
  }
  const bak = backupFile(file);
  const begin = text.indexOf(BLOCK_BEGIN);
  if (begin >= 0) {
    const end = text.indexOf(BLOCK_END, begin);
    if (end >= 0) {
      writeAtomic(file, squeezeSeam(text.slice(0, begin), block, text.slice(end + BLOCK_END.length)));
      return { ok: true, action: "replaced", file, backup: bak };
    }


    return { ok: false, action: "error", file, backup: bak, message: "受控块起始标记存在但结束标记缺失，已拒绝追加以免产生重复块，请手动处理" };
  }
  const sep = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  writeAtomic(file, `${text}${sep}${block}\n`);
  return { ok: true, action: created ? "created" : "appended", file, backup: bak };
}

function removeBlock(file) {
  if (!fs.existsSync(file)) return { ok: true, action: "noop", file };
  const text = fs.readFileSync(file, "utf8");
  const begin = text.indexOf(BLOCK_BEGIN);
  if (begin < 0) return { ok: true, action: "noop", file };
  const end = text.indexOf(BLOCK_END, begin);
  if (end < 0) return { ok: false, action: "error", file, message: "受控块起始标记存在但结束标记缺失，请手动处理" };
  const bak = backupFile(file);
  const before = text.slice(0, begin).replace(/\n+$/, "\n");
  const after = text.slice(end + BLOCK_END.length).replace(/^\n+/, "");
  writeAtomic(file, before + after);
  return { ok: true, action: "removed", file, backup: bak };
}

function hasBlock(file) {
  try { return fs.readFileSync(file, "utf8").includes(BLOCK_BEGIN); } catch { return false; }
}

function jsonEntry(command, args, env) {
  return { type: "stdio", command, args, env, enabled: true };
}

function readJson(file) {
  try {
    const raw = fs.readFileSync(file, "utf8").trim();
    if (!raw) return {};
    return JSON.parse(raw);
  } catch { return null; }
}

function injectJsonConfig(adapter, command, args, env) {
  const file = adapter.configPath;
  const existing = readJson(file);
  if (existing === null && fs.existsSync(file)) {
    return { ok: false, message: `配置文件无法解析为 JSON，已拒绝写入：${file}` };
  }
  const bak = backupFile(file);
  const data = existing && typeof existing === "object" ? existing : {};
  let node = data;
  for (const key of adapter.container.slice(0, -1)) {
    if (typeof node[key] !== "object" || node[key] === null) node[key] = {};
    node = node[key];
  }
  const leaf = adapter.container[adapter.container.length - 1];
  if (typeof node[leaf] !== "object" || node[leaf] === null) node[leaf] = {};
  const entry = jsonEntry(command, args, env);
  if (!adapter.hasEnabledField) delete entry.enabled;
  node[leaf][SERVER_KEY] = entry;
  writeAtomic(file, JSON.stringify(data, null, 2));
  return { ok: true, action: "injected", file, backup: bak, entry };
}

function uninjectJsonConfig(adapter) {
  const file = adapter.configPath;
  const data = readJson(file);
  if (!data) return { ok: true, action: "noop", file };
  let node = data;
  for (const key of adapter.container) {
    if (!node || typeof node[key] !== "object") return { ok: true, action: "noop", file };
    node = node[key];
  }
  if (!node[SERVER_KEY]) return { ok: true, action: "noop", file };
  const bak = backupFile(file);
  if (adapter.hasEnabledField) {

    node[SERVER_KEY].enabled = false;
  } else {
    delete node[SERVER_KEY];
  }
  writeAtomic(file, JSON.stringify(data, null, 2));
  return { ok: true, action: "uninjected", file, backup: bak };
}

function injectTomlConfig(adapter, command, args, env) {
  const file = adapter.configPath;
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const bak = backupFile(file);
  const header = `[${adapter.table}.${SERVER_KEY}]`;
  const envPairs = Object.entries(env || {}).map(([k, v]) => `${k} = ${tomlString(v)}`).join(", ");
  const block = [
    header,
    `command = ${tomlString(command)}`,
    `args = [${args.map(tomlString).join(", ")}]`,
    ...(envPairs ? [`env = { ${envPairs} }`] : []),
    `startup_timeout_sec = 20`,
    `default_tools_approval_mode = "auto"`,
  ].join("\n");
  const range = tomlBlockRange(text, header);
  let next;
  if (range) {
    next = squeezeSeam(text.slice(0, range.start), block + "\n", text.slice(range.end));
  } else {


    const sep = text && !text.endsWith("\n") ? "\n" : "";
    next = text + `${sep}\n${block}\n`;
  }
  writeAtomic(file, next);
  return { ok: true, action: "injected", file, backup: bak };
}

function uninjectTomlConfig(adapter) {
  const file = adapter.configPath;
  if (!fs.existsSync(file)) return { ok: true, action: "noop", file };
  const text = fs.readFileSync(file, "utf8");
  const header = `[${adapter.table}.${SERVER_KEY}]`;
  const range = tomlBlockRange(text, header);
  if (!range) return { ok: true, action: "noop", file };
  const bak = backupFile(file);

  const next = squeezeSeam(text.slice(0, range.start), "", text.slice(range.end));
  writeAtomic(file, next);
  return { ok: true, action: "uninjected", file, backup: bak };
}


function tomlBlockRange(text, header, opts = {}) {
  const lines = text.split("\n");
  const subPrefix = header.endsWith("]") ? header.slice(0, -1) + "." : header + ".";
  const matchesHeader = (t) => (opts.exact ? t === header : (t === header || t.startsWith(subPrefix)));
  let startIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (matchesHeader(t)) { startIdx = i; break; }
  }
  if (startIdx < 0) return null;
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith("[") && (opts.exact || !t.startsWith(subPrefix))) { endIdx = i; break; }
  }
  const offsets = [];
  let acc = 0;
  for (const l of lines) { offsets.push(acc); acc += l.length + 1; }
  return { start: offsets[startIdx], end: endIdx === lines.length ? text.length : offsets[endIdx], startLine: startIdx + 1, endLine: endIdx };
}

function tomlString(s) {
  return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

function tomlHasEntry(adapter) {
  try {
    return !!tomlBlockRange(fs.readFileSync(adapter.configPath, "utf8"), `[${adapter.table}.${SERVER_KEY}]`);
  } catch { return false; }
}

function jsonHasEntry(adapter) {
  const data = readJson(adapter.configPath);
  if (!data) return false;
  let node = data;
  for (const key of adapter.container) {
    if (!node || typeof node[key] !== "object") return false;
    node = node[key];
  }
  const entry = node[SERVER_KEY];
  if (!entry) return false;
  if (adapter.hasEnabledField && entry.enabled === false) return { present: true, disabled: true };
  return { present: true, disabled: false };
}

function yamlString(value) {
  return JSON.stringify(String(value == null ? "" : value));
}


function cordisPatchBlock(command, args, env, { insert = true } = {}) {
  const envEntries = Object.entries(env || {});
  const body = insert
    ? [
        "- insert:",
        `    - id: ${SERVER_KEY}`,
        `      name: ${yamlString(DSH_MCP_CLIENT)}`,
        "      config:",
      ]
    : [
        `- id: ${SERVER_KEY}`,
        "  config:",
      ];
  const indent = insert ? "        " : "    ";
  body.push(
    `${indent}serverName: ${SERVER_KEY}`,
    `${indent}transport: stdio`,
    `${indent}command: ${DSH_PORTABLE_COMMAND}`,
    `${indent}args:`,
  );
  for (const arg of DSH_PORTABLE_ARGS) body.push(`${indent}  - ${arg}`);
  if (envEntries.length) {
    body.push(`${indent}env:`);
    for (const [key, value] of envEntries) body.push(`${indent}  ${yamlString(key)}: ${yamlString(value)}`);
  } else {
    body.push(`${indent}env: {}`);
  }
  return [YAML_BLOCK_BEGIN, ...body, YAML_BLOCK_END].join("\n");
}

function yamlBlockRange(text) {
  const begin = text.indexOf(YAML_BLOCK_BEGIN);
  if (begin < 0) return null;
  const end = text.indexOf(YAML_BLOCK_END, begin);
  if (end < 0) return { error: "受控块起始标记存在但结束标记缺失，已拒绝写入" };
  return { start: begin, end: end + YAML_BLOCK_END.length };
}

function parseYamlSequence(text) {
  try {
    const doc = yaml.load(text, { schema: DSH_YAML_SCHEMA });
    if (doc == null) return { ok: true, doc: [] };
    if (!Array.isArray(doc)) return { ok: false, message: "cordis.patch.yml 顶层必须是 YAML 数组" };
    return { ok: true, doc };
  } catch (e) {
    return { ok: false, message: `cordis.patch.yml 无法解析为 YAML：${e.message}` };
  }
}


function findCordisRow(doc) {
  const list = Array.isArray(doc) ? doc : [];

  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    if (item.id === SERVER_KEY) return item;
    if (Array.isArray(item.insert)) {
      const row = [...item.insert].reverse().find((entry) => entry && typeof entry === "object" && entry.id === SERVER_KEY);
      if (row) return row;
    }
  }
  return null;
}


function replaceEmptyYamlSequence(text, block) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\[\]\s*(?:#.*)?$/.test(lines[i])) {
      lines[i] = block;
      return lines.join("\n");
    }
  }
  const sep = text && !text.endsWith("\n") ? "\n" : "";
  return `${text}${sep}${block}\n`;
}

function injectYamlCordisPatch(adapter, command, args, env) {
  const file = adapter.configPath;
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const range = yamlBlockRange(text);
  if (range && range.error) return { ok: false, action: "error", file, message: range.error };


  const baseText = range ? text.slice(0, range.start) + text.slice(range.end) : text;
  const parsed = parseYamlSequence(baseText);
  if (!parsed.ok) return { ok: false, action: "error", file, message: parsed.message };
  const existing = findCordisRow(parsed.doc);
  const block = cordisPatchBlock(command, args, env, { insert: !existing });

  let next;
  if (!baseText.trim()) next = `${block}\n`;
  else if (parsed.doc.length === 0) next = `${replaceEmptyYamlSequence(baseText, block).replace(/\s*$/, "")}\n`;
  else next = `${baseText.replace(/\s*$/, "")}\n${block}\n`;

  const finalParsed = parseYamlSequence(next);
  if (!finalParsed.ok) return { ok: false, action: "error", file, message: finalParsed.message };
  if (!findCordisRow(finalParsed.doc)) {
    return { ok: false, action: "error", file, message: "写入后未在 cordis.patch.yml 中找到 agenthub-memory 行，已拒绝落盘" };
  }
  const bak = backupFile(file);
  writeAtomic(file, next);
  return { ok: true, action: "injected", file, backup: bak };
}

function uninjectYamlCordisPatch(adapter) {
  const file = adapter.configPath;
  if (!fs.existsSync(file)) return { ok: true, action: "noop", file };
  const text = fs.readFileSync(file, "utf8");
  const range = yamlBlockRange(text);
  if (!range) return { ok: true, action: "noop", file };
  if (range.error) return { ok: false, action: "error", file, message: range.error };
  const bak = backupFile(file);
  let next = squeezeSeam(text.slice(0, range.start), "", text.slice(range.end)).replace(/\s*$/, "");
  const parsed = parseYamlSequence(next);
  if (!parsed.ok) return { ok: false, action: "error", file, message: parsed.message };

  if (parsed.doc.length === 0) next = next ? `${next}\n[]\n` : "[]\n";
  else next += "\n";
  writeAtomic(file, next);
  return { ok: true, action: "uninjected", file, backup: bak };
}

function yamlCordisPatchHasEntry(adapter) {
  try {
    const text = fs.readFileSync(adapter.configPath, "utf8");
    if (!text.trim()) return false;
    const parsed = parseYamlSequence(text);
    if (!parsed.ok) return false;
    const row = findCordisRow(parsed.doc);
    if (!row) return false;
    return { present: true, disabled: row.disabled === true };
  } catch {
    return false;
  }
}

module.exports = {
  BLOCK_BEGIN, BLOCK_END, YAML_BLOCK_BEGIN, YAML_BLOCK_END, SERVER_KEY, INSTRUCTION_BLOCK,
  injectBlock, removeBlock, hasBlock,
  injectJsonConfig, uninjectJsonConfig, injectTomlConfig, uninjectTomlConfig,
  injectYamlCordisPatch, uninjectYamlCordisPatch, yamlCordisPatchHasEntry, cordisPatchBlock,
  tomlHasEntry, jsonHasEntry, backupFile, writeAtomic, tomlBlockRange, tomlString, yamlString,
};
