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

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), "ah-crypto-"));
process.env.AGENTHUB_DATA_DIR = SANDBOX;
process.env.AGENT_SKILLS_HOME = path.join(SANDBOX, "skills");
process.env.AGENTHUB_SECRET_KEY = "selftest-secret-key-please-rotate";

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
if (!inSandbox) {
  console.error("配置路径不在沙箱内，中止！");
  process.exit(2);
}


const SECRET = "sk-verysecret-0123456789";
const cipher = config.encryptSecret(SECRET);
ok("A1 无 safeStorage 时走 enc:v2: 前缀", cipher.startsWith("enc:v2:"), cipher.slice(0, 16));
ok("A2 明文不出现在密文里", !cipher.includes("sk-verysecret"));
ok("A3 解密还原原文", config.decryptSecret(cipher) === SECRET);
ok("A4 幂等：已是密文不重复加密", config.encryptSecret(cipher) === cipher);
ok("A5 同明文两次加密密文不同（nonce 随机）", config.encryptSecret(SECRET) !== cipher);


ok("B1 enc:v1: 视为密文", config.isEncrypted("enc:v1:AAAA"));
ok("B2 enc:v2: 视为密文", config.isEncrypted("enc:v2:AAAA"));
ok("B3 明文不误判", !config.isEncrypted("plain-token"));
ok("B4 非字符串不误判", !config.isEncrypted(null) && !config.isEncrypted(123) && !config.isEncrypted(undefined));


const savedKey = process.env.AGENTHUB_SECRET_KEY;
process.env.AGENTHUB_SECRET_KEY = "another-key-entirely";
ok("C1 换 key 解不开返回空串", config.decryptSecret(cipher) === "");
process.env.AGENTHUB_SECRET_KEY = "";
ok("C2 无 key 解不开返回空串", config.decryptSecret(cipher) === "");
process.env.AGENTHUB_SECRET_KEY = savedKey;


ok("D1 enc:v1: 在无 safeStorage 环境返回空串", config.decryptSecret("enc:v1:AAAA") === "");


ok("E1 无前缀明文原样返回", config.decryptSecret("legacy-plain") === "legacy-plain");
ok("E2 空值边界", config.encryptSecret("") === "" && config.decryptSecret("") === "" && config.encryptSecret(null) === "");


const DAV_PASS = "dav-pass-123456";
const cfg = config.defaultConfig();
cfg.webdavShared = Object.assign({}, cfg.webdavShared, {
  endpoint: "https://dav.example.com/dav",
  username: "tester",
  password: DAV_PASS,
});
config.saveConfig(cfg, { forceClearSharedSecrets: true });
const raw = JSON.parse(fs.readFileSync(config.configPath(), "utf8"));
ok("F1 磁盘上是 enc:v2: 密文", String(raw.webdavShared.password).startsWith("enc:v2:"), String(raw.webdavShared.password).slice(0, 16));
ok("F2 磁盘密文不含明文口令", !String(raw.webdavShared.password).includes(DAV_PASS));
ok("F3 loadSharedWebdav 解回明文", config.loadSharedWebdav().password === DAV_PASS);


process.env.AGENTHUB_SECRET_KEY = "rotated-key-999";
ok("G1 轮换后旧密文解不开（预期，恢复靠重新同步）", config.decryptSecret(cipher) === "");
process.env.AGENTHUB_SECRET_KEY = savedKey;

console.log("");
console.log(`RESULT: ${pass} passed / ${fail} failed`);
if (bad.length) { console.log("失败项："); for (const b of bad) console.log("  - " + b); }
process.exit(fail ? 1 : 0);
