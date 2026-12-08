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
const crypto = require("node:crypto");
const { roamingAppData, localAppData } = require("./platform-paths.cjs");


const TOOL_REGISTRY = [
  { id: "zcode", name: "ZCode", icon: "ph-terminal-window", defaultPaths: [".zcode/skills"] },
  { id: "codex", name: "Codex CLI", icon: "ph-command", defaultPaths: [".codex/skills"] },
  { id: "claude", name: "Claude Code", icon: "ph-sparkle", defaultPaths: [".claude/skills"] },
  { id: "dsh", name: "DeepSeek Harness", icon: "ph-terminal-window", defaultPaths: [".dsh/skills"] },
  { id: "antigravity", name: "Antigravity", icon: "ph-airplane-tilt", defaultPaths: [".gemini/antigravity/skills", ".gemini/config/skills"] },
  { id: "agents", name: "通用 ~/.agents", icon: "ph-package", defaultPaths: [".agents/skills"] },
];

const KNOWN_AGENTS = [
  { suggestId: "cursor", name: "Cursor", icon: "ph-robot", hitPaths: [".cursor/skills", "%APPDATA%/Cursor/User/skills"] },
  { suggestId: "qoder", name: "Qoder", icon: "ph-command", hitPaths: [".qoder/skills"] },
  { suggestId: "roo", name: "Roo Code", icon: "ph-robot", hitPaths: [".roo/skills", ".roo-code/skills"] },
  { suggestId: "kilocode", name: "Kilo Code", icon: "ph-code", hitPaths: [".kilocode/skills"] },
  { suggestId: "gemini", name: "Gemini CLI", icon: "ph-sparkle", hitPaths: [".gemini/skills"] },
  { suggestId: "windsurf", name: "Windsurf", icon: "ph-sparkle", hitPaths: [".windsurf/skills"] },
  { suggestId: "opencode", name: "OpenCode", icon: "ph-command", hitPaths: [".opencode/skills"] },
  { suggestId: "trae", name: "Trae", icon: "ph-airplane-tilt", hitPaths: [".trae/skills"] },
  { suggestId: "augment", name: "Augment Code", icon: "ph-brain", hitPaths: [".augment/skills"] },
];

const ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/;


function fakeHome() {
  return process.env.AGENT_SKILLS_FAKE_HOME || os.homedir();
}


function expandPath(p) {
  const s = String(p || "").trim();
  if (!s) return "";
  const home = fakeHome();
  const appdata = roamingAppData(home);
  const localAppdata = localAppData(home);
  if (s.slice(0, 9).toUpperCase() === "%APPDATA%") return path.join(appdata, s.slice(9));
  if (s.slice(0, 14).toUpperCase() === "%LOCALAPPDATA%") return path.join(localAppdata, s.slice(14));
  if (s.startsWith("~")) return path.join(home, s.slice(1));
  return path.isAbsolute(s) ? s : path.join(home, s);
}

function isBuiltinId(id) {
  return TOOL_REGISTRY.some((b) => b.id === id);
}


function slugifyId(name) {
  const s = String(name || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  const clean = s.replace(/[^a-z0-9_-]/g, "");
  if (clean && /^[a-z0-9]/.test(clean) && ID_REGEX.test(clean)) return clean;
  return "agent";
}


function freshId(cfg, want) {
  const base = slugifyId(want);
  const taken = new Set(Object.keys(cfg.tools || {}));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const cand = `${base}-${i}`;
    if (!taken.has(cand)) return cand;
  }
  return `${base}-${Date.now()}`;
}


function toolEntry(cfg, id) {
  const meta = TOOL_REGISTRY.find((b) => b.id === id);
  const t = (cfg.tools || {})[id];
  if (meta) {
    const paths = t && Array.isArray(t.paths) && t.paths.length ? t.paths : meta.defaultPaths;
    return {
      id, builtin: true, deletable: false,
      name: (t && t.name) || meta.name,
      icon: (t && t.icon) || meta.icon,
      enabled: !t || t.enabled !== false,
      paths,
    };
  }
  return {
    id, builtin: false, deletable: true,
    name: (t && t.name) || id,
    icon: (t && t.icon) || "ph-robot",
    enabled: !t || t.enabled !== false,
    paths: (t && Array.isArray(t.paths)) ? t.paths : [],
  };
}


function toolIds(cfg) {
  const ids = TOOL_REGISTRY.map((b) => b.id);
  for (const k of Object.keys(cfg.tools || {})) {
    if (!ids.includes(k)) ids.push(k);
  }
  return ids;
}


function resolveToolDir(cfg, toolId) {
  const e = toolEntry(cfg, toolId);
  if (e.enabled === false) return null;
  for (const rel of e.paths) {
    const p = expandPath(rel);
    if (p && fs.existsSync(p)) return { id: e.id, name: e.name, icon: e.icon, dir: p, candidatePaths: e.paths };
  }
  return { id: e.id, name: e.name, icon: e.icon, dir: null, candidatePaths: e.paths };
}

function resolveScanTargets(cfg) {
  const out = [];
  for (const id of toolIds(cfg)) {
    const r = resolveToolDir(cfg, id);
    if (r && r.dir) out.push(r);
  }
  for (const abs of cfg.customDirs || []) {
    const p = expandPath(abs);


    if (p && fs.existsSync(p)) out.push({ id: customDirId(p), name: "自定义目录", icon: "ph-folder-open", dir: p });
  }
  return out;
}


function customDirId(absPath) {
  const h = crypto.createHash("sha1").update(String(absPath).toLowerCase()).digest("hex").slice(0, 8);
  return `custom-${h}`;
}


function listTools(cfg) {
  const rows = [];
  for (const id of toolIds(cfg)) {
    const e = toolEntry(cfg, id);
    const r = resolveToolDir(cfg, id);
    rows.push({
      id: e.id,
      name: e.name,
      icon: e.icon,
      builtin: e.builtin,
      deletable: e.deletable,
      enabled: e.enabled,
      dir: r && r.dir ? r.dir : null,
      candidatePaths: e.paths,
    });
  }
  return rows;
}


function countSkillDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
  } catch {
    return 0;
  }
}


function probeAgents(cfg) {
  const registeredIds = new Set(toolIds(cfg));
  const registeredDirs = new Set();
  for (const id of toolIds(cfg)) {
    const e = toolEntry(cfg, id);
    for (const p of e.paths) {
      const abs = expandPath(p).toLowerCase();
      if (abs) registeredDirs.add(abs);
    }
  }
  for (const abs of (cfg.customDirs || [])) {
    const p = expandPath(abs);
    if (p) registeredDirs.add(p.toLowerCase());
  }
  const detected = [];
  for (const k of KNOWN_AGENTS) {
    const hitDirs = k.hitPaths.map(expandPath).filter((p) => p && fs.existsSync(p));
    if (!hitDirs.length) continue;
    if (registeredIds.has(k.suggestId)) continue;
    const fresh = hitDirs.filter((d) => !registeredDirs.has(d.toLowerCase()));
    if (!fresh.length) continue;
    detected.push({
      suggestId: freshId(cfg, k.suggestId),
      name: k.name,
      icon: k.icon,
      hitDirs: fresh.map((d) => path.resolve(d)),
      skillCount: countSkillDirs(fresh[0]),
    });
  }
  return detected;
}

module.exports = { TOOL_REGISTRY, KNOWN_AGENTS, isBuiltinId, slugifyId, freshId, expandPath, toolEntry, resolveToolDir, resolveScanTargets, listTools, probeAgents };
