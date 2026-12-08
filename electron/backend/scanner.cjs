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
const crypto = require("node:crypto");

function parseSkillMd(dir) {
  const file = path.join(dir, "SKILL.md");
  const raw = fs.readFileSync(file, "utf-8");
  const info = { name: "", description: "", version: "", extra: {} };
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return { ok: false, info, reason: "no-frontmatter", raw };
  const lines = m[1].split(/\r?\n/);
  let currentKey = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const nested = line.match(/^\s+(\S+):\s*(.*)$/);
    if (nested && currentKey === "metadata") {
      if (nested[1] === "version") info.version = stripQuotes(nested[2]);
      continue;
    }
    const top = line.match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!top) continue;
    currentKey = top[1];
    let val = stripQuotes(top[2]);
    if (/^[|>][+-]?\d*$/.test(top[2].trim())) {
      const parts = [];
      let j = i + 1;
      while (j < lines.length && /^\s+\S/.test(lines[j])) {
        parts.push(lines[j].trim());
        j++;
      }
      val = parts.join(top[2].trim()[0] === "|" ? "\n" : " ");
      i = j - 1;
    }
    if (top[1] === "name") info.name = val;
    else if (top[1] === "description") info.description = val;
    else if (top[1] === "metadata") continue;
    else info.extra[top[1]] = val;
  }
  return { ok: true, info, raw };
}

function stripQuotes(v) {
  const s = String(v || "").trim();
  return s.length >= 2 && (s.startsWith('"') || s.startsWith("'")) && s.endsWith(s[0]) ? s.slice(1, -1) : s;
}

function treeHash(dir) {
  const files = [];
  collect(dir, "", files);
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const h = crypto.createHash("sha256");
  h.update(`files:${files.length}\n`);
  for (const f of files) {
    h.update(f.rel.replace(/\\/g, "/")).update("\0");
    const buf = fs.readFileSync(f.abs);
    h.update(isBinary(buf) ? buf : Buffer.from(buf.toString("utf-8").replace(/\r\n/g, "\n"), "utf-8"));
    h.update("\0");
  }
  return h.digest("hex");
}

function collect(absDir, relBase, out) {
  let entries;
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const abs = path.join(absDir, e.name);
    const rel = relBase ? relBase + "/" + e.name : e.name;
    if (e.isDirectory()) collect(abs, rel, out);
    else if (e.isFile()) out.push({ rel, abs });
  }
}

function isBinary(buf) {
  const head = buf.subarray(0, 8192);
  for (let i = 0; i < head.length; i++) if (head[i] === 0) return true;
  return false;
}

function healthCheck(dir) {
  const issues = [];
  const skillFile = path.join(dir, "SKILL.md");
  if (!fs.existsSync(skillFile)) {
    issues.push({ level: "bad", text: "缺少 SKILL.md" });
    return issues;
  }
  let parsed;
  try {
    parsed = parseSkillMd(dir);
  } catch {
    issues.push({ level: "bad", text: "SKILL.md 读取失败（编码或权限）" });
    return issues;
  }
  if (!parsed.ok) issues.push({ level: "warn", text: "无 YAML frontmatter，工具可能无法识别" });
  if (parsed.ok && !parsed.info.name) issues.push({ level: "warn", text: "frontmatter 缺 name 字段" });
  if (parsed.ok && !parsed.info.description) issues.push({ level: "bad", text: "缺 description，Agent 无法触发该技能" });
  else if (parsed.ok && parsed.info.description.length > 1024) issues.push({ level: "warn", text: "description 超长（>1024 字符），可能被截断" });
  return issues;
}

const SYSTEM_MARKER = /^\..+-system-skills\.marker$/;

function isSystemDir(abs) {
  let names;
  try {
    names = fs.readdirSync(abs);
  } catch {
    return false;
  }
  return names.some((n) => SYSTEM_MARKER.test(n));
}


function buildSkillEntry(abs, st) {
  const hasSkillMd = fs.existsSync(path.join(abs, "SKILL.md"));
  let info = { name: "", description: "", version: "" };
  try {
    info = parseSkillMd(abs).info;
  } catch {}
  return {
    name: path.basename(abs),
    dir: abs,
    skillName: info.name || path.basename(abs),
    description: info.description || "",
    version: info.version || "",
    treeHash: hasSkillMd || fs.readdirSync(abs).length ? treeHash(abs) : "",
    health: healthCheck(abs),
    mtimeMs: st.mtimeMs,
    fileCount: countFiles(abs),
  };
}


function scanSystemDir(abs, toolId, out) {
  let entries;
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const sub = path.join(abs, e.name);
    let st;
    try {
      st = fs.lstatSync(sub);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    out.push({ ...buildSkillEntry(sub, st), tool: toolId, origin: "system" });
  }
}

function scanDir(dir, toolId) {
  const skills = [];
  const mounts = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { skills, mounts };
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {

      let target = "";
      try {
        target = fs.readlinkSync(abs);
      } catch {}
      mounts.push({ tool: toolId, name: e.name, path: abs, target, valid: fs.existsSync(abs) });
      continue;
    }
    if (!st.isDirectory()) continue;
    if (isSystemDir(abs)) {
      scanSystemDir(abs, toolId, skills);
      continue;
    }
    skills.push({ ...buildSkillEntry(abs, st), tool: toolId, origin: "user" });
  }
  return { skills, mounts };
}

function countFiles(dir) {
  let n = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isFile()) n++;
      else if (e.isDirectory()) walk(path.join(d, e.name));
    }
  };
  walk(dir);
  return n;
}

function scanAll(cfg, adapter) {
  const targets = adapter.resolveScanTargets(cfg);
  const result = { targets: [], skills: [], mounts: [] };
  for (const t of targets) {
    const r = scanDir(t.dir, t.id);

    result.targets.push({ ...t, skillCount: r.skills.filter((s) => s.origin !== "system").length, mountCount: r.mounts.length });
    result.skills.push(...r.skills);
    result.mounts.push(...r.mounts);
  }
  return result;
}

module.exports = { parseSkillMd, treeHash, healthCheck, scanDir, scanAll, isSystemDir, isBinary, collectFiles: collect };
