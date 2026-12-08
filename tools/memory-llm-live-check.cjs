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
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止复制本声明。
 */

"use strict";
const { app } = require("electron");
const fs0 = require("fs"), os0 = require("os"), path0 = require("path");

const appData0 = path0.join(process.env.APPDATA || os0.homedir(), "AgentHub");
const tempUserData0 = path0.join(os0.tmpdir(), "agenthub-live-check-userdata");
fs0.mkdirSync(tempUserData0, { recursive: true });
try {
  fs0.copyFileSync(path0.join(appData0, "Local State"), path0.join(tempUserData0, "Local State"));
} catch {   }
app.setPath("userData", tempUserData0);

const PROJECT = process.argv[2] || "0xbbdd--AgentHub";

function copyMd(src, dst) {
  const fs = require("fs"), path = require("path");
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dst, { recursive: true });
  let n = 0;
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) n += copyMd(s, d);
    else if (e.name.endsWith(".md")) { fs.copyFileSync(s, d); n++; }
  }
  return n;
}

app.whenReady().then(async () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const SRC = path.join(os.homedir(), "AgentHub", "memory");
  const DST = path.join(os.tmpdir(), "agenthub-live-check-" + Date.now());
  let failures = 0;
  try {
    fs.mkdirSync(DST, { recursive: true });
    fs.cpSync(path.join(SRC, "config"), path.join(DST, "config"), { recursive: true });
    let files = 0;
    for (const sub of ["general", "projects", "notes", "profile"]) files += copyMd(path.join(SRC, sub), path.join(DST, sub));

    const { MemoryConfig } = require("../electron/backend/memory/config.cjs");
    const { MemoryService } = require("../electron/backend/memory/service.cjs");
    const { LlmClient } = require("../electron/backend/memory/llm/client.cjs");
    const { MemoryTasks } = require("../electron/backend/memory/tasks.cjs");
    const frameworkConfig = require("../electron/backend/config.cjs");
    const { safeStorage } = require("electron");

    const cfg = new MemoryConfig(DST);
    cfg.load();
    cfg.set({ "storage.root": DST }, { local: true });
    const svc = new MemoryService(DST, cfg, { deviceId: "dev_live_check", onEvent: () => {} }).init();
    for (const rel of svc.store.walkMemoryFiles()) svc.reindexFile(rel);
    const indexed = svc.index.db.prepare("SELECT COUNT(*) c FROM mem").get().c;
    console.log("副本就绪：" + files + " 个 md，索引 " + indexed + " 行");

    const prov = (svc.flat()["models.providers"] || [])[0] || {};
    const keyOk = !!frameworkConfig.decryptSecret(prov.apiKeyRef);
    console.log("Key 解出：" + (keyOk ? "是" : "否（safeStorage 解不开，后面必然是 401）"));
    if (!keyOk) failures++;

    const llm = new LlmClient({ service: svc, getConfig: () => svc.flat(), emit: () => {}, gatewayResolver: () => ({ available: false }) });
    for (const task of ["extract", "distill"]) {
      const chain = llm.resolveCandidates(task, {}).map((c) => c.provider.name + "/" + c.model.modelId);
      const okChain = chain.length > 0;
      console.log("任务 " + task + " 的降级链：" + (chain.join(" → ") || "【无可用模型：标签或绑定没配好】"));
      if (!okChain) failures++;
    }

    const tasks = new MemoryTasks({ service: svc, client: llm, emit: () => {}, rootDir: DST });

    console.log("\n[1/2] 抽取结构化信息（真模型）");
    const ex = await tasks.runExtract(20);
    console.log("  结果：" + JSON.stringify(ex));
    if (/无法解析/.test(ex.detail || "") || !ex.updated) failures++;

    console.log("\n[2/2] L2 蒸馏（真模型，" + PROJECT + "）");
    const dr = await tasks.runDistill({ project: PROJECT });
    console.log("  结果：" + JSON.stringify(dr));
    const rows = svc.index.db.prepare("SELECT type, title, substr(summary,1,60) s FROM mem WHERE layer='l2'").all();
    console.log("  L2 行数：" + rows.length);
    for (const row of rows) console.log("    · [" + row.type + "] " + row.title + "｜" + row.s);
    if (!dr.updated || !rows.length) failures++;

    console.log("\nllm_call 明细：" + JSON.stringify(svc.index.db.prepare("SELECT task, model, ok, tokens_in, tokens_out, detail FROM llm_call ORDER BY ts DESC LIMIT 8").all(), null, 1));
    svc.close();
    fs.rmSync(DST, { recursive: true, force: true });
    console.log("\n" + (failures ? "联调自检：失败 " + failures + " 项" : "联调自检：全部通过") + "（副本已清理，真实库未改动）");
    app.exit(failures ? 1 : 0);
  } catch (e) {
    console.error("联调自检异常：" + (e && e.stack ? e.stack : String(e)));
    try { fs.rmSync(DST, { recursive: true, force: true }); } catch {   }
    app.exit(1);
  }
});
