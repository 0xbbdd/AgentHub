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

const { probeSource, detectSource, pickParser } = require("./parsers.cjs");
const { contentHash } = require("../store.cjs");
const { writeJsonAtomic } = require("../config.cjs");
const { detect: detectSensitive } = require("../redact.cjs");

const { SCHEMA } = require("../config-schema.cjs");


const DEFAULT_SOURCES = (SCHEMA["import.sources"] && Array.isArray(SCHEMA["import.sources"].def))
  ? SCHEMA["import.sources"].def.map((s) => ({ ...s }))
  : [];


const SOURCE_KINDS = ["sqlite", "jsonl", "dsh", "md", "json", "trae", "antigravity"];

function mergeSources(configured, defaults) {
  const list = Array.isArray(configured) ? configured.slice() : [];
  const ids = new Set(list.map((s) => String(s.id || "")));
  for (const d of defaults) {
    if (ids.has(d.id)) continue;
    list.push({ ...d });
    ids.add(d.id);
  }


  return list.filter((s) => !(s.id === "trae-solo" && s.kind === "sqlite"));
}

class ImportEngine {
  constructor(opts) {
    this.service = opts.service;
    this.rootDir = opts.rootDir;
    this.getConfig = opts.getConfig;
    this.emit = opts.emit || (() => {});
    this.expandPath = opts.expandPath || ((p) => p);
    this.memCfg = opts.memCfg;
    this.dir = path.join(opts.rootDir, "_import");
    this.cursorFile = path.join(this.dir, "cursors.json");
    this.running = false;
    this.cancelFlag = false;
    this.state = { phase: "idle", done: 0, total: 0, created: 0, merged: 0, skipped: 0, sensitive: 0, startedAt: 0 };
  }

  _loadCursors() {
    try {
      return JSON.parse(fs.readFileSync(this.cursorFile, "utf8"));
    } catch {
      return {};
    }
  }

  _saveCursors(cursors) {

    writeJsonAtomic(this.cursorFile, cursors);
  }

  sources() {
    const cfg = this.getConfig();
    const configured = cfg["import.sources"];
    const list = Array.isArray(configured) && configured.length ? mergeSources(configured, DEFAULT_SOURCES) : DEFAULT_SOURCES;
    return list.map((s) => ({ ...s, path: s.path ? this.expandPath(s.path) : "" }));
  }


  saveSources(list) {
    if (!Array.isArray(list)) return { ok: false, message: "来源清单必须是数组" };
    const cleaned = list.map((s, i) => ({
      id: String(s.id || `src-${i + 1}`),
      name: String(s.name || s.id || `来源 ${i + 1}`),
      kind: SOURCE_KINDS.includes(s.kind) ? s.kind : "md",
      path: String(s.path || ""),
      enabled: s.enabled !== false,
      priority: Number(s.priority) || i + 1,
      table: s.table || "",
    }));
    if (this.memCfg) {


      const r = this.memCfg.set({ "import.sources": cleaned }, { local: true });
      if (r && r.ok === false) return { ok: false, message: (r.errors || []).join("；") || "来源清单写入失败", errors: r.errors };
    }
    return { ok: true, sources: cleaned };
  }


  scan() {
    const cursors = this._loadCursors();
    const out = this.sources().map((s) => {
      const probe = probeSource(s);
      const cursor = cursors[s.id] || null;
      return {
        ...probe,
        enabled: s.enabled !== false,
        cursor,
        estimate: this._estimateIncrement(s, cursor),
      };
    });
    return { sources: out, importDir: this.dir };
  }

  _estimateIncrement(source, cursor) {
    if (!source.path || !fs.existsSync(source.path)) return "";
    if (source.kind === "sqlite" && cursor && cursor.lastId) {
      try {
        const d = detectSource(source);
        const tbl = d.suggested;
        if (!tbl) return `上次已导入至 ${cursor.table || ""} id=${cursor.lastId}，本次按增量续读`;
        return `上次已导入至 ${cursor.table || ""} id=${cursor.lastId}（表内现有 ${tbl.count} 行）`;
      } catch {
        return "";
      }
    }
    if (source.kind === "jsonl" && cursor && cursor.files) {
      const total = Object.values(cursor.files).reduce((a, b) => a + Number(b || 0), 0);
      return `已读字节水位合计 ${(total / 1024).toFixed(0)} KB，本次按增量续读`;
    }
    if (source.kind === "dsh" && cursor && cursor.files) {
      const n = Object.keys(cursor.files).length;
      return n ? `已记录 ${n} 份 DSH 会话流水，本次按新增事件续读` : "暂无读取水位，本次全量扫描";
    }
    if (source.kind === "md" && cursor && cursor.files) {
      return `已记录 ${Object.keys(cursor.files).length} 个文件的 mtime，本次只读变更文件`;
    }

    if (source.kind === "trae" && cursor && cursor.files) {
      const parts = Object.entries(cursor.files).map(([app, c]) => `${app} 已读到 id=${Number((c || {}).lastId) || 0}`);
      return parts.length ? `${parts.join(" · ")}，本次按增量续读` : "暂无读取水位，本次全量扫描";
    }

    if (source.kind === "antigravity" && cursor && cursor.files) {
      const n = Object.keys(cursor.files).length;
      return n ? `已记录 ${n} 份会话日志的读取水位，本次只读新增内容` : "暂无读取水位，本次全量扫描";
    }
    return "首次导入，将全量扫描";
  }

  async preview(opts = {}) {
    const cfg = this.getConfig();
    const sources = this.sources().filter((s) => s.enabled !== false && (!opts.sourceIds || opts.sourceIds.includes(s.id)));
    const rules = { md: { observationMarkers: cfg["import.md.observationMarkers"] !== false, extractTags: cfg["import.md.extractTags"] !== false, extractWikiLinks: false }, ...(opts.rules || {}) };
    const limit = Number(opts.limit || 5000);
    const maxBatchBytes = Number(cfg["import.maxBatchBytes"] || 104857600);
    const dryRunState = { samples: [], groups: new Map(), wouldCreate: 0, wouldMerge: 0, skipDuplicate: 0, classifyFailed: 0, sensitive: 0, bytes: 0 };

    for (const source of sources) {
      if (this.cancelFlag) break;
      if (!source.path || !fs.existsSync(source.path)) continue;
      const parser = pickParser(source);
      let parsed = 0;
      const onItem = (item) => {
        parsed++;
        if (parsed > limit) return;
        const verdict = this._dryRunVerdict(item, cfg);
        if (verdict === "sensitive") dryRunState.sensitive++;
        else if (verdict === "duplicate") dryRunState.skipDuplicate++;
        else if (verdict === "merge") dryRunState.wouldMerge++;
        else dryRunState.wouldCreate++;
        const project = item.project || "(未归类)";
        const g = dryRunState.groups.get(project) || { project, count: 0, source: source.id };
        g.count++;
        dryRunState.groups.set(project, g);
        dryRunState.bytes += Buffer.byteLength(String(item.body || ""), "utf8");
        if (dryRunState.samples.length < 5) {
          dryRunState.samples.push({ title: item.title, created: item.created, source: source.id, project: item.project || "" });
        }
      };


      let cursor = this._loadCursors()[source.id];
      try {
        let rounds = 0;
        while (rounds++ < 60) {
          const r = parser.parse(source, cursor, { ...cfg, batchSize: 2000, md: rules.md, maxChunkBytes: Math.min(maxBatchBytes, 8 * 1024 * 1024), maxFiles: 300 }, onItem);
          if (!r || !r.more || this.cancelFlag || parsed > limit || !r.nextCursor) break;
          cursor = r.nextCursor;
        }
      } catch {

      }
    }

    this._lastPreviewAt = Date.now();
    return {
      ok: true,
      sources: sources.map((s) => s.id),
      wouldCreate: dryRunState.wouldCreate,
      wouldMerge: dryRunState.wouldMerge,
      skipDuplicate: dryRunState.skipDuplicate,
      classifyFailed: dryRunState.groups.get("(未归类)")?.count || 0,
      sensitive: dryRunState.sensitive,
      estimatedBytes: dryRunState.bytes,
      estimatedTokens: estimateBytesAsTokens(dryRunState.bytes),
      groups: [...dryRunState.groups.values()].sort((a, b) => b.count - a.count),
      samples: dryRunState.samples,
      note: "干跑未写入任何文件；确认后再执行导入",
    };
  }

  _dryRunVerdict(item, cfg, seen) {
    if (cfg["import.sensitiveSkip"] !== false) {
      const hits = detectSensitive(`${item.title}\n${item.body}`, cfg["privacy.redactRules"]);
      if (hits.length) return "sensitive";
    }

    const hash = contentHash({ title: item.title, body: item.body, tags: item.tags || [], level: cfg["dedup.l1.normalizeLevel"] });
    if (seen) {
      if (seen.has(hash)) return "duplicate";
      seen.add(hash);
    }
    if (this.service.index.findByHashActive(hash)) return "duplicate";
    const sameSession = item.session ? this.service.index.findBySessionTitle(item.session, item.title) : null;
    return sameSession ? "merge" : "create";
  }

  progress() {
    return { ...this.state, running: this.running };
  }

  cancel() {
    if (!this.running) return { ok: false, message: "没有正在进行的导入" };
    this.cancelFlag = true;
    return { ok: true };
  }

  async apply(opts = {}) {
    if (this.running) return { ok: false, message: "导入已在进行中" };
    const cfg = this.getConfig();
    const sources = this.sources().filter((s) => s.enabled !== false && (!opts.sourceIds || opts.sourceIds.includes(s.id)));

    if (cfg["import.dryRunFirst"] !== false && !opts.confirmed) {
      const fresh = this._lastPreviewAt && Date.now() - this._lastPreviewAt < 10 * 60000;
      if (!fresh) {
        return { ok: false, message: "按设置需先「干跑预览」再导入（有效期 10 分钟）；请再点一次「干跑预览」刷新有效期", needPreview: true };
      }
    }
    const batchSize = Math.max(20, Math.min(Number(cfg["import.batchSize"] || 1000), 2000));
    const cursors = this._loadCursors();
    this.running = true;
    this.cancelFlag = false;
    this.state = { phase: "scan", done: 0, total: 0, created: 0, merged: 0, skipped: 0, sensitive: 0, startedAt: Date.now() };
    this.emit({ type: "import", phase: "scan", detail: "开始导入扫描" });

    const stats = { created: 0, merged: 0, skipped: 0, sensitive: 0, failed: 0 };
    const queued = [];
    let chain = Promise.resolve();
    const seenHashes = new Set();
    let flushFailed = false;

    const importWriteOpts = { silent: true, forceDedup: true, skipHooks: true, noBackup: true };
    const flush = async () => {
      if (!queued.length) return;
      const batch = queued.splice(0, batchSize);
      try {
        await this.service.withWriteBatch(async () => {
          for (const item of batch) {
            try {
              const r = await this.service.writeMemory({
                title: item.title,
                body: item.body,
                type: item.type || "daily",
                layer: "l1",
                project: item.project || undefined,
                cwd: item.cwd || undefined,

                agent: item.sourceAgent || "import",
                tags: item.tags || [],
                importance: item.importance || 3,
                session: item.session || "",
                refs: item.refs || [],
                createdAt: item.created || 0,
                allowDuplicate: false,
              }, importWriteOpts);
              if (r.noop) stats.skipped++;
              else stats.created++;
            } catch {
              stats.failed++;
            }
          }
        });
      } catch (e) {

        flushFailed = true;
        stats.failed += batch.length;
        this.state.done += batch.length;
        this.emit({ type: "import", phase: "commit", detail: `批次落盘失败：${String(e.message || e)}`, ...stats });
        return;
      }
      this.state.done += batch.length;
      this.state.created = stats.created;
      this.state.merged = stats.merged;
      this.state.skipped = stats.skipped;
      this.emit({ type: "import", phase: "commit", done: this.state.done, total: this.state.total, ...stats });
    };

    try {
      for (const source of sources) {
        if (this.cancelFlag) break;
        if (!source.path || !fs.existsSync(source.path)) continue;

        flushFailed = false;
        const parser = pickParser(source);


        const cursorBefore = cursors[source.id] ? JSON.parse(JSON.stringify(cursors[source.id])) : undefined;
        this.state.phase = "preview";
        this.emit({ type: "import", phase: "preview", detail: `解析来源：${source.name}` });

        const parseInto = (sourceObj) => parser.parse(sourceObj, cursors[source.id], {
          ...cfg,
          batchSize: 2000,
          md: { observationMarkers: cfg["import.md.observationMarkers"] !== false, extractTags: cfg["import.md.extractTags"] !== false, extractWikiLinks: false },
          pathReverse: cfg["classify.pathReverse"] !== false,
          maxChunkBytes: Math.min(Number(cfg["import.maxBatchBytes"] || 104857600), 8 * 1024 * 1024),
          maxFiles: 300,
        }, (item) => {
          if (this.cancelFlag) return;
          const verdict = this._dryRunVerdict(item, cfg, seenHashes);
          if (verdict === "sensitive") {
            stats.sensitive++;
            return;
          }
          if (verdict === "duplicate") {
            stats.skipped++;
            return;
          }
          if (verdict === "merge") stats.merged++;
          if (this.cancelFlag) return;
          item.sourceAgent = source.id.split("-")[0];
          queued.push(item);
          this.state.total++;
          if (queued.length >= batchSize * 2) {

            chain = chain.then(() => flush()).catch(() => {});
          }
        });
        let res;
        try {

          res = parseInto(source);
          let rounds = 0;
          while (res && res.more && !this.cancelFlag && rounds++ < 60) {
            cursors[source.id] = res.nextCursor;
            res = parseInto(source);
          }
        } catch (e) {
          stats.failed++;
          this.emit({ type: "import", phase: "commit", detail: `来源「${source.name}」解析失败：${String(e.message || e)}`, ...stats });
          continue;
        }
        if (res && res.note && !res.items) {

          stats.failed++;
          this.emit({ type: "import", phase: "commit", detail: `来源「${source.name}」未读到内容：${res.note}`, ...stats });
          continue;
        }
        await chain;
        while (queued.length) await flush();


        if (flushFailed) {
          if (cursorBefore === undefined) delete cursors[source.id];
          else cursors[source.id] = cursorBefore;
          this.emit({ type: "import", phase: "commit", detail: `来源「${source.name}」存在整批落盘失败，本次不推进游标，下次导入将重读该来源`, ...stats });
        }
        if (res && res.nextCursor && !this.cancelFlag && !flushFailed) {
          cursors[source.id] = res.nextCursor;
          cursors[source.id].source = source.kind || "file";
          cursors[source.id].seeded = true;
          this._saveCursors(cursors);
        }
      }
      await chain;
      while (queued.length) await flush();
      this.state.phase = "verify";
      this.emit({ type: "import", phase: "verify", detail: "校验写入结果" });
      const verify = this.verify();
      this.state.phase = "done";
      this.running = false;
      const report = this._writeReport(stats, verify);
      this.emit({ type: "import", phase: "done", ...stats, report });
      return { ok: true, ...stats, report, verify, cancelled: this.cancelFlag };
    } catch (e) {

      try {
        await chain;
        await flush();
      } catch {   }
      this.running = false;
      this.emit({ type: "import", phase: "error", detail: String(e.message || e) });
      return { ok: false, message: String(e.message || e), ...stats };
    }
  }


  verify() {
    const svc = this.service;
    const files = svc.store.walkMemoryFiles();
    const fileSet = new Set(files);
    const indexed = svc.index.db.prepare("SELECT COUNT(*) AS c FROM mem").get().c;
    const sample = svc.index.db.prepare("SELECT id, path, hash FROM mem ORDER BY RANDOM() LIMIT 20").all();
    let sampleOk = 0;
    for (const s of sample) {
      const text = svc.store.read(s.path);
      if (text != null) sampleOk++;
    }

    const orphan = svc.index.db.prepare("SELECT path FROM mem").all().filter((r) => !fileSet.has(r.path)).length;
    return {
      files: files.length,
      indexed,
      coverage: indexed ? Math.round(((indexed - orphan) / indexed) * 1000) / 10 : 100,
      sampleRead: `${sampleOk}/${sample.length}`,
      orphan,
      ftsConsistent: svc.indexStatus().consistent,
    };
  }

  _writeReport(stats, verify) {
    const dir = this.dir;
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(dir, `report-${stamp}.md`);
    const lines = [
      `# 导入报告 · ${new Date().toLocaleString("zh-CN")}`,
      "",
      `新建 ${stats.created} 条 · 合并 ${stats.merged} 条 · 跳过重复 ${stats.skipped} 条`,
      `敏感跳过 ${stats.sensitive} 条 · 失败 ${stats.failed} 条`,
      "",
      "## 校验",
      `- 文件数 ${verify.files} · 索引行 ${verify.indexed} · 覆盖率 ${verify.coverage}%`,
      `- 抽样回读 ${verify.sampleRead}`,
      `- 孤儿索引行 ${verify.orphan}`,
      `- FTS 一致 ${verify.ftsConsistent ? "是" : "否（已自动重建）"}`,
    ];
    fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");

    try {
      const all = fs.readdirSync(dir).filter((f) => f.startsWith("report-")).sort().reverse();
      for (const stale of all.slice(50)) fs.rmSync(path.join(dir, stale), { force: true });
    } catch {   }
    return file;
  }

  report() {
    const files = fs.existsSync(this.dir) ? fs.readdirSync(this.dir).filter((f) => f.startsWith("report-")).sort().reverse() : [];
    if (!files.length) return { ok: true, files: [], content: "" };
    const latest = path.join(this.dir, files[0]);
    return { ok: true, files, content: fs.readFileSync(latest, "utf8") };
  }

  cursors() {
    return { ok: true, cursors: this._loadCursors(), file: this.cursorFile };
  }

  resetCursor(id) {
    const cursors = this._loadCursors();
    if (id) delete cursors[id];
    else for (const k of Object.keys(cursors)) delete cursors[k];
    this._saveCursors(cursors);
    return { ok: true, cursors };
  }


  mapSave(sourceId, mapping) {
    const list = this.sources();
    const entry = list.find((s) => s.id === sourceId);
    if (!entry) return { ok: false, message: "来源不存在" };
    if (mapping && mapping.table) entry.table = String(mapping.table);
    return this.saveSources(list);
  }
}


function estimateBytesAsTokens(bytes) {
  return Math.round(Number(bytes || 0) / 3);
}

module.exports = { ImportEngine, DEFAULT_SOURCES };
