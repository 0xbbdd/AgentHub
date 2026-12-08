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
const { localAppData } = require("../platform-paths.cjs");
const hostPlatform = require("../platform/index.cjs");


const WB_CLIENTS = {
  workbuddy: { label: "WorkBuddy CN", exe: "WorkBuddy.exe" },
  workbuddy_ai: { label: "WorkBuddy AI", exe: "WorkBuddyAI.exe" },
};

function clientOf(channel) {
  return WB_CLIENTS[channel] || WB_CLIENTS.workbuddy;
}


function isWorkbuddyRunning(channel) {
  const main = hostPlatform.process.isRunning(clientOf(channel).exe);
  return { running: main, main };
}

function killWorkbuddy(channel, timeoutMs = 8000) {
  return hostPlatform.process.kill(clientOf(channel).exe, {
    timeoutMs: Math.max(1000, timeoutMs),
    graceMs: 3000,
    tree: true,
  });
}

function registryDisplayIcons() {
  if (!hostPlatform.isWindows()) return [];
  try {
    const out = execSync(
      'powershell -NoProfile -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-ItemProperty \'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\',\'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\',\'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*\' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayIcon } | Select-Object -ExpandProperty DisplayIcon"',
      { encoding: "utf8", windowsHide: true, timeout: 8000 }
    );
    return String(out)
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^"|"$/g, "").replace(/,\s*-?\d+$/, ""))
      .filter(Boolean);
  } catch {
    return [];
  }
}


function exeCandidates(channel) {
  const exe = clientOf(channel).exe;
  const localData = localAppData();
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const dirs = [
    path.join(localData, "Programs", "WorkBuddy"),
    path.join(localData, "WorkBuddy"),
    path.join(pf, "WorkBuddy"),
    path.join(pf86, "WorkBuddy"),
    "C:\\WorkBuddy",
    "D:\\WorkBuddy",
    "E:\\WorkBuddy",
    "F:\\WorkBuddy",
  ];

  const stem = exe.replace(/\.exe$/i, "");
  const list = dirs.map((d) => path.join(d, exe));
  for (const d of dirs) list.push(path.join(d.replace(/WorkBuddy$/, stem), exe));
  return list;
}


function findWorkbuddyExe(channel) {
  if (!hostPlatform.isWindows()) return "";
  const exe = clientOf(channel).exe;

  try {
    const out = execSync(
      `powershell -NoProfile -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process -Name '${exe.replace(/\.exe$/i, "")}' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path"`,
      { encoding: "utf8", windowsHide: true, timeout: 8000 }
    );
    for (const line of String(out).split(/\r?\n/)) {
      const p = line.trim();
      if (p && fs.existsSync(p)) return p;
    }
  } catch {   }

  for (const icon of registryDisplayIcons()) {
    if (path.basename(icon).toLowerCase() === exe.toLowerCase() && fs.existsSync(icon)) return icon;
  }

  return hostPlatform.process.findExecutable(exeCandidates(channel));
}


function launchWorkbuddy(exe) {
  if (!exe) return { ok: false, message: "未找到 WorkBuddy 可执行文件，请手动打开客户端" };
  return hostPlatform.process.launch(exe, [], { windowsHide: false });
}

module.exports = { WB_CLIENTS, clientOf, isWorkbuddyRunning, killWorkbuddy, findWorkbuddyExe, launchWorkbuddy };
