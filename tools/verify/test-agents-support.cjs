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

const fs = require("fs");
const path = require("path");
const assert = require("assert");

console.log("1. 验证 agents.cjs 注册表...");
const agents = require("../../electron/backend/memory/agents.cjs");
const allAgents = agents.list();
const dsh = allAgents.find((a) => a.id === "dsh");
const traeSolo = allAgents.find((a) => a.id === "trae-solo");

assert.ok(dsh, "ADAPTERS 应当包含 dsh (DeepSeek Harness)");
assert.strictEqual(dsh.name, "DeepSeek Harness");
assert.strictEqual(dsh.format, "yaml-cordis-patch");
assert.ok(dsh.configCandidates.some((p) => p.endsWith("cordis.patch.yml")), "应当包含 ~/.dsh/cordis.patch.yml 候选配置路径");
console.log("   ✓ DeepSeek Harness (dsh) 适配器正确加载");

assert.ok(traeSolo, "ADAPTERS 应当包含 trae-solo (Trae Solo)");
assert.strictEqual(traeSolo.name, "Trae Solo");
assert.strictEqual(traeSolo.format, "json-mcpServers");
assert.ok(traeSolo.configCandidates.length >= 2, "应当包含多个跨平台 Trae Solo 候选配置路径");
console.log("   ✓ Trae Solo (trae-solo) 适配器正确加载");

console.log("2. 验证 config-schema.cjs 中 agents.enabled 包含新增 Agent...");
const schema = require("../../electron/backend/memory/config-schema.cjs").SCHEMA;
const agentsEnabled = schema["agents.enabled"];
assert.ok(agentsEnabled.options.includes("dsh"), "options 应当包含 dsh");
assert.ok(agentsEnabled.options.includes("trae-solo"), "options 应当包含 trae-solo");
assert.ok(agentsEnabled.def.includes("dsh"), "默认启用列表应当包含 dsh");
assert.ok(agentsEnabled.def.includes("trae-solo"), "默认启用列表应当包含 trae-solo");
console.log("   ✓ Schema 配置项同步支持 dsh 和 trae-solo");

console.log("3. 验证导入来源清单...");
const engineContent = fs.readFileSync(path.join(__dirname, "../../electron/backend/memory/import/engine.cjs"), "utf8");
assert.ok(engineContent.includes('"dsh"'), "导入格式白名单应当包含 dsh");
const schemaContent = fs.readFileSync(path.join(__dirname, "../../electron/backend/memory/config-schema.cjs"), "utf8");
assert.ok(schemaContent.includes('id: "dsh"') && schemaContent.includes('kind: "dsh"'), "导入源应当包含 dsh（zstd 流水）");

assert.ok(schemaContent.includes('id: "trae"') && schemaContent.includes('kind: "trae"'), "导入源应当包含 trae（统管 Trae / CN / SOLO）");
assert.ok(schemaContent.includes('id: "antigravity"') && schemaContent.includes('kind: "antigravity"'), "导入源应当包含 antigravity");
const idsOf = (text, startMark, endMark) => {
  const seg = text.slice(text.indexOf(startMark), text.indexOf(endMark));
  return [...seg.matchAll(/\bid: "([^"]+)"/g)].map((m) => m[1]);
};
const schemaIds = idsOf(schemaContent, '"import.sources"', "label: \"导入来源清单\"");
assert.ok(schemaIds.length >= 10, `导入来源数量异常：${schemaIds.length}`);
console.log(`   ✓ 导入来源清单包含 dsh、trae、antigravity（${schemaIds.join(", ")}）`);

console.log("4. 验证 ProfileView.vue 样式明暗主题变量...");
const profileView = fs.readFileSync(path.join(__dirname, "../../src/views/memory/ProfileView.vue"), "utf8");
assert.ok(!profileView.includes("background: var(--bg-card, #fff);"), "不应再硬编码 #fff 白底");
assert.ok(!profileView.includes("color: var(--text, #111827);"), "不应再硬编码 #111827 黑字");
assert.ok(profileView.includes("var(--panel)"), "应当使用自适应卡片背景变量 --panel");
assert.ok(profileView.includes("var(--glass-bd"), "应当使用液态玻璃边框变量 --glass-bd");
assert.ok(profileView.includes("var(--text)"), "应当使用自适应文字变量 --text");
console.log("   ✓ ProfileView 样式已完全适配明亮与黑暗主题");

console.log("\n[PASS] Agent 适配与主题自适应全部断言通过！");
