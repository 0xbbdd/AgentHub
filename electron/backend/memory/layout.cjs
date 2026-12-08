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
const { execFileSync } = require("child_process");

const { readJsonSafe, writeJsonAtomic } = require("./config.cjs");

function normalizeGitRemote(raw) {
  if (!raw || typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s) return null;
  s = s.replace(/^git@([^:]+):/, "ssh://git@$1/");
  s = s.replace(/^ssh:\/\/git@/, "https://");
  s = s.replace(/^git:\/\//, "https://");
  if (!/^https?:\/\//i.test(s)) {

    if (/^[\w.-]+\.[a-z]{2,}\//i.test(s)) s = "https://" + s;
    else return null;
  }
  let m;
  try {
    const u = new URL(s);
    const host = u.hostname.toLowerCase();
    const parts = u.pathname.replace(/^\//, "").replace(/\.git$/i, "").replace(/\/+$/, "").split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[parts.length - 2];
    const repo = parts[parts.length - 1];
    if (!owner || !repo) return null;

    m = { host, owner, repo, display: `${owner}/${repo}`, url: `${host}/${owner}/${repo}` };
  } catch {
    return null;
  }
  const isKnownHost = ["github.com", "gitlab.com", "gitee.com", "bitbucket.org"].includes(m.host);
  const slug = isKnownHost
    ? `${m.owner}--${m.repo}`
    : `${m.host}--${m.owner}--${m.repo}`;
  return { ...m, slug: sanitizeSlug(slug) };
}

function sanitizeSlug(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-{3,}/g, "--")
    .slice(0, 120);
}


const remotesCache = new Map();
const gitRootCache = new Map();

function setBoundedCache(map, key, val, limit = 1000) {
  if (map.size >= limit) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, val);
}

function detectGitRemotes(cwd) {
  if (!cwd) return [];
  const cached = remotesCache.get(cwd);
  if (cached !== undefined) return cached;
  let list = [];
  try {


    const out = execFileSync("git", ["-C", cwd, "remote", "-v"], {
      encoding: "utf8", timeout: 4000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    });
    const byName = new Map();
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^(\S+)\t(\S+)\t\((fetch|push)\)$/);
      if (!m) continue;
      const [, name, url, kind] = m;
      if (kind !== "fetch") continue;
      if (!byName.has(name)) byName.set(name, []);
      const urls = byName.get(name);
      if (!urls.includes(url)) urls.push(url);
    }

    const names = [...byName.keys()].sort((a, b) => (a === "origin" ? -1 : b === "origin" ? 1 : 0));
    const seen = new Set();
    for (const name of names) {
      const urls = byName.get(name) || [];
      for (const raw of urls) {
        const parsed = normalizeGitRemote(raw);
        if (!parsed) continue;

        const key = `${parsed.host}/${parsed.owner}/${parsed.repo}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({ ...parsed, name });
      }
    }
  } catch {
    list = [];
  }
  setBoundedCache(remotesCache, cwd, list);
  return list;
}

function detectGitRemote(cwd) {
  const list = detectGitRemotes(cwd);
  return list.find((r) => r.name === "origin") || null;
}


const GENERIC_HOME_DIRS = ["Desktop", "Documents", "Downloads", "AppData", "Pictures", "Videos", "Music", "OneDrive"];

function isPathForProject(dir, project) {
  if (!isProjectDirCandidate(dir)) return false;
  if (!fs.existsSync(dir)) return false;
  const names = [project && project.slug, project && project.name, ...((project && project.aliases) || [])]
    .filter(Boolean).map(normalizeName);
  const base = normalizeName(path.basename(dir));
  if (base && names.includes(base)) return true;
  const origin = detectGitRemote(dir);
  if (origin && (project.remotes || []).includes(origin.display)) return true;
  return false;
}

function displayRemotesFor(cwd) {
  if (!cwd) return [];
  const all = detectGitRemotes(cwd);
  if (!all.some((r) => r.name === "origin")) return [];
  return all.map((r) => r.display);
}

function isProjectDirCandidate(p) {
  if (!p || typeof p !== "string") return false;
  let abs;
  try { abs = path.resolve(p); } catch { return false; }
  if (path.dirname(abs) === abs) return false;
  const home = (() => { try { return path.resolve(require("os").homedir()); } catch { return ""; } })();
  if (home && abs.toLowerCase() === home.toLowerCase()) return false;
  if (home && path.dirname(abs).toLowerCase() === home.toLowerCase()) {
    if (GENERIC_HOME_DIRS.includes(path.basename(abs))) return false;
  }
  return true;
}

function findGitRoot(cwd) {
  if (!cwd) return null;
  const cached = gitRootCache.get(cwd);
  if (cached !== undefined) return cached;
  try {
    const out = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      encoding: "utf8", timeout: 4000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    });
    const root = out.trim() || null;
    setBoundedCache(gitRootCache, cwd, root);
    return root;
  } catch {
    setBoundedCache(gitRootCache, cwd, null);
    return null;
  }
}

function normalizeName(s) {
  return String(s || "").toLowerCase().replace(/[-_\s]+/g, "");
}

function editDistance(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    let cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

function nameSimilarity(a, b) {
  const x = normalizeName(a), y = normalizeName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.85;
  const dist = editDistance(x, y);
  return 1 - dist / Math.max(x.length, y.length);
}

function repoNameFromSlug(slug) {
  const parts = String(slug || "").split("--").filter(Boolean);
  if (parts.length < 2) return "";
  return parts[parts.length - 1];
}

function scoreDisplayName(name, slug) {
  const n = String(name || "").trim();
  if (!n) return 0;
  if (n.toLowerCase() === String(slug || "").toLowerCase()) return 1;
  if (n.includes("/")) return 2;
  return 3;
}

function resolveWriteName(entry, candidate) {
  const cur = entry ? String(entry.name || "").trim() : "";
  const next = String(candidate == null ? "" : candidate).trim();
  if (entry && entry.nameManual && cur) return cur;
  if (cur && scoreDisplayName(cur, entry.slug) >= scoreDisplayName(next, entry.slug)) return cur;
  return next;
}

function pickBestName(candidates, slug) {
  let best = "";
  let bestScore = -1;
  for (const c of candidates) {
    const s = scoreDisplayName(c, slug);
    if (s > bestScore) { best = c; bestScore = s; }
  }
  return bestScore >= 2 ? best : "";
}

function groupEntries(entries) {
  const list = (entries || []).filter((e) => e && e.slug);
  const key = (e) => String(e.slug).toLowerCase();
  const parent = new Map();
  for (const e of list) if (!parent.has(key(e))) parent.set(key(e), key(e));
  const find = (x) => {
    let r = x;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r);
    while (parent.get(x) !== r) { const n = parent.get(x); parent.set(x, r); x = n; }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };


  const owner = new Map();
  for (const e of list) {
    for (const r of e.remotes || []) {
      const remote = String(r || "").trim().toLowerCase();
      if (!remote) continue;
      if (owner.has(remote)) union(key(e), owner.get(remote));
      else owner.set(remote, key(e));
    }
  }
  const repoIndex = new Map();
  for (const remote of owner.keys()) {
    const k = normalizeName(remote.split("/").pop());

    if (k && k.length >= 4 && !repoIndex.has(k)) repoIndex.set(k, owner.get(remote));
  }


  const hasRemote = (e) => (e.remotes || []).some((r) => String(r || "").trim());
  for (const e of list) {
    if (hasRemote(e)) continue;
    const candidates = [
      String(e.name || "").trim(),
      repoNameFromSlug(e.slug),
      ...(e.localPaths || []).map((p) => path.basename(String(p || ""))),
    ];
    for (const c of candidates) {
      const k = normalizeName(c);
      if (!k || k.length < 4) continue;
      const hit = repoIndex.get(k);
      if (hit) { union(key(e), hit); break; }
    }
  }

  const groups = new Map();
  for (const e of list) {
    const root = find(key(e));
    const g = groups.get(root);
    if (g) g.push(e);
    else groups.set(root, [e]);
  }
  return [...groups.values()];
}

function pickGroupName(members) {
  const sorted = [...members].sort((a, b) => (Number(a.created) || 0) - (Number(b.created) || 0));
  const manual = sorted
    .filter((e) => e.nameManual && String(e.name || "").trim())
    .sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0));
  if (manual.length) return String(manual[0].name).trim();

  const baseSlug = String(sorted[0].slug || "");
  const candidates = [];
  for (const e of sorted) {
    if (scoreDisplayName(e.name, e.slug) >= 2) candidates.push(String(e.name).trim());
    for (const r of e.remotes || []) {
      const repo = String(r || "").split("/").pop();
      if (repo && repo.trim()) candidates.push(repo.trim());
    }
  }
  const best = pickBestName(candidates, baseSlug);
  if (best) return best;
  for (const e of sorted) {
    const repo = repoNameFromSlug(e.slug);
    if (repo) return repo;
  }
  return baseSlug;
}

function reverseClaudeDirName(name) {
  if (!name || typeof name !== "string") return null;
  if (!name.startsWith("-")) return null;
  const parts = name.split("-").filter(Boolean);
  if (parts.length < 2) return null;
  return parts[parts.length - 1] || null;
}

function reverseSessionDirName(name) {
  const m = /^([a-zA-Z])-(.+)$/.exec(String(name == null ? "" : name).trim());
  if (!m) return "";
  const drive = m[1].toUpperCase() + ":" + path.sep;
  const segs = m[2].split("-").filter(Boolean);
  const n = segs.length;
  if (!n) return "";
  const isDir = (p) => {
    try { return fs.statSync(p).isDirectory(); } catch { return false; }
  };
  if (!isDir(drive)) return "";


  let budget = 512;

  const build = (i, depthLeft, parent) => {
    if (--budget < 0) return "";
    if (depthLeft === 1) {
      const candidate = parent + segs.slice(i).join("-");
      return isDir(candidate) ? candidate : "";
    }

    for (let j = i; j <= n - depthLeft; j++) {
      const here = parent + segs.slice(i, j + 1).join("-");
      if (!isDir(here)) continue;
      const found = build(j + 1, depthLeft - 1, here + path.sep);
      if (found) return found;
    }
    return "";
  };
  for (let depth = 1; depth <= n; depth++) {
    const found = build(0, depth, drive);
    if (found) return found;
    if (budget < 0) return "";
  }
  return "";
}

class ProjectRegistry {
  constructor(rootDir) {
    this.root = rootDir;
    this.file = path.join(rootDir, "projects", "_index.json");
    this._cache = null;
  }

  _signature() {
    try {
      const st = fs.statSync(this.file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return "-";
    }
  }

  _load() {

    const sig = this._signature();
    if (this._cache && sig === this._cacheSig) return this._cache;
    const r = readJsonSafe(this.file);
    this._cache = r.ok && r.data && Array.isArray(r.data.projects) ? r.data : { projects: [] };
    this._cacheSig = sig;
    return this._cache;
  }

  _save(prevJson) {

    const next = JSON.stringify(this._cache);
    if (prevJson === next) return;
    writeJsonAtomic(this.file, this._cache);
    this._cacheSig = this._signature();
    invalidateClassifyCache();
  }

  list() {
    return this._load().projects;
  }

  get(slug) {
    const want = String(slug || "").toLowerCase();
    return this._load().projects.find((p) => String(p.slug).toLowerCase() === want) || null;
  }

  upsert(entry) {
    const data = this._load();
    const prevJson = JSON.stringify(data);
    const want = String(entry.slug || "").toLowerCase();
    const idx = data.projects.findIndex((p) => String(p.slug).toLowerCase() === want);
    const now = Date.now();
    if (idx >= 0) {
      const cur = data.projects[idx];


      const merged = { ...cur, ...entry, slug: sanitizeSlug(entry.slug || cur.slug) || cur.slug || "unknown", updated: now };


      if (!merged.name && cur.name) merged.name = cur.name;
      if (entry.gitUrl || cur.gitUrl) merged.gitUrl = String(entry.gitUrl || cur.gitUrl);
      if (entry.nameManual || cur.nameManual) merged.nameManual = true;
      merged.remotes = Array.from(new Set([...(cur.remotes || []), ...(entry.remotes || [])]));
      merged.localPaths = Array.from(new Set([...(cur.localPaths || []), ...(entry.localPaths || [])]));

      merged.manualPaths = Array.from(new Set([...(cur.manualPaths || []), ...(entry.manualPaths || [])]));
      merged.aliases = Array.from(new Set([...(cur.aliases || []), ...(entry.aliases || [])]));
      merged.agents = Array.from(new Set([...(cur.agents || []), ...(entry.agents || [])]));


      const strip = (o) => { const { updated, ...rest } = o; return JSON.stringify(rest); };
      if (strip(cur) === strip(merged)) return cur;
      data.projects[idx] = merged;
    } else {
      const added = {
        slug: entry.slug,
        name: entry.name || entry.slug,
        remotes: entry.remotes || [],
        aliases: entry.aliases || [],
        localPaths: entry.localPaths || [],
        manualPaths: entry.manualPaths || [],
        agents: entry.agents || [],
        origin: entry.origin || "git",
        created: now,
        updated: now,
      };
      if (entry.gitUrl) added.gitUrl = String(entry.gitUrl);
      if (entry.nameManual) added.nameManual = true;
      data.projects.push(added);
    }
    this._save(prevJson);
    return this.get(entry.slug);
  }

  remove(slug) {
    const data = this._load();


    const target = String(slug || "").toLowerCase();
    data.projects = data.projects.filter((p) => String(p.slug || "").toLowerCase() !== target);
    this._save();
  }

  setMeta(slug, patch) {
    const data = this._load();
    const prevJson = JSON.stringify(data);
    const want = String(slug || "").toLowerCase();
    const idx = data.projects.findIndex((p) => String(p.slug).toLowerCase() === want);
    if (idx < 0) return null;
    const cur = data.projects[idx];
    const next = { ...cur };
    if (Array.isArray(patch.remotes)) next.remotes = Array.from(new Set(patch.remotes.filter(Boolean)));
    if (Array.isArray(patch.localPaths)) next.localPaths = Array.from(new Set(patch.localPaths.filter(Boolean)));
    if (Array.isArray(patch.manualPaths)) next.manualPaths = Array.from(new Set(patch.manualPaths.filter(Boolean)));
    if (typeof patch.gitUrl === "string") next.gitUrl = patch.gitUrl;
    if (typeof patch.name === "string" && patch.name.trim()) next.name = patch.name.trim();
    if (patch.nameManual === true) next.nameManual = true;
    next.updated = Date.now();
    const strip = (o) => { const { updated, ...rest } = o; return JSON.stringify(rest); };
    if (strip(cur) === strip(next)) return cur;
    data.projects[idx] = next;
    this._save(prevJson);
    return this.get(slug);
  }

  normalize() {
    const data = this._load();
    const prevJson = JSON.stringify(data);
    const out = [];
    const bySlug = new Map();
    let changed = 0;
    for (const p of data.projects) {
      const slug = String(p.slug || "").toLowerCase();
      const hit = bySlug.get(slug);
      if (!hit) {
        if (slug === p.slug) { bySlug.set(slug, p); out.push(p); continue; }
        const entry = { ...p, slug };
        bySlug.set(slug, entry);
        out.push(entry);
        changed++;
        continue;
      }
      changed++;
      const union = (a, b) => Array.from(new Set([...(a || []), ...(b || [])]));
      hit.remotes = union(hit.remotes, p.remotes);
      hit.localPaths = union(hit.localPaths, p.localPaths);
      hit.aliases = union(hit.aliases, p.aliases);
      hit.agents = union(hit.agents, p.agents);
      const created = [hit.created, p.created].filter((x) => Number.isFinite(x));
      const updated = [hit.updated, p.updated].filter((x) => Number.isFinite(x));
      if (created.length) hit.created = Math.min(...created);
      if (updated.length) hit.updated = Math.max(...updated);
      if (!hit.gitUrl && p.gitUrl) hit.gitUrl = p.gitUrl;
      if (p.nameManual) hit.nameManual = true;

      if (scoreDisplayName(p.name, slug) > scoreDisplayName(hit.name, slug)) hit.name = p.name;
    }
    if (!changed) return 0;
    data.projects = out;
    this._save(prevJson);
    return changed;
  }

  regroup() {
    const data = this._load();
    const prevJson = JSON.stringify(data);
    const groups = groupEntries(data.projects);
    let changed = 0;
    for (const members of groups) {
      if (!members.length) continue;
      const displayName = pickGroupName(members);

      const remotes = [];
      const seen = new Set();
      for (const e of members) {
        for (const r of e.remotes || []) {
          const k = String(r || "").trim().toLowerCase();
          if (!k || seen.has(k)) continue;
          seen.add(k);
          remotes.push(String(r).trim());
        }
      }
      const gitUrl = members.map((e) => String(e.gitUrl || "").trim()).find(Boolean) || "";
      for (const e of members) {
        if (displayName && e.name !== displayName) { e.name = displayName; changed++; }
        const sameRemotes = (e.remotes || []).length === remotes.length
          && (e.remotes || []).every((r, i) => String(r || "").trim().toLowerCase() === remotes[i].toLowerCase());
        if (!sameRemotes) { e.remotes = [...remotes]; changed++; }
        if (gitUrl && e.gitUrl !== gitUrl) { e.gitUrl = gitUrl; changed++; }
      }
    }
    if (!changed) return { changed: 0, groups: groups.length };
    this._save(prevJson);
    return { changed, groups: groups.length };
  }


  suggest(nameCandidate, threshold) {
    const projects = this._load().projects;
    let best = null;
    for (const p of projects) {
      const names = [p.name, p.slug, ...(p.aliases || []), ...(p.localPaths || []).map((x) => path.basename(x))];
      let score = 0;
      for (const n of names) score = Math.max(score, nameSimilarity(nameCandidate, n));
      if (!best || score > best.score) best = { slug: p.slug, name: p.name, score };
    }
    if (best && best.score >= (threshold || 0.62)) return best;
    return null;
  }
}

const classifyCache = new Map();
function invalidateClassifyCache() {
  classifyCache.clear();
}

function classify(input, registry, cfg) {
  const key = [
    (registry && registry.root) || "",
    (input && input.project) || "",
    (input && input.cwd) || "",
    (input && input.agent) || "",


    (cfg && cfg.fuzzyThreshold) ?? "",
    (cfg && cfg.autoCreateProject) ?? "",
    (cfg && cfg.gitPreferred) ?? "",
  ].join("\u0000");
  const hit = classifyCache.get(key);
  if (hit) return hit;
  const result = classifyUncached(input, registry, cfg);
  if (classifyCache.size >= 5000) classifyCache.clear();
  classifyCache.set(key, result);
  return result;
}

function classifyUncached(input, registry, cfg) {
  const { project, cwd, agent } = input || {};
  const fuzzyThreshold = cfg && cfg.fuzzyThreshold != null ? cfg.fuzzyThreshold : 0.62;
  const gitPreferred = !cfg || cfg.gitPreferred !== false;

  if (project && typeof project === "string" && project.trim()) {
    const slug = sanitizeSlug(project.trim());

    const remotes = gitPreferred ? displayRemotesFor(cwd) : [];
    const gitRoot = gitPreferred && cwd ? findGitRoot(cwd) : null;
    const localPath = gitRoot || cwd;


    const proven = localPath && isPathForProject(localPath, {
      slug, name: project.trim(), aliases: [], remotes,
    });


    const name = resolveWriteName(registry.get(slug), project.trim());
    registry.upsert({
      slug,
      name,
      remotes,
      gitUrl: gitPreferred && cwd ? (detectGitRemote(cwd) || {}).url : "",
      localPaths: proven ? [localPath] : [],
      agents: agent ? [agent] : [],
      origin: "explicit",
    });
    return { slug, name, origin: "explicit" };
  }

  const remote = gitPreferred ? detectGitRemote(cwd) : null;
  if (remote) {
    const name = resolveWriteName(registry.get(remote.slug), remote.repo);
    registry.upsert({
      slug: remote.slug,
      name,
      remotes: displayRemotesFor(cwd),
      gitUrl: remote.url,
      localPaths: cwd ? [findGitRoot(cwd) || cwd] : [],
      agents: agent ? [agent] : [],
      origin: "git",
    });
    return { slug: remote.slug, name, origin: "git" };
  }

  const gitRoot = gitPreferred ? findGitRoot(cwd) : null;
  if (gitRoot) {
    const base = path.basename(gitRoot);
    const slug = sanitizeSlug(base);
    const name = resolveWriteName(registry.get(slug), base);
    registry.upsert({ slug, name, localPaths: [gitRoot], agents: agent ? [agent] : [], origin: "gitroot" });
    return { slug, name, origin: "gitroot" };
  }

  const dirName = cwd ? path.basename(cwd) : "";
  if (dirName) {
    const exact = registry.list().find((p) =>
      [p.name, p.slug, ...(p.aliases || [])].some((n) => normalizeName(n) === normalizeName(dirName)));
    if (exact) {
      registry.upsert({ slug: exact.slug, localPaths: cwd ? [cwd] : [], agents: agent ? [agent] : [] });
      return { slug: exact.slug, name: exact.name, origin: "fuzzy-auto", confidence: 1 };
    }
    const suggestion = registry.suggest(dirName, fuzzyThreshold);
    if (suggestion) {
      if (cfg && cfg.autoCreateProject) {
        const slug = sanitizeSlug(dirName);
        const name = resolveWriteName(registry.get(slug), dirName);
        registry.upsert({ slug, name, localPaths: [cwd], agents: agent ? [agent] : [], origin: "fuzzy-auto" });
        return { slug, name, origin: "fuzzy-auto", confidence: suggestion.score };
      }
      return { slug: null, name: null, origin: "general-suggest", suggestion: { ...suggestion, candidate: dirName, cwd } };
    }
  }

  return { slug: null, name: null, origin: "general" };
}

function memoryRelPath({ slug, layer, agent, type, dateStr, id }) {
  const date = dateStr || new Date().toISOString().slice(0, 10);
  if (layer === "l2") {
    const sub = type === "decision" ? "decisions" : type === "knowledge" ? "knowledge" : type === "insight" ? "insight" : "summary";
    const base = slug ? `projects/${slug}/l2/${sub}` : `general/l2/${sub}`;


    return `${base}/${id || date}.md`;
  }
  const base = slug ? `projects/${slug}/l1/${agent || "manual"}` : `general/l1/${agent || "manual"}`;
  if (type === "daily") return `${base}/${date}.md`;
  return `${base}/${date}-${id || "note"}.md`;
}

module.exports = {
  normalizeGitRemote, sanitizeSlug, detectGitRemote, detectGitRemotes, displayRemotesFor, findGitRoot,
  isProjectDirCandidate, isPathForProject,
  nameSimilarity, reverseClaudeDirName, reverseSessionDirName, ProjectRegistry, classify, memoryRelPath,
  repoNameFromSlug, scoreDisplayName, resolveWriteName, groupEntries, pickGroupName,
};
