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

function walk(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, files);
    else if (/\.(vue|ts|js|cjs)$/.test(e.name)) files.push(p);
  }
  return files;
}


function collectUsed(repoRoot) {
  const used = new Set();
  for (const f of [...walk(path.join(repoRoot, "src")), ...walk(path.join(repoRoot, "electron"))]) {
    for (const m of fs.readFileSync(f, "utf8").matchAll(/\bph-[a-z0-9]+(?:-[a-z0-9]+)*/g)) used.add(m[0]);
  }
  return used;
}


function readFullRepo(fullText) {
  const firstIcon = fullText.search(/\.ph\.ph-[a-z0-9-]+:before\s*\{/);

  const header = fullText.slice(0, firstIcon).replace(
    /src:\s*url\(["']\.\/Phosphor\.woff2["']\)\s*format\(["']woff2["']\)\s*,[\s\S]*?;/,
    'src: url("./Phosphor.woff2") format("woff2");'
  );
  const rules = new Map();
  for (const m of fullText.matchAll(/\.ph\.ph-([a-z0-9-]+):before\s*\{[^}]*\}/g)) rules.set("ph-" + m[1], m[0]);
  return { header, rules };
}


module.exports = { collectUsed, readFullRepo, walk };

if (require.main !== module) return;

const rootIdx = process.argv.indexOf("--root");
const REPO = rootIdx > -1 ? path.resolve(process.argv[rootIdx + 1]) : path.join(__dirname, "..");
const FULL = path.join(REPO, "src", "assets", "phosphor", "style.full.css");
const OUT = path.join(REPO, "src", "assets", "phosphor", "phosphor-used.css");

const used = collectUsed(REPO);
const { header, rules } = readFullRepo(fs.readFileSync(FULL, "utf8"));

const missing = [...used].filter((c) => !rules.has(c)).sort();
if (missing.length) {
  console.error("字体表里不存在这些类名（图标现在就是空白，改名或补字形）:", missing.join(" "));
  process.exit(1);
}

const kept = [...used].filter((c) => rules.has(c)).sort();
fs.writeFileSync(OUT, header + kept.map((c) => rules.get(c)).join("\n") + "\n", "utf8");
console.log(`phosphor 子集: ${kept.length} / ${rules.size} 条规则 → ${path.relative(process.cwd(), OUT)}`);
