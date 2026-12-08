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
const http = require("node:http");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ah-firstbyte-"));
process.env.AGENTHUB_DATA_DIR = path.join(TMP, "data");
fs.mkdirSync(process.env.AGENTHUB_DATA_DIR, { recursive: true });

const adapters = require("../electron/backend/proxy/adapters.cjs");

let pass = 0;
let failed = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}${extra !== undefined ? ` → got ${JSON.stringify(extra)}` : ""}`); }
}
const enc = (o) => `data: ${JSON.stringify(o)}\n\n`;


const SHORT_BUDGET_MS = 400;
const SECOND_CHUNK_DELAY_MS = 1200;


function fakeUpstream() {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(enc({ id: "c", choices: [{ index: 0, delta: { role: "assistant", content: "甲" } }] }));
      setTimeout(() => {
        res.write(enc({ id: "c", choices: [{ index: 0, delta: { content: "乙" }, finish_reason: "stop" }] }));
        res.write("data: [DONE]\n\n");
        res.end();
      }, SECOND_CHUNK_DELAY_MS);
    });
  });
  return server;
}

async function main() {
  const srv = fakeUpstream();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;

  try {

    console.log("① makeOpenaiCompat：首块后延迟的第二块仍到达（预算已被首事件解除）");
    const ad = adapters.makeOpenaiCompat(
      { id: "rel", kind: "openai_compat", baseUrl: base, models: [{ model: "m", upstream: "m" }], extraHeaders: {}, extraBody: {} },
      { firstByteBudgetMs: () => SHORT_BUDGET_MS }
    );
    const evs = [];
    let chatErr = null;
    let r = null;
    try {
      r = await ad.chat({
        secrets: { token: "sk-test" },
        model: "m",
        body: { model: "m", messages: [{ role: "user", content: "hi" }] },
        emit: (e) => evs.push(e),
      });
    } catch (e) { chatErr = e; }
    const text = evs.filter((e) => e.type === "delta").map((e) => (e.delta && e.delta.content) || "").join("");
    ok(!chatErr, `整条流未被中途掐断（实际错误：${chatErr && chatErr.message}）`);
    ok(r && r.status === 200, "上游 200 如实回传", r && r.status);
    ok(text === "甲乙", `两段正文都到达（预算解除后不该丢第二段，实际 "${text}"）`);
    ok(!evs.some((e) => e.type === "error"), "无流内错误帧");

    console.log("② 对照：不解除预算的读取必须被掐断（证明装置真的能复现缺陷）");
    const { resp, cancelTimer } = await adapters.fetchStream(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }], stream: true }),
      firstByteMs: SHORT_BUDGET_MS,
    });
    let sawFirst = false;
    let readErr = null;
    let raw = "";
    try {
      const reader = resp.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        raw += dec.decode(value, { stream: true });
        if (raw.includes("甲")) sawFirst = true;

      }
    } catch (e) { readErr = e; }
    cancelTimer();
    ok(sawFirst, "对照：首块确实读到了（说明断的是后段，不是一开始就失败）");
    ok(readErr, "对照：计时器到点后读取抛错（首字节预算在整个流期间武装的后果）");
    ok(!raw.includes("乙"), "对照：第二块确实没读到（缺陷现场复现成功）");

    console.log("③ 接线：每个 fetchStream 调用点都必须在首事件解除预算");
    const proxyDir = path.join(__dirname, "..", "electron", "backend", "proxy");
    const srcCache = new Map();
    const srcOf = (f) => {
      if (!srcCache.has(f)) srcCache.set(f, fs.readFileSync(path.join(proxyDir, f), "utf8"));
      return srcCache.get(f);
    };


    const callSites = [
      ["adapters.cjs", "await fetchStream(url, { method: \"POST\", headers, body: payload, firstByteMs: firstByteBudgetMs(payload) })"],
      ["adapters.cjs", "({ resp, cancelTimer } = await fetchStream(c.chatUrl"],
      ["adapters.cjs", "const { resp, cancelTimer } = await fetchStream(c.chatUrl, { method: \"POST\", headers, body: payload, firstByteMs: firstByteBudgetMs(payload) })"],
      ["adapters.cjs", "const { resp, cancelTimer } = await fetchStream(chatUrl, {"],
      ["adapters.cjs", "respPair = await fetchStream(url, { method: \"POST\", headers, body: payloadText, firstByteMs: firstByteBudgetMs(payloadText) });"],
      ["cline/adapter.cjs", "await fetchStream(`${base}/chat/completions`, {"],
      ["qoderAdapter.cjs", "await fetchStream(signed.url, {"],
      ["autoclaw/adapter.cjs", "await fetchStream(url, {"],
    ];
    for (const [file, callAnchor] of callSites) {
      ok(srcOf(file).includes(callAnchor), `${file} 的调用点锚点仍在（${callAnchor.slice(0, 44)}…）`);
    }


    const adSrc = srcOf("adapters.cjs");
    const settledCount = (adSrc.match(/if \(!settled\) \{/g) || []).length;

    ok(settledCount >= 5, `adapters.cjs 的 5 处内置渠道都带首事件解除（实际 ${settledCount} 处）`, settledCount);
    ok(adSrc.includes("if (!zcSettled) {"), "zcode 的首事件解除仍在（zcSettled 分支）");
    ok(adSrc.includes("settle();"), "自定义提供商（makeOpenaiCompat）的首事件解除仍在（settle()）");
    for (const f of ["cline/adapter.cjs", "qoderAdapter.cjs", "autoclaw/adapter.cjs"]) {
      ok(srcOf(f).includes("if (!settled) { settled = true; cancelTimer(); }"), `${f} 有首事件解除语句`);
    }


    const files = fs.readdirSync(proxyDir, { recursive: true })
      .filter((f) => String(f).endsWith(".cjs"))
      .map((f) => String(f).replace(/\\/g, "/"));
    for (const f of files) {
      if (f === "adapters.cjs") continue;
      const src = srcOf(f);
      if (!src.includes("await fetchStream(")) continue;
      ok(/cancelTimer\(\)/.test(src), `${f} 调用了 fetchStream 且带解除语句`);
    }
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }

  console.log(`\n首字节预算守卫：${pass} 绿 / ${failed} 红`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
