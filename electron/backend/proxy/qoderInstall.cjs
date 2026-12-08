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
const { execFileSync } = require("node:child_process");
const { localAppData: defaultLocalAppData } = require("../platform-paths.cjs");
const hostPlatform = require("../platform/index.cjs");


const EXE_LABELS = { qoder: "Qoder CN", qoder_intl: "Qoder" };

const ENV_KEYS = { qoder: "AGENTHUB_QODER_RESOURCES", qoder_intl: "AGENTHUB_QODER_INTL_RESOURCES" };

const cache = new Map();

function localAppData() {
  return defaultLocalAppData();
}


function readLauncherIni(file) {
  let text = "";
  try {
    const buf = fs.readFileSync(file);
    const isUtf16 = (buf[0] === 0xff && buf[1] === 0xfe) || (buf.length > 3 && buf[1] === 0x00 && buf[3] === 0x00);
    text = buf.toString(isUtf16 ? "utf16le" : "utf8");
  } catch {
    return null;
  }
  const pick = (k) => {
    const m = text.match(new RegExp(`^\\s*${k}\\s*=\\s*(.+?)\\s*$`, "m"));
    return m ? m[1].trim() : "";
  };
  const installDir = pick("installDir");
  if (!installDir) return null;
  return { installDir, appExecutable: pick("appExecutable") };
}


function sameProductDir(dirName, exeLabel) {
  if (!/qoder/i.test(dirName)) return false;
  const wantCn = /\bCN\b/i.test(exeLabel);
  const isCn = /\bCN\b/i.test(dirName) || /中国/i.test(dirName);
  return wantCn === isCn;
}


function launcherResources(exeLabel) {
  if (!hostPlatform.isWindows()) return [];
  const local = localAppData();
  const out = [];
  let subs = [];
  try {
    subs = fs.readdirSync(local);
  } catch {
    return out;
  }
  for (const sub of subs) {
    if (!sameProductDir(sub, exeLabel)) continue;
    const base = path.join(local, sub);
    let inners = [];
    try {
      inners = fs.readdirSync(base);
    } catch {
      continue;
    }
    for (const inner of inners) {
      if (!/launcher/i.test(inner)) continue;
      const dir = path.join(base, inner);
      const st = readLauncherIni(path.join(dir, "state.ini")) || readLauncherIni(path.join(dir, "install.ini"));
      if (!st) continue;
      const appDir = st.appExecutable ? path.join(st.installDir, path.dirname(st.appExecutable)) : st.installDir;
      out.push(path.join(appDir, "resources"));
      if (appDir !== st.installDir) out.push(path.join(st.installDir, "resources"));
    }
  }
  return out;
}


let regBlocks = null;
function queryRegBlocks() {
  if (regBlocks) return regBlocks;
  const roots = [
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ];
  const blocks = [];
  for (const root of roots) {
    let txt = "";
    try {
      txt = execFileSync("reg.exe", ["query", root, "/s", "/f", "Qoder", "/d"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 1 << 20,
      });
    } catch {
      continue;
    }
    for (const block of txt.split(/\r?\n\r?\n/)) {
      const name = (block.match(/DisplayName\s+REG_SZ\s+(.+)/i) || [])[1] || "";
      if (!/qoder/i.test(name)) continue;
      const icon = (block.match(/DisplayIcon\s+REG_SZ\s+(.+)/i) || [])[1] || "";
      const loc = (block.match(/InstallLocation\s+REG_SZ\s+(.+)/i) || [])[1] || "";
      const iconDir = icon ? path.dirname(icon.replace(/,+\d+$/, "").replace(/^"|"$/g, "")) : "";
      blocks.push({ name, iconDir, loc });
    }
  }
  regBlocks = blocks;
  return blocks;
}


function registryResources(exeLabel) {
  const wantCn = /\bCN\b/i.test(exeLabel);
  const out = [];
  for (const b of queryRegBlocks()) {

    const isCn = /\bCN\b/i.test(b.name) || /中国/i.test(b.name);
    if (wantCn !== isCn) continue;
    if (b.loc) out.push(path.join(b.loc, "resources"));
    if (b.iconDir) out.push(path.join(b.iconDir, "resources"));
  }
  return out;
}


function platformCandidates(product, opts = {}) {
  const exeLabel = EXE_LABELS[product];
  if (!exeLabel) return [];
  const name = opts.platform || hostPlatform.name;
  const home = opts.home || os.homedir();
  const local = opts.localAppData || localAppData();
  const out = [];
  if (name === "win32") {
    out.push(path.join(local, "Programs", exeLabel, "resources"));
    out.push(path.join(local, exeLabel, "resources"));
    return out;
  }
  if (name === "darwin") {
    const wantCn = /\bCN\b/i.test(exeLabel);
    const apps = wantCn ? ["Qoder CN.app", "QoderCN.app"] : ["Qoder.app", "Qoder International.app"];
    for (const base of ["/Applications", path.join(home, "Applications")]) {
      for (const app of apps) out.push(path.join(base, app, "Contents", "Resources"));
    }
    return out;
  }
  if (name === "linux") {
    const slug = exeLabel.toLowerCase().replace(/\s+/g, "-");
    out.push(`/opt/${exeLabel}/resources`, `/opt/${slug}/resources`, `/usr/lib/${slug}/resources`, `/usr/share/${slug}/resources`);
    out.push(path.join(home, ".local", "share", exeLabel, "resources"), path.join(home, ".local", "share", slug, "resources"));
    return out;
  }
  return out;
}


function fastCandidates(product) {
  const exeLabel = EXE_LABELS[product];
  if (!exeLabel) return [];
  const out = [];
  const env = ENV_KEYS[product] && process.env[ENV_KEYS[product]];
  if (env) out.push(env);
  out.push(...platformCandidates(product));
  out.push(...launcherResources(exeLabel));
  return [...new Set(out.filter(Boolean))];
}

function registryCandidates(product) {
  if (!hostPlatform.isWindows()) return [];
  const exeLabel = EXE_LABELS[product];
  if (!exeLabel) return [];
  return [...new Set(registryResources(exeLabel).filter(Boolean))];
}


function firstHit(product, list) {
  for (const c of list) {
    try {
      if (fs.existsSync(c) && fs.existsSync(path.join(c, "app.asar.unpacked"))) {
        cache.set(product, c);
        return c;
      }
    } catch {

    }
  }
  return null;
}

function findResources(product) {
  const hit = cache.get(product);
  if (hit && fs.existsSync(hit)) return hit;
  return firstHit(product, fastCandidates(product)) || firstHit(product, registryCandidates(product));
}


function runtimeInfoPath(product) {
  const res = findResources(product);
  if (!res) return "";
  const dir = path.join(res, "umid");
  const names = hostPlatform.isWindows() ? ["runtime-info.exe"] : ["runtime-info", "runtime-info.exe"];
  for (const name of names) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return file;
  }
  return path.join(dir, names[0]);
}


function clearCache() {
  cache.clear();
  regBlocks = null;
}

module.exports = { EXE_LABELS, ENV_KEYS, platformCandidates, findResources, runtimeInfoPath, clearCache, readLauncherIni, sameProductDir, queryRegBlocks, localAppData };
