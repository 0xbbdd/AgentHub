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
const { execSync } = require("node:child_process");
const { roamingAppData, localAppData } = require("../platform-paths.cjs");
const hostPlatform = require("../platform/index.cjs");


const PROC_MAIN = "商汤小浣熊.exe";
const PROC_ACP = "box-agent-acp.exe";


function lockfileAlive() {
  if (!hostPlatform.isWindows()) return false;
  try {
    const lf = path.join(roamingAppData(), "office-raccoon", "lockfile");
    const m = String(fs.readFileSync(lf, "utf8")).match(/\d{2,}/);
    return !!m && hostPlatform.process.isPidRunning(Number(m[0]));
  } catch {
    return false;
  }
}


function isRaccoonRunning() {
  const main = hostPlatform.process.isRunning(PROC_MAIN);
  const acp = hostPlatform.process.isRunning(PROC_ACP);
  const lock = lockfileAlive();
  return { running: main || acp || lock, main, acp, lock };
}

function killRaccoon(timeoutMs = 8000) {

  return hostPlatform.process.killMany([PROC_MAIN, PROC_ACP], {
    force: true,
    tree: true,
    timeoutMs: Math.max(1000, timeoutMs),
  });
}


function findRaccoonExe() {
  if (!hostPlatform.isWindows()) return "";
  const localData = localAppData();
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const dirs = [
    path.join(localData, "Programs", "raccoon-ai"),
    path.join(localData, "Programs", "商汤小浣熊"),
    path.join(localData, "raccoon-ai"),
    path.join(pf, "raccoon-ai"),
    path.join(pf86, "raccoon-ai"),
    "C:\\raccoon-ai",
    "D:\\raccoon-ai",
    "E:\\raccoon-ai",
    "F:\\raccoon-ai",
  ];
  const installed = hostPlatform.process.findExecutable(dirs.map((dir) => path.join(dir, PROC_MAIN)));
  if (installed) return installed;

  try {
    const out = execSync(
      'powershell -NoProfile -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like \'*raccoon-ai*\' } | Select-Object -ExpandProperty Path"',
      { encoding: "utf8", windowsHide: true, timeout: 8000 }
    );
    for (const line of String(out).split(/\r?\n/)) {
      const p = line.trim();
      if (!p) continue;
      const m = p.match(/^(.*)[\\/]resources[\\/]/i);
      const cand = m ? path.join(m[1], PROC_MAIN) : p;
      try {
        if (fs.existsSync(cand) && /\.exe$/i.test(cand) && !/uninstall|box-agent/i.test(cand)) return cand;
      } catch {   }
    }
  } catch {   }
  return "";
}


function launchRaccoon(exe) {
  const file = exe || findRaccoonExe();
  if (!file) return { ok: false, message: "未找到小浣熊可执行文件，请手动打开客户端" };
  return hostPlatform.process.launch(file, [], { windowsHide: false });
}

module.exports = { PROC_MAIN, PROC_ACP, isRaccoonRunning, killRaccoon, findRaccoonExe, launchRaccoon };
