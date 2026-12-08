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

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), "ah-issue90-"));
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
console.log("  配置路径 = " + cfgPath);
ok("配置路径在沙箱内（绝不写真实配置）", inSandbox);
if (!inSandbox) { console.error("拒绝运行：配置路径不在沙箱内"); process.exit(2); }

const FIELDS = config.OUT_OF_BAND_PROXY_FIELDS;
console.log("");
console.log("=== 前置：名单与接口存在 ===");
ok("导出了 OUT_OF_BAND_PROXY_FIELDS", Array.isArray(FIELDS) && FIELDS.length === 4, JSON.stringify(FIELDS));
ok("名单含 channelEnabled / checkinAutoRules / enableAnthropic / enableResponses",
  ["channelEnabled", "checkinAutoRules", "enableAnthropic", "enableResponses"].every((f) => FIELDS.includes(f)) && !FIELDS.includes("restoreOnLaunch"),
  JSON.stringify(FIELDS));
ok("导出了 saveConfigFromUI", typeof config.saveConfigFromUI === "function");


function writeDiskState() {
  const cfg = config.loadConfig();
  cfg.proxy.channelEnabled = { lobster: false };
  cfg.proxy.checkinAutoRules = { lobster: { enabled: true, time: "09:00", jitterMin: 30 } };
  cfg.proxy.restoreOnLaunch = true;
  cfg.proxy.enableAnthropic = false;
  cfg.proxy.enableResponses = false;
  config.saveConfig(cfg);
}
writeDiskState();
const disk0 = config.loadConfig().proxy;
console.log("");
console.log("=== 磁盘初始状态（模拟用户已用各弹窗设好）===");
console.log("  channelEnabled   = " + JSON.stringify(disk0.channelEnabled));
console.log("  checkinAutoRules = " + JSON.stringify(disk0.checkinAutoRules));
console.log("  restoreOnLaunch  = " + JSON.stringify(disk0.restoreOnLaunch));
console.log("  enableAnthropic  = " + JSON.stringify(disk0.enableAnthropic));
console.log("  enableResponses  = " + JSON.stringify(disk0.enableResponses));
ok("磁盘已记录 channelEnabled.lobster=false", disk0.channelEnabled && disk0.channelEnabled.lobster === false);
ok("磁盘已记录 checkinAutoRules.lobster", !!(disk0.checkinAutoRules && disk0.checkinAutoRules.lobster));
ok("磁盘已记录 restoreOnLaunch=true", disk0.restoreOnLaunch === true);
ok("磁盘已记录 enableAnthropic=false / enableResponses=false", disk0.enableAnthropic === false && disk0.enableResponses === false);


console.log("");
console.log("=== 契约 A：设置页整份保存（模拟渲染层旧快照）===");
const stale = config.defaultConfig();
stale.proxy.port = 9600;
console.log("  旧快照提交时 channelEnabled = " + JSON.stringify(stale.proxy.channelEnabled));
config.saveConfigFromUI(stale);
const after = config.loadConfig().proxy;
console.log("  保存后磁盘 channelEnabled   = " + JSON.stringify(after.channelEnabled));
console.log("  保存后磁盘 checkinAutoRules = " + JSON.stringify(after.checkinAutoRules));
console.log("  保存后磁盘 restoreOnLaunch  = " + JSON.stringify(after.restoreOnLaunch));
ok("A1 channelEnabled 未被冲掉（有道 仍是关闭）", after.channelEnabled && after.channelEnabled.lobster === false, JSON.stringify(after.channelEnabled));
ok("A2 checkinAutoRules 未被冲掉", !!(after.checkinAutoRules && after.checkinAutoRules.lobster), JSON.stringify(after.checkinAutoRules));


ok("A3 restoreOnLaunch 按提交值落盘（设置页开关不被架空）", after.restoreOnLaunch === false, JSON.stringify(after.restoreOnLaunch));
ok("A4 设置页真正拥有的字段照常生效（port 改成了 9600）", Number(after.port) === 9600, String(after.port));

{
  const c = config.defaultConfig();
  c.proxy.restoreOnLaunch = true;
  config.saveConfigFromUI(c);
  ok("A5 restoreOnLaunch 反向提交（true）同样生效", config.loadConfig().proxy.restoreOnLaunch === true);
}

ok("A6 enableAnthropic 未被冲掉（仍是关闭）", after.enableAnthropic === false, JSON.stringify(after.enableAnthropic));
ok("A7 enableResponses 未被冲掉（仍是关闭）", after.enableResponses === false, JSON.stringify(after.enableResponses));


console.log("");
console.log("=== 契约 B：各写入方（走 saveConfig）仍能正常写盘 ===");
{
  const cfg = config.loadConfig();
  cfg.proxy.channelEnabled = { ...(cfg.proxy.channelEnabled || {}), qoder: false };
  config.saveConfig(cfg);
}
ok("B1 channelEnabled 可新增键（qoder=false）",
  config.loadConfig().proxy.channelEnabled.qoder === false,
  JSON.stringify(config.loadConfig().proxy.channelEnabled));
{
  const cfg = config.loadConfig();
  cfg.proxy.channelEnabled = {};
  config.saveConfig(cfg);
}
ok("B2 channelEnabled 可清空（重新启用）",
  JSON.stringify(config.loadConfig().proxy.channelEnabled) === "{}",
  JSON.stringify(config.loadConfig().proxy.channelEnabled));
{
  const cfg = config.loadConfig();
  cfg.proxy.restoreOnLaunch = false;
  config.saveConfig(cfg);
}
ok("B3 restoreOnLaunch 可改回 false", config.loadConfig().proxy.restoreOnLaunch === false);
{
  const cfg = config.loadConfig();
  cfg.proxy.checkinAutoRules = {};
  config.saveConfig(cfg);
}
ok("B4 checkinAutoRules 可清空", JSON.stringify(config.loadConfig().proxy.checkinAutoRules) === "{}");


console.log("");
console.log("=== 契约 C：兜底不得让保存本身失败 ===");
{
  const r = config.saveConfigFromUI(config.defaultConfig());
  ok("C1 saveConfigFromUI 返回 ok:true", !!(r && r.ok === true), JSON.stringify(r));


  let threw = false;
  try { config.saveConfigFromUI({ proxy: {} }); } catch { threw = true; }
  ok("C2 保存/校验失败仍会抛错（不被读盘兜底吞掉）", threw);

  {
    const c = config.defaultConfig();
    c.proxy.port = 9601;
    config.saveConfigFromUI(c);
    const p = config.loadConfig().proxy;
    ok("C3 其余设置页字段照常生效（port 9601）", Number(p.port) === 9601, String(p.port));
  }
}

console.log("");
console.log("RESULT: " + pass + " passed / " + fail + " failed");
if (bad.length) { console.log("failures:"); bad.forEach((x) => console.log("  - " + x)); }
try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch {}
process.exit(fail ? 1 : 0);
