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

const { andQuery, phraseQuery, tokenizeList } = require("./tokenizer.cjs");

function loadSynonyms(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}


function expandQuery(tokens, synonyms, rawQuery) {
  const synSets = Object.entries(synonyms || {}).map(([key, list]) => {
    const words = [key, ...(Array.isArray(list) ? list : [])].map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    return words;
  });
  const lowerQuery = String(rawQuery || "").toLowerCase();
  const matchedMultiGroups = [];
  const consumedTokenIdx = new Set();

  for (const words of synSets) {
    for (const w of words) {
      const wToks = tokenizeList(w);
      if (wToks.length < 2) continue;
      if (!lowerQuery.includes(w)) continue;
      const hitIndices = [];
      let okAll = true;
      for (const wt of wToks) {
        const idx = tokens.findIndex((tk, i) => !consumedTokenIdx.has(i) && tk.toLowerCase() === wt);
        if (idx < 0) { okAll = false; break; }
        hitIndices.push(idx);
      }
      if (okAll) {
        for (const i of hitIndices) consumedTokenIdx.add(i);
        matchedMultiGroups.push([...new Set(words)]);
        break;
      }
    }
  }
  const groups = [...matchedMultiGroups];
  for (let i = 0; i < tokens.length; i++) {
    if (consumedTokenIdx.has(i)) continue;
    const t = tokens[i];
    const group = new Set([t]);
    const tl = t.toLowerCase();
    for (const words of synSets) {
      if (words.includes(tl)) for (const w of words) group.add(w);
    }
    groups.push([...group]);
  }
  return groups;
}

class MemorySearch {
  constructor(index, rootDir) {
    this.index = index;
    this.synonymsFile = path.join(rootDir, "index", "synonyms.json");
  }


  search(query, opts = {}, cfg = {}) {
    const db = this.index.db;
    if (!db) return { results: [], total: 0, tookMs: 0 };
    const t0 = Date.now();

    const limit = Math.min(Math.max(1, opts.limit || cfg["search.finalTopK"] || 8), 50);
    const offset = Math.max(0, Number(opts.offset) || 0);

    const recall = Math.min(Math.max(limit + offset, cfg["search.recallTopK"] || 20), 200);
    const includeSuperseded = !!opts.includeSuperseded;

    const match = this._buildMatch(query, cfg);
    if (!match) return { results: [], total: 0, tookMs: Date.now() - t0 };

    const where = ["mem_fts_w MATCH ?"];
    const params = [match];
    if (opts.project) { where.push("m.project = ?"); params.push(opts.project); }
    if (opts.agent) { where.push("m.agent = ?"); params.push(opts.agent); }
    if (opts.layer) { where.push("m.layer = ?"); params.push(opts.layer); }

    if (opts.type) { where.push("m.type = ?"); params.push(opts.type); }
    if (opts.tag) {
      where.push("(',' || m.tags || ',') LIKE ? ESCAPE '\\'");
      params.push(`%,${String(opts.tag).replace(/[%_\\]/g, (mm) => "\\" + mm)},%`);
    }
    if (opts.starred) where.push("m.starred = 1");
    if (opts.pinned) where.push("m.pinned = 1");
    if (!includeSuperseded) where.push("(m.valid_to IS NULL OR m.valid_to > " + Date.now() + ")");


    const useWeighted = cfg["index.dualIndex"] !== false;
    const ftsTable = useWeighted ? "mem_fts_w" : "mem_fts";
    const matchWhere = where.map((w) => w.replace("mem_fts_w", ftsTable));
    const sql = `
      SELECT m.id, m.path, m.anchor, m.project, m.agent, m.layer, m.type,
             m.title, m.summary, m.tags, m.created, m.updated, m.importance,
             m.pinned, m.starred, m.valid_to, m.superseded_by, m.access_count, rank
      FROM ${ftsTable}
      JOIN mem m ON m.rowid = ${ftsTable}.rowid
      WHERE ${matchWhere.join(" AND ")}
      ORDER BY rank
      LIMIT ?`;
    params.push(recall);

    let rows = [];
    let hitTotal = 0;
    let lastFallbackReason = "";
    try {
      rows = db.prepare(sql).all(...params);


      if (rows.length < recall) {
        hitTotal = rows.length;
      } else {
        const countParams = params.slice(0, params.length - 1);
        hitTotal = db.prepare(`SELECT COUNT(*) AS c FROM ${ftsTable} JOIN mem m ON m.rowid = ${ftsTable}.rowid WHERE ${matchWhere.join(" AND ")}`).get(...countParams).c;
      }
    } catch (firstError) {


      lastFallbackReason = String(firstError && firstError.message || firstError);
      const fallback = phraseQuery(query);
      if (!fallback) return { results: [], total: 0, tookMs: Date.now() - t0 };
      params[0] = fallback;
      try {
        rows = db.prepare(sql).all(...params);
        hitTotal = rows.length;
      } catch { rows = []; hitTotal = 0; }
    }

    const scored = this._rescore(rows, opts, cfg);
    const graphBoosted = this._graphExpand(scored, cfg, opts).sort((a, b) => b.score - a.score);
    const finalRows = graphBoosted.slice(offset, offset + limit);


    try {
      this.index.recordHits(finalRows.map((r) => r.id));

      this.index.logRecall({
        query,
        agent: opts.agent,
        hits: finalRows.length,
        total: hitTotal || rows.length,
        hitIds: finalRows.map((r) => r.id),
        latencyMs: Date.now() - t0,
      });
    } catch {   }

    return {
      fallback: lastFallbackReason || undefined,
      results: finalRows.map((r) => ({
        id: r.id, path: r.path, anchor: r.anchor, project: r.project, agent: r.agent,
        layer: r.layer, type: r.type, title: r.title, summary: r.summary,
        tags: splitTags(r.tags),
        created: r.created, updated: r.updated, importance: r.importance,
        accessCount: r.access_count || 0,
        pinned: !!r.pinned, starred: !!r.starred,
        superseded: !!r.superseded_by || (r.valid_to != null && r.valid_to <= Date.now()),
        score: Math.round(r.score * 1000) / 1000,
        scoreParts: r.scoreParts,
      })),
      total: hitTotal || rows.length,
      tookMs: Date.now() - t0,
    };
  }

  _buildMatch(query, cfg) {
    const tokens = tokenizeList(query);
    if (!tokens.length) return "";
    const useSynonyms = cfg["search.synonymsEnabled"] !== false;
    if (!useSynonyms) return andQuery(query);
    const synonyms = loadSynonyms(this.synonymsFile);
    const groups = expandQuery(tokens, synonyms, query);
    const esc = (w) => String(w).replace(/"/g, '""');

    const termExpr = (w) => {
      const toks = tokenizeList(w);
      if (toks.length <= 1) return `"${esc(toks[0] || w)}"`;
      return "(" + toks.map((tk) => `"${esc(tk)}"`).join(" AND ") + ")";
    };

    return groups
      .map((g) => {
        const exprs = [...new Set(g.map(termExpr))];
        return exprs.length === 1 ? exprs[0] : "(" + exprs.join(" OR ") + ")";
      })
      .join(" AND ");
  }

  _rescore(rows, opts, cfg) {
    const now = Date.now();
    const w = {
      bm25: num(cfg["search.weightBm25"], 0.5),
      recency: num(cfg["search.weightRecency"], 0.15),
      importance: num(cfg["search.weightImportance"], 0.1),
      affinity: num(cfg["search.weightAffinity"], 0.15),
      layer: num(cfg["search.weightLayer"], 0.05),
      heat: num(cfg["search.weightHeat"], 0.1),
    };
    const halfLifeMs = num(cfg["search.timeDecayHalfLife"], 30) * 86400000;
    const ranks = rows.map((r) => -r.rank);
    const maxRank = Math.max(...ranks, 1e-9);
    return rows.map((r) => {
      const bm25Norm = -r.rank / maxRank;
      const age = Math.max(0, now - (r.created || now));
      const recency = halfLifeMs > 0 ? Math.exp(-0.693 * age / halfLifeMs) : 1;
      const importance = (r.importance || 3) / 5;
      let affinity = 0;
      if (opts.project && r.project === opts.project) affinity += 0.7;
      if (opts.agent && r.agent === opts.agent) affinity += 0.3;
      const layer = r.layer === "l2" ? 1 : 0.4;
      const pinBoost = r.pinned ? 0.5 : 0;
      const parts = {
        bm25: w.bm25 * bm25Norm,
        recency: w.recency * recency,
        importance: w.importance * importance,
        affinity: w.affinity * affinity,
        layer: w.layer * layer,
        heat: w.heat * Math.log1p(r.access_count || 0),
        graph: 0,
        pinned: pinBoost,
      };
      const score = parts.bm25 + parts.recency + parts.importance + parts.affinity + parts.layer + parts.heat + parts.pinned;
      return { ...r, score, scoreParts: parts };
    }).sort((a, b) => b.score - a.score);
  }


  _graphExpand(scored, cfg, opts) {
    const depth = Math.min(num(cfg["search.graphExpansionDepth"], 1), 3);
    const max = num(cfg["search.graphExpansionMax"], 5);
    if (!depth || !max || !scored.length) return scored;
    const db = this.index.db;
    const known = new Set(scored.map((r) => r.id));
    const weight = num(cfg["search.weightGraph"], 0.05);
    const fetchStmt = db.prepare("SELECT * FROM mem WHERE id = ? AND (valid_to IS NULL OR valid_to > ?)");
    const getNei = db.prepare("SELECT dst AS id FROM mem_link WHERE src = ? UNION SELECT src AS id FROM mem_link WHERE dst = ?");
    const extra = [];
    let frontier = scored.slice(0, 10).map((r) => r.id);
    for (let hop = 1; hop <= depth && extra.length < max; hop++) {
      const next = [];
      for (const id of frontier) {
        for (const n of getNei.all(id, id)) {
          if (known.has(n.id)) continue;
          known.add(n.id);
          const row = fetchStmt.get(n.id, Date.now());
          if (!row) continue;

          if (opts && opts.project && row.project !== opts.project) continue;
          if (opts && opts.agent && row.agent !== opts.agent) continue;
          if (opts && opts.layer && row.layer !== opts.layer) continue;
          if (opts && opts.type && row.type !== opts.type) continue;
          if (opts && opts.tag && !("," + (row.tags || "") + ",").includes("," + String(opts.tag) + ",")) continue;
          if (opts && opts.starred && !row.starred) continue;
          if (opts && opts.pinned && !row.pinned) continue;
          const w = weight / hop;
          row.score = w;
          row.scoreParts = { bm25: 0, recency: 0, importance: 0, affinity: 0, layer: 0, heat: 0, graph: w, pinned: 0 };
          extra.push(row);
          next.push(n.id);
          if (extra.length >= max) break;
        }
        if (extra.length >= max) break;
      }
      if (!next.length) break;
      frontier = next;
    }
    return scored.concat(extra);
  }

  timeline(id) {
    const db = this.index.db;
    const start = db.prepare("SELECT * FROM mem WHERE id = ?").get(id);
    if (!start) return [];
    let head = start;
    let guard = 0;
    while (guard++ < 50) {
      const prev = db.prepare("SELECT * FROM mem WHERE superseded_by = ?").get(head.id);
      if (!prev) break;
      head = prev;
    }
    const chain = [];
    const seen = new Set();
    let node = head;
    guard = 0;
    while (node && guard++ < 50 && !seen.has(node.id)) {
      seen.add(node.id);
      chain.push(node);
      node = node.superseded_by ? db.prepare("SELECT * FROM mem WHERE id = ?").get(node.superseded_by) : null;
    }
    return chain.map((r) => ({
      id: r.id, title: r.title, created: r.created,
      validFrom: r.valid_from, validTo: r.valid_to, supersededBy: r.superseded_by,
      current: r.id === id,
    }));
  }


  digest(maxLines, perProject) {
    const db = this.index.db;
    const limit = Math.min(Math.max(20, maxLines || 200), 1000);
    const per = perProject || 2;

    const maxRows = Math.max(per, Math.floor(limit / 2));
    const rows = db.prepare(`
      SELECT project, title, summary, created, tags FROM (
        SELECT project, title, summary, created, tags,
               ROW_NUMBER() OVER (PARTITION BY project ORDER BY pinned DESC, created DESC) AS rn
        FROM mem
        WHERE layer = 'l1' AND (valid_to IS NULL OR valid_to > ?)
      ) WHERE rn <= ?
      ORDER BY project, rn
      LIMIT ?
    `).all(Date.now(), per, maxRows);
    const counts = db.prepare(`
      SELECT COALESCE(project, '(general)') AS p, COUNT(*) AS c, MAX(created) AS latest
      FROM mem WHERE valid_to IS NULL OR valid_to > ? GROUP BY p ORDER BY latest DESC
    `).all(Date.now());
    return { rows, counts, limit };
  }

  recent(opts = {}) {
    const db = this.index.db;
    const days = Math.min(Math.max(1, opts.days || 7), 365);
    const since = Date.now() - days * 86400000;
    const where = ["created >= ?", "(valid_to IS NULL OR valid_to > ?)"];
    const params = [since, Date.now()];
    if (opts.project) { where.push("project = ?"); params.push(opts.project); }
    if (opts.agent) { where.push("agent = ?"); params.push(opts.agent); }

    return db.prepare(`
      SELECT id, path, anchor, project, agent, layer, type, title, summary, tags, created, importance
      FROM mem WHERE ${where.join(" AND ")}
      ORDER BY pinned DESC, created DESC LIMIT ?
    `).all(...params, Math.min(Math.max(1, opts.limit || 50), 500)).map((r) => ({ ...r, tags: splitTags(r.tags) }));
  }


  list(opts = {}) {
    const db = this.index.db;
    const where = ["1=1"];
    const params = [];
    if (opts.project) { where.push("project = ?"); params.push(opts.project); }
    if (opts.agent) { where.push("agent = ?"); params.push(opts.agent); }
    if (opts.layer) { where.push("layer = ?"); params.push(opts.layer); }
    if (opts.type) { where.push("type = ?"); params.push(opts.type); }
    if (opts.tag) {
      where.push("(',' || tags || ',') LIKE ? ESCAPE '\\'");
      params.push(`%,${String(opts.tag).replace(/[%_\\]/g, (m) => "\\" + m)},%`);
    }
    if (!opts.includeSuperseded) where.push("(valid_to IS NULL OR valid_to > " + Date.now() + ")");
    if (opts.starred) where.push("starred = 1");
    if (opts.pinned) where.push("pinned = 1");
    if (opts.after) { where.push("created >= ?"); params.push(opts.after); }
    if (opts.before) { where.push("created < ?"); params.push(opts.before); }
    const page = Math.max(0, opts.page || 0);
    const size = Math.min(Math.max(10, opts.pageSize || 50), 500);
    const total = db.prepare(`SELECT COUNT(*) AS c FROM mem WHERE ${where.join(" AND ")}`).get(...params).c;
    const rows = db.prepare(`
      SELECT id, path, anchor, project, agent, layer, type, title, summary, tags,
             created, updated, importance, pinned, starred, valid_to, superseded_by
      FROM mem WHERE ${where.join(" AND ")}
      ORDER BY pinned DESC, created DESC
      LIMIT ? OFFSET ?
    `).all(...params, size, page * size);


    return { rows: rows.map((r) => ({ ...r, tags: splitTags(r.tags) })), total, page, pageSize: size };
  }

  heatmap(days) {
    const db = this.index.db;
    const since = Date.now() - (days || 365) * 86400000;
    return db.prepare(`
      SELECT date(created / 1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS count
      FROM mem WHERE created >= ?
      GROUP BY day ORDER BY day
    `).all(since);
  }


  graphStats() {
    const db = this.index.db;
    const nodes = db.prepare("SELECT COUNT(*) AS c FROM mem").get().c;
    const edges = db.prepare("SELECT COUNT(*) AS c FROM mem_link").get().c;
    const broken = db.prepare(`
      SELECT COUNT(*) AS c FROM mem_link l WHERE l.kind = 'mem' AND NOT EXISTS (SELECT 1 FROM mem m WHERE m.id = l.dst)
    `).get().c;
    const isolated = db.prepare(`
      SELECT COUNT(*) AS c FROM mem m WHERE NOT EXISTS (SELECT 1 FROM mem_link l WHERE l.src = m.id OR l.dst = m.id)
    `).get().c;
    return { nodes, edges, broken, isolated };
  }

  diagnose(rootDir, walkFiles) {
    const db = this.index.db;
    const files = new Set(walkFiles());
    const indexed = db.prepare("SELECT DISTINCT path FROM mem").all().map((r) => r.path);
    const orphanRows = indexed.filter((p) => !files.has(p));
    const indexedSet = new Set(indexed);
    const unindexed = [...files].filter((p) => !indexedSet.has(p));
    return { orphanRows, unindexed, fts: this.index.selfCheck() };
  }
}


function splitTags(v) {
  if (Array.isArray(v)) return v;
  return String(v == null ? "" : v).split(",").map((x) => x.trim()).filter(Boolean);
}

function num(v, def) {
  return typeof v === "number" && Number.isFinite(v) ? v : def;
}

module.exports = { MemorySearch, loadSynonyms };
