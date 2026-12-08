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

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), "ah-issue91-"));
process.env.AGENTHUB_DATA_DIR = SANDBOX;

let pass = 0, fail = 0; const bad = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; bad.push(name + (extra ? "  <- " + extra : "")); console.log("  FAIL " + name + (extra ? "   <- " + extra : "")); }
}

const config = require("../electron/backend/config.cjs");
const cfgPath = config.configPath();
const inSandbox = path.resolve(cfgPath).toLowerCase().startsWith(path.resolve(SANDBOX).toLowerCase());
console.log("=== 安全闸门 ===");
console.log("  沙箱 = " + SANDBOX);
ok("配置路径在沙箱内", inSandbox);
if (!inSandbox) { console.error("拒绝运行：配置路径不在沙箱内"); process.exit(2); }

console.log("");
console.log("=== M1：归一化（默认全启用 / 脏值回 true）===");
let cfg = config.loadConfig();
ok("默认四板块全启用", ["skills", "sync", "proxy", "memory"].every((k) => cfg.modules[k].enabled === true), JSON.stringify(cfg.modules));

{
  const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  raw.modules = { skills: "no", sync: null, proxy: { enabled: false }, memory: {} };
  fs.writeFileSync(cfgPath, JSON.stringify(raw, null, 2), "utf8");
}
cfg = config.loadConfig();
ok("脏值归一：非法回 true", cfg.modules.skills.enabled === true && cfg.modules.sync.enabled === true && cfg.modules.memory.enabled === true);
ok("脏值归一：合法 false 保留", cfg.modules.proxy.enabled === false, JSON.stringify(cfg.modules));

console.log("");
console.log("=== M2：旧版 memory.enabled=false 迁移 ====");
{
  const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  delete raw.modules;
  raw.memory = { enabled: false, rootDir: "" };
  fs.writeFileSync(cfgPath, JSON.stringify(raw, null, 2), "utf8");
}
cfg = config.loadConfig();
ok("旧字段迁移进 modules", cfg.modules.memory.enabled === false, JSON.stringify(cfg.modules));
ok("modules 被删后其余板块回默认启用", cfg.modules.skills.enabled === true && cfg.modules.proxy.enabled === true, JSON.stringify(cfg.modules));

console.log("");
console.log("=== M3：整份保存不得冲掉开关状态 ====");

cfg = config.loadConfig();
cfg.modules.proxy.enabled = true;
cfg.modules.sync.enabled = false;
config.saveConfig(cfg);

const stale = config.loadConfig();
stale.modules.sync.enabled = true;
stale.modules.memory.enabled = true;
stale.theme = "light";
const r = config.saveConfigFromUI(JSON.parse(JSON.stringify(stale)));
ok("保存成功", r && r.ok);
cfg = config.loadConfig();
ok("toggle 后的用量（sync）=false 不被旧快照写回 true", cfg.modules.sync.enabled === false, JSON.stringify(cfg.modules));
ok("toggle 后的 proxy=true 保持", cfg.modules.proxy.enabled === true, JSON.stringify(cfg.modules));
ok("设置页自有字段按提交值落盘", cfg.theme === "light");

console.log("");
console.log("=== M4：memory 开关启用后不被旧字段迁移打回（审查整改 P1）===");


{
  const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  raw.memory = { enabled: false, rootDir: "" };
  raw.modules.memory.enabled = true;
  fs.writeFileSync(cfgPath, JSON.stringify(raw, null, 2), "utf8");
}

cfg = config.loadConfig();
cfg.modules.memory.enabled = true;
cfg.memory = { ...(cfg.memory || {}), enabled: true };
config.saveConfig(cfg);
cfg = config.loadConfig();
ok("启用后多次 loadConfig 保持启用", cfg.modules.memory.enabled === true, JSON.stringify(cfg.modules));
ok("旧字段同步为 true（迁移不再打回）", cfg.memory.enabled === true, JSON.stringify(cfg.memory));

fs.rmSync(SANDBOX, { recursive: true, force: true });

console.log("");
console.log(`=== 结果：${pass} 通过 / ${fail} 失败 ===`);
if (fail) { console.log("失败项：\n  - " + bad.join("\n  - ")); process.exit(1); }
