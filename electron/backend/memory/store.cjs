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
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */

"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const { sleepSync } = require("./config.cjs");

const SECTION_HEAD = /^## (\d{2}:\d{2})(?::(\d{2}))?\s*·\s*(.+?)\s*$/;
const SECTION_ANCHOR = /^<!--\s*mem:([A-Za-z0-9_-]+)\s*-->$/;
const SECTION_META = /^>\s*(.+)$/;

function escapeYamlString(s) {
  return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n") + '"';
}

function yamlScalar(v) {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  const s = String(v);

  if (/[:#\[\]{}"',\r\n]/.test(s) || /^\s|\s$/.test(s)) return escapeYamlString(s);
  return s;
}

function serializeFrontmatter(obj) {
  const lines = ["---"];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      lines.push(`${k}: [${v.map(yamlScalar).join(", ")}]`);
    } else {
      lines.push(`${k}: ${yamlScalar(v)}`);
    }
  }
  lines.push("---");
  return lines.join("\n");
}

function parseYamlValue(raw) {
  let s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/\\([\\rn"])/g, (_, ch) => (ch === "n" ? "\n" : ch === "r" ? "\r" : ch));
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitCsvRespectQuotes(inner).map((x) => parseYamlValue(x));
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === "true") return true;
  if (s === "false") return false;
  return s;
}

function splitCsvRespectQuotes(s) {
  const out = [];
  let cur = "", inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && inQ && i + 1 < s.length) { cur += c + s[++i]; continue; }
    if (c === '"') inQ = !inQ;
    if (c === "," && !inQ) { out.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { fm: {}, body: text, hasFm: false };
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const kv = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    fm[kv[1]] = parseYamlValue(kv[2]);
  }
  return { fm, body: text.slice(m[0].length), hasFm: true };
}

const META_KEYS = new Set(["importance", "tags", "session", "supersededBy", "files"]);

function parseSectionMeta(line) {
  const m = SECTION_META.exec(line);
  if (!m) return null;
  const out = {};
  for (const part of m[1].split("·")) {
    const kv = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+?)\s*$/.exec(part);

    if (kv && META_KEYS.has(kv[1])) out[kv[1]] = kv[2];
  }
  return Object.keys(out).length ? out : null;
}

function isSectionHead(lines, idx) {
  const head = SECTION_HEAD.exec(lines[idx]);
  if (!head) return null;
  const prev = idx === 0 ? "" : (lines[idx - 1] || "").trim();
  if (idx > 0 && prev !== "") return null;
  const next1 = (lines[idx + 1] || "").trim();
  const next2 = (lines[idx + 2] || "").trim();
  const hasAnchor = SECTION_ANCHOR.test(next1) || SECTION_ANCHOR.test(next2);
  const hasMeta = !!parseSectionMeta(next1) || !!parseSectionMeta(next2);
  if (!hasAnchor && !hasMeta) return null;
  return head;
}

function parseDailySections(body) {
  const lines = body.split(/\r?\n/);
  const sections = [];
  const preambleLines = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const head = isSectionHead(lines, i);
    if (head) {
      if (cur) sections.push(cur);
      cur = { time: head[1] + (head[2] ? ":" + head[2] : ""), title: head[3].trim(), id: null, meta: {}, bodyLines: [], raw: [line] };
      continue;
    }

    if (!cur) { preambleLines.push(line); continue; }
    cur.raw.push(line);


    if (!cur.bodyLines.length) {
      if (!cur.id) {
        const anchor = SECTION_ANCHOR.exec(line.trim());
        if (anchor) { cur.id = anchor[1]; continue; }
      }
      if (!cur.metaLineUsed) {
        const meta = parseSectionMeta(line);
        if (meta) { cur.meta = meta; cur.metaLineUsed = true; continue; }
      }
      if (!line.trim()) continue;
    }
    cur.bodyLines.push(line);
  }
  if (cur) sections.push(cur);
  for (const s of sections) s.body = s.bodyLines.join("\n").trim();
  sections.preamble = preambleLines.join("\n").trim();
  return sections;
}

function renderDailyFile(fm, sections) {
  const parts = [serializeFrontmatter(fm), ""];

  if (sections.preamble) parts.push(sections.preamble, "");
  for (const s of sections) {
    const safeTitle = String(s.title == null ? "" : s.title).replace(/[\r\n]+/g, " ").trim();
    parts.push(`## ${s.time} · ${safeTitle}`);
    if (s.id) parts.push(`<!-- mem:${s.id} -->`);
    const metaBits = [];
    const oneLine = (v) => String(v == null ? "" : v).replace(/[\r\n·]+/g, " ").trim();
    if (s.meta && s.meta.importance) metaBits.push(`importance: ${oneLine(s.meta.importance)}`);
    if (s.meta && s.meta.tags) metaBits.push(`tags: ${oneLine(Array.isArray(s.meta.tags) ? s.meta.tags.join(", ") : s.meta.tags)}`);
    if (s.meta && s.meta.session) metaBits.push(`session: ${oneLine(s.meta.session)}`);
    if (s.meta && s.meta.supersededBy) metaBits.push(`supersededBy: ${oneLine(s.meta.supersededBy)}`);
    if (s.meta && s.meta.files) metaBits.push(`files: ${oneLine(Array.isArray(s.meta.files) ? s.meta.files.join(", ") : s.meta.files)}`);
    if (metaBits.length) parts.push(`> ${metaBits.join(" · ")}`);
    parts.push("", s.body || "", "");
  }


  return parts.join("\n");
}

function newId(date) {
  const d = date || new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;


  const rand = crypto.randomBytes(6).toString("hex");
  return `mem_${ymd}_${rand}`;
}

function sha256(s) {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}


function normalizeForHash(text) {
  return String(text || "")
    .replace(/^﻿/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n").map((l) => l.replace(/[ \t]+$/g, "").replace(/\t/g, "    ")).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ ]{2,}/g, " ")
    .normalize("NFKC")
    .trim();
}

function contentHash({ title, body, tags, level = "full" }) {


  const t = String(title == null ? "" : title).trim();
  const b = String(body == null ? "" : body).trim();
  const list = Array.isArray(tags) ? tags : String(tags == null ? "" : tags).split(/[,，]/);

  const tg = list.map((x) => String(x).trim()).filter(Boolean).sort().join(",");
  const raw = `${t}\n${b}\n${tg}`;
  if (level === "none") return sha256(raw);
  if (level === "trim") return sha256(raw.replace(/\r\n?/g, "\n").trim());
  return sha256(normalizeForHash(raw));
}

function estimateTokens(text) {
  const s = String(text || "");
  let cjk = 0, other = 0;
  for (const ch of s) {
    const x = ch.codePointAt(0);
    if ((x >= 0x3400 && x <= 0x9fff) || (x >= 0xf900 && x <= 0xfaff)) cjk++;
    else other++;
  }
  return Math.round(cjk + other * 0.25);
}

const INDEX_TOP_DIRS = ["projects", "general", "profile", "notes"];

const INDEX_SKIP_DIRS = new Set([".trash", "index", "reports", "config", "_import", ".history"]);


function isIndexableRel(rel) {
  const p = String(rel == null ? "" : rel).replace(/\\/g, "/").replace(/^\.\//, "");
  const segs = p.split("/");
  if (segs.length < 2 || !segs[0]) return false;
  if (!INDEX_TOP_DIRS.includes(segs[0])) return false;
  if (segs.slice(1, -1).some((s) => INDEX_SKIP_DIRS.has(s))) return false;
  const name = segs[segs.length - 1];
  return name.endsWith(".md") && !/\.bak(\.\d+)?$/.test(name) && !/\.old\.\d+$/.test(name);
}

function isIndexWatchTarget(rel, isFile) {
  const segs = String(rel == null ? "" : rel).replace(/\\/g, "/").split("/");
  if (!segs[0] || !INDEX_TOP_DIRS.includes(segs[0])) return false;
  if (segs.slice(1).some((s) => INDEX_SKIP_DIRS.has(s))) return false;
  return isFile ? isIndexableRel(rel) : true;
}

class MemoryStore {
  constructor(rootDir) {
    this.root = rootDir;
    this._locks = new Map();

    this._deferred = null;

    this._trustedWalk = false;

    try {
      this._rootReal = fs.realpathSync(rootDir);
    } catch {
      this._rootReal = path.resolve(rootDir);
    }
  }

  abs(rel) {
    const rootResolved = path.resolve(this.root);
    const p = path.resolve(rootResolved, String(rel == null ? "" : rel));
    const relToRoot = path.relative(rootResolved, p);

    if (relToRoot === ".." || relToRoot.startsWith(".." + path.sep) || path.isAbsolute(relToRoot)) throw new Error(`路径越界：${rel}`);

    if (this._trustedWalk) return p;

    let anchor = p;
    while (true) {
      try {
        anchor = fs.realpathSync(anchor);
        break;
      } catch {
        if (anchor === rootResolved || path.dirname(anchor) === anchor) { anchor = null; break; }
        anchor = path.dirname(anchor);
      }
    }
    if (anchor) {
      const relReal = path.relative(this._rootReal, anchor);
      if (relReal === ".." || relReal.startsWith(".." + path.sep) || path.isAbsolute(relReal)) throw new Error(`路径越界（符号链接）：${rel}`);
    }
    return p;
  }

  withTrustedWalk(fn) {
    const prev = this._trustedWalk;
    this._trustedWalk = true;
    try { return fn(); } finally { this._trustedWalk = prev; }
  }

  exists(rel) {
    try { fs.accessSync(this.abs(rel)); return true; } catch { return false; }
  }

  canonicalRel(rel) {
    const norm = String(rel == null ? "" : rel).replace(/\\/g, "/");
    if (!norm) return norm;
    const segs = norm.split("/");
    const base = segs.pop();
    if (!segs.length) return norm;

    for (let take = segs.length; take > 0; take--) {
      const candidate = segs.slice(0, take).join("/");
      let real;
      try {
        real = fs.realpathSync.native(this.abs(candidate));
      } catch {
        continue;
      }
      const relReal = path.relative(this._rootReal, real).replace(/\\/g, "/");


      if (relReal === ".." || relReal.startsWith("../")) return norm;
      const rest = segs.slice(take);
      return [relReal, ...rest, base].filter(Boolean).join("/");
    }
    return norm;
  }

  read(rel) {

    this.flushDeferred(rel);
    return this._readDisk(rel);
  }

  _readDisk(rel) {
    try { return fs.readFileSync(this.abs(rel), "utf8"); } catch { return null; }
  }

  beginDeferred() {
    if (this._deferred) { this._deferred.depth++; return; }
    this._deferred = { depth: 1, files: new Map(), flushing: false };
  }

  endDeferred() {
    const d = this._deferred;
    if (!d) return 0;
    if (--d.depth > 0) return 0;
    this._deferred = null;
    let written = 0;
    const failed = [];
    for (const [rel, entry] of d.files) {
      if (!entry.dirty) continue;
      try {
        this.writeAtomic(rel, renderDailyFile(entry.fm, entry.sections), entry.opts);
        entry.dirty = false;
        written++;
      } catch (e) {
        failed.push({ rel, error: String((e && e.message) || e) });
      }
    }
    if (failed.length) {
      const err = new Error(`deferred 落盘 ${failed.length} 个文件失败：${failed.map((f) => `${f.rel}（${f.error}）`).join("; ")}`);
      err.failedFiles = failed;
      throw err;
    }
    return written;
  }


  flushDeferred(rel) {
    const d = this._deferred;
    if (!d || !rel || d.flushing) return;
    const entry = d.files.get(rel);
    if (!entry || !entry.dirty) return;
    d.flushing = true;
    try {
      this.writeAtomic(rel, renderDailyFile(entry.fm, entry.sections), entry.opts);
      entry.dirty = false;
    } finally {
      d.flushing = false;
    }
  }


  _syncDeferred(rel) {
    const d = this._deferred;
    if (!d || !rel || d.flushing) return;
    this.flushDeferred(rel);
    d.files.delete(rel);
  }


  async withLock(rel, fn) {
    const key = path.resolve(this.root, rel);
    const prev = this._locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chained = prev.then(() => mine);
    this._locks.set(key, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this._locks.get(key) === chained) this._locks.delete(key);
    }
  }

  writeAtomic(rel, content, { backup = false, backupKeep = 5, atomic = true } = {}) {

    this._syncDeferred(rel);
    const target = this.abs(rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (backup && fs.existsSync(target)) {
      const bak = `${target}.bak.${Date.now()}`;
      try { fs.copyFileSync(target, bak); } catch {   }
      this._pruneBackups(target, backupKeep);
    }
    if (!atomic) {

      fs.writeFileSync(target, content, "utf8");
      return;
    }
    const tmp = `${target}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, content, "utf8");
    const fd = fs.openSync(tmp, "r+");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }

    const staging = `${target}.old.${process.pid}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (fs.existsSync(target)) {
          if (fs.existsSync(staging)) fs.rmSync(staging, { force: true });
          fs.renameSync(target, staging);
        }
        fs.renameSync(tmp, target);
        if (fs.existsSync(staging)) fs.rmSync(staging, { force: true });
        return;
      } catch (e) {
        if (fs.existsSync(staging) && !fs.existsSync(target)) {
          try { fs.renameSync(staging, target); } catch {   }
        }
        if (attempt === 2) {
          try { fs.rmSync(tmp, { force: true }); } catch {   }
          throw e;
        }

        sleepSync([50, 150, 300][Math.min(attempt, 2)]);
      }
    }
  }

  _pruneBackups(target, keep) {
    try {
      const dir = path.dirname(target);
      const base = path.basename(target) + ".bak.";
      const list = fs.readdirSync(dir).filter((f) => f.startsWith(base)).sort();
      while (list.length > keep) {
        fs.rmSync(path.join(dir, list.shift()), { force: true });
      }
    } catch {   }
  }


  removeFile(rel) {
    this._syncDeferred(rel);
    const target = this.abs(rel);
    if (!fs.existsSync(target)) return false;
    fs.rmSync(target, { force: true });
    return true;
  }

  moveToTrash(rel) {
    this._syncDeferred(rel);
    if (!this.exists(rel)) return false;
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const dest = `.trash/${stamp}.md`;
    const src = this.abs(rel);
    const dstAbs = this.abs(dest);
    fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
    fs.renameSync(src, dstAbs);

    try {
      fs.writeFileSync(`${dstAbs}.meta.json`, JSON.stringify({ originPath: rel, trashedAt: Date.now() }), "utf8");
    } catch {   }
    return dest;
  }

  trashMeta(name) {
    try {
      const raw = fs.readFileSync(this.abs(`.trash/${name}.meta.json`), "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && parsed.originPath) return parsed;
    } catch {   }
    const m = /^\d+-[a-z0-9]{4}\.md$/.test(name) ? null : /^(\d+)-(.+)$/.exec(name);
    return m ? { originPath: m[2].replace(/__/g, "/"), trashedAt: Number(m[1]) } : null;
  }

  restoreFromTrash(trashName, destRel) {
    const src = this.abs(`.trash/${trashName}`);
    if (!fs.existsSync(src)) return false;
    const rel = destRel || (this.trashMeta(trashName) || {}).originPath;
    if (!rel) return false;
    this.writeAtomic(rel, fs.readFileSync(src, "utf8"));
    fs.rmSync(src, { force: true });
    try { fs.rmSync(`${src}.meta.json`, { force: true }); } catch {   }
    return true;
  }

  listTrash() {
    const dir = this.abs(".trash");
    let files = [];
    try { files = fs.readdirSync(dir); } catch { return []; }
    const out = [];
    for (const f of files) {
      if (f.endsWith(".meta.json")) continue;

      const st = (() => { try { return fs.statSync(path.join(dir, f)); } catch { return null; } })();
      if (!st) continue;
      const meta = this.trashMeta(f);
      out.push({
        name: f,
        trashedAt: (meta && meta.trashedAt) || st.mtimeMs,
        originPath: (meta && meta.originPath) || f,
        size: st.size,
      });
    }
    return out.sort((a, b) => b.trashedAt - a.trashedAt);
  }

  purgeTrash(keepDays) {
    const dir = this.abs(".trash");
    let files = [];
    try { files = fs.readdirSync(dir); } catch { return 0; }
    const cutoff = Date.now() - keepDays * 86400000;
    let removed = 0;
    for (const f of files) {
      if (f.endsWith(".meta.json")) continue;
      const meta = this.trashMeta(f);
      const at = (meta && meta.trashedAt) || 0;
      if (at && at < cutoff) {
        try {
          fs.rmSync(path.join(dir, f), { force: true });
          fs.rmSync(path.join(dir, `${f}.meta.json`), { force: true });
          removed++;
        } catch {   }
      }
    }
    return removed;
  }

  writeStandalone(rel, fm, body, opts) {
    const content = serializeFrontmatter(fm) + "\n\n" + (body || "").trim() + "\n";
    this.writeAtomic(rel, content, opts);
  }

  appendDaily(rel, fileFm, section, opts) {


    const d = this._deferred;
    if (d && !d.flushing) {
      let entry = d.files.get(rel);
      if (!entry) {
        const existing = this._readDisk(rel);
        if (existing == null) {
          entry = { fm: fileFm, sections: [], opts };
        } else {
          const parsed = parseFrontmatter(existing);
          entry = { fm: { ...fileFm, ...parsed.fm }, sections: parseDailySections(parsed.body), opts };
        }
        d.files.set(rel, entry);
      }
      entry.sections.push(section);
      entry.opts = opts;
      entry.dirty = true;
      return;
    }
    const existing = this.read(rel);
    if (existing == null) {
      const content = renderDailyFile(fileFm, [section]);
      this.writeAtomic(rel, content, opts);
      return;
    }
    const { fm, body } = parseFrontmatter(existing);
    const sections = parseDailySections(body);
    sections.push(section);
    this.writeAtomic(rel, renderDailyFile({ ...fileFm, ...fm }, sections), opts);
  }

  updateDailySection(rel, sectionId, updater, opts) {
    const existing = this.read(rel);
    if (existing == null) return false;
    const { fm, body } = parseFrontmatter(existing);
    const sections = parseDailySections(body);
    const idx = sections.findIndex((s) => s.id === sectionId);
    if (idx < 0) return false;
    const next = updater(sections[idx]);
    if (next === null) sections.splice(idx, 1);
    else sections[idx] = next;
    this.writeAtomic(rel, renderDailyFile(fm, sections), opts);
    return true;
  }

  ensureTree() {
    for (const d of ["projects", "general", "profile", "notes", ".trash", "reports", "index", "config", "_import"]) {
      fs.mkdirSync(this.abs(d), { recursive: true });
    }
  }


  walkMemoryFiles() {
    const out = [];
    const walk = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (INDEX_SKIP_DIRS.has(e.name)) continue;
          walk(full);
        } else if (e.isFile()) {
          const rel = path.relative(this.root, full).replace(/\\/g, "/");
          if (isIndexableRel(rel)) out.push(rel);
        }
      }
    };
    for (const top of INDEX_TOP_DIRS) walk(this.abs(top));
    return out;
  }
}

module.exports = {
  MemoryStore, newId, sha256, normalizeForHash, estimateTokens, contentHash, sleepSync,
  parseFrontmatter, serializeFrontmatter, parseDailySections, renderDailyFile,
  INDEX_TOP_DIRS, INDEX_SKIP_DIRS, isIndexableRel, isIndexWatchTarget,
};
