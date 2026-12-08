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

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), "ah-issue95-"));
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

function diskShared() {
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    return raw.webdavShared || {};
  } catch { return {}; }
}

console.log("");
console.log("=== C：专用保存通道正常生效 ===");
const saved = config.saveSharedWebdav({ endpoint: "https://dav.example.com/dav", username: "alice", password: "pw-123", roots: {} });
ok("保存成功", saved && saved.ok);
let d = diskShared();
ok("endpoint/username 落盘", d.endpoint === "https://dav.example.com/dav" && d.username === "alice", JSON.stringify(d));
ok("密码落盘（无 safeStorage 时明文透传）", d.password === "pw-123", JSON.stringify(d));
const loaded = config.loadConfig();
ok("loadConfig 解出明文密码", loaded.webdavShared.password === "pw-123", loaded.webdavShared.password);

console.log("");
console.log("=== A：整份提交（设置页路径）不得冲掉 webdavShared ====");


const staleSnapshot = {
  theme: "light",
  proxy: { restoreOnLaunch: false },
  webdav: { endpoint: "", username: "", password: "", root: "/agent-skills", deviceId: "d0", deviceName: "测试机" },
  webdavShared: { endpoint: "", username: "", password: "", roots: {} },
};
const r1 = config.saveConfigFromUI(JSON.parse(JSON.stringify(staleSnapshot)));
ok("保存成功", r1 && r1.ok);
d = diskShared();
ok("整份提交后 endpoint 保留", d.endpoint === "https://dav.example.com/dav", JSON.stringify(d));
ok("整份提交后 username 保留", d.username === "alice", JSON.stringify(d));
ok("整份提交后密码保留", d.password === "pw-123", JSON.stringify(d));

ok("设置页自有字段按提交值落盘", config.loadConfig().theme === "light");

const r2 = config.saveConfigFromUI({ theme: "dark", proxy: {}, webdav: { endpoint: "", username: "", password: "", root: "", deviceId: "d0", deviceName: "测试机" } });
d = diskShared();
ok("快照缺段时整段回填", r2.ok && d.endpoint === "https://dav.example.com/dav" && d.password === "pw-123", JSON.stringify(d));

console.log("");
console.log("=== B：解密失败保护——空密码不覆盖密文，换服务器正常写 ====");

const FAKE_ENC = "enc:v1:ZmFrZUNpcGhlcnRleHQ=";
{
  const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  raw.webdavShared.password = FAKE_ENC;
  fs.writeFileSync(cfgPath, JSON.stringify(raw, null, 2), "utf8");
}
ok("前置：解密失败内存密码为空串", config.loadConfig().webdavShared.password === "");

{
  const cfg = config.loadConfig();
  cfg.proxy.restoreOnLaunch = true;
  config.saveConfig(cfg);
}
d = diskShared();
ok("后台保存后密文保留（不被空密码覆盖）", d.password === FAKE_ENC, JSON.stringify(d));
ok("endpoint 未受影响", d.endpoint === "https://dav.example.com/dav", JSON.stringify(d));

{
  const cfg = config.loadConfig();
  cfg.webdavShared.endpoint = "https://new.example.com/dav";
  cfg.webdavShared.username = "bob";
  config.saveConfig(cfg);
}
d = diskShared();
ok("换服务器时空密码正常落盘", d.endpoint === "https://new.example.com/dav" && d.password === "", JSON.stringify(d));

console.log("");
console.log("=== D：显式清除通道 ====");


{
  config.saveSharedWebdav({ type: "webdav", endpoint: "https://clear-me.example.com/dav", username: "carol", password: "pw-clear", encryptionPassphrase: "pp-clear", roots: {} });
  const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  raw.webdav = { endpoint: "https://legacy.example.com/dav", username: "old", password: "old-pw", root: "/agent-skills", deviceId: "d1", deviceName: "旧机" };
  fs.writeFileSync(cfgPath, JSON.stringify(raw, null, 2), "utf8");
}
const cleared = config.clearSharedWebdav();
ok("清除成功", cleared && cleared.ok);
d = diskShared();
ok("全字段清空（含加密口令）", !d.endpoint && !d.username && !d.password && !d.encryptionPassphrase, JSON.stringify(d));
{
  const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const legacy = raw.webdav || {};
  ok("legacy webdav 段凭据同步清空（防迁移复活）", !legacy.endpoint && !legacy.username && !legacy.password, JSON.stringify(legacy));
}

const afterClear = config.loadSharedWebdav();
ok("清除后 loadSharedWebdav 不复活旧凭据", !afterClear.endpoint, afterClear.endpoint);

fs.rmSync(SANDBOX, { recursive: true, force: true });

console.log("");
console.log(`=== 结果：${pass} 通过 / ${fail} 失败 ===`);
if (fail) { console.log("失败项：\n  - " + bad.join("\n  - ")); process.exit(1); }
