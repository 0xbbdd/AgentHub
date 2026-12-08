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
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmp = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-failover-test-"));
process.env.APPDATA = tmp;

async function main() {
  const assert = (cond, msg) => {
    if (!cond) throw new Error("断言失败: " + msg);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const store = require("../electron/backend/proxy/store.cjs");
  const rules = require("../electron/backend/proxy/rules.cjs");
  const pool = require("../electron/backend/proxy/pool.cjs");
  const server = require("../electron/backend/proxy/server.cjs");

  const adapters = require("../electron/backend/proxy/adapters.cjs");

  store.open();
  rules.init();
  assert(Object.keys(server.channelHealthSnapshot()).length === 0, "初始渠道健康快照为空");


  assert(
    typeof server.normalizeChannelFailoverMax === "function" && typeof server.perModelUpstreamBudget === "function",
    "T0 server 应导出故障转移规模纯函数（自测契约）"
  );
  for (const [m, want] of [[1, 6], [2, 6], [3, 6], [4, 6], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10], [10, 11]])
    assert(
      server.perModelUpstreamBudget(true, m) === want,
      `T0 预算 failover=on 上限=${m} 应为 ${want}，实际 ${server.perModelUpstreamBudget(true, m)}`
    );
  assert(server.perModelUpstreamBudget(false, 3) === 6 && server.perModelUpstreamBudget(false, 10) === 6, "T0 failover 关：预算恒 6");
  assert(
    server.normalizeChannelFailoverMax(100) === 10 && server.perModelUpstreamBudget(true, 100) === 11,
    "T0 手改 100 → 上限钳 10、预算 11"
  );
  assert(
    [0, -5, NaN, "abc", 2.5].every((v) => server.perModelUpstreamBudget(true, v) === 6),
    "T0 脏值（0/负数/NaN/字母/小数）一律回存量预算 6"
  );
  assert(
    server.normalizeChannelFailoverMax(0) === 3 && server.normalizeChannelFailoverMax("") === 3 &&
      server.normalizeChannelFailoverMax(NaN) === 3 && server.normalizeChannelFailoverMax(null) === 3 &&
      server.normalizeChannelFailoverMax(-5) === 1,
    "T0 脏值落点与旧运行时逐值一致（0/空/NaN/null → 3，负数 → 1）"
  );
  assert([1, 2, 3, 4, 5].every((m) => server.normalizeChannelFailoverMax(m) === m), "T0 存量档 1~5 归一化逐值不变");


  const srvFlat = fs
    .readFileSync(path.join(__dirname, "..", "electron", "backend", "proxy", "server.cjs"), "utf8")
    .replace(/\s+/g, " ");
  assert(
    /const maxTries = perModelUpstreamBudget\(\s*settings\.channelFailover,\s*settings\.channelFailoverMax\s*\)/.test(srvFlat),
    "T0 maxTries 必须消费 perModelUpstreamBudget"
  );
  assert(!/maxTries = 6 \* modelChain\.length/.test(srvFlat), "T0 预算算式不得回潮为 6 * modelChain.length 硬编码");
  assert(/normalizeChannelFailoverMax\(\s*settings\.channelFailoverMax\s*\)/.test(srvFlat), "T0 队列截断必须消费 normalizeChannelFailoverMax");


  const http = require("node:http");
  const hits = { trae: 0, wba: 0, wb: 0 };
  const mode = { trae: "boom", wba: "ok", wb: "boom" };
  const fake = http.createServer((req, res) => {
    const url = req.url || "";
    req.on("data", () => {});
    req.on("end", () => {
      const channel = url.includes("/trae/") ? "trae" : url.includes("/wba/") ? "wba" : url.includes("/wb/") ? "wb" : "";
      if (!channel) {
        res.writeHead(404);
        res.end();
        return;
      }
      hits[channel]++;
      if (mode[channel] === "gate400") {

        res.writeHead(400, { "content-type": "application/json" });
        res.end('{"error":{"code":"400","message":"Provider rejected this client (HTTP 400): channel-verification failed for unapproved client fingerprint"}}');
        return;
      }
      if (mode[channel] === "param400") {

        res.writeHead(400, { "content-type": "application/json" });
        res.end('{"error":{"code":"400","message":"litellm.BadRequestError: Custom_raccoonException - 该模型始终思考，不支持关闭思考；请使用 low、high 或 max。 (type: ) (request_id: chatcmpl-b20a87f9a12d438fbbe1715962597379)"}}');
        return;
      }
      if (mode[channel] === "boom") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end('{"error":{"message":"upstream 5xx boom"}}');
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (channel === "trae") {
        res.end(
          "event: metadata\n" + 'data: {"conversation_id":"c1"}\n\n' +
          "event: output\n" + 'data: {"response":"TRAEO"}\n\n' +
          "event: token_usage\n" + 'data: {"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}\n\n' +
          "event: done\n" + 'data: {"finish_reason":"stop"}\n\n'
        );
      } else {
        res.end(
          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"glm-5.3","choices":[{"index":0,"delta":{"role":"assistant","content":"' + channel.toUpperCase() + '"},"finish_reason":null}]}\n\n' +
          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"glm-5.3","choices":[{"index":0,"delta":{"content":" ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n' +
          "data: [DONE]\n\n"
        );
      }
    });
  });
  await new Promise((r) => fake.listen(19532, "127.0.0.1", r));


  const headersPath = path.join(rules.rulesDir(), "headers.json");
  const headersBackup = fs.readFileSync(headersPath, "utf8");
  const headersCfg = JSON.parse(headersBackup);
  headersCfg.trae.chatUrl = "http://127.0.0.1:19532/trae/chat";
  headersCfg.trae.mirrorChatUrl = "";
  headersCfg.workbuddy.chatUrl = "http://127.0.0.1:19532/wb/chat";


  headersCfg.workbuddy_ai.consoleChatUrl = "";
  headersCfg.workbuddy_ai.chatUrl = "http://127.0.0.1:19532/wba/chat";
  fs.writeFileSync(headersPath, JSON.stringify(headersCfg, null, 2));
  rules.reload("headers.json");

  const t1 = store.addAccount({ channel: "trae", uid: "ft1", name: "tester@example.com", token: "t-token", source: "paste", expiresAt: Date.now() + 7200000 });
  const w1 = store.addAccount({ channel: "workbuddy_ai", uid: "fw1", name: "WBA备号", token: "w-token", source: "paste", expiresAt: Date.now() + 7200000 });
  store.updateAccount(t1, { credits: 1000, creditsAt: Date.now() });
  store.updateAccount(w1, { credits: 900, creditsAt: Date.now() });

  const cfg = {
    port: 19531, bind: "127.0.0.1", rateLimitPerMin: 120, concurrency: 8,
    routeStrategy: "smart", fixedChannel: "trae", modelOverrides: {}, debugStatus: false,
    humanizeJitter: false, disabledModels: [],
    channelFailover: true, channelFailoverMax: 3,
    channelCooldownMs: 1500, channelCooldownCapMs: 6000,

    retrySameAccountCount: 0,
  };
  const sr = await server.start(() => cfg);
  assert(sr.ok, "网关启动: " + (sr.message || ""));
  const base = "http://127.0.0.1:19531";
  const k = store.createKey({ name: "failover自测", route: "auto", dailyQuota: 0, rateLimit: 0 });
  const call = (payload) =>
    fetch(base + "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + k.secret },
      body: JSON.stringify(payload),
    });
  const bodyMsg = [{ role: "user", content: "hi" }];

  let rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status === 200, "T1 主渠道耗尽后跳备选成功: " + rr.status);
  let jb = await rr.json();
  assert(jb.choices[0].message.content === "WBA ok", "T1 内容来自备选渠道: " + JSON.stringify(jb).slice(0, 120));
  assert(hits.trae === 1 && hits.wba === 1, "T1 主渠道打 1 次（单号打光）+ 备选 1 次: " + JSON.stringify(hits));
  let row = store.recentRequests(1)[0];
  assert(row.channel === "workbuddy_ai", "T1 记账归因备选渠道: " + row.channel);
  assert(/failover:trae→/.test(row.error || ""), "T1 记账轨迹 failover:trae→…: " + row.error);
  assert(!server.channelHealthSnapshot().trae, "T1 单次失败不降级（防抖动）");


  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status === 200, "T2 第二次失败仍内跳成功: " + rr.status);
  await rr.text();
  assert(hits.trae === 2, "T2 连续第二次真实打主渠道: " + JSON.stringify(hits));
  let snap = server.channelHealthSnapshot();
  assert(snap.trae && snap.trae.streak === 0, "T2 连续 2 次失败触发降级（streak=0 起）: " + JSON.stringify(snap.trae));
  row = store.recentRequests(1)[0];
  assert(row.channel === "workbuddy_ai" && /failover:trae→/.test(row.error || ""), "T2 记账轨迹: " + row.error);


  const wbaBefore = hits.wba;
  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status === 200, "T2b 降级避让后成功: " + rr.status);
  await rr.text();
  assert(hits.trae === 2, "T2b 降级渠道零打扰（不再撞墙）: " + JSON.stringify(hits));
  assert(hits.wba === wbaBefore + 1, "T2b 流量走备选");
  row = store.recentRequests(1)[0];
  assert(row.channel === "workbuddy_ai" && !/failover/.test(row.error || ""), "T2b 主渠道即备选，无 failover 标记: " + row.error);


  cfg.routeStrategy = "fixed";
  cfg.fixedChannel = "trae";
  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status === 200, "T3 fixed 路由降级跳备选成功: " + rr.status);
  await rr.text();
  assert(hits.trae === 2, "T3 fixed 也不撞降级渠道: " + JSON.stringify(hits));
  row = store.recentRequests(1)[0];
  assert(row.channel === "workbuddy_ai" && /failover:trae→/.test(row.error || ""), "T3 fixed 轨迹: " + row.error);
  cfg.routeStrategy = "smart";

  pool.noteSuccess(t1);
  store.updateAccount(t1, { status: "online", coolUntil: 0, coolReason: "" });
  await sleep(1600);
  const t4aStart = Date.now();


  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status === 200, "T4a 半开探测失败仍跳备选成功: " + rr.status);
  await rr.text();
  assert(hits.trae === 3, "T4a 半开真实探测了主渠道: " + JSON.stringify(hits));
  snap = server.channelHealthSnapshot();
  assert(snap.trae && snap.trae.streak === 1, "T4a 半开再失败 streak=1: " + JSON.stringify(snap.trae));
  const total1 = snap.trae.until - t4aStart;
  assert(total1 > 2800 && total1 < 3400, "T4a 指数退避 2×base(1500ms)=3000ms: " + total1);

  pool.noteSuccess(t1);
  store.updateAccount(t1, { status: "online", coolUntil: 0, coolReason: "" });
  await sleep(3100);
  const t4bStart = Date.now();
  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status === 200, "T4b 二次半开失败仍跳备选成功: " + rr.status);
  await rr.text();
  assert(hits.trae === 4, "T4b 半开真实探测了主渠道: " + JSON.stringify(hits));
  snap = server.channelHealthSnapshot();
  assert(snap.trae && snap.trae.streak === 2, "T4b 三连失败 streak=2: " + JSON.stringify(snap.trae));
  const total2 = snap.trae.until - t4bStart;
  assert(total2 > 5800 && total2 < 6400, "T4b 指数退避 4×base=6000ms（封顶）: " + total2);


  mode.trae = "ok";


  pool.noteSuccess(t1);
  store.updateAccount(t1, { status: "online", coolUntil: 0, coolReason: "" });
  await sleep(6100);
  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status === 200, "T4c 半开回切成功: " + rr.status);
  jb = await rr.json();
  assert(jb.choices[0].message.content === "TRAEO", "T4c 内容来自回切的主渠道: " + JSON.stringify(jb).slice(0, 400));
  assert(hits.trae === 5, "T4c 回切后真实打到主渠道: " + JSON.stringify(hits));
  row = store.recentRequests(1)[0];
  assert(row.channel === "trae", "T4c 回切记账归因主渠道: " + row.channel);
  assert(!server.channelHealthSnapshot().trae, "T4c 成功后降级态清零（streak 一并清）");


  mode.trae = "boom";
  cfg.routeStrategy = "fixed";
  cfg.fixedChannel = "trae";
  cfg.channelFailover = false;
  const wbaHitsBefore = hits.wba;
  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status >= 500, "T5a 关 failover 后主渠道失败如实报错: " + rr.status);
  await rr.text();
  assert(hits.wba === wbaHitsBefore, "T5a 备选渠道零打扰: " + JSON.stringify(hits));
  assert(!server.channelHealthSnapshot().trae, "T5a 单次失败不降级");
  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status >= 500, "T5b 第二次失败仍如实报错: " + rr.status);
  await rr.text();
  assert(hits.trae === 7, "T5b 连败 2 次均真实尝试: " + JSON.stringify(hits));
  assert(server.channelHealthSnapshot().trae, "T5b 连败 2 次触发降级");
  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status === 503, "T5c 降级中跳无可跳报 503: " + rr.status);
  const t5err = (await rr.json()).error.message;
  assert(/降级中/.test(t5err), "T5c 报错含降级原因: " + t5err);
  assert(hits.trae === 7, "T5c 降级渠道不被真实请求: " + JSON.stringify(hits));
  cfg.routeStrategy = "smart";
  cfg.channelFailover = true;


  mode.wba = "boom";
  await sleep(1700);
  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status >= 500, "T6 全渠道失败报错: " + rr.status);
  const t6err = (await rr.json()).error.message;

  const m6 = /已尝试 (\d+) 个渠道（([^）]+)）/.exec(t6err);
  assert(m6, "T6 轨迹格式应含「已尝试 N 个渠道（…）」: " + t6err);

  const trailItems = m6[2].split(" → ");
  const trail = trailItems.map((s) => String(s).replace(/\(.*$/, ""));
  assert(
    trailItems.every((s) => /\([^)]*\)$/.test(s)),
    "T6 轨迹每一项都应带账号括号（渠道名(账号…)）: " + m6[2]
  );

  const traeItem = trailItems.find((s) => s.startsWith("trae(")) || "";
  assert(/\(.+\)$/.test(traeItem), "T6 trae 轨迹应带账号名: " + traeItem);

  assert(!t6err.includes("tester@example.com"), "T6 轨迹不得原样带出邮箱账号名: " + t6err);
  assert(/te····@example\.com/.test(t6err), "T6 邮箱账号名应按 maskAccountName 脱敏: " + t6err);
  assert(
    trail.length === cfg.channelFailoverMax,
    `T6 轨迹条数应等于 channelFailoverMax 预算（${cfg.channelFailoverMax}），实际 ${trail.length}：${trail.join("/")}`
  );
  assert(trail[0] === "trae", "T6 轨迹以主渠道 trae 开头: " + trail.join("→"));
  assert(
    trail.includes("trae") && trail.includes("workbuddy_ai") &&
      trail.indexOf("trae") < trail.indexOf("workbuddy_ai"),
    "T6 轨迹含真实打过的 trae→workbuddy_ai 且相对有序: " + trail.join("→")
  );

  const accountChannels = new Set(["trae", "workbuddy_ai"]);
  assert(
    trail.some((c) => !accountChannels.has(c)),
    "T6 无账号渠道（poolEmpty）也应计入轨迹: " + trail.join("→")
  );

  const owners6 = new Set(adapters.modelOwners("glm-5.3"));
  for (const c of trail) {
    assert(owners6.has(c), `T6 轨迹渠道 ${c} 应拥有该模型（owners=${[...owners6].join("/")}）`);
  }


  mode.trae = "ok";
  mode.wba = "ok";
  pool.noteSuccess(t1);
  pool.noteSuccess(w1);
  store.updateAccount(t1, { status: "online", coolUntil: 0, coolReason: "" });
  store.updateAccount(w1, { status: "online", coolUntil: 0, coolReason: "" });
  await sleep(3300);
  rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
  assert(rr.status === 200, "T7 恢复后成功: " + rr.status);
  await rr.text();
  snap = server.channelHealthSnapshot();
  assert(!snap.trae, "T7 trae 成功清零: " + JSON.stringify(snap));
  assert(hits.wb === 0, "T7 无账号且目录无此模型的渠道从未被打");


  {
    mode.trae = "ok";
    mode.wba = "gate400";
    pool.noteSuccess(t1);
    pool.noteSuccess(w1);
    store.updateAccount(t1, { status: "online", coolUntil: 0, coolReason: "" });
    store.updateAccount(w1, { status: "online", coolUntil: 0, coolReason: "" });
    store.updateKey(k.id, { route: "workbuddy_ai" });
    const h8 = { ...hits };
    rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
    const b8 = await rr.text();
    assert(rr.status === 200, "T8 渠道身份拒绝应跳备选成功: " + rr.status + " " + b8.slice(0, 200));
    assert(hits.wba === h8.wba + 1 && hits.trae === h8.trae + 1, "T8 被拒渠道打一次 + 备选打一次: " + JSON.stringify(hits));
    const acc8 = store.getAccount(w1);
    assert(!acc8.coolUntil && !acc8.coolReason, `T8 被拒渠道的账号不得被罚冷却: coolUntil=${acc8.coolUntil} reason=${acc8.coolReason}`);
    row = store.recentRequests(1)[0];
    assert(/failover:workbuddy_ai→trae/.test(row.error || ""), "T8 轨迹如实记 failover:workbuddy_ai→trae: " + row.error);
    store.updateKey(k.id, { route: "auto" });
  }


  {
    mode.trae = "param400";
    mode.wba = "ok";
    store.updateAccount(t1, { status: "online", coolUntil: 0, coolReason: "" });
    store.updateKey(k.id, { route: "trae" });
    const h9 = { ...hits };
    rr = await call({ model: "glm-5.3", stream: false, messages: bodyMsg });
    const b9 = await rr.text();
    assert(rr.status === 400, "T9 真参数 400 必须原样透传: " + rr.status + " " + b9.slice(0, 200));
    assert(hits.wba === h9.wba, "T9 参数类错误不得跳备选（白绕一圈多烧额度）: " + JSON.stringify(hits));
    assert(/不支持关闭思考/.test(b9), "T9 文案应带上游原文: " + b9.slice(0, 240));
    assert(/request_id=chatcmpl-/.test(store.recentRequests(1)[0].error || ""), "T9 记账要留 request_id（200 字截断会切掉它）: " + store.recentRequests(1)[0].error);
    store.updateKey(k.id, { route: "auto" });
    mode.trae = "ok";
  }


  {
    const ownersRev = adapters.modelOwners("glm-5.3", { modelReverseAliases: { "glm-5.3": { raccoon: "sn-glm-5-3-flash" } } });
    assert(ownersRev[0] === "raccoon", "T10 反向映射命中的渠道排最前: " + ownersRev.join("/"));
    assert(ownersRev.length >= 2, "T10 反向映射不得收窄备选（实际 " + ownersRev.join("/") + "）");


    const realCatPaw = adapters.ADAPTERS.catpaw;
    let catPawHits = 0;
    adapters.ADAPTERS.catpaw = {
      ...realCatPaw,
      models: () => ["kimi-k3"],
      stateful: () => true,
      chatSession: async () => {
        catPawHits++;
        throw Object.assign(new Error("CatPaw should not receive a virtual reverse-alias name"), { status: 400 });
      },
    };
    try {
      cfg.modelReverseAliases = {
        "rev-failover": { trae: "glm-5.3", workbuddy_ai: "glm-5.3", catpaw: "rev-failover" },
      };
      mode.trae = "ok";

      store.updateAccount(t1, { status: "online", coolUntil: 0, coolReason: "" });
      store.updateKey(k.id, { route: "catpaw" });
      const h10 = { ...hits };
      rr = await call({ model: "rev-failover", stream: false, messages: bodyMsg });
      const b10 = await rr.text();
      assert(rr.status === 200, "T10 指定无效映射渠道时应落到有效渠道: " + rr.status + " " + b10.slice(0, 200));
      assert(catPawHits === 0, "T10 自映射的 CatPaw 渠道不得收到请求");
      assert(hits.trae === h10.trae + 1, "T10 实际请求打到已配置映射的 trae: " + JSON.stringify(hits));
      row = store.recentRequests(1)[0];
      assert(row.channel === "trae" && /rev→glm-5\.3/.test(row.error || ""), "T10 记账为 trae + rev→glm-5.3: " + row.error);
      store.updateKey(k.id, { route: "auto" });
      cfg.modelReverseAliases = {};
    } finally {
      adapters.ADAPTERS.catpaw = realCatPaw;
    }
  }


  fs.writeFileSync(headersPath, headersBackup);
  rules.reload("headers.json");
  await new Promise((r) => fake.close(r));
  server.stop();
  store.deleteKey(k.id);
  store.removeAccount(t1);
  store.removeAccount(w1);
  console.log("FAILOVER SELFTEST OK（跨渠道跳转 / 降级避让 / fixed 跳备选 / 半开翻倍 / 成功回切清零 / 开关 / 全渠道轨迹 / 渠道身份拒绝自救不罚号 / 真参数 400 不放宽 / 反向映射不收窄备选 / 上限归一化与预算边界 T0）");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("FAILOVER SELFTEST FAIL:", e);
    process.exit(1);
  });
