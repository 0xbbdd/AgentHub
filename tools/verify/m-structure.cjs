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

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");

function runCheck(isAssert = false) {
  console.log("=== [m-structure] 页面结构、首屏瘦身与组件装配校验 ===");
  let pass = 0;
  let fail = 0;

  function assertCheck(name, cond, details) {
    if (cond) {
      pass++;
      console.log(`  ✓ ${name}`);
      return true;
    }
    fail++;
    console.log(`  ✗ ${name} ${details ? " -> " + details : ""}`);
    return false;
  }


  const morePanelFile = path.join(ROOT, "src/components/memory/MemMorePanel.vue");
  assertCheck("MemMorePanel 扩展功能面板组件已创建", fs.existsSync(morePanelFile));


  const firstRunFile = path.join(ROOT, "src/components/memory/MemFirstRun.vue");
  assertCheck("MemFirstRun 新手引导组件已创建", fs.existsSync(firstRunFile));


  const dashFile = path.join(ROOT, "src/views/memory/DashboardView.vue");
  if (fs.existsSync(dashFile)) {
    const dashContent = fs.readFileSync(dashFile, "utf8");
    assertCheck("DashboardView 挂载 MemFirstRun 首次使用引导", /MemFirstRun/.test(dashContent));
    assertCheck("DashboardView 挂载 MemMorePanel 更多功能面板", /MemMorePanel/.test(dashContent));
    const hasHealthCollapse = /healthOpen|detailOpen|healthy/.test(dashContent);
    assertCheck("DashboardView 系统健康明细支持折叠披露", hasHealthCollapse);
  }


  const syncFile = path.join(ROOT, "src/views/memory/SyncView.vue");
  if (fs.existsSync(syncFile)) {
    const syncContent = fs.readFileSync(syncFile, "utf8");

    const hasEndpointInput = /v-model="[^"]*endpoint"/.test(syncContent);
    assertCheck("SyncView 不再重复提供 WebDAV 服务器配置输入框，已收敛到统一设置入口", !hasEndpointInput);
  }

  if (isAssert && fail > 0) {
    process.exit(1);
  }
  return { pass, fail };
}

if (require.main === module) {
  const isAssert = process.argv.includes("--assert");
  runCheck(isAssert);
}

module.exports = { runCheck };
