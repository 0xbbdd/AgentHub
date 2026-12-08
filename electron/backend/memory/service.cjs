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

const { MemoryStore, newId, sha256, estimateTokens, contentHash, parseFrontmatter, parseDailySections, renderDailyFile, isIndexableRel } = require("./store.cjs");
const { MemoryIndex, startOfToday } = require("./indexer.cjs");
const { MemorySearch } = require("./search.cjs");
const layout = require("./layout.cjs");
const { redact } = require("./redact.cjs");
const { SCHEMA } = require("./config-schema.cjs");
const { ensureSynonyms } = require("./synonyms.cjs");

const WHOLE_KEYS = new Set(
  Object.entries(SCHEMA)
    .filter(([, meta]) => ["map", "list", "providerlist", "modeltable", "orderlist"].includes(meta.type))
    .map(([key]) => key),
);

class MemoryService {
  constructor(rootDir, cfg, options = {}) {
    this.root = rootDir;
    this.cfg = cfg;
    this.store = new MemoryStore(rootDir);
    this.index = new MemoryIndex(path.join(rootDir, "index", "memory.sqlite"));
    this.search = new MemorySearch(this.index, rootDir);
    this.registry = new layout.ProjectRegistry(rootDir);
    this.deviceId = options.deviceId || "local";
    this.options = options;
    this.onEvent = options.onEvent || (() => {});
    this._writeChain = Promise.resolve();


    this._timers = new Set();
  }

  init() {
    this.store.ensureTree();
    ensureSynonyms(this.root);
    this.index.open();
    if (!this.index.readOnly) this.index.setMeta("lastScanAt", String(Date.now()));

    if (!this.index.readOnly && this.index.getMeta("mem_link_file_kind_v1") !== "done") {
      try {
        this.index.db.prepare("UPDATE mem_link SET kind = 'file' WHERE kind = 'mem' AND dst LIKE 'file:%'").run();
        this.index.setMeta("mem_link_file_kind_v1", "done");
      } catch {   }
    }
    const projectFile = path.join(this.root, "projects", "_index.json");
    if (!fs.existsSync(projectFile)) {
      const r = this.registry;
      r.list();
      r.upsert({ slug: "__placeholder__", name: "__placeholder__" });
      r.remove("__placeholder__");
    }
    return this;
  }

  close() {
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
    this.index.close();
  }


  withWrite(fn) {
    const next = this._writeChain.then(() => fn());
    this._writeChain = next.catch(() => {});
    return next;
  }

  async withWriteBatch(fn) {
    this.store.beginDeferred();
    let result;
    try {
      result = await fn();
    } finally {
      await this.withWrite(() => this.store.endDeferred());
    }
    return result;
  }

  getById(id) {
    const row = this.index.getById(id);
    if (!row) return null;
    return this._hydrate(row);
  }

  _hydrate(row) {
    const text = this.store.read(row.path);
    let body = "";
    let files = [];
    let cwd = "";
    if (text != null) {
      const parsed = parseFrontmatter(text);
      if (parsed.fm) {
        if (parsed.fm.cwd) cwd = String(parsed.fm.cwd);
        if (Array.isArray(parsed.fm.files)) {
          files = parsed.fm.files;
        } else if (typeof parsed.fm.files === "string") {
          files = parsed.fm.files.split(",").map((x) => x.trim()).filter(Boolean);
        }
      }
      if (row.type === "daily" && row.anchor) {
        const sec = parseDailySections(parsed.body).find((s) => s.id === row.anchor);
        body = sec ? sec.body : "";
        if (sec && sec.meta && sec.meta.files) {
          files = Array.isArray(sec.meta.files) ? sec.meta.files : String(sec.meta.files).split(",").map((x) => x.trim()).filter(Boolean);
        }
      } else {
        body = parsed.body.trim();
      }
    }
    return {
      id: row.id, path: row.path, anchor: row.anchor, type: row.type, layer: row.layer,
      title: row.title, summary: row.summary,
      tags: row.tags ? row.tags.split(",").filter(Boolean) : [],
      project: row.project, projectName: this.projectNameOf(row.project), agent: row.agent, device: row.device, session: row.session,
      created: row.created, updated: row.updated, importance: row.importance,
      hash: row.hash, size: row.size,
      validFrom: row.valid_from, validTo: row.valid_to, supersededBy: row.superseded_by,
      refs: row.refs_text ? row.refs_text.split(",").filter(Boolean) : [],
      pinned: !!row.pinned, starred: !!row.starred,
      dedupStatus: row.dedup_status, aiProcessed: !!row.ai_processed,
      body,
      bodyMissing: text == null,
      files, cwd,
    };
  }

  _projectLocalDir(slug) {
    const rec = slug ? this.registry.get(slug) : null;
    return (rec && Array.isArray(rec.localPaths) && rec.localPaths[0]) || "";
  }

  _checkFreshness(m) {
    if (!m || !Array.isArray(m.files) || !m.files.length) {
      return { isStale: false, staleFiles: [] };
    }
    const baseDir = m.cwd || this._projectLocalDir(m.project) || process.cwd();
    const staleFiles = [];
    for (const item of m.files) {
      if (!item || typeof item !== "string") continue;
      const anchor = parseFileAnchor(item);
      const relPath = anchor.file;
      const recordedMtime = anchor.mtime;
      const absPath = path.isAbsolute(relPath) ? relPath : path.resolve(baseDir, relPath);
      try {
        if (!fs.existsSync(absPath)) {
          staleFiles.push(`${relPath} (已删除/重命名)`);
        } else if (recordedMtime > 0) {
          const stat = fs.statSync(absPath);
          if (stat.mtimeMs - recordedMtime > 2000) {
            staleFiles.push(`${relPath} (代码已更新)`);
          }
        }
      } catch {   }
    }
    return {
      isStale: staleFiles.length > 0,
      staleFiles,
    };
  }

  list(opts) { return this._withProjectName(this.search.list(opts || {})); }


  _withProjectName(page) {
    if (!page || !Array.isArray(page.rows)) return page;
    return { ...page, rows: page.rows.map((r) => ({ ...r, projectName: this.projectNameOf(r.project) })) };
  }


  projectNameOf(slug) {
    if (!slug) return "";
    const hit = this.registry.get(slug);
    return (hit && hit.name) || String(slug);
  }

  searchMemories(query, opts, cfg) {
    const r = this.search.search(query, opts || {}, cfg || this.flat());

    if (r && Array.isArray(r.results)) {
      r.results = r.results.map((x) => ({ ...x, projectName: this.projectNameOf(x.project) }));
    }
    return r;
  }
  recent(opts) {
    const rows = this.search.recent(opts || {});
    return Array.isArray(rows) ? rows.map((r) => ({ ...r, projectName: this.projectNameOf(r.project) })) : rows;
  }
  heatmap(days) { return this.search.heatmap(days); }
  timeline(id) { return this.search.timeline(id); }
  graphStats() { return this.search.graphStats(); }
  digest(maxLines) { return this.search.digest(maxLines || this.flat()["agents.digestMaxLines"]); }

  autoConfirmReview(kind, queueId, payload) {
    if (!queueId) return;
    const cfg = this.flat();
    try {
      if (kind === "supersede" && cfg["review.autoConfirmSupersede"]) {
        void this.markSuperseded(payload.oldId, payload.newId, payload.reason || "自动按推荐确认失效")
          .then((r) => { if (r && r.ok) this.index.reviewResolve(queueId, "confirmed"); })
          .catch(() => {});
      } else if (kind === "classify" && cfg["review.autoConfirmClassify"]) {
        if (payload.slug) {


          void this.projectAssign([payload.memoryId], payload.slug)
            .then((r) => { if (r && r.ok !== false) this.index.reviewResolve(queueId, `assign:${payload.slug}`); })
            .catch(() => {});
        } else {
          this.index.reviewResolve(queueId, "dismissed");
        }
      } else if (kind === "dedup" && cfg["review.autoConfirmDedup"]) {
        void this.markSuperseded(payload.targetId, payload.newId, payload.reason || "自动按推荐采纳新记忆")
          .then((r) => { if (r && r.ok) this.index.reviewResolve(queueId, "adoptNew"); })
          .catch(() => {});
      }
    } catch {   }
  }

  flat() {

    const out = {};
    const walk = (obj, prefix) => {
      for (const [k, v] of Object.entries(obj || {})) {
        const key = prefix ? `${prefix}.${k}` : k;
        const isLeafObject = v && typeof v === "object" && !Array.isArray(v);
        if (isLeafObject && !WHOLE_KEYS.has(key)) { walk(v, key); continue; }


        if (!Object.prototype.hasOwnProperty.call(SCHEMA, key)) continue;
        out[key] = v;
      }
    };
    walk(this.cfg.all ? this.cfg.all() : this.cfg);
    return out;
  }

  async writeMemory(input, opts = {}) {
    return this.withWrite(async () => {
      const cfg = this.flat();
      if (this.index.readOnly) {
        return { ok: false, message: "索引库来自更新版本的 AgentHub，当前处于只读模式：请升级应用后再写入" };
      }
      if (cfg["privacy.pause"]) {
        return { ok: false, message: "隐私模式已开启，写入被暂停（可在记忆中枢设置中关闭）" };
      }


      const rawTitle = String(input.title || "").replace(/[\r\n]+/g, " ").trim();
      const rawBody = String(input.body || "").trim();
      if (!rawBody && !rawTitle) return { ok: false, message: "内容为空" };

      const title = (rawTitle || firstLine(input.body) || "未命名记忆").slice(0, 200);
      let body = rawBody;

      const maxKb = Number(cfg["storage.maxFileSizeKB"] || 512);
      const bodyBytes = Buffer.byteLength(body, "utf8");
      if (maxKb > 0 && bodyBytes > maxKb * 1024) {
        body = truncateUtf8(body, maxKb * 1024) + "\n\n…（超出单条上限已截断）";
      }

      let redactHits = [];
      let safeTitle = title;


      let safeSummary = String(input.summary || "");
      if (cfg["privacy.redact"] !== false) {
        const rules = cfg["privacy.redactRules"];
        const rb = redact(body, rules, "mask");
        const rt = redact(title, rules, "mask");
        const rs = safeSummary ? redact(safeSummary, rules, "mask") : { text: "", hits: [] };
        body = rb.text;
        safeTitle = rt.text;
        safeSummary = rs.text;
        redactHits = rb.hits.concat(rt.hits, rs.hits);
      }
      const finalTitle = safeTitle;

      const type = input.type || "daily";
      const layer = input.layer || (["decision", "knowledge", "insight", "profile"].includes(type) ? "l2" : "l1");
      const agent = input.agent || "manual";


      const now = clampTime(input.createdAt) || Date.now();

      const cls = layout.classify(
        { project: input.project, cwd: input.cwd, agent },
        this.registry,

        { fuzzyThreshold: cfg["classify.fuzzyThreshold"], autoCreateProject: cfg["classify.autoCreateProject"], gitPreferred: cfg["classify.gitPreferred"] },
      );

      const tags = normalizeTags(input.tags);
      const summary = String(safeSummary || buildSummary(body, finalTitle)).slice(0, 240);
      const hash = contentHash({ title: finalTitle, body, tags, level: cfg["dedup.l1.normalizeLevel"] });

      const validFromMs = input.validFrom ? Date.parse(input.validFrom) || now : now;


      let dedupVerdict = null;
      if (!opts.skipHooks && typeof this.dedupHook === "function") {
        try {
          dedupVerdict = this.dedupHook({ title: finalTitle, body, tags, project: cls.slug, hash, type });
        } catch {   }
      }

      const dup = this._findByHash(hash);


      const repeatable = !opts.forceDedup && this._allowsDuplicate(type, cfg);
      if (dup && !input.allowDuplicate && !repeatable) {
        return { ok: true, id: dup.id, path: dup.path, anchor: dup.anchor, hash, noop: true, redacted: redactHits, dedup: "L1 命中已有记忆" };
      }
      const dupIndex = dup ? dup.dup_index + 1 : 0;

      const id = newId(new Date(now));
      const dateStr = isoDate(now);

      const rel = this.store.canonicalRel(layout.memoryRelPath({ slug: cls.slug, layer, agent, type, dateStr, id }));
      const projectName = cls.name;


      let anchoredFiles = [];
      const baseDir = input.cwd || this._projectLocalDir(cls.slug) || process.cwd();
      if (Array.isArray(input.files)) {
        for (const f of input.files) {
          if (!f || typeof f !== "string") continue;
          const trimmed = f.trim();
          if (parseFileAnchor(trimmed).mtime > 0) {
            anchoredFiles.push(trimmed);
          } else {
            const abs = path.isAbsolute(trimmed) ? trimmed : path.resolve(baseDir, trimmed);
            try {
              if (fs.existsSync(abs)) {
                const stat = fs.statSync(abs);
                const displayRel = path.isAbsolute(trimmed) ? path.relative(baseDir, abs).replace(/\\/g, "/") : trimmed.replace(/\\/g, "/");
                anchoredFiles.push(`${displayRel}@${Math.floor(stat.mtimeMs)}`);
              } else {
                anchoredFiles.push(trimmed.replace(/\\/g, "/"));
              }
            } catch {
              anchoredFiles.push(trimmed.replace(/\\/g, "/"));
            }
          }
        }
      }

      const fileRefs = anchoredFiles.map((x) => `file:${parseFileAnchor(x).file}`);
      const mergedRefs = Array.from(new Set((Array.isArray(input.refs) ? input.refs : []).concat(fileRefs)));

      const fm = {
        id, type, layer,
        title: finalTitle,
        project: cls.slug || "",
        projectName: projectName || "",
        agent,
        session: input.session || "",
        device: this.deviceId,
        created: new Date(now).toISOString(),
        updated: new Date(now).toISOString(),
        validFrom: new Date(validFromMs).toISOString(),
        validTo: "",
        supersededBy: "",
        tags,
        importance: clampInt(input.importance, 1, 5, 3),
        summary,
        refs: mergedRefs,
        files: anchoredFiles.length ? anchoredFiles : undefined,
        cwd: input.cwd || "",


        git: (this.registry.get(cls.slug) || {}).remotes?.[0] || "",
        pinned: !!input.pinned,
        starred: !!input.starred,
      };

      const writeOpts = {
        backup: opts.noBackup ? false : cfg["storage.backupBeforeWrite"] !== false,
        backupKeep: cfg["storage.backupKeep"] || 5,
        atomic: cfg["storage.atomicWrite"] !== false,
      };
      if (type === "daily") {
        await this.store.withLock(rel, () => {
          this.store.appendDaily(rel, { agent, project: cls.slug || "", projectName: projectName || "", date: dateStr },
            { id, time: hhmm(now), title: finalTitle, meta: { importance: fm.importance, tags, session: input.session || "", files: anchoredFiles.length ? anchoredFiles : undefined }, body }, writeOpts);
        });
      } else {
        await this.store.withLock(rel, () => {
          this.store.writeStandalone(rel, fm, body, writeOpts);
        });
      }

      const entry = {
        id, path: rel, anchor: type === "daily" ? id : null, type, layer, title: finalTitle, summary, tags,
        project: cls.slug, agent, device: this.deviceId, session: input.session || null,
        created: now, updated: now, importance: fm.importance, hash,
        size: Buffer.byteLength(body, "utf8"), validFrom: validFromMs, refs: fm.refs,
        dupIndex, dedupStatus: "pending", pinned: fm.pinned, starred: fm.starred, body: body + "\n" + finalTitle,
      };
      try {
        this.index.upsertOne(entry, cfg);
      } catch (e) {
        this.onEvent({ type: "index", detail: `索引更新失败（MD 已写入，可重建索引恢复）：${e.message}` });
      }

      let superseded = [];
      if (Array.isArray(input.supersedes) && input.supersedes.length) {
        superseded = await this._applySupersede(input.supersedes, id);
      }

      if (dedupVerdict && dedupVerdict.action === "merge-into" && dedupVerdict.targetId && dedupVerdict.targetId !== id) {
        const old = this.index.getById(dedupVerdict.targetId);

        const { informationScore } = require("./dedup.cjs");
        const scoreOf = (text, tagStr) => informationScore({
          len: String(text || "").length,
          tagCount: tagStr ? String(tagStr).split(",").filter(Boolean).length : 0,
          hasCode: /```/.test(String(text || "")),
          hasEvidence: false,
          created: Date.now(),
          now: Date.now(),
        });
        const oldBody = old ? this.getById(old.id)?.body || "" : "";
        if (old && scoreOf(body, tags.join(",")) >= scoreOf(oldBody, old.tags)) {
          await this._markSupersededLocked(old.id, id, `L2 相似度 ${dedupVerdict.score}，新条信息量更大`);
          superseded.push(old.id);
        } else if (old) {
          await this._deleteMemoryLocked(id, { purge: true });
          return { ok: true, id: old.id, path: old.path, anchor: old.anchor, hash, noop: true, dedup: `L2 相似度 ${dedupVerdict.score}，保留信息量更大的旧条` };
        }
      } else if (dedupVerdict && (dedupVerdict.action === "queue-l4" || dedupVerdict.action === "merge-into")) {
        this.index.db.prepare("UPDATE mem SET dedup_status = 'queued' WHERE id = ?").run(id);
        if (typeof this.asyncDedupHook === "function") {

          const timer = setTimeout(() => {
            this._timers.delete(timer);
            this.asyncDedupHook(id).catch(() => {});
          }, 50);
          this._timers.add(timer);
        }
      }
      if (!opts.skipHooks) this._maybeTriggerAiThreshold();


      if (!opts.skipHooks && cls.origin === "general-suggest" && cls.suggestion) {
        const suggestPayload = { ...cls.suggestion, memoryId: id, title: finalTitle, path: rel };
        this.autoConfirmReview("classify", this.index.reviewAdd("classify", suggestPayload), suggestPayload);
      }


      if (!opts.silent) this.onEvent({ type: "memory-new", id, project: cls.slug, agent, title: finalTitle });
      return {
        ok: true, id, path: rel, anchor: type === "daily" ? id : null,
        project: cls.slug, projectName, superseded, duplicates: dupIndex,
        redacted: redactHits, tokens: estimateTokens(body + title),
      };
    });
  }

  _allowsDuplicate(type, cfg) {
    const list = cfg["dedup.duplicateIdentityTypes"];
    return Array.isArray(list) && list.includes(type);
  }


  _maybeTriggerAiThreshold() {
    if (typeof this.thresholdHook === "function") {
      try {
        this.thresholdHook();
      } catch {   }
    }
  }

  _findByHash(hash) {

    return this.index.findByHashActive(hash);
  }

  async updateMemory(id, patch) {
    return this.withWrite(async () => {
      if (this.index.readOnly) {
        return { ok: false, message: "索引库来自更新版本的 AgentHub，当前处于只读模式：请升级应用后再编辑" };
      }
      const row = this.index.getById(id);
      if (!row) return { ok: false, message: "记忆不存在" };
      const cfg = this.flat();
      const current = this._hydrate(row);


      const nextTitle = patch.title != null
        ? String(patch.title).replace(/[\r\n]+/g, " ").trim().slice(0, 200)
        : current.title;
      let nextBody = patch.body != null ? String(patch.body) : current.body;
      const maxKb = Number(cfg["storage.maxFileSizeKB"] || 512);
      if (maxKb > 0 && Buffer.byteLength(nextBody, "utf8") > maxKb * 1024) {
        nextBody = truncateUtf8(nextBody, maxKb * 1024) + "\n\n…（超出单条上限已截断）";
      }
      const next = {
        title: nextTitle,
        body: nextBody,
        summary: patch.summary != null ? String(patch.summary).slice(0, 240) : current.summary,
        tags: patch.tags != null ? normalizeTags(patch.tags) : current.tags,
        importance: patch.importance != null ? clampInt(patch.importance, 1, 5, current.importance) : current.importance,
        pinned: patch.pinned != null ? !!patch.pinned : current.pinned,
        starred: patch.starred != null ? !!patch.starred : current.starred,
      };

      let redactHits = [];
      if (cfg["privacy.redact"] !== false) {
        const rules = cfg["privacy.redactRules"];
        const rb = redact(next.body, rules, "mask");
        const rt = redact(next.title, rules, "mask");
        const rs = redact(next.summary, rules, "mask");
        next.body = rb.text;
        next.title = rt.text;
        next.summary = rs.text;
        redactHits = rb.hits.concat(rt.hits).concat(rs.hits);
      }
      const now = Date.now();
      const opts = { backup: cfg["storage.backupBeforeWrite"] !== false, backupKeep: cfg["storage.backupKeep"] || 5 };

      if (row.type === "daily" && row.anchor) {
        let updated = false;
        await this.store.withLock(row.path, () => {
          updated = this.store.updateDailySection(row.path, row.anchor, (sec) => ({
            ...sec,
            title: next.title,
            meta: { ...sec.meta, importance: next.importance, tags: next.tags.join(", ") },
            body: next.body,
          }), opts);
        });

        if (!updated) return { ok: false, message: "目标节已不存在（可能被外部修改）：请先重建索引再编辑" };
      } else {


        const curFm = parseFrontmatter(this.store.read(row.path) || "").fm;
        const fm = { ...current, ...next };
        const fmOut = {
          id: fm.id, type: fm.type, layer: fm.layer, title: next.title,
          project: current.project || "",
          projectName: (typeof curFm.projectName === "string" && curFm.projectName) || current.projectName || current.project || "",
          agent: current.agent,
          session: current.session || "", device: current.device || this.deviceId,
          created: new Date(current.created).toISOString(), updated: new Date(now).toISOString(),
          validFrom: new Date(current.validFrom || current.created).toISOString(),
          validTo: current.validTo ? new Date(current.validTo).toISOString() : "",
          supersededBy: current.supersededBy || "",
          tags: next.tags, importance: next.importance, summary: next.summary,
          refs: current.refs,
          files: Array.isArray(curFm.files) ? curFm.files : (Array.isArray(current.files) && current.files.length ? current.files : undefined),
          cwd: typeof curFm.cwd === "string" ? curFm.cwd : "",
          git: typeof curFm.git === "string" ? curFm.git : "",
          pinned: next.pinned, starred: next.starred,
        };
        await this.store.withLock(row.path, () => {
          this.store.writeStandalone(row.path, fmOut, next.body, opts);
        });
      }

      const hash = contentHash({ title: next.title, body: next.body, tags: next.tags, level: cfg["dedup.l1.normalizeLevel"] });
      this.index.upsertOne({
        id, path: row.path, anchor: row.anchor, type: row.type, layer: row.layer,
        title: next.title, summary: next.summary, tags: next.tags,
        project: row.project, agent: row.agent, device: row.device, session: row.session,
        created: row.created, updated: now, importance: next.importance, hash,
        size: Buffer.byteLength(next.body, "utf8"),
        validFrom: row.valid_from, validTo: row.valid_to, supersededBy: row.superseded_by,
        refs: current.refs, dupIndex: row.dup_index, dedupStatus: row.dedup_status,
        aiProcessed: !!row.ai_processed, pinned: next.pinned, starred: next.starred,
        body: next.body + "\n" + next.title,
      }, cfg);
      return { ok: true, id, path: row.path, hash, redacted: redactHits };
    });
  }

  async setFlag(id, key, value) {
    if (key !== "pinned" && key !== "starred") return { ok: false, message: "不支持的标记" };
    return this.updateMemory(id, { [key]: value });
  }

  async deleteMemory(id, { purge = false } = {}) {
    if (this.index.readOnly) {
      return { ok: false, message: "索引库来自更新版本的 AgentHub，当前处于只读模式：请升级应用后再删除" };
    }
    return this.withWrite(() => this._deleteMemoryLocked(id, { purge }));
  }

  async _deleteMemoryLocked(id, { purge = false, silent = false } = {}) {
    const row = this.index.getById(id);
    if (!row) return { ok: false, message: "记忆不存在" };
    if (row.type === "daily" && row.anchor) {
      const text = this.store.read(row.path);
      if (text) {
        const sections = parseDailySections(parseFrontmatter(text).body);
        if (sections.length <= 1) {
          if (purge) this.store.removeFile(row.path);
          else this.store.moveToTrash(row.path);
        } else {
          this.store.updateDailySection(row.path, row.anchor, () => null, { backup: true });
        }
      }
    } else if (purge) {
      this.store.removeFile(row.path);
    } else {
      this.store.moveToTrash(row.path);
    }
    this.index.removeOne(id, row.path);
    if (!silent) this.onEvent({ type: "deleted", id, path: row.path });
    return { ok: true, id, purged: !!purge };
  }

  async markSuperseded(id, byId, reason) {
    if (this.index.readOnly) {
      return { ok: false, message: "索引库来自更新版本的 AgentHub，当前处于只读模式：请升级应用后再操作" };
    }
    return this.withWrite(() => this._markSupersededLocked(id, byId, reason));
  }


  async _markSupersededLocked(id, byId, reason) {
    if (id === byId) return { ok: false, message: "记忆不能让自身失效" };
    const row = this.index.getById(id);
    if (!row) return { ok: false, message: "被失效的记忆不存在" };
    const now = Date.now();
    if (row.type === "daily" && row.anchor) {
      let updated = false;
      await this.store.withLock(row.path, () => {
        updated = this.store.updateDailySection(row.path, row.anchor, (sec) => ({
          ...sec, meta: { ...sec.meta, supersededBy: byId || "" },
        }), { backup: true });
      });
      if (!updated) return { ok: false, message: "目标节已不存在（可能被外部修改）：请先重建索引再操作" };
    } else {
      const text = this.store.read(row.path);
      if (text) {
        const { fm, body } = parseFrontmatter(text);
        fm.validTo = new Date(now).toISOString();
        fm.supersededBy = byId || "";
        await this.store.withLock(row.path, () => this.store.writeStandalone(row.path, fm, body, { backup: true }));
      }
    }
    this.index.db.prepare("UPDATE mem SET valid_to = ?, superseded_by = ? WHERE id = ?").run(now, byId || null, id);
    if (reason) this.index.reviewAdd("supersede-done", { id, byId, reason, at: now }, "resolved", "done");
    this.onEvent({ type: "supersede", id, byId });
    return { ok: true, id, validTo: now };
  }

  async _applySupersede(ids, newId) {
    const done = [];
    for (const oldId of ids) {
      const r = await this._markSupersededLocked(oldId, newId, "write 时显式声明 supersedes");
      if (r.ok) done.push(oldId);
    }
    return done;
  }

  trashList() { return this.store.listTrash(); }

  async trashRestore(name, destRel) {
    if (this.index.readOnly) {
      return { ok: false, message: "索引库来自更新版本的 AgentHub，当前处于只读模式：请升级应用后再还原" };
    }
    return this.withWrite(async () => {
      let rel = destRel || (this.store.trashMeta(name) || {}).originPath;
      if (!rel) return { ok: false, message: "回收站文件缺少原路径记录" };


      if (!isIndexableRel(rel)) return { ok: false, message: `还原目标不是合法记忆路径：${rel}` };
      if (this.store.exists(rel)) {
        const ext = path.extname(rel);
        const base = rel.slice(0, -ext.length);
        rel = `${base}_restore_${Date.now()}${ext}`;
      }
      const restored = this.store.restoreFromTrash(name, rel);
      if (!restored) return { ok: false, message: "回收站文件不存在或还原失败" };
      this.reindexFile(rel);
      return { ok: true, path: rel };
    });
  }

  trashPurge(keepDays) { return { removed: this.store.purgeTrash(keepDays || this.flat()["storage.trashKeepDays"] || 30) }; }

  cleanupFlags() {
    const cfg = this.flat();
    return {
      superseded: cfg["cleanup.autoDeleteSuperseded"] === true,
      missing: cfg["cleanup.autoDeleteMissing"] === true,
      error: cfg["cleanup.autoDeleteError"] === true,
      conflict: cfg["cleanup.autoDeleteConflict"] === true,
      invalid: cfg["cleanup.autoDeleteInvalid"] === true,
    };
  }

  cleanupScan({ kinds, conflictPaths } = {}) {
    const enabled = kinds ? { ...this.cleanupFlags(), ...kinds } : this.cleanupFlags();
    const now = Date.now();
    const items = { superseded: [], missing: [], error: [], conflict: [], invalid: [] };

    const rows = this.index.db.prepare(
      "SELECT id, path, anchor, type, superseded_by, valid_to FROM mem",
    ).all();
    const files = this.store.walkMemoryFiles();

    const perPath = new Map();
    for (const r of rows) {
      const key = String(r.path);
      const g = perPath.get(key);
      if (g) g.rows.push(r);
      else perPath.set(key, { rows: [r] });
      if (enabled.superseded && (r.superseded_by || (r.valid_to != null && r.valid_to <= now))) {
        items.superseded.push({ id: r.id, path: r.path, anchor: r.anchor, type: r.type });
      }
    }


    const readCache = new Map();
    const readOnce = (rel) => {
      if (!readCache.has(rel)) readCache.set(rel, this.store.read(rel));
      return readCache.get(rel);
    };

    for (const [path, g] of perPath) {
      if (!this.store.exists(path)) {
        if (enabled.missing) items.missing.push({ path, ids: g.rows.map((r) => r.id) });
        continue;
      }
      if (enabled.error && readOnce(path) == null) {
        items.error.push({ path, ids: g.rows.map((r) => r.id) });
      }
    }

    if (enabled.conflict && conflictPaths && conflictPaths.length) {
      const wanted = new Set(conflictPaths.map((p) => String(p || "").toLowerCase()).filter(Boolean));
      for (const [path, g] of perPath) {
        if (wanted.has(String(path).toLowerCase())) items.conflict.push({ path, ids: g.rows.map((r) => r.id) });
      }
    }

    if (enabled.invalid) {
      for (const rel of files) {
        if (!isIndexableRel(rel)) continue;
        if (this._isEmptyShell(rel, readOnce)) items.invalid.push(rel);
      }
    }

    const counts = {
      superseded: items.superseded.length,
      missing: items.missing.length,
      error: items.error.length,
      conflict: items.conflict.length,
      invalid: items.invalid.length,
    };
    const sample = (arr) => arr.slice(0, 5).map((x) => (typeof x === "string" ? x : x.path));
    return {
      counts,
      enabled,
      items,
      samples: {
        superseded: sample(items.superseded),
        missing: sample(items.missing),
        error: sample(items.error),
        conflict: sample(items.conflict),
        invalid: sample(items.invalid),
      },
    };
  }

  _isEmptyShell(rel, readOnce) {
    let text;
    try { text = readOnce ? readOnce(rel) : this.store.read(rel); } catch { return false; }
    if (text == null) return false;
    try {
      const parsed = parseFrontmatter(text);
      const haveId = parsed.fm && parsed.fm.id;
      const body = String(parsed.body || "");
      return !haveId && !parseDailySections(body).length && !body.trim();
    } catch {
      return false;
    }
  }

  async cleanupRun({ conflictPaths } = {}) {
    if (this.index.readOnly) {
      return { ok: false, message: "索引库来自更新版本的 AgentHub，当前处于只读模式：请升级应用后再清理" };
    }
    return this.withWrite(async () => {
      const scan = this.cleanupScan({ conflictPaths });
      const removed = { superseded: 0, missing: 0, error: 0, conflict: 0, invalid: 0 };
      const skipped = { conflict: 0 };


      for (const it of scan.items.superseded) {
        const r = await this._deleteMemoryLocked(it.id, { purge: false, silent: true });
        if (r && r.ok) removed.superseded++;
      }

      for (const it of scan.items.missing) {
        this.index.removeByPath(it.path);
        removed.missing += it.ids.length;
      }


      for (const it of scan.items.error) {
        try {
          if (fs.statSync(this.store.abs(it.path)).isFile()) this.store.moveToTrash(it.path);
        } catch {   }
        this.index.removeByPath(it.path);
        removed.error += it.ids.length;
      }


      const conflictDeleted = [];
      for (const it of scan.items.conflict) {
        if (it.ids.length > 1) { skipped.conflict++; continue; }
        try { this.store.moveToTrash(it.path); } catch {   }
        this.index.removeByPath(it.path);
        removed.conflict += it.ids.length;
        conflictDeleted.push(it.path);
      }

      for (const rel of scan.items.invalid) {
        try { this.store.moveToTrash(rel); } catch {   }
        this.index.removeByPath(rel);
        removed.invalid++;
      }

      const total = removed.superseded + removed.missing + removed.error + removed.conflict + removed.invalid;

      if (total) this.onEvent({ type: "cleanup", removed, skipped });
      return { ok: true, removed, skipped, counts: scan.counts, total, conflictPaths: conflictDeleted };
    });
  }

  reconcileProjectMetadata({ limitPerProject = 50 } = {}) {
    if (this.index.readOnly) return { healed: 0, skipped: "read-only" };


    const grouped = this.registry.regroup();
    const cfg = this.flat();
    const gitPreferred = cfg["classify.gitPreferred"] !== false;
    let healed = 0;
    let pruned = 0;


    const remoteHolders = new Map();
    for (const e of this.registry.list()) {
      for (const r of e.remotes || []) {
        const k = String(r || "").trim().toLowerCase();
        if (k) remoteHolders.set(k, (remoteHolders.get(k) || 0) + 1);
      }
    }
    for (const p of this.registry.list()) {
      const hadRemotes = (p.remotes || []).filter(Boolean);
      const hadPathsRaw = (p.localPaths || []).filter(Boolean);
      const manual = new Set((p.manualPaths || []).filter(Boolean));

      const hadPaths = hadPathsRaw.filter((x) => layout.isProjectDirCandidate(x));
      let rows = [];
      try {
        rows = this.index.db.prepare(
          "SELECT path FROM mem WHERE project = ? AND path IS NOT NULL ORDER BY created DESC LIMIT ?",
        ).all(String(p.slug).toLowerCase(), limitPerProject);
      } catch {
        continue;
      }
      const remotes = new Set(hadRemotes);
      const candidates = new Set();
      for (const r of rows) {
        const text = this.store.read(r.path);
        if (text == null) continue;
        let fm;
        try { fm = parseFrontmatter(text).fm || {}; } catch { continue; }
        if (fm.git) remotes.add(String(fm.git));
        if (fm.cwd) {
          const cwd = String(fm.cwd);
          candidates.add((gitPreferred && layout.findGitRoot(cwd)) || cwd);
        }
      }

      if (gitPreferred) {
        for (const dir of [...new Set([...hadPaths, ...candidates])]) {
          for (const d of layout.displayRemotesFor(dir)) remotes.add(d);
        }
      }
      const identity = { slug: p.slug, name: p.name, aliases: p.aliases || [], remotes: [...remotes] };
      const keep = (x) => manual.has(x) || layout.isPathForProject(x, identity);
      const finalPaths = [...new Set([...hadPaths.filter(keep), ...[...candidates].filter(keep)])];

      const identityRemotes = new Set();
      for (const dir of finalPaths) for (const d of layout.displayRemotesFor(dir)) identityRemotes.add(d);

      const hasOrigin = identityRemotes.size > 0
        || hadRemotes.some((r) => (remoteHolders.get(String(r).trim().toLowerCase()) || 0) > 1);
      const finalRemotes = hasOrigin ? [...remotes] : [];


      const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));


      let gitUrl = String(p.gitUrl || "").trim();
      if (!gitUrl && gitPreferred) {
        for (const dir of finalPaths) {
          const origin = layout.detectGitRemote(dir);
          if (origin && origin.url) { gitUrl = origin.url; break; }
        }
      }
      const sameGitUrl = gitUrl === String(p.gitUrl || "").trim();
      if (sameSet(finalRemotes, hadRemotes) && sameSet(finalPaths, hadPathsRaw) && sameGitUrl) continue;
      const prunedSomething = hadPathsRaw.some((x) => !finalPaths.includes(x)) || hadRemotes.some((x) => !finalRemotes.includes(x));
      this.registry.setMeta(p.slug, {
        remotes: finalRemotes,
        localPaths: finalPaths,
        manualPaths: [...manual],
        ...(gitUrl ? { gitUrl } : {}),
      });
      if (prunedSomething) pruned++;
      healed++;
    }


    const regrouped = this.registry.regroup();
    return { healed, pruned, grouped: grouped.changed + regrouped.changed };
  }

  projectAttachPath(slug, dir) {
    const entry = this.registry.get(slug);
    if (!entry) return { ok: false, message: "项目不存在" };
    const target = String(dir || "").trim();
    if (!target) return { ok: false, message: "未选择目录" };
    let st;
    try { st = fs.statSync(target); } catch { return { ok: false, message: "目录不存在或不可访问" }; }
    if (!st.isDirectory()) return { ok: false, message: "请选择目录而不是文件" };
    const cfg = this.flat();
    const gitPreferred = cfg["classify.gitPreferred"] !== false;
    const root = gitPreferred ? layout.findGitRoot(target) : null;

    const remotes = gitPreferred ? layout.displayRemotesFor(target) : [];
    const localPath = root || target;


    if (!layout.isProjectDirCandidate(localPath)) {
      return { ok: false, message: "该目录过浅（家目录或盘符根），不是项目根目录：请选择具体项目所在的文件夹" };
    }
    this.registry.upsert({
      slug: entry.slug,

      name: entry.name,
      remotes,
      gitUrl: gitPreferred ? ((layout.detectGitRemote(target) || {}).url || "") : "",
      localPaths: [localPath],

      manualPaths: [localPath],
    });

    this.registry.regroup();
    const after = this.registry.get(entry.slug) || entry;
    return {
      ok: true,
      project: after,
      isRepo: !!root,
      addedRemotes: remotes,
      localPath,

      noOrigin: !!root && remotes.length === 0,
    };
  }

  projects() {
    const db = this.index.db;
    const stats = db.prepare(`
      SELECT COALESCE(project, '') AS project, COUNT(*) AS count, MAX(created) AS latest,
             SUM(CASE WHEN layer = 'l2' THEN 1 ELSE 0 END) AS l2,
             GROUP_CONCAT(DISTINCT agent) AS agents
      FROM mem WHERE valid_to IS NULL OR valid_to > ?
      GROUP BY COALESCE(project, '')
    `).all(Date.now());
    const bySlug = new Map(stats.map((s) => [s.project, s]));
    const general = bySlug.get("") || { project: "", count: 0, latest: 0, l2: 0, agents: "" };
    const list = this.registry.list().map((p) => {
      const st = bySlug.get(p.slug) || { count: 0, latest: 0, l2: 0, agents: "" };
      return {
        slug: p.slug, name: p.name, remotes: p.remotes || [], aliases: p.aliases || [],

        gitUrl: p.gitUrl || "",
        localPaths: p.localPaths || [], origin: p.origin, updated: p.updated,
        count: st.count, l2: st.l2, latest: st.latest,
        agents: String(st.agents || "").split(",").filter(Boolean),
      };
    });
    return { projects: list, general: { count: general.count, latest: general.latest } };
  }

  projectDetail(slug) {
    const entry = this.registry.get(slug);
    const agents = this.index.db.prepare(
      "SELECT agent, COUNT(*) AS c FROM mem WHERE project = ? GROUP BY agent ORDER BY c DESC",
    ).all(slug);
    const daily = this.index.db.prepare(
      "SELECT path, COUNT(*) AS c FROM mem WHERE project = ? AND type = 'daily' GROUP BY path ORDER BY path DESC LIMIT 200",
    ).all(slug);
    return { project: entry, agents, files: daily };
  }

  async projectAssign(ids, slug) {
    if (this.index.readOnly) {
      return { ok: false, message: "索引库来自更新版本的 AgentHub，当前处于只读模式：请升级应用后再操作" };
    }
    return this.withWrite(async () => {

      const targetSlug = slug ? layout.sanitizeSlug(slug) : "";
      const target = slug
        ? this.registry.get(slug) || this.registry.upsert({
            slug: targetSlug,
            name: layout.repoNameFromSlug(targetSlug) || targetSlug,
            origin: "manual",
          })
        : null;
      const { moved } = this._assignRows(ids, target);

      if (target) this.registry.regroup();
      return { ok: true, moved };
    });
  }


  _assignRows(ids, target) {
    let moved = 0;
    for (const id of ids) {
      const row = this.index.getById(id);
      if (!row) continue;
      const newRel = this.store.canonicalRel(layout.memoryRelPath({
        slug: target ? target.slug : null, layer: row.layer, agent: row.agent,
        type: row.type, dateStr: isoDate(row.created), id: row.id,
      }));

      if (newRel === row.path) continue;
      const text = this.store.read(row.path);
      if (text == null) continue;
      const { fm, body } = parseFrontmatter(text);
      if (row.type === "daily" && row.anchor) {
        const parsed = parseDailySections(body);
        const sec = parsed.find((s) => s.id === row.anchor);
        if (!sec) continue;
        const rest = parsed.filter((s) => s.id !== row.anchor);
        rest.preamble = parsed.preamble;

        this.store.appendDaily(newRel, {
          agent: row.agent, project: target ? target.slug : "", projectName: target ? target.name : "", date: isoDate(row.created),
        }, sec, { backup: true });
        this.store.writeAtomic(row.path, renderDailyFile(fm, rest), { backup: true });
      } else {
        fm.project = target ? target.slug : "";
        fm.projectName = target ? target.name : "";
        this.store.writeStandalone(newRel, fm, body, { backup: true });
        this.store.moveToTrash(row.path);
      }
      this._afterMove(row.path, newRel);
      moved++;
    }
    return { moved };
  }

  async projectMerge(fromSlug, toSlug) {


    if (String(fromSlug).toLowerCase() === String(toSlug).toLowerCase()) return { ok: false, message: "不能把项目并入自身" };
    if (this.index.readOnly) {
      return { ok: false, message: "索引库来自更新版本的 AgentHub，当前处于只读模式：请升级应用后再操作" };
    }
    return this.withWrite(async () => {
      const target = this.registry.get(toSlug);
      if (!target) return { ok: false, message: "目标项目不存在" };
      const rows = this.index.db.prepare("SELECT id FROM mem WHERE project = ?").all(fromSlug);
      const r = await this.projectAssignSilent(rows.map((x) => x.id), toSlug);
      const from = this.registry.get(fromSlug);
      if (from) {
        const srcDir = this.store.abs(`projects/${fromSlug}`);
        const dstDir = this.store.abs(`projects/${toSlug}`);
        try {
          if (fs.existsSync(srcDir) && !fs.existsSync(dstDir)) {
            fs.renameSync(srcDir, dstDir);
          } else if (fs.existsSync(srcDir)) {

            const leftovers = [];
            const walk = (dir) => {
              for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, e.name);
                if (e.isDirectory()) walk(full);
                else if (e.isFile()) leftovers.push(path.relative(this.store.root, full).replace(/\\/g, "/"));
              }
            };
            walk(srcDir);
            for (const rel of leftovers) this.store.moveToTrash(rel);
            fs.rmSync(srcDir, { recursive: true, force: true });
          }
        } catch {   }
      }
      this.registry.remove(fromSlug);
      return { ok: true, moved: r.moved };
    });
  }

  async projectAssignSilent(ids, slug) {

    const target = this.registry.get(slug);
    if (!target) return { moved: 0 };
    return this._assignRows(ids, target);
  }


  _afterMove(oldRel, newRel) {
    const remain = this.store.read(oldRel);
    if (remain == null || !parseFrontmatter(remain).body.trim()) {
      this.index.removeByPath(oldRel);
      if (remain != null) this.store.moveToTrash(oldRel);
    } else {
      this.index.removeByPath(oldRel);
      this.reindexFile(oldRel);
    }
    this.index.removeByPath(newRel);
    this.reindexFile(newRel);
  }

  projectRename(slug, name, aliases) {
    const entry = this.registry.upsert({

      slug, name: name || slug, aliases: Array.isArray(aliases) ? aliases : [], nameManual: true,
    });

    this.registry.regroup();
    return { ok: true, project: this.registry.get(slug) || entry };
  }

  projectSuggestions() {
    return this.index.reviewList("pending", "classify").map((r) => ({ id: r.id, ...r.payload }));
  }

  confirmSuggestion(queueId, slug) {
    const item = this.index.db.prepare("SELECT * FROM review_queue WHERE id = ?").get(queueId);
    if (!item) return { ok: false, message: "待确认项不存在" };


    let payload;
    try {
      payload = JSON.parse(item.payload);
    } catch {
      return { ok: false, message: "待确认项数据损坏，无法解析" };
    }
    if (!payload || typeof payload !== "object") return { ok: false, message: "待确认项数据损坏，无法解析" };
    if (slug) {

      const name = layout.resolveWriteName(this.registry.get(slug), layout.repoNameFromSlug(String(slug)) || String(slug));
      this.registry.upsert({ slug, name, origin: "manual" });

      this.registry.regroup();
    }
    this.index.reviewResolve(queueId, slug ? `assign:${slug}` : "dismiss");
    return { ok: true, memoryId: payload.memoryId, slug: slug || null };
  }

  reindexFile(rel, legacyRows, opts = {}) {

    rel = this.store.canonicalRel(rel);


    if (!isIndexableRel(rel)) {
      this.index.removeByPath(rel);
      return { skipped: "out-of-scope" };
    }
    const text = this.store.read(rel);
    if (text == null) {
      this.index.removeByPath(rel);
      return { removed: true };
    }
    const cfg = this.flat();
    const { fm, body } = parseFrontmatter(text);
    const sections = parseDailySections(body);

    const fmProject = fm.project ? String(fm.project).toLowerCase() : null;
    if (!fm.id && !sections.length && !body.trim()) {

      this.index.removeByPath(rel);
      return { skipped: "empty" };
    }

    const oldById = opts.legacyReady ? (legacyRows || new Map()) : (legacyRows || new Map(
      this.index.db.prepare("SELECT id, pinned, starred, device, session, dup_index, ai_processed, created, hash, dedup_status, access_count, last_hit_at FROM mem WHERE path = ?").all(rel)
        .map((r) => [r.id, r])
    ));
    if (fm.type === "daily" || (!fm.id && sections.length)) {
      const rows = [];
      for (const sec of sections) {
        if (!sec.id) continue;
        const old = oldById.get(sec.id);
        const hash = contentHash({ title: sec.title, body: sec.body, tags: parseTagString(sec.meta.tags), level: cfg["dedup.l1.normalizeLevel"] });


        const dateTime = fm.date ? Date.parse(`${fm.date}T${sec.time || "00:00"}`) : NaN;
        rows.push({
          id: sec.id, path: rel, anchor: sec.id, type: "daily", layer: "l1",
          title: sec.title, summary: sec.body.slice(0, 240), tags: parseTagString(sec.meta.tags),
          project: fmProject, agent: fm.agent || "manual",
          created: Number.isFinite(dateTime) ? dateTime : (old && old.created) || (fm.created ? Date.parse(fm.created) || Date.now() : Date.now()),
          updated: Date.now(), importance: Number(sec.meta.importance) || 3,
          hash,
          size: Buffer.byteLength(sec.body, "utf8"),
          supersededBy: sec.meta.supersededBy || null,
          validTo: sec.meta.supersededBy ? Date.now() : null,
          device: (old && old.device) || null,
          session: sec.meta.session || (old && old.session) || null,
          pinned: old ? !!old.pinned : false,
          starred: old ? !!old.starred : false,
          dupIndex: old ? old.dup_index : 0,
          dedupStatus: old && old.hash === hash ? old.dedup_status : "pending",
          aiProcessed: old && old.hash === hash ? !!old.ai_processed : false,
          accessCount: old && old.access_count != null ? old.access_count : undefined,
          lastHitAt: old && old.last_hit_at != null ? old.last_hit_at : undefined,
          body: sec.body + "\n" + sec.title,
        });
      }

      if (opts.skipRemove && opts.skipTx) {
        for (const row of rows) this.index.upsertOne(row, cfg);
      } else {
        const own = !opts.skipTx;
        if (own) this.index.db.exec("BEGIN");
        try {
          if (!opts.skipRemove) this.index.removeByPath(rel);
          for (const row of rows) this.index.upsertOne(row, cfg);
          if (own) this.index.db.exec("COMMIT");
        } catch (e) {
          if (own) this.index.db.exec("ROLLBACK");
          throw e;
        }
      }
      return { sections: true, count: rows.length };
    }

    const pathSlug = ((rel.match(/^projects\/([^/]+)\//) || [])[1] || "").toLowerCase() || null;

    const glossarySlug = (rel.match(/^projects\/([^/]+)\/l2\/glossary\.md$/) || [])[1];
    const fmTitle = glossarySlug ? `术语表 · ${glossarySlug.split("--").pop()}` : fm.title;


    const rowId = fm.id || `file_${sha256(rel).slice(0, 12)}`;
    const old = oldById.get(rowId);

    const hash = contentHash({ title: fmTitle || "", body, tags: fm.tags, level: cfg["dedup.l1.normalizeLevel"] });

    const ownTx = !opts.skipTx;
    if (ownTx) this.index.db.exec("BEGIN");
    try {
      if (!opts.skipRemove) this.index.removeByPath(rel);
      this.index.upsertOne({
      id: rowId, path: rel, anchor: null, type: fm.type || "note", layer: fm.layer || "l1",
      title: fmTitle || firstLine(body) || path.basename(rel), summary: fm.summary || body.slice(0, 240),
      tags: fm.tags, project: fmProject || pathSlug, agent: fm.agent || "manual",
      device: fm.device || (old ? old.device : null),
      session: fm.session || (old ? old.session : null),
      created: fm.created ? Date.parse(fm.created) || Date.now() : Date.now(),
      updated: fm.updated ? Date.parse(fm.updated) || Date.now() : Date.now(),
      importance: fm.importance || 3,
      hash,
      size: Buffer.byteLength(body, "utf8"), validFrom: fm.validFrom ? Date.parse(fm.validFrom) : undefined,
      validTo: fm.validTo ? Date.parse(fm.validTo) : null, supersededBy: fm.supersededBy || null,
      refs: fm.refs,

      pinned: fm.pinned != null ? fm.pinned : (old ? old.pinned : false),
      starred: fm.starred != null ? fm.starred : (old ? old.starred : false),
      dupIndex: old ? old.dup_index : 0,
      dedupStatus: old ? (old.hash === hash ? old.dedup_status : "pending") : "pending",


      aiProcessed: old ? (old.hash === hash ? !!old.ai_processed : false) : false,
      accessCount: old && old.access_count != null ? old.access_count : undefined,
      lastHitAt: old && old.last_hit_at != null ? old.last_hit_at : undefined,
      body: body + "\n" + (fmTitle || ""),
      }, cfg);
      if (ownTx) this.index.db.exec("COMMIT");
    } catch (e) {
      if (ownTx) this.index.db.exec("ROLLBACK");
      throw e;
    }
    return { ok: true };
  }

  rebuildIndex(progress) {
    const t0 = Date.now();
    const files = this.store.walkMemoryFiles();
    const db = this.index.db;


    const legacyByPath = new Map();
    for (const r of db.prepare("SELECT id, path, pinned, starred, device, session, dup_index, ai_processed, created, hash, dedup_status, access_count, last_hit_at FROM mem").all()) {
      let bucket = legacyByPath.get(r.path);
      if (!bucket) legacyByPath.set(r.path, (bucket = new Map()));
      bucket.set(r.id, r);
    }
    db.exec("BEGIN");
    try { db.exec("DELETE FROM mem"); db.exec("DELETE FROM mem_link"); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }


    const hadTrigger = this.index.dropInsertTrigger();

    const failed = [];
    let done = 0;
    let bodyError = null;
    try {
      db.exec("BEGIN");
      try {

        this.store.withTrustedWalk(() => {
          for (const rel of files) {
            try {

              this.reindexFile(rel, legacyByPath.get(rel), { skipRemove: true, skipTx: true, legacyReady: true });
            } catch (e) {
              failed.push({ rel, message: String(e.message || e).slice(0, 160) });
            }
            done++;
            if (progress && done % 200 === 0) progress({ done, total: files.length });
          }
        });
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    } catch (e) {
      bodyError = e;
    } finally {

      if (hadTrigger) {
        try {
          if (!this.index.restoreInsertTrigger()) this.index.rebuildFts();
        } catch {
          try { this.index.rebuildFts(); } catch {   }
        }
      }
    }
    if (bodyError) throw bodyError;

    this.index.rebuildFts();
    const tookMs = Date.now() - t0;
    this.index.setMeta("lastBuildAt", String(Date.now()));
    return { files: files.length, failed, tookMs };
  }

  swapInRebuiltIndex(sidecarFile) {
    if (this.index.readOnly) throw new Error("索引库处于只读模式，无法换入");
    const db = this.index.db;
    const t0 = Date.now();

    const hadTrigger = this.index.dropInsertTrigger();
    db.exec(`ATTACH '${String(sidecarFile).replace(/'/g, "''")}' AS rebuilt`);
    try {
      db.exec("BEGIN");
      try {
        db.exec("DELETE FROM main.mem");
        db.exec("DELETE FROM main.mem_link");
        db.exec("INSERT INTO main.mem SELECT * FROM rebuilt.mem");
        db.exec("INSERT INTO main.mem_link SELECT * FROM rebuilt.mem_link");

        db.exec("INSERT INTO mem_fts(mem_fts) VALUES('delete-all')");
        db.exec("INSERT INTO mem_fts_w(mem_fts_w) VALUES('delete-all')");
        db.exec("INSERT INTO mem_fts(rowid, t_title, t_summary, t_body, t_tags) SELECT rowid, t_title, t_summary, t_body, t_tags FROM main.mem");
        db.exec("INSERT INTO mem_fts_w(rowid, w_title, t_summary, t_body, t_tags) SELECT rowid, w_title, t_summary, t_body, t_tags FROM main.mem");
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    } finally {
      try { db.exec("DETACH rebuilt"); } catch {   }
      if (hadTrigger) {
        try { this.index.restoreInsertTrigger(); } catch {   }
      }
    }
    this.index.setMeta("lastBuildAt", String(Date.now()));
    return { tookMs: Date.now() - t0 };
  }

  diagnose() {
    return this.search.diagnose(this.root, () => this.store.walkMemoryFiles());
  }

  pruneOrphans(onDisk) {
    if (this.index.readOnly) return 0;
    const files = onDisk instanceof Set ? onDisk : new Set(this.store.walkMemoryFiles());

    const folded = new Set([...files].map((p) => String(p).toLowerCase()));
    const paths = this.index.db.prepare("SELECT DISTINCT path FROM mem").all().map((r) => r.path);
    let pruned = 0;
    for (const rel of paths) {
      if (folded.has(String(rel).toLowerCase())) continue;
      this.index.removeByPath(rel);
      pruned++;
    }
    return pruned;
  }

  normalizeCase(onDisk) {
    if (this.index.readOnly) return 0;
    const files = onDisk instanceof Set ? onDisk : new Set(this.store.walkMemoryFiles());
    const byFold = new Map();
    for (const rel of files) byFold.set(String(rel).toLowerCase(), rel);

    const rows = this.index.db.prepare(
      "SELECT id, path, pinned, starred, device, session, dup_index, ai_processed, created, hash, dedup_status FROM mem",
    ).all();
    const groups = new Map();
    for (const r of rows) {
      const truePath = byFold.get(String(r.path).toLowerCase());
      if (!truePath) continue;
      const g = groups.get(truePath);
      if (g) g.push(r);
      else groups.set(truePath, [r]);
    }

    let fixed = 0;
    for (const [truePath, list] of groups) {
      if (!list.some((r) => r.path !== truePath)) continue;


      const hashes = new Set(list.map((r) => r.hash).filter(Boolean));
      const sameHash = hashes.size === 1 ? [...hashes][0] : null;
      const settled = list.map((r) => r.dedup_status).filter((s) => s && s !== "pending");
      const merged = {
        pinned: list.some((r) => !!r.pinned) ? 1 : 0,
        starred: list.some((r) => !!r.starred) ? 1 : 0,
        ai_processed: list.some((r) => !!r.ai_processed) ? 1 : 0,
        device: (list.find((r) => r.device) || {}).device || null,
        session: (list.find((r) => r.session) || {}).session || null,
        dup_index: Math.max(...list.map((r) => Number(r.dup_index) || 0)),
        created: Math.min(...list.map((r) => Number(r.created) || Date.now())),
        hash: sameHash,
        dedup_status: sameHash ? settled[0] || "pending" : "pending",
      };

      const legacy = new Map(list.map((r) => [r.id, merged]));


      for (const r of list) if (r.path !== truePath) this.index.removeByPath(r.path);
      try {
        this.reindexFile(truePath, legacy);
      } catch {
        continue;
      }
      fixed += list.length - 1;
    }

    const restRows = this.index.db.prepare("SELECT id, path, project FROM mem WHERE project IS NOT NULL").all();
    const pending = [];
    for (const r of restRows) {
      const foldedProject = String(r.project).toLowerCase();
      if (foldedProject !== r.project) pending.push([foldedProject, r.id, r.path]);
    }
    if (pending.length) {
      const foldProject = this.index.db.prepare("UPDATE mem SET project = ? WHERE id = ? AND path = ?");
      this.index.db.exec("BEGIN");
      try {
        for (const args of pending) foldProject.run(...args);
        this.index.db.exec("COMMIT");
      } catch (e) {
        this.index.db.exec("ROLLBACK");
        throw e;
      }
      fixed += pending.length;
    }

    this.registry.normalize();

    this.registry.regroup();
    return fixed;
  }

  vacuum() {
    const before = (() => { try { return fs.statSync(this.index.file).size; } catch { return 0; } })();
    this.index.db.exec("VACUUM");
    const after = (() => { try { return fs.statSync(this.index.file).size; } catch { return 0; } })();
    return { ok: true, before, after };
  }

  indexStatus() {
    const db = this.index.db;
    const counts = this.index.counts();

    let fts = -1;
    let ftsW = -1;
    try {
      fts = db.prepare("SELECT COUNT(*) AS c FROM mem_fts_docsize").get().c;
      ftsW = db.prepare("SELECT COUNT(*) AS c FROM mem_fts_w_docsize").get().c;
    } catch {   }
    const size = (() => { try { return fs.statSync(this.index.file).size; } catch { return 0; } })();
    const wal = (() => { try { return fs.statSync(this.index.file + "-wal").size; } catch { return 0; } })();
    return {
      rows: counts.total, fts, ftsW, consistent: counts.total === fts && counts.total === ftsW,
      projects: counts.projects, today: counts.today, pending: counts.pending,
      sizeBytes: size, walBytes: wal,
      lastBuildAt: Number(this.index.getMeta("lastBuildAt") || 0),
      lastScanAt: Number(this.index.getMeta("lastScanAt") || 0),
      rootDir: this.root,
    };
  }

  healthReport() {
    const db = this.index.db;
    const now = Date.now();
    const DAY = 86400000;
    const out = { generatedAt: now, zombies: { count: 0, samples: [] }, trend: [], byType: [], byProject: [], chains: [], trash: { count: 0, bytes: 0 } };

    try {
      const zombieSql = "SELECT id, title, project, created FROM mem WHERE (valid_to IS NULL OR valid_to > ?) AND created < ? AND (access_count = 0 OR access_count IS NULL) ORDER BY created DESC";
      out.zombies.samples = db.prepare(zombieSql + " LIMIT 10").all(now, now - 90 * DAY)
        .map((r) => ({ id: r.id, title: r.title, project: r.project, created: r.created }));
      out.zombies.count = db.prepare("SELECT COUNT(*) AS c FROM mem WHERE (valid_to IS NULL OR valid_to > ?) AND created < ? AND (access_count = 0 OR access_count IS NULL)").get(now, now - 90 * DAY).c;
    } catch {   }


    try {
      out.trend = db.prepare(`
        SELECT CAST((? - ts) / ? AS INTEGER) AS weeksAgo,
               COUNT(*) AS queries,
               AVG(hits) AS avgHits,
               SUM(CASE WHEN hits = 0 THEN 1 ELSE 0 END) AS emptyQueries
        FROM recall_log WHERE ts >= ? GROUP BY weeksAgo ORDER BY weeksAgo DESC
      `).all(now, 7 * DAY, now - 28 * DAY).map((r) => ({
        weeksAgo: r.weeksAgo,
        queries: r.queries,
        avgHits: Math.round((r.avgHits || 0) * 100) / 100,
        emptyQueries: r.emptyQueries,
      }));
    } catch {   }


    try {
      out.byType = db.prepare("SELECT type, COUNT(*) AS c FROM mem WHERE (valid_to IS NULL OR valid_to > ?) GROUP BY type ORDER BY c DESC").all(now)
        .map((r) => ({ type: r.type, count: r.c }));
      out.byProject = db.prepare("SELECT project, COUNT(*) AS c FROM mem WHERE (valid_to IS NULL OR valid_to > ?) AND project IS NOT NULL GROUP BY project ORDER BY c DESC LIMIT 5").all(now)
        .map((r) => ({ project: r.project, count: r.c }));
    } catch {   }

    try {
      const all = db.prepare("SELECT id, title, superseded_by FROM mem").all();
      const byId = new Map(all.map((r) => [r.id, r]));
      const heads = new Map();
      for (const r of all) if (r.superseded_by) heads.set(r.superseded_by, r);
      const chains = [];
      const seenHead = new Set();
      for (const row of all) {
        if (!row.superseded_by) continue;

        let head = row;
        let guard = 0;
        while (guard++ < 50) {
          const prev = heads.get(head.id);
          if (!prev) break;
          head = prev;
        }
        if (seenHead.has(head.id)) continue;
        seenHead.add(head.id);

        let len = 0, cur = head, guard2 = 0;
        const titles = [];
        while (cur && guard2++ < 50) { len++; titles.push(cur.title); cur = byId.get(cur.superseded_by); }
        if (len >= 2) chains.push({ head: head.title, length: len, titles: titles.slice(0, 5) });
      }
      chains.sort((a, b) => b.length - a.length);
      out.chains = chains.slice(0, 5);
    } catch {   }


    try {
      const trash = this.store.listTrash();
      out.trash = { count: trash.length, bytes: trash.reduce((s, t) => s + (t.size || 0), 0) };
    } catch {   }

    return out;
  }

  stats() {
    const counts = this.index.counts();
    const devices = this.index.beats();
    const dayStart = startOfToday();
    const yesterday = this.index.db.prepare(
      "SELECT COUNT(*) AS c FROM mem WHERE created >= ? AND created < ?",
    ).get(dayStart - 86400000, dayStart).c;
    const l2 = this.index.db.prepare("SELECT COUNT(*) AS c FROM mem WHERE layer = 'l2'").get().c;
    const llm = this.index.llmUsageToday();
    return {
      total: counts.total, projects: counts.projects, today: counts.today, yesterday,
      pending: counts.pending, l2, agents: devices.length, indexBytes: counts.sizeOnDisk,
      pendingWarnThreshold: Number(this.flat()["dedup.pendingWarnThreshold"] || 50),
      llmToday: llm.tokens, llmCalls: llm.calls,
    };
  }

  coreMemory(opts = {}) {
    const cfg = this.flat();
    const maxTokens = cfg["agents.coreMaxTokens"] || 800;
    const parts = [];
    const profileFiles = ["persona", "preferences", "tech", "habits"];
    for (const name of profileFiles) {
      const text = this.store.read(`profile/${name}.md`);
      if (text) parts.push(parseFrontmatter(text).body.trim());
    }
    const project = opts.project || null;
    const rows = project
      ? this.index.db.prepare(`
          SELECT title, summary FROM mem
          WHERE layer = 'l2' AND project = ? AND (valid_to IS NULL OR valid_to > ?)
          ORDER BY importance DESC, created DESC LIMIT 12
        `).all(project, Date.now())
      : this.index.db.prepare(`
          SELECT project, title, summary FROM mem
          WHERE layer = 'l2' AND (valid_to IS NULL OR valid_to > ?)
          ORDER BY importance DESC, created DESC LIMIT 12
        `).all(Date.now());
    const lines = parts.filter(Boolean);
    if (rows.length) {
      lines.push("## 关键结论");
      for (const r of rows) lines.push(`- ${r.title}：${r.summary || ""}`.slice(0, 200));
    }
    const text = lines.join("\n").trim() || "（尚未生成画像与深层记忆，可先积累 L1 记忆后蒸馏）";
    return { text: truncateByTokens(text, maxTokens), tokens: estimateTokens(text) };
  }


  digestText(maxLinesOverride) {
    const cfg = this.flat();
    const maxLines = Number(maxLinesOverride) > 0 ? Number(maxLinesOverride) : (cfg["agents.digestMaxLines"] || 200);
    const { rows, counts } = this.digest(maxLines);
    const byProject = new Map();
    for (const c of counts) byProject.set(c.p || "(general)", c);
    const total = counts.reduce((s, c) => s + c.c, 0);
    const lines = [`# 记忆索引摘要`, `共 ${counts.length} 个项目 / ${total} 条记忆`, ""];
    const grouped = new Map();
    for (const r of rows) {
      const key = r.project || "(general)";
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(r);
    }
    let shownProjects = 0;
    for (const [slug, items] of grouped) {
      if (lines.length >= maxLines - 2) {

        lines.push(`…还有 ${grouped.size - shownProjects} 个项目未展示`);
        break;
      }
      const c = byProject.get(slug) || { c: items.length, latest: 0 };
      lines.push(`## ${slug}（${c.c} 条，最近 ${isoDate(c.latest || Date.now())}）`);
      for (const it of items) {
        lines.push(`- ${it.title} — ${(it.summary || "").slice(0, 60)}（${isoDate(it.created)}）`);
      }
      shownProjects++;
    }
    const text = lines.slice(0, maxLines).join("\n");
    return { text, lines: Math.min(lines.length, maxLines), tokens: estimateTokens(text) };
  }

  searchForAgent(args, agent) {
    const cfg = this.flat();
    const maxTokens = cfg["agents.searchMaxTokens"] || 1200;
    const res = this.search.search(args.query, {
      project: args.project || null,
      agent: args.agent || null,
      layer: args.layer || null,
      type: args.type || null,
      tag: args.tag || null,
      starred: !!args.starred,
      pinned: !!args.pinned,
      limit: args.limit || cfg["search.finalTopK"] || 8,
      includeSuperseded: !!args.includeSuperseded,
    }, cfg);
    const lines = [`检索「${args.query}」命中 ${res.total} 条，返回 ${res.results.length} 条（${res.tookMs}ms）`];
    for (const r of res.results) {
      let staleNotice = "";
      let staleDetail = "";
      try {
        const full = this.getById(r.id);
        const fresh = this._checkFreshness(full);
        if (fresh.isStale) {
          staleNotice = " ⚠️[关联代码已更新可能过时]";
          staleDetail = `    ⚠️ 时效预警：关联文件 ${fresh.staleFiles.join(", ")}，当前代码可能已演进，请以磁盘最新代码为准！`;
        }
      } catch {   }
      lines.push(`[${r.score}] ${r.title}${r.superseded ? "（已失效）" : ""}${staleNotice}`);
      lines.push(`    ${(r.summary || "").slice(0, 120)}`);
      if (staleDetail) {
        lines.push(staleDetail);
      }
      lines.push(`    id=${r.id} project=${r.project || "-"} agent=${r.agent} date=${isoDate(r.created)}`);
    }
    const text = truncateByTokens(lines.join("\n"), maxTokens);
    return { text, count: res.results.length, total: res.total, tookMs: res.tookMs, ids: res.results.map((r) => r.id) };
  }

  getMany(ids, maxChars) {
    const out = [];
    let used = 0;
    for (const id of Array.isArray(ids) ? ids.slice(0, 10) : []) {
      const m = this.getById(id);
      if (!m) { out.push({ id, missing: true }); continue; }
      let fresh = { isStale: false, staleFiles: [] };
      try { fresh = this._checkFreshness(m); } catch {   }
      let rawBody = m.body;
      if (fresh.isStale) {
        rawBody = `> ⚠️【时效警示】本记忆关联的代码文件在此记录后已被外部修改（${fresh.staleFiles.join(", ")}）。当前代码可能已演进，本条仅作为历史参考，严禁根据此条旧记忆回退或覆盖现有代码！\n\n${rawBody}`;
      }
      const remaining = Math.max(400, (maxChars || MAX_BODY_DEFAULT) - used);
      const body = rawBody.length > remaining ? rawBody.slice(0, remaining) + "\n…（已截断）" : rawBody;
      used += body.length;
      out.push({
        id: m.id, title: m.title, project: m.project, agent: m.agent, layer: m.layer,
        created: m.created, tags: m.tags, body, truncated: body.length < rawBody.length,
        path: `${m.path}${m.anchor ? "#" + m.anchor : ""}`,
        stale: fresh.isStale,
        staleFiles: fresh.staleFiles,
      });
    }
    const primary = out.find((x) => !x.missing);
    let related = [];
    if (primary) related = this.relatedTo(primary.id, 3);
    return { items: out, related };
  }

  relatedTo(id, limit) {
    const db = this.index.db;
    const rows = db.prepare(`
      SELECT DISTINCT m.id, m.title, m.summary FROM mem_link l
      JOIN mem m ON (m.id = CASE WHEN l.src = ? THEN l.dst ELSE l.src END)
      WHERE (l.src = ? OR l.dst = ?) AND m.id != ? AND (m.valid_to IS NULL OR m.valid_to > ?)
      LIMIT ?
    `).all(id, id, id, id, Date.now(), limit || 3);
    if (rows.length) return rows;
    const self = this.index.getById(id);
    if (!self) return [];
    return db.prepare(`
      SELECT id, title, summary FROM mem
      WHERE project = ? AND id != ? AND (valid_to IS NULL OR valid_to > ?)
      ORDER BY created DESC LIMIT ?
    `).all(self.project, id, Date.now(), limit || 3);
  }

  timelineFor(args) {
    if (args.id) {
      const chain = this.timeline(args.id);
      return { chain, text: renderTimeline(chain) };
    }
    const res = this.search.search(args.topic || "", { limit: 5 }, this.flat());
    const chains = res.results.filter((r) => r.superseded || r.importance >= 3).slice(0, 3)
      .map((r) => ({ root: r.id, chain: this.timeline(r.id) }))
      .filter((x) => x.chain.length > 1);
    return { chains, text: chains.map((c) => renderTimeline(c.chain)).join("\n\n") || "（未发现演化链）" };
  }

  async writeFromAgent(args, agent) {
    if (this.flat()["privacy.pause"]) {
      return { ok: false, message: "记忆中枢处于隐私模式，写入被暂停" };
    }
    const r = await this.writeMemory({
      title: args.title,
      body: args.content || args.body || "",
      type: args.type || "daily",
      project: args.project,
      agent: agent || "unknown",
      tags: args.tags,
      importance: args.importance,
      files: args.files,
      supersedes: args.supersedes,
      cwd: args.cwd,
      session: args.session,
    });
    if (!r.ok) throw new Error(r.message || "写入失败");
    return {
      ok: true, id: r.id, path: r.path,
      superseded: r.superseded || [],
      noop: !!r.noop,
      note: r.noop ? "内容与已有记忆完全相同，未重复写入" : "已写入摘要索引，正文按需用 memory_get 精读",
      redacted: r.redacted || [],
    };
  }

  statusForAgent() {
    const s = this.indexStatus();


    let health = null;
    try {
      const h = this.healthReport();
      health = {
        zombies: h.zombies.count,
        trash: h.trash.count,
        maxChain: h.chains.length ? h.chains[0].length : 0,
        recentQueries: h.trend.reduce((sum, t) => sum + t.queries, 0),
      };
    } catch {   }
    return {
      ok: true,
      root: s.rootDir,
      memories: s.rows,
      indexConsistent: s.consistent,
      projects: s.projects,
      today: s.today,
      pendingReview: s.pending,
      health,
    };
  }
}

const MAX_BODY_DEFAULT = 6000;

function renderTimeline(chain) {
  if (!chain || !chain.length) return "（无演化记录）";
  return chain.map((n, i) => {
    const arrow = i ? "  ↑ 被取代于 " : "";
    const state = n.supersededBy ? "（已失效）" : "（当前有效）";
    return `${arrow}${n.id} ${n.title}${state}${n.validTo ? " · 失效于 " + isoDate(n.validTo) : ""}`;
  }).join("\n");
}

function truncateByTokens(text, maxTokens) {
  if (estimateTokens(text) <= maxTokens) return text;

  const budgetChars = Math.max(200, Math.floor(maxTokens / 0.7));
  return text.slice(0, budgetChars) + "\n…（超出 token 上限已截断）";
}

function firstLine(text) {
  return String(text || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "";
}

function buildSummary(body, title) {
  const clean = String(body || "").replace(/[#>*`\[\]]/g, "").replace(/\s+/g, " ").trim();
  if (!clean) return title;
  return clean.length <= 120 ? clean : clean.slice(0, 118) + "…";
}

function normalizeTags(input) {
  if (!input) return [];
  const arr = Array.isArray(input) ? input : String(input).split(/[,，\s]+/);
  const out = [];
  for (const t of arr) {
    const s = String(t).replace(/^#/, "").trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 12);
}

function parseTagString(s) {
  if (!s) return [];
  return String(s).split(/[,，]\s*/).map((x) => x.trim()).filter(Boolean);
}


function clampTime(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n < 946684800000) return 0;
  if (n > Date.now() + 86400000) return 0;
  return Math.round(n);
}


function truncateUtf8(text, maxBytes) {
  const buf = Buffer.from(String(text), "utf8");
  if (buf.length <= maxBytes) return String(text);
  const sliced = buf.slice(0, maxBytes);
  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(sliced);
  return decoded.endsWith("\uFFFD") ? decoded.slice(0, -1) : decoded;
}

function clampInt(v, min, max, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function isoDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function hhmm(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function parseFileAnchor(item) {
  const s = String(item || "");
  const m = /^(.+)@(\d+)$/.exec(s);
  return m ? { file: m[1], mtime: Number(m[2]) } : { file: s, mtime: 0 };
}

module.exports = { MemoryService, normalizeTags, buildSummary, isoDate };
