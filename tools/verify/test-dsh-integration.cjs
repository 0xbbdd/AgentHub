/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-12-08
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const zlib = require("zlib");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-dsh-integration-"));
process.env.HOME = root;
process.env.APPDATA = root;
process.env.XDG_CONFIG_HOME = root;

let pass = 0;
function ok(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

console.log("1. DSH cordis.patch.yml 注入/覆盖/卸载");
const inject = require("../../electron/backend/memory/inject.cjs");
const patchFile = path.join(root, ".dsh", "cordis.patch.yml");
fs.mkdirSync(path.dirname(patchFile), { recursive: true });
fs.writeFileSync(patchFile, "# user patch\n[]\n");
const adapter = { configPath: patchFile };
ok("空数组文件注入后能解析并找到 agenthub-memory", () => {
  const r = inject.injectYamlCordisPatch(adapter, "/bin/AgentHub", ["/bridge.cjs"], { ELECTRON_RUN_AS_NODE: "1", AGENTHUB_AGENT: "dsh" });
  assert.ok(r.ok, r.message);
  const has = inject.yamlCordisPatchHasEntry(adapter);
  assert.ok(has && has.present && !has.disabled);
  const text = fs.readFileSync(patchFile, "utf8");
  assert.ok(text.includes("# user patch"));
  assert.ok(text.includes("command: !!js process.execPath"));
  assert.ok(text.includes("process.env.AGENTHUB_ROOT"));
  assert.ok(!text.includes("/bin/AgentHub"));
  assert.ok(!text.includes("/bridge.cjs"));
});
ok("重复注入幂等（只保留一个受控块）", () => {
  inject.injectYamlCordisPatch(adapter, "/bin/AgentHub", ["/bridge.cjs"], { ELECTRON_RUN_AS_NODE: "1" });
  const n = (fs.readFileSync(patchFile, "utf8").match(/# agenthub-memory:begin/g) || []).length;
  assert.strictEqual(n, 1);
});
ok("重复注入不写回本机绝对路径", () => {
  const r = inject.injectYamlCordisPatch(adapter, "/opt/other/AgentHub", ["C:\\AgentHub\\mcp-memory-server.cjs"], { ELECTRON_RUN_AS_NODE: "1" });
  assert.ok(r.ok, r.message);
  const text = fs.readFileSync(patchFile, "utf8");
  assert.ok(!text.includes("/opt/other/AgentHub"));
  assert.ok(!text.includes("C:\\AgentHub"));
  assert.ok(text.includes("command: !!js process.execPath"));
});
ok("卸载只删自己的块，保留用户内容", () => {
  const r = inject.uninjectYamlCordisPatch(adapter);
  assert.ok(r.ok, r.message);
  const text = fs.readFileSync(patchFile, "utf8");
  assert.ok(text.includes("# user patch"));
  assert.ok(!text.includes("# agenthub-memory:begin"));
  assert.ok(!inject.yamlCordisPatchHasEntry(adapter));
});
ok("手动片段：YAML 与命令行格式不串", () => {
  const verify = require("../../electron/backend/memory/verify.cjs");
  const cmd = { command: "/bin/AgentHub", args: ["/bridge.cjs"], env: { ELECTRON_RUN_AS_NODE: "1" } };
  const y = verify.renderSnippet({ id: "dsh", format: "yaml-cordis-patch" }, cmd, "yaml");
  const c = verify.renderSnippet({ id: "dsh", format: "yaml-cordis-patch" }, cmd, "cli");
  assert.ok(y.includes("@deepseek-ai/dsh-mcp-client"));
  assert.ok(y.includes("command: !!js process.execPath"));
  assert.ok(y.includes("process.env.AGENTHUB_ROOT"));
  assert.ok(!y.includes("/bin/AgentHub"));
  assert.ok(!y.includes("命令行"));
  assert.strictEqual(c, "/bin/AgentHub /bridge.cjs");
});
ok("已有 !!js 表达式的 patch 仍可解析并保留原文", () => {
  const jsFile = path.join(root, ".dsh", "cordis-js.patch.yml");
  fs.writeFileSync(jsFile, "# user js patch\n- id: other\n  config:\n    cwd: !!js process.cwd()\n");
  const jsAdapter = { configPath: jsFile };
  const r = inject.injectYamlCordisPatch(jsAdapter, "/bin/AgentHub", ["/bridge.cjs"], { ELECTRON_RUN_AS_NODE: "1" });
  assert.ok(r.ok, r.message);
  const text = fs.readFileSync(jsFile, "utf8");
  assert.ok(text.includes("!!js process.cwd()"));
  assert.ok(text.includes("command: !!js process.execPath"));
  assert.ok(inject.yamlCordisPatchHasEntry(jsAdapter));
});
ok("顶层覆盖行也输出可移植表达式", () => {
  const rowFile = path.join(root, ".dsh", "cordis-row.patch.yml");
  fs.writeFileSync(rowFile, "- id: agenthub-memory\n  config:\n    serverName: agenthub-memory\n");
  const rowAdapter = { configPath: rowFile };
  const r = inject.injectYamlCordisPatch(rowAdapter, "/bin/AgentHub", ["/bridge.cjs"], { ELECTRON_RUN_AS_NODE: "1" });
  assert.ok(r.ok, r.message);
  const text = fs.readFileSync(rowFile, "utf8");
  assert.ok(text.includes("- id: agenthub-memory"));
  assert.ok(!text.includes("- insert:"));
  assert.ok(text.includes("command: !!js process.execPath"));
  assert.ok(!text.includes("/bin/AgentHub"));
});

console.log("2. DSH 多 frame zstd 会话解析");
const dsh = require("../../electron/backend/memory/import/dsh-session.cjs");
const sessions = path.join(root, ".dsh", "sessions", "proj", "session-test");
fs.mkdirSync(sessions, { recursive: true });
const events = [
  { type: "session", version: 4, id: "session-test", cwd: "/work/proj" },
  { type: "user/message", seq: 1, time: 1796717124125, data: { role: "user", content: [{ type: "text", text: "请检查当前项目的测试执行情况，并汇总失败项与修复建议。" }] } },
  { type: "assistant/message", seq: 2, time: 1796717127960, data: { message: { role: "assistant", content: [{ type: "reasoning", text: "思考过程不应导入" }, { type: "text", text: "我先运行测试并汇总失败项，然后给出修复建议。" }] } } },
  { type: "tool/call", seq: 3, data: { name: "bash" } },
];
const compressed = Buffer.concat(events.map((e) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(e) + "\n", "utf8"))));
fs.writeFileSync(path.join(sessions, "session.v4.jsonl.zstd"), compressed);
const items = [];
const parsed = dsh.parse({ id: "dsh", path: path.join(root, ".dsh", "sessions") }, {}, { maxFiles: 10 }, (item) => items.push(item));
ok("解出用户/助手两条消息，跳过 reasoning 与工具事件", () => {
  assert.strictEqual(parsed.items, 2, JSON.stringify(items));
  assert.deepStrictEqual(items.map((x) => x.role), ["user", "assistant"]);
  assert.ok(items.every((x) => x.session === "session-test" && x.cwd === "/work/proj"));
});
ok("游标推进后重复解析不重复导入", () => {
  const again = dsh.parse({ id: "dsh", path: path.join(root, ".dsh", "sessions") }, parsed.nextCursor, { maxFiles: 10 }, () => {});
  assert.strictEqual(again.items, 0);
});

console.log("3. DeepSeek 价格/别名与能力猜测");
const db = require("../../electron/backend/db.cjs");
db.get();
ok("内置 Flash/Pro 价格已更新为 2026-12 高峰价", () => {
  const prices = new Map(db.listCurrentPrices().filter((p) => p.source === "builtin").map((p) => [p.modelId, p]));
  const flash = prices.get("deepseek-flash");
  const pro = prices.get("deepseek-v4-pro");
  const legacy = prices.get("deepseek-v4-flash");
  assert.ok(flash && flash.inputPerM === 2 && flash.outputPerM === 8 && flash.cacheReadPerM === 0.04, JSON.stringify(flash));
  assert.ok(pro && pro.inputPerM === 9 && pro.outputPerM === 27 && pro.cacheReadPerM === 0.3, JSON.stringify(pro));
  assert.ok(legacy && legacy.inputPerM === 1 && legacy.outputPerM === 4, "第三方渠道仍在用的 v4-flash 兜底价应保留");
});
ok("第三方 -3rd 与渠道同名模型不被全局归并", () => {
  const aliases = new Map(db.listAliases().map((a) => [a.alias, a.targetModelId]));
  assert.ok(!aliases.has("deepseek-v4-flash"), "渠道同名 v4-flash 不应默认归并到官方 flash");
  assert.ok(!aliases.has("deepseek-v4.1-flash-1017-3rd"));
});
const providers = require("../../electron/backend/memory/providers.cjs");
ok("DeepSeek V4 能力猜测：1M 上下文、Flash 视觉、thinking", () => {
  const flash = providers.guessCaps("deepseek-v4.1-flash-1017-3rd");
  const pro = providers.guessCaps("deepseek-v4-pro");
  assert.strictEqual(flash.contextWindow, 1000000);
  assert.strictEqual(flash.vision, true);
  assert.strictEqual(pro.contextWindow, 1000000);
  assert.strictEqual(pro.vision, false);
  assert.strictEqual(providers.guessReasoning("deepseek-v4.1-flash-1017-3rd").enabled, true);
});

console.log("4. 技能仓库注册表");
const skills = require("../../electron/backend/adapter.cjs");
ok("TOOL_REGISTRY 包含 ~/.dsh/skills", () => {
  const d = skills.TOOL_REGISTRY.find((x) => x.id === "dsh");
  assert.ok(d && d.defaultPaths.includes(".dsh/skills"));
});

db.close();
fs.rmSync(root, { recursive: true, force: true });
console.log(`\n[PASS] DSH 集成回归 ${pass} 项全部通过`);
