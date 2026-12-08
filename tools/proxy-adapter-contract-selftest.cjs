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

async function main() {
  const assert = (cond, msg) => {
    if (!cond) throw new Error("断言失败: " + msg);
  };
  const store = require("../electron/backend/proxy/store.cjs");
  const adapters = require("../electron/backend/proxy/adapters.cjs");


  assert(
    JSON.stringify(adapters.REQUIRED_ADAPTER_METHODS) === JSON.stringify(["cfg", "models", "chat", "queryCredits"]),
    "REQUIRED_ADAPTER_METHODS = cfg/models/chat/queryCredits"
  );


  const report = adapters.consistencyReport();
  assert(!report.channelsWithoutAdapter.length, `CHANNELS 全有适配器（缺：${report.channelsWithoutAdapter.join("/")}）`);
  assert(!report.adaptersWithoutChannel.length, `ADAPTERS 全有渠道行（缺：${report.adaptersWithoutChannel.join("/")}）`);
  assert(Object.keys(adapters.ADAPTERS).length === store.CHANNELS.length, `ADAPTERS 数 = CHANNELS 数 = ${store.CHANNELS.length}`);


  for (const c of store.CHANNELS) {
    const ad = adapters.get(c.id);
    assert(ad, `渠道 ${c.id} 适配器已注册`);
    adapters.assertAdapterContract(c.id, ad);

    for (const m of ["fetchModels", "checkin", "checkinStatus", "refreshToken"]) {
      assert(typeof ad[m] === "function", `渠道 ${c.id} 推荐方法 ${m}() 存在`);
    }
  }


  let threw = "";
  try {
    adapters.assertAdapterContract("残缺渠道", { cfg() {}, models() { return []; } });
  } catch (e) {
    threw = String((e && e.message) || e);
  }
  assert(/缺少必需的适配器方法 chat/.test(threw), "缺 chat 的残缺适配器被断言拦截（实际：" + (threw || "未抛错") + "）");


  let minimal = true;
  try {
    adapters.assertAdapterContract("最小渠道", { cfg() {}, models() { return []; }, chat() {}, queryCredits() {} });
  } catch {
    minimal = false;
  }
  assert(minimal, "只实现必需方法的最小适配器通过契约");

  console.log(`适配器契约自测全过（${store.CHANNELS.length} 渠道 × 必需/推荐方法 + 双表一致 + 守卫拦截）`);
}

main().catch((e) => {
  console.error((e && e.message) || e);
  process.exit(1);
});
