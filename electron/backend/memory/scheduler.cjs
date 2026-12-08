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

const wakeGuard = require("../wakeGuard.cjs");

const TASK_DEFS = [
  { id: "extract", name: "抽取结构化信息", needsModel: true, defaultInterval: 30, estimate: "每批 20 条约 800 token" },
  { id: "summarize", name: "生成摘要", needsModel: true, defaultInterval: 30, estimate: "每批 20 条约 600 token" },
  { id: "tag", name: "自动打标签", needsModel: true, defaultInterval: 30, estimate: "每批 20 条约 400 token" },
  { id: "classify", name: "项目归类建议", needsModel: false, defaultInterval: 60, estimate: "0（本地算法）" },


  { id: "supersede", name: "失效判定", needsModel: true, daily: "11:00", estimate: "每组约 1,500 token" },
  { id: "distill", name: "L2 蒸馏", needsModel: true, daily: "11:10", estimate: "每项目约 3,000 token" },
  { id: "consolidate", name: "去重合并", needsModel: true, weekly: 1, weeklyTime: "11:00", estimate: "每轮约 5,000 token" },
  { id: "profile", name: "人格 / 偏好画像", needsModel: true, weekly: 1, weeklyTime: "11:10", estimate: "每次约 8,000 token" },
  { id: "index-scan", name: "索引自愈扫描", needsModel: false, defaultInterval: 360, estimate: "0（本地扫描）" },

  { id: "cleanup", name: "异常记忆清理", needsModel: false, daily: "11:20", estimate: "0（本地扫描）" },

  { id: "health", name: "记忆体检", needsModel: false, daily: "11:30", estimate: "0（本地统计）" },
];

const TICK_MS = 60000;
const FIRST_TICK_DELAY_MS = 90000;


function taskName(id) {
  const def = TASK_DEFS.find((d) => d.id === id);
  return def ? def.name : id;
}

class MemoryScheduler {
  constructor(opts) {
    this.service = opts.service;
    this.tasks = opts.tasks;
    this.getConfig = opts.getConfig;
    this.emit = opts.emit || (() => {});
    this.timer = null;
    this.queue = [];
    this.running = null;
    this.cancelled = false;
    this.history = [];
    this.paused = false;
    this.pausedUntil = 0;
    this._lastTickAt = 0;
    this._draining = false;
    this._ticking = false;
  }

  taskConfig(id) {
    const cfg = this.getConfig();
    const t = (cfg["auto.tasks"] || {})[id] || {};
    const def = TASK_DEFS.find((x) => x.id === id) || { id };
    return { ...def, ...t };
  }

  state(id) {
    const last = Number(this.service.index.getMeta(`mem_sched_${id}`) || 0);
    return { lastAt: last, nextAt: this._nextAt(id, last) };
  }

  _nextAt(id, last) {
    const t = this.taskConfig(id);
    const now = Date.now();

    const ranInSameCycle = (d) => !!last && new Date(last).toDateString() === d.toDateString();
    if (t.weekly != null) {
      const d = new Date();
      const [hh, mm] = String(t.weeklyTime || "11:00").split(":").map(Number);
      const candidate = new Date(d);
      const diff = (t.weekly - d.getDay() + 7) % 7;
      candidate.setDate(d.getDate() + diff);
      candidate.setHours(Number.isFinite(hh) ? hh : 11, Number.isFinite(mm) ? mm : 0, 0, 0);
      if (candidate.getTime() <= now || ranInSameCycle(candidate)) candidate.setDate(candidate.getDate() + 7);
      return candidate.getTime();
    }
    if (t.daily) {
      const d = new Date();
      const [hh, mm] = String(t.daily).split(":").map(Number);
      const candidate = new Date(d);
      candidate.setHours(Number.isFinite(hh) ? hh : 11, Number.isFinite(mm) ? mm : 0, 0, 0);
      if (candidate.getTime() <= now || ranInSameCycle(candidate)) candidate.setDate(candidate.getDate() + 1);
      return candidate.getTime();
    }
    const intervalMin = Number(t.intervalMin || t.defaultInterval || 30);
    return (last || now) + intervalMin * 60000;
  }

  status() {
    const cfg = this.getConfig();
    const usage = this.service.index.llmUsageToday();
    const limit = Number(cfg["auto.dailyTokenLimit"] ?? 200000);
    const pending = this.pendingCounts();
    return {
      enabled: cfg["auto.enabled"] !== false,
      paused: this.paused,
      pausedUntil: this.pausedUntil,
      running: this.running
        ? { id: this.running.id, name: this.running.name, startedAt: this.running.startedAt, phase: this.running.phase, percent: this.running.percent }
        : null,
      queue: this.queue.map((q) => q.id),
      todayTokens: usage.tokens,
      todayCalls: usage.calls,
      dailyTokenLimit: limit,
      overBudget: limit > 0 && usage.tokens >= limit,
      pending,
      tasks: TASK_DEFS.map((d) => {
        const t = this.taskConfig(d.id);
        const st = this.state(d.id);
        const stats = this.taskStats(d.id);
        return {
          id: d.id,
          name: d.name,
          needsModel: d.needsModel,
          estimate: d.estimate,
          enabled: t.enabled !== false,
          intervalMin: t.intervalMin || t.defaultInterval || null,
          daily: t.daily || null,
          weekly: t.weekly != null ? t.weekly : null,
          weeklyTime: t.weeklyTime || null,
          batchSize: t.batchSize || null,
          thresholdCount: t.thresholdCount || null,
          lastAt: st.lastAt,
          nextAt: st.nextAt,
          successRate: stats.successRate,
          runs: stats.runs,
          tokens: stats.tokens,

          default: {
            intervalMin: d.defaultInterval || null,
            daily: d.daily || null,
            weekly: d.weekly != null ? d.weekly : null,
            weeklyTime: d.weeklyTime || null,
          },
        };
      }),
    };
  }

  taskStats(id) {
    const rows = this.history.filter((h) => h.task === id);
    if (!rows.length) return { runs: 0, successRate: null, tokens: 0 };
    const ok = rows.filter((r) => r.ok).length;
    return {
      runs: rows.length,
      successRate: Math.round((ok / rows.length) * 1000) / 10,
      tokens: rows.reduce((s, r) => s + (r.tokens || 0), 0),
    };
  }

  pendingCounts() {
    const db = this.service.index.db;
    const unprocessed = db.prepare("SELECT COUNT(*) AS c FROM mem WHERE ai_processed = 0 AND (valid_to IS NULL OR valid_to > ?)").get(Date.now()).c;
    const classified = db.prepare("SELECT COUNT(*) AS c FROM mem WHERE (project IS NULL OR project = '') AND (valid_to IS NULL OR valid_to > ?)").get(Date.now()).c;
    const review = db.prepare("SELECT COUNT(*) AS c FROM review_queue WHERE status = 'pending' AND kind IN ('supersede', 'classify', 'dedup')").get().c;
    const pendingDedup = db.prepare("SELECT COUNT(*) AS c FROM mem WHERE dedup_status = 'pending'").get().c;
    return { unprocessed, classified, review, dedup: pendingDedup };
  }

  progress(percent, phase) {
    if (!this.running) return;
    const p = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    this.running.percent = p;
    if (phase) this.running.phase = phase;
    this.emit({ type: "task-progress", task: this.running.id, name: this.running.name, phase: this.running.phase, percent: p });
  }

  timeline(limit) {

    return this.history
      .slice(-(limit || 50))
      .reverse()
      .map((h) => ({ ...h, name: taskName(h.task) }));
  }

  start() {
    if (this.timer) return;
    this._lastTickAt = Date.now();
    this.timer = setInterval(() => {
      this._tick().catch((e) => this.emit({ type: "task", phase: "error", detail: String(e.message || e) }));
    }, TICK_MS);
    this._firstTick = setTimeout(() => this._tick().catch((e) => this.emit({ type: "task", phase: "error", detail: `首轮调度失败：${String(e.message || e)}` })), FIRST_TICK_DELAY_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this._firstTick) clearTimeout(this._firstTick);
    this.timer = null;
    this._firstTick = null;
  }


  async stopAndDrain(timeoutMs = 8000) {
    this.stop();
    this.cancelled = true;
    const deadline = Date.now() + timeoutMs;
    while (this.running && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  pause(until) {
    this.paused = true;
    this.pausedUntil = until || 0;
    this.emit({ type: "task", phase: "paused", detail: until ? `暂停到 ${new Date(until).toLocaleString("zh-CN")}` : "已暂停自动化" });
  }

  resume() {
    this.paused = false;
    this.pausedUntil = 0;
    this.emit({ type: "task", phase: "resumed" });
  }

  cancel() {
    this.cancelled = true;
    this.queue = [];
    this.emit({ type: "task", phase: "cancelled", detail: "已取消排队中的任务" });
    return { ok: true };
  }

  requestRun(id) {
    const def = TASK_DEFS.find((d) => d.id === id);
    if (!def) return { ok: false, message: `未知任务：${id}` };
    const gate = this._budgetGate([id]);
    if (gate.blocked.length) {
      const msg = `已达单日 token 上限（${this.service.index.llmUsageToday().tokens}），本轮跳过「${def.name}」`;
      this.emit({ type: "auto-paused", detail: msg });
      return { ok: false, message: msg, skipped: "budget" };
    }
    if (this.running && this.running.id === id) return { ok: true, started: true, detail: `「${def.name}」正在执行中` };
    if (this.queue.some((q) => q.id === id)) return { ok: true, queued: true, detail: `「${def.name}」已在队列中` };
    this.queue.push({ id, at: Date.now(), manual: true });
    this._drain().catch((e) => this.emit({ type: "task", phase: "error", detail: `队列执行失败：${String(e.message || e)}` }));
    return { ok: true, queued: !!this.running, detail: this.running ? "已加入队列，等当前任务执行完" : "已开始执行" };
  }

  async _tick() {
    if (this._ticking) return;
    this._ticking = true;
    try {
      return await this._tickInner();
    } finally {
      this._ticking = false;
    }
  }

  async _tickInner() {
    const cfg = this.getConfig();
    if (cfg["auto.enabled"] === false) return;

    wakeGuard.noteTick("memory-sched", TICK_MS);
    if (!wakeGuard.periodicAllowed()) return;
    const now = Date.now();
    if (this.paused) {
      if (this.pausedUntil && now >= this.pausedUntil) this.resume();
      else return;
    }

    if (now < this._lastTickAt - 5 * 60000) {
      this._lastTickAt = now;
      return;
    }
    this._lastTickAt = now;

    if (this.running) return;


    await this.maybeAutoSync(now).catch(() => {});
    await this.maybeVerifyAgents(now).catch(() => {});

    const due = [];
    for (const def of TASK_DEFS) {
      const t = this.taskConfig(def.id);
      if (t.enabled === false) continue;
      const last = Number(this.service.index.getMeta(`mem_sched_${def.id}`) || 0);
      if (this._isDue(def.id, last, now)) due.push(def.id);
    }
    if (!due.length) return;

    const budget = this._budgetGate(due);
    for (const id of budget.allowed) this.queue.push({ id, at: now });
    if (budget.blocked.length) {

      const lastNotice = Number(this.service.index.getMeta("mem_sched_budget_notice") || 0);
      if (now - lastNotice >= 30 * 60000) {
        this.service.index.setMeta("mem_sched_budget_notice", String(now));
        this.emit({ type: "auto-paused", detail: `已达单日 token 上限，跳过：${budget.blocked.map(taskName).join("、")}（预算调高后自动恢复，排期不受影响）` });
      }
    }
    await this._drain();
  }

  _isDue(id, last, now) {
    const t = this.taskConfig(id);
    if (t.weekly != null) {
      const d = new Date(now);
      if (d.getDay() !== Number(t.weekly)) return false;
      const [hh, mm] = String(t.weeklyTime || "11:00").split(":").map(Number);
      const todayTarget = new Date(d).setHours(Number.isFinite(hh) ? hh : 11, Number.isFinite(mm) ? mm : 0, 0, 0);
      if (now < todayTarget) return false;
      const lastDate = last ? new Date(last).toDateString() : "";
      return lastDate !== d.toDateString();
    }
    if (t.daily) {
      const d = new Date(now);
      const [hh, mm] = String(t.daily).split(":").map(Number);
      if (now < new Date(d).setHours(Number.isFinite(hh) ? hh : 11, Number.isFinite(mm) ? mm : 0, 0, 0)) return false;
      const lastDate = last ? new Date(last).toDateString() : "";
      return lastDate !== d.toDateString();
    }
    const interval = Number(t.intervalMin || t.defaultInterval || 30) * 60000;
    return !last || now - last >= interval;
  }

  _budgetGate(ids) {
    const cfg = this.getConfig();
    const limit = Number(cfg["auto.dailyTokenLimit"] ?? 200000);
    if (!limit) return { allowed: ids, blocked: [] };
    const used = this.service.index.llmUsageToday().tokens;
    if (used < limit) return { allowed: ids, blocked: [] };
    const action = cfg["auto.overBudgetAction"] || "pause";
    if (action === "ignore") return { allowed: ids, blocked: [] };
    const allowed = [];
    const blocked = [];
    for (const id of ids) {
      const def = TASK_DEFS.find((d) => d.id === id);
      if (def && def.needsModel) blocked.push(id);
      else allowed.push(id);
    }
    return { allowed, blocked };
  }

  async _drain() {
    if (this._draining) return;
    this._draining = true;


    let budgetBlocked = false;
    try {
      while (this.queue.length && !this.cancelled) {
        const item = this.queue.shift();
        const def = TASK_DEFS.find((d) => d.id === item.id);
        if (budgetBlocked && def && def.needsModel) {
          this.emit({ type: "task", task: item.id, phase: "skipped", detail: `超预算跳过：${taskName(item.id)}` });
          continue;
        }


        const r = await this.runTask(item.id, { auto: !item.manual });
        if (r && r.retry) {


          this.queue.unshift(item);
          break;
        }
        if (r && r.skipped === "budget") {
          this.emit({ type: "task", task: item.id, phase: "skipped", detail: `超预算跳过：${taskName(item.id)}` });
          budgetBlocked = true;
          continue;
        }
      }
      this.cancelled = false;
    } finally {
      this._draining = false;
    }
  }

  async runTask(id, opts = {}) {
    const def = TASK_DEFS.find((d) => d.id === id);
    if (!def) return { ok: false, message: `未知任务：${id}` };

    const gate = this._budgetGate([id]);
    if (gate.blocked.length && !opts.ignoreBudget) {
      const msg = `已达单日 token 上限（${this.service.index.llmUsageToday().tokens}），本轮跳过「${def.name}」`;
      this.emit({ type: "auto-paused", detail: msg });
      return { ok: false, message: msg, skipped: "budget" };
    }
    if (this.running) return { ok: false, message: `已有任务在跑：${this.running.name || this.running.id}`, retry: true };
    const t = this.taskConfig(id);
    const startedAt = Date.now();
    this.running = { id, name: def.name, startedAt, phase: "准备中", percent: 2 };
    this.emit({ type: "task", task: id, name: def.name, phase: "start", detail: `开始执行「${def.name}」` });

    const record = { task: id, at: startedAt, ok: false, ms: 0, tokens: 0, detail: "" };
    try {
      const batch = Number(opts.batchSize || t.batchSize || 20);
      const result = await this._dispatch(id, batch);
      this.progress(96, "收尾（写回与记账）");
      record.ok = true;
      record.tokens = result.tokens || 0;
      record.detail = result.detail || "";
      record.processed = result.processed || 0;
      record.updated = result.updated || 0;
      if (result.report) record.report = result.report;
      this.emit({ type: "task", task: id, phase: "done", detail: record.detail, tokens: record.tokens, ...result });
    } catch (e) {
      record.detail = String(e.message || e);
      record.errorCode = e.code || "";
      this.emit({ type: "task", task: id, phase: "error", detail: record.detail, taskId: id });
    } finally {
      record.ms = Date.now() - startedAt;
      this.running = null;
      this.history.push(record);
      const keep = Number(this.getConfig()["auto.logKeepCount"] || 200);
      if (this.history.length > keep) this.history = this.history.slice(-keep);

      if (record.ok || opts.auto) this.service.index.setMeta(`mem_sched_${id}`, String(Date.now()));
      this.pruneHistory();

      this.service.index.setMeta("mem_sched_history", JSON.stringify(this.history.slice(-keep)));
    }
    return record;
  }

  _dispatch(id, batch) {
    const tasks = this.tasks;
    switch (id) {
      case "extract":
      case "summarize":
        return tasks.runExtract(batch);
      case "tag":
        return tasks.runTag(batch);
      case "classify":
        return Promise.resolve(tasks.runClassify());
      case "supersede":
        return tasks.runSupersede(batch);
      case "distill":
        return tasks.runDistill({});
      case "consolidate":
        return this._runConsolidate();
      case "profile":
        return tasks.runProfile({});
      case "index-scan":
        return Promise.resolve(this._runIndexScan());
      case "cleanup":
        return this._runCleanup();
      case "health":
        return Promise.resolve(this._runHealth());
      default:
        throw new Error(`任务 ${id} 未实现`);
    }
  }

  async _runConsolidate() {
    if (!this.dedup) return { processed: 0, tokens: 0, detail: "去重引擎未装载" };
    const r = await this.dedup.scanAll({
      useModel: true,

      onProgress: (done, total) => this.progress(10 + Math.round((done / Math.max(1, total)) * 78), `去重巡检 ${done}/${total} 条`),
    });
    return { processed: r.scanned, updated: r.acted, tokens: r.tokens, detail: `巡检 ${r.scanned} 条：自动合并 ${r.merged} / 进队列 ${r.queued}` };
  }

  _runIndexScan() {
    if (this.service.index.readOnly) {
      return { processed: 0, updated: 0, tokens: 0, detail: "索引库只读模式，跳过自愈扫描" };
    }
    const files = this.service.store.walkMemoryFiles();
    const onDisk = new Set(files);
    let fixed = 0;
    const indexed = new Set(this.service.index.db.prepare("SELECT DISTINCT path FROM mem").all().map((r) => r.path));
    for (let i = 0; i < files.length; i++) {
      const rel = files[i];
      if (!indexed.has(rel)) {
        this.service.reindexFile(rel);
        fixed++;
      }
      if (i % 20 === 19 || i === files.length - 1) this.progress(10 + Math.round(((i + 1) / Math.max(1, files.length)) * 70), `扫描文件 ${i + 1}/${files.length}`);
    }


    const pruned = this.service.pruneOrphans(onDisk);


    const caseFixed = this.service.normalizeCase(onDisk);
    const stat = this.service.index.selfCheck();
    return { processed: files.length, updated: fixed, tokens: 0, detail: `扫描 ${files.length} 个文件，补索引 ${fixed} 条，清失效 ${pruned} 条，大小写归一 ${caseFixed} 条${stat.rebuilt ? "，并重建了 FTS" : ""}` };
  }

  async _runCleanup() {
    if (this.service.index.readOnly) {
      return { processed: 0, updated: 0, tokens: 0, detail: "索引库只读模式，跳过清理" };
    }
    const days = Math.max(1, Number(this.getConfig()["storage.trashKeepDays"] || 30));
    this.progress(5, "清理回收站到期文件");
    const purged = this.service.trashPurge(days).removed;
    const flags = this.service.cleanupFlags();
    const anyKind = flags.superseded || flags.missing || flags.error || flags.conflict || flags.invalid;
    if (!anyKind) {
      return {
        processed: 0, updated: 0, tokens: 0,
        detail: `五类清理开关均未开启；回收站彻底删除 ${purged} 个到期文件（保留 ${days} 天）`,
      };
    }

    let conflictPaths = [];
    if (flags.conflict && this.syncer && typeof this.syncer.conflictsList === "function") {
      try { conflictPaths = this.syncer.conflictsList().map((c) => c && c.path).filter(Boolean); } catch { conflictPaths = []; }
    }
    this.progress(20, "扫描异常记忆");
    const r = await this.service.cleanupRun({ conflictPaths });
    if (!r.ok) return { processed: 0, updated: 0, tokens: 0, detail: r.message || "清理失败" };

    let droppedConflicts = 0;
    if (flags.conflict && (r.conflictPaths || []).length && this.syncer && typeof this.syncer.dropConflicts === "function") {
      try { droppedConflicts = this.syncer.dropConflicts(r.conflictPaths); } catch {   }
    }
    const rm = r.removed;
    const detail = `清理：失效 ${rm.superseded} · 不存在 ${rm.missing} · 报错 ${rm.error} · 冲突 ${rm.conflict} · 无效 ${rm.invalid}（先进回收站）；`
      + `回收站彻底删除 ${purged} 个到期文件（保留 ${days} 天）`
      + (r.skipped && r.skipped.conflict ? `；跳过 daily 多节冲突文件 ${r.skipped.conflict} 个` : "")
      + (droppedConflicts ? `；清掉 ${droppedConflicts} 条同步冲突记录` : "");
    return { processed: r.total, updated: r.total, tokens: 0, detail };
  }

  _runHealth() {
    if (this.service.index.readOnly) {
      return { processed: 0, updated: 0, tokens: 0, detail: "索引库只读模式，跳过体检" };
    }
    const report = this.service.healthReport();
    this.service.index.setMeta("mem_health_last", String(Date.now()));
    this.service.index.setMeta("mem_health_report", JSON.stringify(report));
    this.emit({ type: "health", report });
    const queries = report.trend.reduce((sum, t) => sum + t.queries, 0);
    return {
      processed: this.service.index.counts().total,
      updated: 0,
      tokens: 0,
      detail: `体检完成：僵尸 ${report.zombies.count} 条 · 近 4 周检索 ${queries} 次 · 回收站 ${report.trash.count} 个`,
    };
  }


  async maybeAutoSync(now) {    const cfg = this.getConfig();
    if (cfg["sync.enabled"] === false || cfg["sync.auto"] === false) return;
    if (!this.syncer || typeof this.syncer.run !== "function") return;
    if (this.syncer.running) return;
    if (!this.syncer.configured()) return;
    const interval = Math.max(5, Number(cfg["sync.intervalMin"] || 60)) * 60000;
    const last = Number(this.service.index.getMeta("mem_last_sync_at") || 0);
    if (last && now - last < interval) return;
    this.service.index.setMeta("mem_last_sync_at", String(now));
    this.emit({ type: "sync", stage: "connect", detail: "定时同步启动", running: true, percent: 1 });


    let r;
    try {
      r = await this.syncer.run();
    } catch (e) {
      r = { ok: false, message: String((e && e.message) || e) };
    }
    this.emit({ type: "sync", stage: r && r.ok ? "done" : "error", detail: r && r.ok ? "定时同步完成" : `定时同步失败：${(r && r.message) || ""}`, running: false, percent: 100 });
  }


  async maybeVerifyAgents(now) {
    const cfg = this.getConfig();
    if (cfg["agents.autoVerify"] === false) return;
    if (!this.verifyHook) return;
    const interval = Math.max(30, Number(cfg["agents.verifyInterval"] || 300)) * 1000;
    const last = Number(this.service.index.getMeta("mem_last_verify_at") || 0);
    if (last && now - last < interval) return;
    this.service.index.setMeta("mem_last_verify_at", String(now));
    try {
      await this.verifyHook();
    } catch {   }
  }


  loadHistory() {
    try {
      const raw = this.service.index.getMeta("mem_sched_history");
      if (raw) this.history = JSON.parse(raw) || [];
    } catch {
      this.history = [];
    }
    this.pruneHistory();
  }


  pruneHistory() {
    const days = Number(this.getConfig()["auto.logKeepDays"] || 30);
    if (!days) return;
    const cutoff = Date.now() - days * 86400000;
    this.history = this.history.filter((h) => (h.at || 0) >= cutoff);
  }


  maybeTriggerByThreshold() {
    if (this.paused) return false;
    if (this.getConfig()["auto.enabled"] === false) return false;
    const t = this.taskConfig("extract");
    if (t.enabled === false) return false;
    const threshold = Number(t.thresholdCount || 20);

    if (!this._countUnprocessed) {
      this._countUnprocessed = this.service.index.db.prepare("SELECT COUNT(*) AS c FROM mem WHERE ai_processed = 0 AND (valid_to IS NULL OR valid_to > ?)");
    }
    const count = this._countUnprocessed.get(Date.now()).c;
    if (count >= threshold && !this.queue.some((q) => q.id === "extract")) {
      this.queue.push({ id: "extract", at: Date.now() });


      this._drain().catch((e) => this.emit({ type: "task", phase: "error", detail: `队列执行失败：${String(e.message || e)}` }));
      return true;
    }
    return false;
  }
}

module.exports = { MemoryScheduler, TASK_DEFS };
