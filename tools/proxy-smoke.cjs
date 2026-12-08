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

const tmp = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-proxy-test-"));
process.env.AGENTHUB_DATA_DIR = path.join(tmp, "AgentHub");
process.env.APPDATA = tmp;

async function main() {
  const assert = (cond, msg) => {
    if (!cond) throw new Error("断言失败: " + msg);
  };
  const store = require("../electron/backend/proxy/store.cjs");
  const rules = require("../electron/backend/proxy/rules.cjs");
  const util = require("../electron/backend/proxy/util.cjs");
  const pool = require("../electron/backend/proxy/pool.cjs");
  const adapters = require("../electron/backend/proxy/adapters.cjs");
  const discovery = require("../electron/backend/proxy/discovery.cjs");


  store.open();
  console.log("db driver:", store.driver());
  assert(store.listAgents().length === store.CHANNELS.length, `渠道种子数 = CHANNELS 数（${store.CHANNELS.length}：${store.CHANNELS.map((c) => c.id).join("/")}）`);

  const report = adapters.consistencyReport();
  assert(!report.channelsWithoutAdapter.length && !report.adaptersWithoutChannel.length,
    `CHANNELS↔ADAPTERS 双表一致（缺适配器：${report.channelsWithoutAdapter.join("/")}；缺渠道：${report.adaptersWithoutChannel.join("/")}）`);

  for (const [ch, ad] of Object.entries(adapters.ADAPTERS)) adapters.assertAdapterContract(ch, ad);
  let contractThrew = "";
  try {
    adapters.assertAdapterContract("残缺渠道", { cfg() {}, models() { return []; } });
  } catch (e) {
    contractThrew = String((e && e.message) || e);
  }
  assert(/缺少必需的适配器方法 chat/.test(contractThrew), "契约断言：缺 chat 的残缺适配器启动期报错（实际：" + (contractThrew || "未抛错") + "）");


  const k = store.createKey({ name: "自测", route: "auto", dailyQuota: 10, rateLimit: 0 });
  assert(k.secret.startsWith("sk-") && k.secret.length === 51, "sk- + 48 hex");
  const found = store.findKeyBySecret(k.secret);
  assert(found && found.name === "自测", "哈希查找命中");
  assert(!store.findKeyBySecret("sk-wrong"), "错误 Key 不命中");
  store.updateKey(k.id, { enabled: false, dailyQuota: 99 });
  assert(store.findKeyBySecret(k.secret).enabled === false, "停用即时生效");
  store.updateKey(k.id, { enabled: true });


  const aid = store.addAccount({ channel: "trae", uid: "u1", name: "测试号", token: "tok", refreshToken: "ref", source: "paste", expiresAt: Date.now() + 86400000 });
  store.updateAccount(aid, { credits: 500, creditsAt: Date.now() });
  const pick = pool.pickAccount("trae", "expire_first", []);
  assert(pick && pick.name === "测试号", "池内选号");
  const summary = pool.poolSummary("trae");
  assert(summary.totalCredits === 500 && summary.onlineCount === 1, "号池聚合");
  assert(pool.poolSummary("workbuddy").onlineCount === 0 && pool.poolSummary("workbuddy_ai").onlineCount === 0, "其余渠道空池");
  const sec = store.accountSecrets(store.getAccount(aid));
  assert(sec.token === "tok" && sec.refreshToken === "ref", "凭据加解密往返");
  pool.coolAccount(aid, "rate");
  assert(pool.poolAccounts("trae")[0].status === "cooling", "429 冷却 60s");
  assert(!pool.pickAccount("trae", "expire_first", []), "冷却账号不参与调度");
  pool.coolAccount(aid, "credit");
  assert(store.getAccount(aid).status === "exhausted", "402 耗尽至次日");
  pool.coolAccount(aid, "rate");


  rules.init();
  assert(Object.keys(rules.get("model_map.json")).length >= 5, "model_map 默认表");
  assert(rules.list().every((r) => r.ok), "规则文件全部可解析");
  assert(fs.existsSync(rules.rulesDir()), "rules 目录已创建");


  const trae = adapters.get("trae");
  const tb = trae.rewriteBody("deepseek-v4-flash", {
    model: "deepseek-v4-flash",
    messages: [
      { role: "user", content: "你好" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "fn", arguments: { a: 1 } } }, { id: "c2", type: "function", function: { name: "", arguments: "{}" } }] },
    ],
    tools: [{ type: "function", function: { name: "fn", parameters: { type: "object" } } }],
    tool_choice: { type: "function", function: { name: "fn" } },
    stream: false,
  }, { id: "acc1", uid: "u1" });
  assert(tb.config_name === "DeepSeek-V4-Flash" && tb.model === "DeepSeek-V4-Flash", "模型映射（config_name/model 同值）");
  assert(tb.stream === true && tb.function === "solo_work_lite" && tb.workspace_id === "e04cdd" && tb.mode === "FunctionCall", "必填注入");

  const tAgent = trae.rewriteBody("glm-5.3-flash", { model: "glm-5.3-flash", messages: [{ role: "user", content: "x" }] }, { id: "acc1", uid: "u1" });
  assert(tAgent.function === "solo_agent", "function 分发：glm-5.3-flash → solo_agent");
  assert(Array.isArray(tb.messages[0].content) && tb.messages[0].content[0].type === "text", "内容数组化");
  assert(tb.messages[1].tool_calls.length === 1 && tb.messages[1].tool_calls[0].function_call.name === "fn", "tool_calls 改写 + 空 name 剔除");
  assert(typeof tb.tools[0].function.parameters === "string", "parameters 序列化");
  assert(tb.tool_choice === "fn", "tool_choice 归一");
  const th = trae.headers({ id: "acc1" }, { token: "jwt123" });
  assert(th.authorization === "Cloud-IDE-JWT jwt123" && th["x-ide-token"] === "jwt123" && th["x-device-id"], "Trae 认证头");

  const wb = adapters.get("workbuddy");
  const wbody = wb.rewriteBody("gpt-5", {
    model: "gpt-5",
    messages: [
      { role: "system", content: "You are Claude Code, Anthropic's official CLI.", cc_trace: "x", "x-anthropic-billing": 1 },
      { role: "user", content: "hi" },
      { role: "user", content: "merge me" },

      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }, { id: "c2", type: "function", function: { name: "f2", arguments: "{}" } }] },
      { role: "tool", content: "keep", tool_call_id: "c1" },
      { role: "tool", content: "separate", tool_call_id: "c2" },
    ],
    tool_choice: { type: "function", function: { name: "f" } },
    max_completion_tokens: 100,
  });
  assert(wbody.max_tokens === 100 && !("max_completion_tokens" in wbody), "max_completion_tokens → max_tokens 翻译");
  assert(wbody.stream === true, "WB 强制流式");
  assert(wbody.tool_choice === "f", "WB tool_choice 对象→string");
  assert(!("cc_trace" in wbody.messages[0]) && !("x-anthropic-billing" in wbody.messages[0]), "指纹键剥离");
  assert(wbody.messages[0].content.includes("CodeBuddy"), "模板最小改写");
  assert(
    wbody.messages.length === 5 && wbody.messages[1].content.includes("merge me") && wbody.messages[3].content === "keep" && wbody.messages[4].content === "separate",
    "连续同角色合并（tool 例外，孤儿 tool 清理）"
  );
  const wh = wb.headers({ uid: "u9" }, { token: "wbtoken" });
  assert(
    wh.authorization === "Bearer wbtoken" && wh["x-product"] === "WorkBuddy" && wh["x-agent-purpose"] === "conversation" && wh["x-codebuddy-request"] === "1" && !("x-refresh-token" in wh),
    "WB 头矩阵（桌面端指纹，无 X-Refresh-Token 红线）"
  );
  assert(wh["user-agent"].includes("WorkBuddy"), "UA 伪装");
  assert(typeof wbody.prompt_cache_key === "string" && wbody.prompt_cache_key.startsWith("agenthub-"), "prompt_cache_key 注入");

  const wDeep = wb.rewriteBody("deepseek-v3.2", { model: "deepseek-v3.2", messages: [{ role: "user", content: "hi" }] });
  assert(wDeep.thinking && wDeep.thinking.type === "enabled" && wDeep.reasoning_effort === "high", "deepseek thinking 注入");

  const wMulti = wb.rewriteBody("gpt-5", {
    model: "gpt-5",
    messages: [
      { role: "user", content: [{ type: "text", text: "看图" }, { type: "image_url", image_url: { url: "http://img/x.png" } }] },
      { role: "user", content: "再看这张" },
    ],
  });
  assert(wMulti.messages.length === 2 && Array.isArray(wMulti.messages[0].content) && wMulti.messages[0].content.some((p) => p.type === "image_url"), "合并不丢多模态 part");

  const wPack = wb.rewriteBody("gpt-5", {
    model: "gpt-5",
    messages: [
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
      { role: "user", content: "夹在中间的通知" },
      { role: "tool", content: "ok", tool_call_id: "c1" },
    ],
  });
  assert(wPack.messages[0].role === "assistant" && wPack.messages[1].role === "tool" && wPack.messages[2].role === "user" && wPack.messages[2].content.includes("夹在中间"), "工具组重排：tool 在非 tool 消息前");

  const nrOut = util.normalizeRoles([
    { role: "developer", content: "sys" },
    { role: "user", content: "hi" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
    { role: "function", content: "legacy result", name: "f" },
    { role: "function", content: "typed result", tool_call_id: "c1" },
  ]);
  assert(nrOut[0].role === "system", "developer → system");
  assert(nrOut[1].role === "user", "user 原样保留");
  assert(nrOut[3].role === "user" && nrOut[3].content === "legacy result", "legacy function（无 tool_call_id）→ user，content 不丢");
  assert(nrOut[4].role === "tool" && nrOut[4].tool_call_id === "c1", "function（带 tool_call_id）→ tool");

  const nrTwice = util.normalizeRoles(nrOut);
  assert(nrTwice === nrOut && nrTwice.every((m) => ["system", "user", "assistant", "tool"].includes(m.role)), "归一后 role 全在交集内且幂等");
  assert(util.normalizeRoles(null) === null, "normalizeRoles 对非数组原样返回");
  assert(util.normalizeRoles([null, "x", { noRole: 1 }]) !== undefined, "非法消息项不抛（不因此拒绝请求）");

  const nrWarn = [];
  const nrRealWarn = console.warn;
  console.warn = (...a) => { nrWarn.push(a.join(" ")); };
  let nrUnknown;
  try {
    nrUnknown = util.normalizeRoles([
      { role: "tool_result", content: "a" },
      { role: "user", content: "hi" },
      { role: "tool_result", content: "b" },
      { role: "__bogus__", content: "c" },
    ]);
  } finally {
    console.warn = nrRealWarn;
  }
  assert(nrUnknown[0].role === "tool_result" && nrUnknown[3].role === "__bogus__", "未知 role 保持原样（不猜语义、不改写）");
  assert(nrWarn.length === 1 && nrWarn[0].includes("tool_result") && nrWarn[0].includes("__bogus__") && nrWarn[0].includes("×2"), "未知 role 记 warning 且同 role 合并计数（长会话不刷屏）");
  const nrWarnClean = [];
  console.warn = (...a) => { nrWarnClean.push(a.join(" ")); };
  try { util.normalizeRoles([{ role: "system", content: "s" }, { role: "user", content: "u" }]); } finally { console.warn = nrRealWarn; }
  assert(nrWarnClean.length === 0, "全部已知 role 时不产生 warning 噪音");

  const nrCase = util.normalizeRoles([{ role: "User", content: "a" }, { role: " ASSISTANT ", content: "b" }, { role: "System", content: "c" }]);
  assert(nrCase[0].role === "user" && nrCase[1].role === "assistant" && nrCase[2].role === "system", "大小写/空白变体（User/ASSISTANT/System）归一为小写");

  const nrBody = util.normalizeRoles([
    { role: "developer", content: "sys" },
    { role: "user", content: "hi" },
  ]);
  const nrTrae = adapters.get("trae").rewriteBody("Doubao-Seed-2.1-Pro", { model: "Doubao-Seed-2.1-Pro", messages: nrBody.map((m) => ({ ...m })) }, { id: "acc1", uid: "u1" });
  const nrRaccoon = adapters.get("raccoon").rewriteBody("raccoon-chat-ml-5-5", { model: "raccoon-chat-ml-5-5", messages: nrBody.map((m) => ({ ...m })) });
  const nrOk = (out) => out.messages.every((m) => ["system", "user", "assistant", "tool"].includes(m.role));
  assert(nrOk(nrTrae) && nrOk(nrRaccoon), "归一后 trae / raccoon 均只收到交集角色");

  const qoderAdapter = require("../electron/backend/proxy/qoderAdapter.cjs");
  const zcodeAnthropic = require("../electron/backend/proxy/zcodeAnthropic.cjs");
  const nrLegacy = util.normalizeRoles([
    { role: "developer", content: "sys-directive" },
    { role: "user", content: "hi" },
    { role: "function", content: "legacy-result", name: "f" },
  ]);
  const qMsgs = qoderAdapter.toQoderMessages(nrLegacy);
  const qText = JSON.stringify(qMsgs);
  assert(qMsgs.length === 3 && qText.includes("sys-directive") && qText.includes("legacy-result"), "qoder：归一后 developer/function 不再被 toQoderMessages 静默丢弃");
  const zOut = zcodeAnthropic.toAnthropic("glm-5.3-flash", { model: "glm-5.3-flash", messages: nrLegacy.map((m) => ({ ...m })) });
  const zText = JSON.stringify(zOut);
  assert(zText.includes("sys-directive") && zText.includes("legacy-result"), "zcode：归一后 developer 并入 system、legacy function 不再被丢弃");
  console.log("role layer ok（developer→system / function→tool|user / 幂等 / 非法输入不抛 / qoder+zcode 静默丢弃已堵）");

  assert(adapters.mergedModels().length > 5, "合并模型目录");
  const rawCatPawModels = adapters.channelModelIds("catpaw");
  assert(rawCatPawModels.includes("kimi-k3") && !rawCatPawModels.includes("AgentHub-1.0"), "反向映射候选只含 CatPaw 原始模型，不含统一请求名");
  const selfMapCfg = { modelReverseAliases: { "AgentHub-1.0": { catpaw: "AgentHub-1.0", lobster: "glm-5.3" } } };
  assert(adapters.resolveModelTarget("AgentHub-1.0", "catpaw", selfMapCfg) === null, "历史自映射不得被当成 CatPaw 可转发目标");
  assert(!adapters.modelOwners("AgentHub-1.0", selfMapCfg).includes("catpaw"), "自映射渠道不得进入反向映射归属");
  assert(adapters.modelOwners("gpt-5").length === 1 && adapters.modelOwners("gpt-5")[0] === "workbuddy", "gpt-5 归属 CN workbuddy（AI 区目录已无此型号）");
  assert(adapters.modelOwners("deepseek-v4.1-flash").length === 1 && adapters.modelOwners("deepseek-v4.1-flash")[0] === "workbuddy_ai", "deepseek-v4.1-flash 归属国际版 workbuddy_ai");
  assert(adapters.modelOwners("deepseek-v4-flash")[0] === "trae", "单源模型归属");


  const rc = adapters.get("raccoon");
  assert(rc && rc.id === "raccoon", "raccoon 适配器注册");
  assert(store.CHANNELS.some((c) => c.id === "raccoon"), "store.CHANNELS 含 raccoon");
  assert(adapters.modelOwners("raccoon-chat-ml-5-5")[0] === "raccoon", "raccoon-chat-ml-5-5 归属 raccoon");

  const qd = adapters.get("qoder");
  assert(qd && qd.id === "qoder", "qoder 适配器注册");
  assert(store.CHANNELS.some((c) => c.id === "qoder"), "store.CHANNELS 含 qoder");
  const intlOn = !!store.QODER_INTL_ENABLED;
  assert(!!adapters.get("qoder_intl") === intlOn, `qoder_intl 适配器注册状态与开关(${intlOn}) 一致`);
  assert(store.CHANNELS.some((c) => c.id === "qoder_intl") === intlOn, `CHANNELS 中 qoder_intl 与开关一致`);
  const qoderList = [["qoder", qd, "https://gateway.qoder.com.cn"]];
  if (intlOn) qoderList.push(["qoder_intl", adapters.get("qoder_intl"), "https://api2.qoder.sh"]);
  for (const [id, ad, gw] of qoderList) {
    const need = ["cfg", "models", "fetchModels", "headers", "rewriteBody", "chat", "queryCredits", "refreshToken"];
    assert(need.every((k) => typeof ad[k] === "function"), `${id} 适配器十件套齐备`);
    assert(ad.cfg().gateway === gw, `${id} cfg.gateway 指向 ${gw}`);

    if (id === "qoder") {
      assert(ad.models().length >= 14, `${id} 静态兜底模型表 ≥14`);
    } else {
      assert(Array.isArray(ad.models()), `${id} models() 返回数组`);
      assert(ad.models().length === 0, `${id} 不得继承 CN 静态兜底（无目录时清单为空）`);
    }


    const h = ad.headers();
    assert(!("authorization" in h) && !("Authorization" in h), `${id} headers() 不含 Authorization（签名下沉 chat()）`);
    assert(typeof h["user-agent"] === "string" && h.accept === "text/event-stream", `${id} headers() 基础头正确`);
  }

  const dfOwners = adapters.modelOwners("dfmodel");
  assert(dfOwners.length === 1 && dfOwners[0] === "qoder", "dfmodel 仅归 qoder（INTL 不得幽灵归属）");
  if (intlOn) {
    const intlAd = adapters.get("qoder_intl");
    assert(!intlAd.models().includes("dfmodel"), "qoder_intl 清单不含 CN 专属模型 dfmodel");
  }
  const qModels = qd.models();
  for (const other of ["trae", "workbuddy", "workbuddy_ai", "raccoon", "zcode", "lobster", "modelscope"]) {
    const om = adapters.get(other).models();
    const clash = qModels.filter((m) => om.includes(m));
    assert(clash.length === 0, `qoder 模型与 ${other} 零重名（无路由歧义）`);
  }

  const acOn = !!store.AUTOCLAW_INTL_ENABLED;
  for (const id of ["autoclaw"]) {
    const ad = adapters.get(id);
    assert(ad && ad.id === id, `${id} 适配器注册`);
    assert(store.CHANNELS.some((c) => c.id === id), `store.CHANNELS 含 ${id}`);
    assert(!!adapters.get("autoclaw_intl") === acOn && store.CHANNELS.some((c) => c.id === "autoclaw_intl") === acOn,
      `autoclaw_intl 注册状态与开关(${acOn}) 一致（ADAPTERS 与 CHANNELS 双侧）`);
    const need = ["cfg", "models", "fetchModels", "headers", "rewriteBody", "chat", "queryCredits", "refreshToken", "checkin", "checkinStatus"];
    assert(need.every((k) => typeof ad[k] === "function"), `${id} 适配器十件套齐备`);
    assert(ad.models().includes("glm-5.3") && ad.models().includes("glm-5.3-flash"), `${id} 静态兜底模型表`);
    assert(adapters.modelOwners("glm-5.3").includes(id), `glm-5.3 归属含 ${id}`);
    const acH = ad.headers();
    assert(!("authorization" in acH) && !("x-authorization" in acH), `${id} headers() 不含认证头（X-Authorization 由 chat 按账号现场出）`);
    const acR = ad.rewriteBody("glm-5.3", { messages: [{ role: "user", content: "hi" }], max_tokens: 1024 }, { id: "a1", uid: "u" }, {});
    assert(acR.routeModelId === "zaicoding_glm-5.3" && acR.body.model === "glm-5.3", `${id} rewriteBody 解析路由 ID + 剥前缀 model`);
    assert(acR.body.max_tokens === 10000, `${id} rewriteBody 归一小 max_tokens`);
    assert(acR.body.messages[0].role === "system" && /OpenClaw/.test(acR.body.messages[0].content), `${id} rewriteBody 前置 OpenClaw 身份前缀`);

    const sharedBody = { messages: [{ role: "user", content: "hi" }], max_tokens: 512 };
    ad.rewriteBody("glm-5.3", sharedBody, { id: "a1" }, {});
    assert(sharedBody.messages.length === 1 && !("model" in sharedBody) && sharedBody.max_tokens === 512, `${id} rewriteBody 不污染入参 body`);
  }
  const qBody = qd.rewriteBody("dfmodel", { messages: [{ role: "user", content: "hi" }], temperature: 0.2 }, { uid: "u" }, {});
  assert(qBody.model_config && qBody.model_config.key === "dfmodel" && qBody.model_config.format === "openai", "qoder rewriteBody 产出 QoderInferRequest");
  assert(qBody.request_id === qBody.request_set_id && Array.isArray(qBody.messages) && Array.isArray(qBody.tools), "qoder rewriteBody 结构正确");
  assert(qBody.messages[0].content[0].type === "text" && qBody.temperature === 0.2, "qoder rewriteBody 消息归一 + 采样参数透传");
  assert(rc.mapModel("raccoon-chat") === "raccoon-chat-ml-5-5" && rc.mapModel("raccoon-chat-ml") === "raccoon-chat-ml-5-5", "raccoon 模型别名归一");
  const rbody = rc.rewriteBody("raccoon-chat", { model: "raccoon-chat", conversation_id: "x", prompt_cache_key: "y", messages: [{ role: "user", content: "hi" }], temperature: 0.7 });
  assert(rbody.model === "raccoon-chat-ml-5-5" && rbody.stream === true && rbody.stream_options.include_usage === true, "raccoon rewriteBody 强制流式+include_usage");
  assert(!("conversation_id" in rbody) && !("prompt_cache_key" in rbody) && rbody.temperature === 0.7, "raccoon rewriteBody 剥内部字段、标准字段透传");

  assert(rc.refreshWindowSec === 300, "raccoon 预刷新窗口 = 300s");
  const raccoonAuth = require(path.join(__dirname, "..", "electron", "backend", "proxy", "raccoonAuth.cjs"));
  assert(raccoonAuth.AUTH_KEYS.length === 3 && raccoonAuth.AUTH_KEYS.includes("refresh_token"), "raccoonAuth 凭据三键");
  assert(typeof raccoonAuth.ownedTokens === "function" && typeof raccoonAuth.tokenUid === "function", "raccoonAuth 归属校验接口");
  assert(raccoonAuth.ownedTokens("someone", "") === null || raccoonAuth.ownedTokens("someone", "") === undefined, "无本地文件时 ownedTokens 不认领");
  const rcUid = raccoonAuth.tokenUid("x." + Buffer.from(JSON.stringify({ iss: "6f66ba", sid: "9a" })).toString("base64url") + ".y");
  assert(rcUid === "6f66ba", "raccoonAuth.tokenUid 认 iss（与 scanRaccoon 同口径）");

  const raccoonBegin = await discovery.beginOAuth("raccoon", () => {});
  assert(raccoonBegin.ok === true && raccoonBegin.mode === "window", "raccoon OAuth 主路径为内嵌授权窗（mode=window）");

  const raccoonPaste = await discovery.submitCallbackUrl("not-a-deeplink");
  assert(raccoonPaste.ok === false && /授权码/.test(raccoonPaste.message || ""), "raccoon 手动粘贴深链兜底可用（无授权码时如实拦截）");
  discovery.cancelOAuth();


  console.log("raccoon adapter ok");

  const lb = adapters.get("lobster");
  assert(lb && lb.id === "lobster", "lobster 适配器注册");
  assert(store.CHANNELS.some((c) => c.id === "lobster"), "store.CHANNELS 含 lobster");
  const lbCfg = rules.get("headers.json").lobster;
  assert(lbCfg.chatUrl === "https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions", "lobster 对话端点为原生 OpenAI 路径");
  assert(lbCfg.checkinPlacement === "desktop_sidebar", "lobster 签到活动槽 = desktop_sidebar");
  assert(typeof lbCfg.versionUrl === "string" && lbCfg.versionUrl.includes("api-overmind.youdao.com"), "lobster 版本号来源为官方更新接口");
  assert(lb.models().length >= 16, `lobster 静态模型表 ≥16（实际 ${lb.models().length}）`);
  assert(adapters.modelOwners("deepseek-v4-pro").includes("lobster"), "deepseek-v4-pro 归属含 lobster");

  const lbBody = lb.rewriteBody("deepseek-v4-pro", { model: "deepseek-v4-pro", messages: [{ role: "user", content: "hi" }], stream: false, conversation_id: "x" });
  assert(lbBody.stream === true && lbBody.stream_options.include_usage === true, "lobster rewriteBody 强制流式 + include_usage");
  assert(!("conversation_id" in lbBody), "lobster rewriteBody 剥离内部字段");
  assert(lb.mapModel("DeepSeek-V4-Pro") === "deepseek-v4-pro" && lb.mapModel("deepseek_v4_pro") === "deepseek-v4-pro", "lobster 模型名归一（大小写/下划线容错）");

  assert(typeof lb.refreshVersion === "function", "lobster 具备动态版本号获取（签到门禁依赖）");

  for (const k of ["checkin", "checkinStatus", "queryCredits", "refreshToken", "fetchModels"]) {
    assert(typeof lb[k] === "function", `lobster 具备 ${k}`);
  }

  const lbBegin = await discovery.beginOAuth("lobster", () => {});
  assert(lbBegin.ok === true && lbBegin.mode === "loopback", "lobster OAuth 走回环（mode=loopback）");
  assert(/lobsterai\.youdao\.com\/portal#\/login/.test(lbBegin.url || ""), "lobster 登录 URL 指向官方门户");
  assert(/redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fauth%2Fcallback/.test(lbBegin.url || ""), "lobster 回调地址为本机回环 /auth/callback");
  discovery.cancelOAuth();
  console.log("lobster adapter ok");

  const msAd = adapters.get("modelscope");
  assert(msAd && msAd.id === "modelscope", "modelscope 适配器注册");
  assert(store.CHANNELS.some((c) => c.id === "modelscope"), "store.CHANNELS 含 modelscope");
  assert(adapters.modelOwners("deepseek-ai/DeepSeek-V4.1-Flash")[0] === "modelscope", "deepseek-ai/DeepSeek-V4.1-Flash 归属 modelscope");

  const msModels = msAd.models();
  assert(msModels.length >= 20, `modelscope 静态模型表 ≥20（实际 ${msModels.length}）`);
  for (const other of ["trae", "workbuddy", "workbuddy_ai", "raccoon", "zcode", "lobster", "qoder"]) {
    const om = adapters.get(other).models();
    const clash = msModels.filter((m) => om.includes(m));
    assert(clash.length === 0, `modelscope 模型与 ${other} 零重名（无路由歧义）`);
  }
  const msBody = msAd.rewriteBody("deepseek-ai/DeepSeek-V4.1-Flash", {
    model: "deepseek-ai/DeepSeek-V4.1-Flash",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    max_completion_tokens: 128,
  }, { uid: "msub_abc123" });
  assert(msBody.model === "deepseek-ai/DeepSeek-V4.1-Flash", "modelscope 全名模型直通");
  assert(msAd.mapModel("GLM-5.3-Flash") === "ZhipuAI/GLM-5.3-Flash", "modelscope 简写回退（GLM-5.3-Flash → ZhipuAI/GLM-5.3-Flash）");
  assert(msBody.max_tokens === 128 && !("max_completion_tokens" in msBody), "modelscope max_completion_tokens → max_tokens 翻译");
  assert(msBody.stream_options && msBody.stream_options.include_usage === true, "modelscope 流式注入 include_usage");
  assert(typeof msBody.prompt_cache_key === "string" && msBody.prompt_cache_key.startsWith("agenthub-msub_abc"), "modelscope prompt_cache_key 注入（账号段硬隔离）");
  assert(!("conversation_id" in msBody), "modelscope 不注入 conversation_id（WB/raccoon 私有字段，严格 OpenAI 端点 400 风险）");
  const msKeep = msAd.rewriteBody("deepseek-ai/DeepSeek-V4.1-Flash", { model: "deepseek-ai/DeepSeek-V4.1-Flash", messages: [], prompt_cache_key: "KEEP" }, { uid: "u" });
  assert(msKeep.prompt_cache_key === "KEEP", "modelscope 已有 prompt_cache_key 不覆盖");
  const msNoAcc = msAd.rewriteBody("deepseek-ai/DeepSeek-V4.1-Flash", { model: "deepseek-ai/DeepSeek-V4.1-Flash", messages: [{ role: "user", content: "hi" }] });
  assert(typeof msNoAcc.prompt_cache_key === "string", "modelscope account 缺失降级注入不抛错");
  const msNonStream = msAd.rewriteBody("deepseek-ai/DeepSeek-V4.1-Flash", { model: "deepseek-ai/DeepSeek-V4.1-Flash", messages: [{ role: "user", content: "hi" }], stream: false }, { uid: "u" });
  assert(msNonStream.stream_options === undefined, "modelscope 非流式不注入 stream_options");

  const msh = msAd.chatHeaders("ms-token-x");
  assert(msh.authorization === "Bearer ms-token-x" && msh["content-type"] === "application/json", "modelscope chatHeaders 推理面单令牌");
  const msah = msAd.apiHeaders("ms-token-x");
  assert(msah.authorization === "Bearer ms-token-x" && msah["OpenAPI-Token"] === "ms-token-x" && msah["X-Modelfun-Token"] === "ms-token-x" && msah["user-agent"], "modelscope apiHeaders 控制面三头 + 浏览器上下文");

  assert(msAd.hasStarCredential({ token: "ms_oauthXXXX" }) === false, "modelscope OAuth 令牌不算星标凭据");
  assert(msAd.hasStarCredential({ token: "ms-abc123" }) === true, "modelscope ms- 令牌算星标凭据");
  assert(msAd.hasStarCredential({ meta: { [msAd.cfg().cookieMetaKey]: "sessionid=x" } }) === true, "modelscope Cookie 算星标凭据");
  console.log("modelscope adapter ok");


  store.insertUsage({ reqId: "r1", keyId: k.id, keyName: "自测", channel: "trae", accountId: aid, accountName: "测试号", model: "deepseek-v4-flash", promptTokens: 10, completionTokens: 20, ttftMs: 100, latencyMs: 500, status: 200 });
  store.insertUsage({ reqId: "r2", keyId: k.id, keyName: "自测", channel: "workbuddy", model: "gpt-5", promptTokens: 5, completionTokens: 5, ttftMs: 50, latencyMs: 200, status: 429, error: "rate limited" });
  const today = store.statsToday();
  assert(today.req === 2 && today.tokens === 40 && today.successRate === 50, "今日指标");
  assert(store.statsTrend(7).length === 7, "7 日趋势桶");
  assert(store.statsTop("channel", 7).length === 2, "渠道 TOP");
  assert(store.statsDetail({ page: 1, pageSize: 10 }).total === 2, "明细分页");
  assert(store.recentRequests(5).length === 2, "实时请求流");
  assert(store.keyTodayReq(k.id) === 2, "Key 日配额计数");
  store.snapshotCredits("trae", aid, 500, 0);
  store.snapshotCredits("trae", aid, 480, 0);
  console.log("stats ok");


  const events = [];
  const sc = new util.SseScanner((ev, data) => events.push([ev, data]));
  sc.feed('event: output\ndata: {"response":"he');
  sc.feed('llo"}\n\n: keep-alive\n\nevent: done\ndata: {}\n\n');
  assert(events.length === 2 && events[0][0] === "output", "SSE 分块重组 + keep-alive 跳过");

  const compact = [];
  const sc2 = new util.SseScanner((ev, data) => compact.push([ev, data]));
  sc2.feed('data: {"a":1}\ndata: {"b":2}\ndata: [DONE]\n');
  assert(compact.length === 3 && compact[2][1] === "[DONE]", "紧凑流不等空行逐条产出");
  const agg = new util.Aggregator("r1", "m");
  agg.pushDelta({ content: "hi" });
  agg.pushDelta({ tool_calls: [{ index: 0, id: "c1", function: { name: "fn", arguments: "{\"a\":" } }] });
  agg.pushDelta({ tool_calls: [{ index: 0, function: { arguments: "1}" } }] });
  const ar = agg.result();
  assert(ar.choices[0].message.tool_calls[0].function.arguments === '{"a":1}', "tool_calls 按 index 合并");


  const scanFound = discovery.scanAll();
  console.log("scan candidates:", scanFound.length);


  try {
    require.resolve("express");
  } catch {
    console.log("SKIP HTTP 层：express 未安装（npm install 后可测）");
    store.deleteKey(k.id);
    store.removeAccount(aid);
    console.log("SMOKE OK（除 HTTP 层）");
    return;
  }
  const server = require("../electron/backend/proxy/server.cjs");
  const settings = () => ({ port: 19527, bind: "127.0.0.1", rateLimitPerMin: 120, concurrency: 8, routeStrategy: "smart", fixedChannel: "trae", modelOverrides: {}, debugStatus: true });
  const sr = await server.start(settings);
  assert(sr.ok, "网关启动: " + (sr.message || ""));
  const base = "http://127.0.0.1:19527";

  let r = await fetch(base + "/healthz");
  assert(r.status === 503, "无健康渠道 healthz 503（唯一账号冷却中）— 实际: " + r.status);
  r = await fetch(base + "/v1/models");
  assert(r.ok && (await r.json()).data.length > 5, "/v1/models");
  r = await fetch(base + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert(r.status === 401, "无 Key 401");
  const errBody = await r.json();
  assert(errBody.error && errBody.error.code === "invalid_api_key", "OpenAI 同构错误");
  r = await fetch(base + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + k.secret }, body: JSON.stringify({ model: "deepseek-v4-flash", messages: [] }) });
  assert(r.status === 400, "messages 空 400");
  r = await fetch(base + "/status");
  const stBody = await r.text();
  assert(r.ok, "debugStatus 开启时 /status 可访问（回环）— 实际: " + r.status + " " + stBody.slice(0, 120));

  r = await fetch(base + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + k.secret }, body: JSON.stringify({ model: "deepseek-v4-flash", messages: [{ role: "user", content: "hi" }] }) });
  assert(r.status === 503 || r.status === 200, "号池无可用账号 503（流式则 200+错误chunk）: " + r.status);
  server.stop();
  console.log("http layer ok");


  const http = require("node:http");
  const seenHeaders = { trae: null, wb: null };
  let flaky429Hits = 0;
  const fake = http.createServer((req, res) => {
    const url = req.url || "";
    let reqBody = "";
    req.on("data", (c) => (reqBody += c));
    req.on("end", () => {
      const auth = String(req.headers.authorization || "");
      if (url.includes("/trae/")) {
        seenHeaders.trae = req.headers;

        if (url.includes("/servererr")) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end('{"error":{"message":"upstream boom"}}');
          return;
        }

        if (url.includes("/flaky429")) {
          flaky429Hits++;
          if (flaky429Hits === 1) {
            res.writeHead(429, { "content-type": "application/json" });
            res.end('{"error":{"message":"too many requests"}}');
            return;
          }
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        if (url.includes("/broken")) {

          res.write('event: output\ndata: {"response":"Hello"}\n\n');
          setTimeout(() => res.destroy(), 200);
          return;
        }
        if (url.includes("/misconfig")) {

          res.end('event: error\ndata: {"code":4001,"message":"model config is empty"}\n\n');
          return;
        }
        if (url.includes("/toolarge")) {


          res.end('event: error\ndata: {"code":4001,"message":"prompt is too long: 262144 tokens > 200000 maximum context length"}\n\n');
          return;
        }
        if (auth.includes("bad-token")) {

          res.end('event: error\ndata: {"code":1005,"message":"credits insufficient"}\n\n');
          return;
        }
        res.end(
          "event: metadata\n" + 'data: {"conversation_id":"c1"}\n\n' +
          "event: output\n" + 'data: {"response":"Hello"}\n\n' +
          "event: output\n" + 'data: {"response":" world"}\n\n' +
          "event: token_usage\n" + 'data: {"prompt_tokens":7,"completion_tokens":5,"total_tokens":12}\n\n' +
          "event: done\n" + 'data: {"finish_reason":"stop"}\n\n'
        );
        return;
      }
      if (url.includes("/wb/")) {
        seenHeaders.wb = req.headers;
        if (auth.includes("wb-bad")) {
          res.writeHead(402, { "content-type": "application/json" });
          res.end('{"error":{"message":"insufficient credits"}}');
          return;
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-5","choices":[{"index":0,"delta":{"role":"assistant","content":"WB"},"finish_reason":null}]}\n\n' +
          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-5","choices":[{"index":0,"delta":{"content":" ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n' +
          "data: [DONE]\n\n"
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r2) => fake.listen(19530, "127.0.0.1", r2));

  const headersPath = path.join(rules.rulesDir(), "headers.json");
  const headersBackup = fs.readFileSync(headersPath, "utf8");
  const headersCfg = JSON.parse(headersBackup);
  headersCfg.trae.chatUrl = "http://127.0.0.1:19530/trae/chat";
  headersCfg.trae.mirrorChatUrl = "";
  headersCfg.workbuddy.chatUrl = "http://127.0.0.1:19530/wb/chat";
  fs.writeFileSync(headersPath, JSON.stringify(headersCfg, null, 2));
  rules.reload("headers.json");


  const badTrae = store.addAccount({ channel: "trae", uid: "bad", name: "坏号", token: "bad-token", source: "paste", expiresAt: Date.now() + 3600000 });
  const goodTrae = store.addAccount({ channel: "trae", uid: "good", name: "好号", token: "good-token", source: "paste", expiresAt: Date.now() + 7200000 });
  const e2eDisabledFlag = [];
  const e2eSettings = () => ({ port: 19529, bind: "127.0.0.1", rateLimitPerMin: 120, concurrency: 8, routeStrategy: "smart", fixedChannel: "trae", modelOverrides: {}, debugStatus: false, humanizeJitter: false, disabledModels: e2eDisabledFlag, modelFallback: { "not-exist-model": "deepseek-v4-flash" }, channelCooldownMs: 800, channelCooldownCapMs: 3200 });
  const sr2 = await server.start(e2eSettings);
  assert(sr2.ok, "E2E 网关启动: " + (sr2.message || ""));
  const base2 = "http://127.0.0.1:19529";
  const call = (payload) =>
    fetch(base2 + "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + k.secret },
      body: JSON.stringify(payload),
    });


  let rr = await call({ model: "deepseek-v4-flash", stream: true, messages: [{ role: "user", content: "hi" }] });
  assert(rr.status === 200, "流式 200: " + rr.status);
  const sseText = await rr.text();
    assert(sseText.includes('"content":"Hello"') && sseText.includes('"content":" world"'), "SSE 内容来自好号");
  assert(sseText.includes("data: [DONE]"), "SSE [DONE]");
  assert(sseText.includes('"total_tokens":12'), "末 chunk 带 usage");
  assert(!sseText.includes("1005") && !sseText.includes("credits insufficient"), "换号前的错误不泄给客户端");
  assert(store.getAccount(badTrae).status === "exhausted", "1005 → 坏号标耗尽");
  const usageRows = store.recentRequests(1);
  assert(usageRows[0].status === 200 && usageRows[0].accountName === "好号" && usageRows[0].promptTokens === 7, "流水记录好号 + usage");


  rr = await call({ model: "deepseek-v4-flash", stream: false, messages: [{ role: "user", content: "hi" }] });
  const aggBody = await rr.json();
  assert(aggBody.object === "chat.completion" && aggBody.choices[0].message.content === "Hello world", "非流式聚合: " + JSON.stringify(aggBody).slice(0, 120));
  assert(aggBody.usage.total_tokens === 12, "非流式 usage");


  const th2 = seenHeaders.trae;
  for (const h of ["authorization", "x-ide-token", "x-app-id", "x-ide-version", "x-device-id", "x-machine-id", "x-tt-trace-id", "x-custom-trace-id", "x-flow-traceparent", "x-lscbd-aid", "x-ss-dp", "x-lgw-req-sdk-type", "referer", "package-type"]) {
    assert(th2[h], "Trae 指纹头缺失: " + h);
  }
  assert(String(th2.authorization).startsWith("Cloud-IDE-JWT "), "Authorization 前缀");
  assert(/^00-[0-9a-f]{32}-[0-9a-f]{32}-01$/.test(String(th2["x-tt-trace-id"])), "trace id 格式");
  assert(th2.referer === "http://127.0.0.1:19530/trae/chat", "Trae referer 与请求 URL 同源伪装");


  const badWb = store.addAccount({ channel: "workbuddy", uid: "wbbad", name: "WB坏号", token: "wb-bad", source: "paste", expiresAt: Date.now() + 3600000 });
  const goodWb = store.addAccount({ channel: "workbuddy", uid: "wbgood", name: "WB好号", token: "wb-good", source: "paste", expiresAt: Date.now() + 7200000 });
  rr = await call({ model: "gpt-5", stream: true, messages: [{ role: "user", content: "hi" }] });
  const wbText = await rr.text();
  assert(rr.status === 200 && wbText.includes('"content":"WB"') && wbText.includes("data: [DONE]"), "WB 换号后流式输出: " + wbText.slice(0, 100));
  assert(store.getAccount(badWb).status === "exhausted", "402 → WB 坏号标耗尽");
  assert(!("x-refresh-token" in seenHeaders.wb), "WB chat 请求绝不携带 X-Refresh-Token");
  assert(String(seenHeaders.wb["user-agent"]).includes("WorkBuddy"), "WB UA 伪装");

  assert(seenHeaders.wb.origin === "https://www.codebuddy.cn" && seenHeaders.wb.referer === "https://www.codebuddy.cn/", "WB Origin/Referer 官方域名指纹");

  assert(seenHeaders.wb["x-no-department-info"] === "1" && !seenHeaders.wb["x-domain"], "无 domain → X-No-Department-Info 占位");
  store.updateAccount(goodWb, { meta: { domain: "example.corp", enterpriseId: "ent-1" } });
  rr = await call({ model: "gpt-5", stream: true, messages: [{ role: "user", content: "hi" }] });
  await rr.text();
  assert(seenHeaders.wb["x-domain"] === "example.corp" && !seenHeaders.wb["x-no-department-info"], "有 domain → X-Domain 真值");
  assert(seenHeaders.wb["x-enterprise-id"] === "ent-1", "X-Enterprise-Id 来自 meta");


  const brokenTrae = store.addAccount({ channel: "trae", uid: "broken", name: "断流号", token: "broken-token", source: "paste", expiresAt: Date.now() + 7200000 });
  pool.coolAccount(goodTrae, "rate");
  pool.coolAccount(badTrae, "rate");
  headersCfg.trae.chatUrl = "http://127.0.0.1:19530/trae/broken";
  fs.writeFileSync(headersPath, JSON.stringify(headersCfg, null, 2));
  rules.reload("headers.json");
  rr = await call({ model: "deepseek-v4-flash", stream: true, messages: [{ role: "user", content: "hi" }] });
  const brokenText = await rr.text();
  assert(rr.status === 200 && brokenText.includes('"content":"Hello"'), "断流场景 200（已输出后收尾）");
  assert((brokenText.match(/content":"Hello"/g) || []).length === 1, "已输出内容不重复（不换号重发）: " + brokenText.slice(0, 200));
  assert(brokenText.includes("upstream_error") && brokenText.includes("data: [DONE]"), "断流后错误收尾 + [DONE]");
  pool.coolAccount(brokenTrae, "rate");


  headersCfg.trae.chatUrl = "http://127.0.0.1:19530/trae/misconfig";
  fs.writeFileSync(headersPath, JSON.stringify(headersCfg, null, 2));
  rules.reload("headers.json");
  const misCfg = store.addAccount({ channel: "trae", uid: "mis", name: "配置错号", token: "mis-token", source: "paste", expiresAt: Date.now() + 7200000 });
  rr = await call({ model: "deepseek-v4-flash", stream: false, messages: [{ role: "user", content: "hi" }] });

  assert(rr.status === 404, "4001 按上游错误收尾（模型在本通道不可用 → 404）: " + rr.status);
  assert(store.getAccount(misCfg).status === "online", "4001 不罚号（账号保持 online）");


  headersCfg.trae.chatUrl = "http://127.0.0.1:19530/trae/toolarge";
  fs.writeFileSync(headersPath, JSON.stringify(headersCfg, null, 2));
  rules.reload("headers.json");
  rr = await call({ model: "deepseek-v4-flash", stream: false, messages: [{ role: "user", content: "hi" }] });
  assert(rr.status === 413, "输入过大按 413 收尾: " + rr.status);
  assert(store.getAccount(misCfg).status === "online", "输入过大不罚号（账号保持 online）");


  store.removeAccount(misCfg);
  headersCfg.trae.chatUrl = "http://127.0.0.1:19530/trae/chat";
  fs.writeFileSync(headersPath, JSON.stringify(headersCfg, null, 2));
  rules.reload("headers.json");

  const srvAcc = store.addAccount({ channel: "trae", uid: "srv", name: "抖动号", token: "srv-token", source: "paste", expiresAt: Date.now() + 7200000 });
  headersCfg.trae.chatUrl = "http://127.0.0.1:19530/trae/servererr";
  fs.writeFileSync(headersPath, JSON.stringify(headersCfg, null, 2));
  rules.reload("headers.json");
  for (let i = 1; i <= 2; i++) {
    rr = await call({ model: "deepseek-v4-flash", stream: false, messages: [{ role: "user", content: "hi" }] });
    assert(rr.status >= 500, `第 ${i} 次 5xx 按上游错误收尾（状态码原样透传）: ` + rr.status);
    await rr.text();
    assert(store.getAccount(srvAcc).status === "online", `第 ${i} 次 server 错误不罚号（网络抖动不再打空号池）`);
  }
  await new Promise((r) => setTimeout(r, 1200));
  rr = await call({ model: "deepseek-v4-flash", stream: false, messages: [{ role: "user", content: "hi" }] });
  await rr.text();
  assert(store.getAccount(srvAcc).status === "cooling", "连续 3 次 server 错误才熔断");
  assert(store.getAccount(srvAcc).cool_until > Date.now() + 29 * 60000, "熔断档位 30 分钟起（指数封顶 6h）");
  store.removeAccount(srvAcc);
  await new Promise((r) => setTimeout(r, 2000));

  const rateAcc = store.addAccount({ channel: "trae", uid: "rate1", name: "短限流号", token: "rate-token", source: "paste", expiresAt: Date.now() + 7200000 });
  headersCfg.trae.chatUrl = "http://127.0.0.1:19530/trae/flaky429";
  fs.writeFileSync(headersPath, JSON.stringify(headersCfg, null, 2));
  rules.reload("headers.json");
  flaky429Hits = 0;
  rr = await call({ model: "deepseek-v4-flash", stream: true, messages: [{ role: "user", content: "hi" }] });
  const retryText = await rr.text();
  assert(rr.status === 200 && retryText.includes('"content":"Hello"'), "429 经同号退避重试后成功: " + rr.status);
  assert(flaky429Hits === 2, "上游确实被打了两次（首枪 429 + 退避重放）: " + flaky429Hits);
  assert(store.getAccount(rateAcc).status === "online", "短窗限流就地消化，不罚号也不抛给客户端");
  store.removeAccount(rateAcc);
  headersCfg.trae.chatUrl = "http://127.0.0.1:19530/trae/chat";
  fs.writeFileSync(headersPath, JSON.stringify(headersCfg, null, 2));
  rules.reload("headers.json");


  store.updateAccount(goodTrae, { credits: 0, creditsAt: Date.now(), status: "online", coolUntil: 0, coolReason: "" });
  store.updateAccount(badTrae, { status: "online", coolUntil: 0, coolReason: "", credits: 100, creditsAt: Date.now() });
  const zeroPick = pool.pickAccount("trae", "expire_first", []);
  assert(zeroPick && zeroPick.uid === "bad", "余额不足自动切换：零余额好号被跳过");
  assert(store.getAccount(goodTrae).status === "exhausted", "零余额账号被标记耗尽");


  store.updateAccount(goodTrae, { status: "online", coolUntil: 0, coolReason: "", credits: 800, creditsAt: Date.now(), expiresAt: Date.now() - 1000 });
  const expiredPick = pool.pickAccount("trae", "expire_first", []);
  assert(expiredPick && expiredPick.uid === "bad", "余额到期自动切换：已过期账号被跳过");
  assert(/到期/.test(store.getAccount(goodTrae).cool_reason), "过期账号标注原因");


  store.updateAccount(goodTrae, { status: "online", coolUntil: 0, coolReason: "", credits: 800, creditsAt: Date.now(), expiresAt: Date.now() + 1800000 });
  const soonPick = pool.pickAccount("trae", "expire_first", []);
  assert(soonPick && soonPick.uid === "good", "快到期账号优先消耗");


  store.updateAccount(goodTrae, { status: "online", coolUntil: 0, coolReason: "", credits: 800, creditsAt: Date.now(), expiresAt: Date.now() + 7200000 });
  rr = await call({ model: "not-exist-model", stream: true, messages: [{ role: "user", content: "hi" }] });
  const fbText = await rr.text();
  assert(rr.status === 200 && fbText.includes('"content":"Hello"'), "未知模型经回退链成功: " + rr.status);
  assert(fbText.includes('"model":"not-exist-model"'), "响应模型字段保持请求值（契约不变）");
  const fbRow = store.recentRequests(1)[0];
  assert(fbRow.error === "fallback→deepseek-v4-flash", "流水备注回退命中: " + fbRow.error);


  e2eDisabledFlag.push("glm-4.6");
  rr = await fetch(base2 + "/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + k.secret },
    body: JSON.stringify({ model: "glm-4.6", messages: [{ role: "user", content: "hi" }] }),
  });
  const disBody = await rr.json();
  assert(rr.status === 400 && disBody.error.code === "model_disabled", "禁用模型 400: " + rr.status);

  const probe = adapters.mergedModels(e2eSettings())[0].id;
  e2eDisabledFlag.push(probe);
  let modelsBody = await (await fetch(base2 + "/v1/models")).json();
  assert(!modelsBody.data.some((m) => m.id.toLowerCase() === probe.toLowerCase()), "停用模型不出现在 /v1/models: " + probe);
  assert(modelsBody.data.length > 0, "未停用模型仍在 /v1/models（剩余 " + modelsBody.data.length + " 条）");
  assert(adapters.mergedModels(e2eSettings()).some((m) => m.id.toLowerCase() === probe.toLowerCase()), "管理视图 mergedModels 仍含停用模型（过滤只发生在对外出口）");
  e2eDisabledFlag.length = 0;
  modelsBody = await (await fetch(base2 + "/v1/models")).json();
  assert(modelsBody.data.some((m) => m.id.toLowerCase() === probe.toLowerCase()), "恢复启用后 /v1/models 回归: " + probe);


  process.env.LOCALAPPDATA = fs.mkdtempSync(path.join(os.tmpdir(), "ah-lappdata-"));
  const authDir = path.join(process.env.LOCALAPPDATA, "CodeBuddyExtension", "Data", "Public", "auth");
  fs.mkdirSync(authDir, { recursive: true });
  const authFile = path.join(authDir, "workbuddy-desktop.info");
  fs.writeFileSync(authFile, JSON.stringify({ accessToken: "old-token", refreshToken: "old-refresh", uid: "old-uid", nickname: "旧号", editionType: "pro", otherField: 42 }, null, 2));
  const ideswitch = require("../electron/backend/proxy/ideswitch.cjs");


  const wbClient = require("../electron/backend/proxy/wbClient.cjs");
  const realIsRunning = wbClient.isWorkbuddyRunning;
  wbClient.isWorkbuddyRunning = () => ({ running: false, main: false });
  try {


    const pre = await ideswitch.switchIdeAccount(goodWb);
    assert(pre.ok === true && pre.needConfirm === true, "首调返回 needConfirm 且 ok 为 true");
    assert(pre.probe && pre.probe.channel === "workbuddy" && pre.probe.running === false, "probe 带渠道与运行态");
    assert(typeof pre.message === "string" && pre.message.length > 0, "确认框正文非空");
    assert(JSON.parse(fs.readFileSync(authFile, "utf8")).accessToken === "old-token", "预检是只读的，不得提前写文件");

    const sw = await ideswitch.switchIdeAccount(goodWb, { confirmAck: true });
    assert(sw.ok && sw.backup && fs.existsSync(sw.backup), "WB 切换成功且备份存在");
    const after = JSON.parse(fs.readFileSync(authFile, "utf8"));
    assert(after.accessToken === "wb-good" && after.uid === "wbgood", "凭据写回");
    assert(after.otherField === 42 && after.editionType === "pro", "原文件其它字段保留");
    assert(JSON.parse(fs.readFileSync(sw.backup, "utf8")).accessToken === "old-token", "备份是旧凭据（可回滚）");

    const swTrae = await ideswitch.switchIdeAccount(goodTrae);
    assert(!swTrae.ok && /加密信封/.test(swTrae.message), "Trae 诚实降级提示");
  } finally {
    wbClient.isWorkbuddyRunning = realIsRunning;
  }


  fs.writeFileSync(headersPath, headersBackup);
  rules.reload("headers.json");
  await new Promise((r3) => fake.close(r3));
  server.stop();
  console.log("e2e layer ok（换号 / 两种自动切换 / 流式双态 / 指纹头 / 模型回退禁用 / IDE 切换）");

  const mcAcc = store.addAccount({ channel: "trae", uid: "mc", name: "负缓存号", token: "mc-token", source: "paste", expiresAt: Date.now() + 7200000 });
  pool.coolAccountModel(mcAcc, "deepseek-v4-flash", Date.now() + 600000, "6004 墙钟冷却（自测）");
  assert(pool.isModelCooled(mcAcc, "deepseek-v4-flash"), "负缓存即时生效");
  assert(!pool.isModelCooled(mcAcc, "glm-5.3-flash"), "负缓存按账号×模型粒度，其它模型不受影响");
  const mcRows = store.listModelCooldowns().filter((r) => r.accId === mcAcc);
  assert(mcRows.length === 1 && mcRows[0].model === "deepseek-v4-flash", "负缓存已写穿 model_cooldowns 表");

  delete require.cache[require.resolve("../electron/backend/proxy/pool.cjs")];
  const pool2 = require("../electron/backend/proxy/pool.cjs");
  assert(pool2.isModelCooled(mcAcc, "deepseek-v4-flash"), "重启后负缓存从库恢复（不再白撞上游 429）");
  store.deleteModelCooldowns(mcAcc, null);
  assert(store.listModelCooldowns().every((r) => r.accId !== mcAcc), "手动解除后库里不留残行（重启不复活）");
  store.removeAccount(mcAcc);
  console.log("cooldown layer ok（server 错误 3 次熔断 / 429 同号退避重试 / 模型级负缓存跨重启存活）");

  store.deleteKey(k.id);
  store.removeAccount(aid);
  console.log("SMOKE OK");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
  console.error("SMOKE FAIL:", e);
  process.exit(1);
});
