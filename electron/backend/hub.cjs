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
const config = require("./config.cjs");
const scanner = require("./scanner.cjs");

function manifestFile() {
  return path.join(config.hubDir(), "manifest.json");
}

function skillsDir() {
  return path.join(config.ensureHub(), "skills");
}

function trashDir() {
  return path.join(config.ensureHub(), ".trash");
}

function reportsDir() {
  return path.join(config.ensureHub(), "reports");
}

function loadManifest() {
  try {
    const m = JSON.parse(fs.readFileSync(manifestFile(), "utf-8"));
    if (!m.deleted || typeof m.deleted !== "object") m.deleted = {};
    return m;
  } catch {
    return { version: 1, skills: {}, deleted: {}, updatedAt: null };
  }
}

function saveManifest(m) {
  m.updatedAt = new Date().toISOString();
  const p = manifestFile();


  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2), "utf-8");
  fs.renameSync(tmp, p);
}

function importSkill(entry) {
  const m = loadManifest();
  const dest = path.join(skillsDir(), entry.name);
  if (fs.existsSync(dest)) {
    const old = m.skills[entry.name];
    if (old && old.treeHash === entry.treeHash) {
      mergeSources(old, entry);
      saveManifest(m);
      return { action: "source-added", name: entry.name };
    }
    return { action: "conflict", name: entry.name, message: "中央已存在同名不同内容的技能" };
  }
  fs.cpSync(entry.dir, dest, { recursive: true });


  const realHash = scanner.treeHash(dest);
  m.skills[entry.name] = {
    name: entry.name,
    version: entry.version || "",
    description: entry.description || "",
    treeHash: realHash,
    skillName: entry.skillName || entry.name,
    sources: entry.sources.map((s) => ({ tool: s.tool, originalName: s.name, firstSeen: new Date().toISOString() })),
    mounts: [],
    mergeHistory: [{ at: new Date().toISOString(), action: "import", detail: `收纳自 ${entry.sources.map((s) => s.tool + ":" + s.name).join(", ")}` }],
    health: entry.health || [],
  };
  saveManifest(m);
  return { action: "imported", name: entry.name, treeHash: realHash };
}

function mergeSources(oldEntry, entry) {
  for (const s of entry.sources) {
    if (!oldEntry.sources.some((x) => x.tool === s.tool && x.originalName === s.name)) {
      oldEntry.sources.push({ tool: s.tool, originalName: s.name, firstSeen: new Date().toISOString() });
    }
  }
}

function setMount(name, tool, mountPath, type, enabled) {
  const m = loadManifest();
  const s = m.skills[name];
  if (!s) return;
  s.mounts = (s.mounts || []).filter((x) => !(x.tool === tool && x.name === mountNameOf(mountPath)));
  s.mounts.push({ tool, name: mountNameOf(mountPath), path: mountPath, type, enabled: enabled !== false });
  saveManifest(m);
}

function noteHistory(skill, detail, action = "conflict-resolved") {
  const m = loadManifest();
  if (!m.skills[skill]) return;
  m.skills[skill].mergeHistory.push({ at: new Date().toISOString(), action, detail });
  saveManifest(m);
}

function mountNameOf(mountPath) {
  return path.basename(mountPath);
}


function toTrash(absPath, tag) {
  const trash = trashDir();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");


  const base = `${stamp}-${tag || path.basename(absPath)}`;
  let dest = path.join(trash, base);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(trash, `${base}-${i}`);
  try {
    fs.renameSync(absPath, dest);
  } catch (e) {

    if (e.code !== "EXDEV") throw e;
    fs.cpSync(absPath, dest, { recursive: true });
    fs.rmSync(absPath, { recursive: true, force: true });
  }
  return dest;
}

function listTrash() {
  const trash = trashDir();
  const items = [];
  for (const name of fs.readdirSync(trash)) {
    const p = path.join(trash, name);
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      continue;
    }
    items.push({ name, path: p, trashedAt: st.mtimeMs, sizeBytes: dirSize(p) });
  }
  items.sort((a, b) => b.trashedAt - a.trashedAt);
  return items;
}

function restoreFromTrash(trashName, destParent) {
  trashName = path.basename(String(trashName || ""));
  if (!trashName) return { ok: false, message: "名称为空" };
  const src = path.join(trashDir(), trashName);
  const base = destParent || skillsDir();

  const original = trashName.replace(/^\d{4}-\d{2}-\d{2}T[0-9-]+Z-/, "");
  const dest = path.join(base, original);
  if (fs.existsSync(dest)) return { ok: false, message: `目标已存在：${dest}` };
  fs.renameSync(src, dest);

  if (original && base === skillsDir()) {
    const m = loadManifest();
    if (m.deleted[original]) {
      delete m.deleted[original];
      saveManifest(m);
    }
  }
  return { ok: true, dest };
}

function purgeTrash(days) {
  const limit = Date.now() - (days || 7) * 24 * 3600 * 1000;
  let purged = 0;
  for (const item of listTrash()) {
    if (item.trashedAt < limit) {
      fs.rmSync(item.path, { recursive: true, force: true });
      purged++;
    }
  }
  return purged;
}

function dirSize(p) {
  let n = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(d, e.name);
      if (e.isFile()) {
        try { n += fs.statSync(abs).size; } catch {}
      } else if (e.isDirectory()) walk(abs);
    }
  };
  walk(p);
  return n;
}


function removeSkill(name) {
  name = path.basename(String(name || ""));
  if (!name) return { ok: false, message: "非法技能名" };
  const dir = path.join(skillsDir(), name);
  if (!fs.existsSync(dir)) return { ok: false, message: "技能不存在" };
  const m = loadManifest();
  const entry = m.skills[name];
  const trashPath = toTrash(dir, name);
  delete m.skills[name];
  m.deleted[name] = {
    treeHash: (entry && entry.treeHash) || "",
    deletedAt: new Date().toISOString(),
    by: config.loadConfig().webdav.deviceId || "",
  };
  saveManifest(m);
  return { ok: true, trashPath };
}

function hubExtra() {
  const m = loadManifest();
  const rows = [];
  let entries;
  try {
    entries = fs.readdirSync(skillsDir(), { withFileTypes: true });
  } catch {
    return rows;
  }
  for (const e of entries) {
    if (m.skills[e.name] || m.deleted[e.name]) continue;
    const abs = path.join(skillsDir(), e.name);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    rows.push({
      name: e.name,
      isLink: st.isSymbolicLink(),
      hasSkillMd: fs.existsSync(path.join(abs, "SKILL.md")),
      mtimeMs: st.mtimeMs,
      health: scanner.healthCheck(abs),
    });
  }
  rows.sort((a, b) => (a.name < b.name ? -1 : 1));
  return rows;
}

module.exports = {
  hubDir: config.hubDir, ensureHub: config.ensureHub,
  skillsDir, trashDir, reportsDir,
  manifestFile, loadManifest, saveManifest,
  importSkill, setMount, noteHistory,
  toTrash, listTrash, restoreFromTrash, purgeTrash, removeSkill, dirSize, hubExtra,
};
