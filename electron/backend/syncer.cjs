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
const adapter = require("./adapter.cjs");
const scanner = require("./scanner.cjs");
const dedup = require("./dedup.cjs");
const hub = require("./hub.cjs");
const mounter = require("./mounter.cjs");
const report = require("./report.cjs");

const emptySummary = () => ({ imported: 0, merged: 0, conflicts: 0, skipped: 0, mounted: 0, repaired: 0, cleaned: 0 });

function conflictsFile() {
  return path.join(config.hubDir(), "conflicts.json");
}

function loadConflicts() {
  try {
    return JSON.parse(fs.readFileSync(conflictsFile(), "utf-8"));
  } catch {
    return { items: [] };
  }
}

function saveConflicts(c) {
  config.ensureHub();
  fs.writeFileSync(conflictsFile(), JSON.stringify(c, null, 2), "utf-8");
}

function upsertConflict(item) {
  const store = loadConflicts();
  if (!store.items.some((x) => x.id === item.id && !x.resolved)) {
    store.items.push({ ...item, at: new Date().toISOString() });
    saveConflicts(store);
  }
}

function librarySkills(survey) {
  const rows = survey.dedup.unique.map((e) => ({
    name: e.name,
    skillName: e.skillName,
    description: e.description,
    version: e.version,
    treeHash: e.treeHash,
    health: e.health,
    sources: e.sources,
    inManifest: !!survey.manifest.skills[e.name],
    mounts: survey.manifest.skills[e.name]?.mounts || [],
    mtimeMs: e.mtimeMs,
  }));
  const seen = new Set(rows.map((r) => r.name));
  for (const [name, entry] of Object.entries(survey.manifest.skills)) {
    if (seen.has(name)) continue;
    seen.add(name);
    const dir = path.join(hub.skillsDir(), name);
    const exists = fs.existsSync(dir);
    rows.push({
      name,
      skillName: entry.skillName || name,
      description: entry.description || "",
      version: entry.version || "",
      treeHash: entry.treeHash || "",
      health: exists ? scanner.healthCheck(dir) : [{ level: "bad", text: "中央真身丢失，去回收站还原或删除该条目" }],
      sources: (entry.sources || []).map((s) => ({ tool: s.tool, name: s.originalName })),
      inManifest: true,
      mounts: entry.mounts || [],
      mtimeMs: exists ? fs.statSync(dir).mtimeMs : 0,
    });
  }
  return rows;
}


function survey(cfg) {
  const scanned = scanner.scanAll(cfg, adapter);

  const d = dedup.dedupe({ ...scanned, skills: scanned.skills.filter((s) => s.origin !== "system") }, cfg);
  const manifest = hub.loadManifest();


  const known = new Set();
  for (const name of Object.keys(manifest.skills)) {
    known.add(name);
    for (const s of manifest.skills[name].sources || []) known.add(s.originalName);
    for (const mt of manifest.skills[name].mounts || []) known.add(mt.name);
  }
  const orphans = scanned.skills.filter((s) => s.origin !== "system" && !known.has(s.name)).map((s) => ({ name: s.name, tool: s.tool, dir: s.dir, mtimeMs: s.mtimeMs }));
  const mountHealth = mounter.verifyAll(manifest);
  return { scanned, dedup: d, manifest, orphans, mountHealth, hubExtra: hub.hubExtra() };
}

function planSync(cfg) {
  const { scanned, dedup: d, manifest, orphans } = survey(cfg);
  const mode = cfg.mountMode === "copy" ? "copy" : "junction";
  const actions = [];
  const targets = scanned.targets;

  const simImported = new Set();

  const importedSources = new Set();
  for (const e of d.unique) {
    if (manifest.skills[e.name]) continue;
    const canImport = !simImported.has(e.name);
    if (canImport) simImported.add(e.name);
    actions.push({
      type: "import",
      skill: e.name,
      note: `收纳 ${e.sources.map((s) => s.tool + ":" + s.name).join(", ")}`,
      sources: e.sources.map((s) => ({ tool: s.tool, name: s.name, dir: s.dir })),
      entry: { name: e.name, dir: e.dir, skillName: e.skillName, description: e.description, version: e.version, treeHash: e.treeHash, health: e.health, sources: e.sources },
    });
    for (const s of e.sources) {
      actions.push({ type: "mount", skill: e.name, mountName: s.name, toolId: s.tool, parentDir: path.dirname(s.dir), replaceReal: true, note: `${s.tool}:${s.name} 原位转挂载` });
      if (canImport) importedSources.add(`${path.dirname(s.dir)}\u0000${s.name}`);
    }
  }

  const importedNames = new Set(d.unique.filter((e) => !manifest.skills[e.name]).map((e) => e.name));
  const allNames = [...Object.keys(manifest.skills), ...importedNames];
  for (const name of allNames) {
    const target = path.join(hub.skillsDir(), name);
    const isNew = importedNames.has(name);
    if (!isNew && !fs.existsSync(target)) {
      actions.push({ type: "error", skill: name, note: "中央真身丢失（被手动删除？），请从回收站还原或删除该条目" });
      continue;
    }
    for (const t of targets) {
      if (isNew && importedSources.has(`${t.dir}\u0000${name}`)) continue;

      if ((manifest.skills[name]?.mounts || []).some((m) => m.tool === t.id && m.enabled === false)) continue;
      const linkPath = path.join(t.dir, name);
      if (mounter.isLink(linkPath)) {
        if (mounter.pointsTo(linkPath, target) && fs.existsSync(linkPath)) {
          actions.push({ type: "skip", skill: name, dir: t.dir, note: `${t.id} 挂载有效` });
        } else {
          actions.push({ type: "conflict", skill: name, toolId: t.id, dir: t.dir, kind: "diff-link", title: `${t.id}:${name} 链接指向异常`, detail: "现有链接不指向中央真身，需人工确认" });
        }
        continue;
      }
      if (fs.existsSync(linkPath)) {


        const mtEntry = (manifest.skills[name]?.mounts || []).find((m) => m.tool === t.id && m.name === name && m.type === "copy" && m.enabled !== false);
        const localHash = scanner.treeHash(linkPath);
        const centralHash = scanner.treeHash(target);
        if (mtEntry && localHash === centralHash) {
          actions.push({ type: "skip", skill: name, dir: t.dir, note: `${t.id} 副本挂载与中央一致（copy 模式）` });
        } else if (localHash === centralHash) {
          actions.push({ type: "mount", skill: name, mountName: name, toolId: t.id, parentDir: t.dir, replaceReal: true, note: `${t.id} 版与中央一致，原位转挂载（原目录备份进回收站）` });
        } else {
          actions.push({ type: "conflict", skill: name, toolId: t.id, dir: t.dir, kind: "content", title: `${t.id}:${name} 内容冲突`, detail: "工具版与中央版内容不同，需人工裁决" });
        }
      } else {
        actions.push({ type: "mount", skill: name, mountName: name, toolId: t.id, parentDir: t.dir, replaceReal: false, note: `${t.id} 无此技能 → 发布挂载` });
      }
    }
  }


  const l2Conflicts = d.conflicts.map((c) => ({
    id: `norm:${c.key}`,
    kind: "norm",
    title: `${c.variants[0].name} ≈ ${c.variants[1].name}`,
    detail: `名称归一后疑似同一技能（${c.basis}），当前按两个技能分别收纳；如确认同一可合并`,
    a: c.variants[0].name, b: c.variants[1].name,
  }));


  const store = loadConflicts();
  const newItems = [];
  for (const a of actions.filter((x) => x.type === "conflict")) {
    const id = `${a.kind}:${a.skill}@${a.toolId}`;
    newItems.push({ id, kind: a.kind, skill: a.skill, toolId: a.toolId, dir: a.dir, title: a.title, detail: a.detail, at: new Date().toISOString() });
  }
  for (const c of l2Conflicts) {
    if (!store.items.some((x) => x.id === c.id) && !newItems.some((x) => x.id === c.id)) newItems.push({ ...c, at: new Date().toISOString() });
  }
  const kept = store.items.filter((x) => {
    if (x.resolved) return false;
    if (x.kind === "norm") return true;
    return newItems.some((n) => n.id === x.id);
  });
  const merged = [...kept];
  for (const n of newItems) if (!merged.some((x) => x.id === n.id)) merged.push(n);
  saveConflicts({ items: merged });

  return {
    mode,
    actions: actions.filter((a) => a.type !== "conflict"),
    conflicts: merged.filter((x) => !x.resolved),
    orphans,
    dedup: d,
    scannedSummary: scanned.targets.map((t) => ({ id: t.id, name: t.name, dir: t.dir, skillCount: t.skillCount, mountCount: scanned.mounts.filter((m) => m.tool === t.id).length })),
  };
}

function remoteBusy() {
  return require("./remotesync.cjs").isRunning();
}

function executeSync(cfg, planResult) {


  if (remoteBusy()) {
    const result = { mode: "exec", summary: emptySummary(), imports: [], merges: [], conflicts: [{ title: "未执行", detail: "WebDAV 跨设备同步进行中，请等它结束再执行本机同步" }], mounts: [], manifestDiff: [] };
    return result;
  }
  const plan = planSync(cfg);
  const s = emptySummary();
  const result = { mode: "exec", summary: s, imports: [], merges: [], conflicts: [], mounts: [], manifestDiff: [] };

  for (const a of plan.actions) {
    if (a.type === "import") {
      const r = hub.importSkill(a.entry);
      if (r.action === "imported") {
        s.imported++;
        result.imports.push({ name: a.skill, sources: a.sources.map((x) => x.tool + ":" + x.name).join(", "), action: "收纳", path: path.join(hub.skillsDir(), a.skill) });
        result.manifestDiff.push(`+ skills/${a.skill} ← ${a.sources.map((x) => x.tool + ":" + x.name).join(", ")} (${(r.treeHash || a.entry.treeHash).slice(0, 12)})`);
      } else if (r.action === "source-added") {
        result.imports.push({ name: a.skill, sources: a.sources.map((x) => x.tool + ":" + x.name).join(", "), action: "补充来源", path: path.join(hub.skillsDir(), a.skill) });
      } else {
        s.conflicts++;
        result.conflicts.push({ title: `${a.skill} 收纳冲突`, detail: r.message || "中央已有同名不同内容" });
      }
    } else if (a.type === "mount") {
      doMount(cfg, a, result, s);
    } else if (a.type === "skip") {
      s.skipped++;
    } else if (a.type === "error") {
      result.conflicts.push({ title: a.skill, detail: a.note });
    }
  }

  s.cleaned = hub.purgeTrash(cfg.trashDays || 7);
  result.reportFile = report.writeSyncReport(result);
  return result;
}

function doMount(cfg, a, result, s) {
  const toolDir = a.parentDir || a.dir;
  if (!toolDir || !fs.existsSync(toolDir)) {
    result.mounts.push({ skill: a.skill, dir: toolDir || "?", action: "mount", outcome: "目录不存在，跳过" });
    return;
  }
  const mountName = a.mountName || a.skill;
  const linkPath = path.join(toolDir, mountName);
  const realExists = fs.existsSync(linkPath) && !mounter.isLink(linkPath);

  if (realExists) {
    if (!a.replaceReal) {
      s.conflicts++;
      result.conflicts.push({ title: `${mountName} 挂载冲突`, detail: "工具目录已有同名真实目录，需人工裁决" });
      return;
    }
    const central = path.join(hub.skillsDir(), a.skill);

    if (!fs.existsSync(central)) {
      s.conflicts++;
      result.conflicts.push({ title: `${a.skill} 无法原位转挂载`, detail: "中央真身不存在：" + central });
      return;
    }

    if (scanner.treeHash(linkPath) !== scanner.treeHash(central)) {
      s.conflicts++;
      result.conflicts.push({ title: `${a.skill} 内容冲突`, detail: "工具版与中央版内容不同，需人工裁决" });
      upsertConflict({ id: `content:${a.skill}@${a.toolId || "custom"}`, kind: "content", skill: a.skill, toolId: a.toolId || "custom", dir: toolDir, title: `${a.toolId || "custom"}:${a.skill} 内容冲突`, detail: "工具版与中央版内容不同，需人工裁决" });
      return;
    }
    const backed = hub.toTrash(linkPath, mountName);
    result.manifestDiff.push(`~ ${mountName} @ ${toolDir} 原目录备份 → .trash/${path.basename(backed)}`);
    s.merged++;
    result.merges.push({ kept: a.skill, removed: `${a.toolId || "?"}:${mountName}`, basis: "内容一致，原位转挂载" });
  }

  const r = mounter.mount(a.skill, toolDir, cfg.mountMode, mountName);
  const outcomes = { mounted: "已挂载", already: "已是指向中央的挂载", copied: "已复制", error: r.message || "失败" };
  const outcome = outcomes[r.action] || r.action;

  if (r.action === "conflict-real-dir" || r.action === "conflict-diff-link" || r.action === "error") {

    if (r.action !== "conflict-real-dir") s.conflicts++;
    result.conflicts.push({ title: `${mountName} 挂载异常`, detail: r.message || outcome });
    result.mounts.push({ skill: a.skill, dir: toolDir, action: "mount", outcome });
    return;
  }
  if (r.action === "already") s.skipped++;
  else s.mounted++;
  result.mounts.push({ skill: a.skill, dir: toolDir, action: a.replaceReal && realExists ? "replace-mount" : "mount", outcome });
  hub.setMount(a.skill, a.toolId || "custom", linkPath, cfg.mountMode === "copy" ? "copy" : mounter.linkType(), true);
  if (r.action === "mounted") result.manifestDiff.push(`+ mount ${mountName} @ ${toolDir} → skills/${a.skill}`);
}


function resolveContentConflict(item, choice, cfg) {
  const { skill, dir, toolId } = item;
  const central = path.join(hub.skillsDir(), skill);
  const toolCopy = path.join(dir, skill);
  if (!fs.existsSync(toolCopy)) return { ok: false, message: "工具目录已不存在该技能" };

  if (choice === "keepHub") {
    if (remoteBusy()) return { ok: false, message: "WebDAV 同步进行中，稍后重试" };
    if (!fs.existsSync(central)) return { ok: false, message: "中央版已不存在，无法保留中央版" };
    const backed = hub.toTrash(toolCopy, skill);
    const r = mounter.mount(skill, dir, cfg.mountMode, skill);
    if (r.action === "mounted" || r.action === "already" || r.action === "copied") {
      hub.setMount(skill, toolId, path.join(dir, skill), cfg.mountMode === "copy" ? "copy" : mounter.linkType(), true);
      hub.noteHistory(skill, `冲突裁决：保留中央版，${toolId} 版进回收站（${path.basename(backed)}）`);
      return { ok: true, message: "已保留中央版并挂载" };
    }
    return { ok: false, message: "挂载失败：" + (r.message || r.action) };
  }

  if (choice === "keepTool") {
    if (remoteBusy()) return { ok: false, message: "WebDAV 同步进行中，稍后重试" };
    const oldBacked = fs.existsSync(central) ? hub.toTrash(central, skill) : "";
    fs.cpSync(toolCopy, central, { recursive: true });
    const m = hub.loadManifest();
    if (m.skills[skill]) {
      m.skills[skill].treeHash = scanner.treeHash(central);
      m.skills[skill].mergeHistory.push({ at: new Date().toISOString(), action: "conflict-keepTool", detail: `保留 ${toolId} 版覆盖中央${oldBacked ? `，旧中央版进回收站（${path.basename(oldBacked)}）` : ""}` });
      hub.saveManifest(m);
    }


    hub.toTrash(toolCopy, skill);
    const r = mounter.mount(skill, dir, cfg.mountMode, skill);
    if (r.action === "mounted" || r.action === "already" || r.action === "copied") {
      hub.setMount(skill, toolId, path.join(dir, skill), cfg.mountMode === "copy" ? "copy" : mounter.linkType(), true);
      return { ok: true, message: "已用工具版覆盖中央并分发到其他挂载点" };
    }
    return { ok: false, message: "中央已更新，但原位挂载失败：" + (r.message || r.action) };
  }

  if (choice === "keepBoth") {
    if (remoteBusy()) return { ok: false, message: "WebDAV 同步进行中，稍后重试" };
    const newName = `${skill}-${toolId}`;
    const entry = {
      name: newName,
      dir: toolCopy,
      skillName: newName,
      description: "",
      version: "",
      treeHash: scanner.treeHash(toolCopy),
      health: [],
      sources: [{ tool: toolId, name: skill, dir: toolCopy }],
    };
    const r = hub.importSkill(entry);
    if (r.action !== "imported") return { ok: false, message: r.message || "改名收纳失败" };


    hub.toTrash(toolCopy, skill);
    const mr = mounter.mount(newName, dir, cfg.mountMode, skill);
    if (mr.action === "mounted" || mr.action === "already" || mr.action === "copied") {
      hub.setMount(newName, toolId, path.join(dir, skill), cfg.mountMode === "copy" ? "copy" : mounter.linkType(), true);
    }
    hub.noteHistory(skill, `冲突裁决：双保留，${toolId} 版改名收纳为 ${newName}，原位置转挂载`);
    return { ok: true, message: `工具版已改名收纳为 ${newName}，原位置已转挂载` };
  }

  return { ok: false, message: "未知裁决选项：" + choice };
}

function hubRootReal() {
  const root = path.resolve(config.hubDir());
  try {
    return fs.realpathSync(root);
  } catch {
    return root;
  }
}


function linkConflictState(item) {
  const linkPath = path.join(item.dir, item.skill);
  const centralPath = path.join(hub.skillsDir(), item.skill);
  const isLink = mounter.isLink(linkPath);
  let target = "";
  try {
    target = fs.readlinkSync(linkPath);
  } catch {

  }
  let resolved = null;
  if (isLink) {
    try {
      resolved = fs.realpathSync(linkPath);
    } catch {
      resolved = null;
    }
  }
  let centralReal = null;
  try {
    centralReal = fs.realpathSync(centralPath);
  } catch {

  }
  const root = hubRootReal();
  const insideHub = resolved !== null && (resolved === root || resolved.startsWith(root + path.sep));
  return {
    linkPath,
    target,
    resolved,
    isLink,
    resolves: resolved !== null,
    hasSkillMd: resolved !== null && fs.existsSync(path.join(resolved, "SKILL.md")),
    centralPath,
    centralExists: fs.existsSync(centralPath),
    sameAsCentral: resolved !== null && centralReal !== null && resolved === centralReal,
    targetInsideHub: insideHub,
  };
}

function resolveDiffLinkConflict(item, choice, cfg) {
  const { skill, dir, toolId } = item;
  const st = linkConflictState(item);

  if (!st.isLink) return { ok: false, message: "该位置已不是链接（可能被手动改过），重新扫描后再处理" };
  if (remoteBusy()) return { ok: false, message: "WebDAV 同步进行中，稍后重试" };


  const relink = () => {
    const backed = hub.toTrash(st.linkPath, skill);
    const r = mounter.mount(skill, dir, cfg.mountMode, skill);
    if (r.action !== "mounted" && r.action !== "already" && r.action !== "copied") {
      return { ok: false, message: `原链接已移入回收站（${path.basename(backed)}），但重挂失败：${r.message || r.action}` };
    }
    hub.setMount(skill, toolId, path.join(dir, skill), cfg.mountMode === "copy" ? "copy" : mounter.linkType(), true);
    hub.noteHistory(skill, `冲突裁决：重建链接指向中央，${toolId} 版原链接进回收站（${path.basename(backed)}）`);
    return { ok: true, message: `已重建为指向中央的链接（原链接在 ${path.basename(backed)}，可还原）` };
  };

  if (choice === "relink") {
    if (!st.centralExists) return { ok: false, message: `中央还没有 ${skill}，先选「把链接那份收进中央」` };
    return relink();
  }

  if (choice === "adopt") {
    if (!st.resolves) return { ok: false, message: "链接已悬空（指向的目标不存在），没有内容可收纳" };
    if (st.targetInsideHub) return { ok: false, message: "链接指向中央仓库内部，不能拿它覆盖另一份真身；请选「重建链接指向中央」" };
    if (!st.hasSkillMd) return { ok: false, message: `链接指向的位置没有 SKILL.md（${st.resolved}），不是技能目录，已拒绝收纳` };
    const central = st.centralPath;
    const oldBacked = fs.existsSync(central) ? hub.toTrash(central, skill) : "";


    try {
      fs.cpSync(st.resolved, central, { recursive: true });
    } catch (e) {
      return {
        ok: false,
        message: `收纳失败：${String((e && e.message) || e)}${oldBacked ? `；原中央版已移入回收站（${path.basename(oldBacked)}），可还原` : "；中央此前没有这份内容，未受影响"}`,
      };
    }
    const treeHash = scanner.treeHash(central);
    const m = hub.loadManifest();
    const detail = `冲突裁决：收下链接指向的那份（${st.resolved}）覆盖中央${oldBacked ? `，旧中央版进回收站（${path.basename(oldBacked)}）` : ""}`;
    if (m.skills[skill]) {
      m.skills[skill].treeHash = treeHash;
      m.skills[skill].mergeHistory.push({ at: new Date().toISOString(), action: "conflict-diff-link-adopt", detail });
    } else {


      m.skills[skill] = {
        name: skill,
        version: "",
        description: "",
        skillName: skill,
        treeHash,
        sources: [{ tool: toolId, originalName: skill, firstSeen: new Date().toISOString() }],
        mounts: [],
        mergeHistory: [{ at: new Date().toISOString(), action: "conflict-diff-link-adopt", detail }],
        health: [],
      };
    }
    hub.saveManifest(m);
    const r = relink();
    return r.ok
      ? { ok: true, message: `已把链接指向的那份收进中央并重挂${oldBacked ? "（旧中央版可还原）" : ""}` }
      : { ok: false, message: `中央已收下这份内容，但${r.message}` };
  }

  return { ok: false, message: "未知裁决选项：" + choice };
}


function resolveNormConflict(item, choice, cfg) {
  const aName = item.a, bName = item.b;
  const manifest = hub.loadManifest();
  if (choice === "same") {
    if (remoteBusy()) return { ok: false, message: "WebDAV 同步进行中，稍后重试" };
    if (manifest.skills[bName]) {


      for (const mt of (manifest.skills[bName].mounts || [])) {
        const ur = mounter.unmount(mt.path, mt.type === "copy" ? { allowCopy: true, centralDir: path.join(hub.skillsDir(), bName) } : undefined);
        if (!ur.ok) return { ok: false, message: `摘除 ${bName} 的挂载失败：${ur.message}` };
      }
      hub.removeSkill(bName);
    }


    const bSources = survey(cfg).scanned.skills.filter((x) => x.name === bName);
    for (const bEntry of bSources) {
      const parent = path.dirname(bEntry.dir);

      if (fs.existsSync(bEntry.dir) && !mounter.isLink(bEntry.dir)) {
        hub.toTrash(bEntry.dir, bName);
      }
      const r = mounter.mount(aName, parent, cfg.mountMode, bName);
      if (r.action === "mounted" || r.action === "already" || r.action === "copied") {
        hub.setMount(aName, bEntry.tool, path.join(parent, bName), cfg.mountMode === "copy" ? "copy" : mounter.linkType(), true);
      } else if (r.action === "error") {
        return { ok: false, message: `b 已并入 ${aName}，但 ${bEntry.tool} 处挂载失败：${r.message || r.action}` };
      }
    }
    hub.noteHistory(aName, `L2 裁决：确认 ${bName} 为同一技能，原目录改挂到 ${aName}`);
    return { ok: true, message: `已合并：${bName} → ${aName}` };
  }
  if (choice === "different") {
    return { ok: true, message: "已标记为不同技能" };
  }
  return { ok: false, message: "未知裁决选项：" + choice };
}


function toggleMount(skill, toolId, enable, cfg) {
  const m = hub.loadManifest();
  const s = m.skills[skill];
  if (!s) return { ok: false, message: "技能不存在" };
  const mt = (s.mounts || []).find((x) => x.tool === toolId);
  if (!mt) return { ok: false, message: "该工具未挂载此技能" };
  if (enable) {
    const r = mounter.mount(skill, path.dirname(mt.path), cfg.mountMode, mt.name);


    if (r.action !== "mounted" && r.action !== "already" && r.action !== "copied") {
      return { ok: false, message: r.message || `挂载失败（${r.action}）` };
    }
    mt.enabled = true;
  } else {

    const r = mounter.unmount(mt.path, mt.type === "copy" ? { allowCopy: true, centralDir: path.join(hub.skillsDir(), skill) } : undefined);
    if (!r.ok) return { ok: false, message: r.message };
    mt.enabled = false;
  }
  hub.saveManifest(m);
  return { ok: true, message: enable ? "已启用" : "已停用" };
}

function removeCustomTool(cfg, id, doIt) {
  const entry = (cfg.tools || {})[id];
  if (!entry) return { ok: false, message: "工具不存在" };
  if (adapter.isBuiltinId(id)) return { ok: false, message: "内置工具不能删除，只能停用" };
  const manifest = hub.loadManifest();
  const store = loadConflicts();
  const mounts = [];
  let sourceCount = 0;
  for (const [name, s] of Object.entries(manifest.skills || {})) {
    for (const mt of s.mounts || []) {
      if (mt.tool === id && mt.enabled !== false) mounts.push({ skill: name, path: mt.path });
    }
    sourceCount += (s.sources || []).filter((x) => x.tool === id).length;
  }
  const openConflicts = store.items.filter((x) => !x.resolved && x.toolId === id).length;
  if (!doIt) return { ok: true, builtin: false, mounts, sourceCount, openConflicts };
  if (openConflicts > 0) return { ok: false, message: `该工具还有 ${openConflicts} 条未裁决冲突，请先去「去重与冲突」页处理` };
  let unmounted = 0;
  for (const mt of mounts) {

    const mtEntry = Object.values(manifest.skills || {}).flatMap((s) => s.mounts || []).find((x) => x.tool === id && x.path === mt.path);
    const r = mounter.unmount(mt.path, mtEntry && mtEntry.type === "copy" ? { allowCopy: true, centralDir: path.join(hub.skillsDir(), mt.skill) } : undefined);
    if (!r.ok) return { ok: false, message: `摘除 ${mt.path} 失败：${r.message}` };
    unmounted++;
  }
  if (unmounted || sourceCount) {
    for (const [name, s] of Object.entries(manifest.skills || {})) {
      const before = (s.mounts || []).length;
      s.mounts = (s.mounts || []).filter((m) => m.tool !== id);
      const hasSource = (s.sources || []).some((x) => x.tool === id);
      const dropped = before - s.mounts.length;
      if (dropped || hasSource) {
        const parts = [`移除工具适配器 ${id}（${entry.name || id}）`];
        if (dropped) parts.push(`摘除挂载 ${dropped} 处`);
        if (hasSource) parts.push("该工具来源记录保留为历史");
        s.mergeHistory.push({ at: new Date().toISOString(), action: "tool-removed", detail: parts.join("，") });
      }
    }
    hub.saveManifest(manifest);
  }
  delete cfg.tools[id];
  config.saveConfig(cfg);
  return { ok: true, message: `已删除工具 ${id}${unmounted ? `，摘除挂载 ${unmounted} 处` : ""}`, unmounted };
}

function repairMounts(cfg) {
  const m = hub.loadManifest();
  const rows = mounter.verifyAll(m);
  let repaired = 0;
  const details = [];
  for (const row of rows) {
    if (row.valid) continue;

    if (mounter.isLink(row.path)) mounter.unmount(row.path);
    else if (row.type === "copy" && fs.existsSync(row.path)) {
      const ur = mounter.unmount(row.path, { allowCopy: true, centralDir: path.join(hub.skillsDir(), row.skill) });
      if (!ur.ok) { details.push(`${row.skill}@${row.tool} 跳过：${ur.message}`); continue; }
    }
    const r = mounter.mount(row.skill, path.dirname(row.path), cfg.mountMode, row.name);
    if (r.action === "mounted" || r.action === "copied") {
      repaired++;
      details.push(`${row.skill}@${row.tool}`);
    } else {
      details.push(`${row.skill}@${row.tool} 失败：${r.message || r.action}`);
    }
  }
  return { repaired, details };
}

function adoptHubSkill(raw, cfg) {
  const name = path.basename(String(raw || ""));
  if (!name) return { ok: false, message: "非法技能名" };
  const dir = path.join(hub.skillsDir(), name);
  const m = hub.loadManifest();
  if (m.skills[name]) return { ok: false, message: `「${name}」已在库中` };
  if (!fs.existsSync(dir)) return { ok: false, message: "中央仓库里没有这个技能目录" };
  if (mounter.isLink(dir)) return { ok: false, message: "该条目是链接而非真身目录，无法纳管" };
  let parsed;
  try {
    parsed = scanner.parseSkillMd(dir);
  } catch {
    return { ok: false, message: "缺少可解析的 SKILL.md，可能不是技能，拒绝纳管" };
  }
  if (!parsed.ok) return { ok: false, message: "SKILL.md 缺少合法 frontmatter，拒绝纳管" };

  if (require("./remotesync.cjs").isRunning()) return { ok: false, message: "WebDAV 同步进行中，稍后重试" };

  const mounts = [];
  for (const t of adapter.resolveScanTargets(cfg)) {
    const lp = path.join(t.dir, name);
    if (mounter.pointsTo(lp, dir) && fs.existsSync(lp)) {
      mounts.push({ tool: t.id, name, path: lp, type: mounter.linkType(), enabled: true });
    }
  }
  m.skills[name] = {
    name,
    version: parsed.info.version || "",
    description: parsed.info.description || "",
    treeHash: scanner.treeHash(dir),
    skillName: parsed.info.name || name,
    sources: [],
    mounts,
    mergeHistory: [{ at: new Date().toISOString(), action: "adopt", detail: "中央仓库未登记目录纳管" }],
    health: scanner.healthCheck(dir),
  };
  hub.saveManifest(m);
  return { ok: true, name, mounts: mounts.length };
}

module.exports = { survey, librarySkills, planSync, executeSync, loadConflicts, saveConflicts, upsertConflict, linkConflictState, resolveContentConflict, resolveDiffLinkConflict, resolveNormConflict, toggleMount, removeCustomTool, repairMounts, adoptHubSkill };
