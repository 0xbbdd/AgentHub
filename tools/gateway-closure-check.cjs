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
const path = require("node:path");

const args = process.argv.slice(2);
function argOf(flag, dft) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : dft;
}

const ROOT = path.resolve(argOf("--root", path.join(__dirname, "..")));
const MIN = Number(argOf("--min", "100"));

const ENTRIES = [
  "gateway/src/index.cjs",
  "electron/backend/proxy/server.cjs",
  "electron/backend/proxy/index.cjs",
  "electron/backend/proxy/store.cjs",
  "electron/backend/proxy/adapters.cjs",
  "electron/backend/proxy/pool.cjs",
  "electron/backend/proxy/credits.cjs",
  "electron/backend/proxy/poolsched.cjs",
  "electron/backend/proxy/rules.cjs",
  "electron/backend/proxy/discovery.cjs",
  "electron/backend/config.cjs",
];

function resolveRel(fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, base + ".cjs", base + ".js", path.join(base, "index.cjs")];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {   }
  }
  return null;
}

const seen = new Set();
const missing = [];

function walk(file) {
  if (seen.has(file)) return;
  if (!fs.existsSync(file)) {
    missing.push(file.slice(ROOT.length + 1));
    return;
  }
  seen.add(file);
  let src;
  try {
    src = fs.readFileSync(file, "utf8");
  } catch {
    return;
  }


  for (const line of src.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*")) continue;
    const re = /require\(\s*["']([^"']+)["']\s*\)/g;
    let m;
    while ((m = re.exec(line))) {
      const next = resolveRel(file, m[1]);
      if (next) walk(next);
      else if (m[1].startsWith(".")) missing.push(`${file.slice(ROOT.length + 1)} -> ${m[1]}`);
    }
  }
}

for (const rel of ENTRIES) walk(path.resolve(ROOT, rel));

const count = seen.size;
console.log(`gateway 依赖闭包：${count} 个文件（下限 ${MIN}）`);
if (missing.length) {
  console.log(`解析失败 ${missing.length} 项：`);
  for (const m of missing) console.log("  " + m);
}
if (count < MIN || missing.length) {
  console.error(missing.length ? "闭包存在缺失文件" : `闭包文件数低于下限 ${MIN}`);
  process.exit(1);
}
console.log("闭包完整");
