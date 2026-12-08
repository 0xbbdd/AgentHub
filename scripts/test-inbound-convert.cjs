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

const anthropicIn = require("../electron/backend/proxy/protocols/anthropic-in.cjs");
const responsesIn = require("../electron/backend/proxy/protocols/responses-in.cjs");

let pass = 0;
let failed = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}${extra !== undefined ? ` → got ${JSON.stringify(extra).slice(0, 240)}` : ""}`); }
}
const roles = (msgs) => msgs.map((m) => m.role).join(",");

console.log("① /v1/messages：丢块之后不许留下空壳消息");
{

  const r1 = anthropicIn.toInternal({
    model: "m", max_tokens: 100,
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "thinking", thinking: "想一下", signature: "sig" }] },
      { role: "user", content: "继续" },
    ],
  });
  ok(r1.ok && roles(r1.body.messages) === "user,user", "纯 thinking 的 assistant 消息被跳过（不产出空消息）", r1.body.messages);
  ok(r1.notes.some((n) => /thinking\.signature/.test(n)), "同时留下「signature 不回投」的转换损失记录");


  const r2 = anthropicIn.toInternal({
    model: "m", max_tokens: 100,
    messages: [
      { role: "user", content: [{ type: "document", source: { type: "base64", data: "x" } }] },
      { role: "user", content: "真正的问题" },
    ],
  });
  ok(r2.ok && roles(r2.body.messages) === "user", "纯 document 的 user 消息被跳过", r2.body.messages);


  const r3 = anthropicIn.toInternal({
    model: "m", max_tokens: 100,
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "" },
      { role: "assistant", content: null },
      { role: "user", content: "again" },
    ],
  });
  ok(r3.ok && roles(r3.body.messages) === "user,user", "空串 / null content 的消息被跳过", r3.body.messages);


  const r4 = anthropicIn.toInternal({
    model: "m", max_tokens: 100,
    messages: [
      { role: "user", content: "天气" },
      { role: "assistant", content: [{ type: "tool_use", id: "tu1", name: "get_weather", input: { city: "SH" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", content: "晴" }] },
    ],
  });
  const asst4 = r4.body.messages.find((m) => m.role === "assistant");
  ok(!!asst4 && asst4.tool_calls.length === 1, "只有 tool_use 的 assistant 消息照常保留（不是空壳）", r4.body.messages);
  ok(asst4.tool_calls[0].function.arguments === '{"city":"SH"}', "input 序列化成 arguments JSON 串", asst4.tool_calls[0]);
  ok(r4.body.messages.some((m) => m.role === "tool" && m.tool_call_id === "tu1"), "tool_result 落成 role:tool 且带上 tool_call_id");


  const r5 = anthropicIn.toInternal({
    model: "m", max_tokens: 100,
    messages: [{ role: "assistant", content: [{ type: "text", text: "我去查" }, { type: "tool_use", id: "tu2", name: "f", input: {} }] }],
  });
  const asst5 = r5.body.messages[0];
  ok(asst5.content === "我去查" && asst5.tool_calls.length === 1, "正文与 tool_use 并存时两者都留", asst5);


  const ct1 = anthropicIn.countTokens({ model: "m", messages: [{ role: "user", content: "hello world" }] });
  const ct2 = anthropicIn.countTokens({ model: "m", max_tokens: 100, messages: [{ role: "user", content: "hello world" }] });
  ok(ct1.input_tokens > 0, "count_tokens 给正数", ct1);
  ok(ct1.input_tokens === ct2.input_tokens, "缺 max_tokens 与带 max_tokens 走同一条转换链（口径一致）", [ct1, ct2]);
}

console.log("\n② /v1/responses：并行 function_call 必须合并到同一条 assistant");
{
  const r1 = responsesIn.toInternal({
    model: "m",
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "两件事" }] },
      { type: "function_call", call_id: "c1", name: "f1", arguments: "{}" },
      { type: "function_call", call_id: "c2", name: "f2", arguments: "{}" },
      { type: "function_call_output", call_id: "c1", output: "r1" },
      { type: "function_call_output", call_id: "c2", output: "r2" },
    ],
  });
  const asst = r1.body.messages.filter((m) => m.role === "assistant");
  ok(asst.length === 1, "两个连续的 function_call 合成一条 assistant 消息（不是两条）", asst);
  ok(asst[0] && asst[0].tool_calls.length === 2, "两条 tool_calls 都在同一条消息上", asst[0]);
  ok(asst[0].tool_calls.map((t) => t.id).join(",") === "c1,c2", "call_id 保真且保持顺序（下一轮靠它关联 output）", asst[0] && asst[0].tool_calls);
  ok(roles(r1.body.messages) === "user,assistant,tool,tool", "合并后 tool 消息紧跟那一条 assistant", roles(r1.body.messages));


  const r2 = responsesIn.toInternal({
    model: "m",
    input: [
      { type: "function_call", call_id: "c1", name: "f1", arguments: "{}" },
      { type: "function_call_output", call_id: "c1", output: "r1" },
      { type: "function_call", call_id: "c2", name: "f2", arguments: "{}" },
      { type: "function_call_output", call_id: "c2", output: "r2" },
    ],
  });
  ok(r2.body.messages.filter((m) => m.role === "assistant").length === 2, "交替的 call/output 形态保持两条（tool 各自紧跟）", roles(r2.body.messages));


  const r3 = responsesIn.toInternal({
    model: "m",
    input: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "我先说" }] },
      { type: "function_call", call_id: "c1", name: "f1", arguments: "{}" },
    ],
  });
  ok(r3.body.messages.filter((m) => m.role === "assistant").length === 2, "带正文的 assistant 消息不被合并（合并会改语义）", r3.body.messages);


  const r4 = responsesIn.toInternal({
    model: "m",
    input: [
      { type: "message", role: "user", content: "hi" },
      { type: "reasoning", id: "rs1", summary: [] },
    ],
  });
  ok(r4.ok && roles(r4.body.messages) === "user", "历史里的 reasoning item 丢弃且不留空壳", r4.body.messages);
  ok(r4.notes.some((n) => /reasoning item 已丢弃/.test(n)), "同时留下转换损失记录");


  const util = require("../electron/backend/proxy/util.cjs");
  ok(!util.validateChatBody(r1.body), "合并后的 body 通过网关请求体校验", util.validateChatBody(r1.body));
}

console.log(`\n入站转换边界自测：${pass} 绿 / ${failed} 红`);
process.exit(failed ? 1 : 0);
