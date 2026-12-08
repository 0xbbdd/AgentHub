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
const assert = require("node:assert");

const wb = require("../electron/backend/proxy/wbClient.cjs");

let pass = 0;
let fail = 0;
const failures = [];
function T(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail++;
    failures.push(`${name}: ${(e && e.message) || e}`);
    console.log(`FAIL  ${name}: ${(e && e.message) || e}`);
  }
}

const isWin = process.platform === "win32";

function main() {
  console.log(`platform: ${process.platform}  (Windows 专属断言: ${isWin ? "开" : "跳过"})\n`);


  T("T1 进程名精确映射：双区各自独立且不含 CodeBuddy", () => {
    assert.strictEqual(wb.WB_CLIENTS.workbuddy.exe, "WorkBuddy.exe");
    assert.strictEqual(wb.WB_CLIENTS.workbuddy_ai.exe, "WorkBuddyAI.exe");
    assert.notStrictEqual(wb.WB_CLIENTS.workbuddy.exe, wb.WB_CLIENTS.workbuddy_ai.exe, "双区必须是两个不同进程名");
    for (const [ch, c] of Object.entries(wb.WB_CLIENTS)) {
      assert.ok(!/codebuddy/i.test(c.exe), `${ch} 的进程名不得含 CodeBuddy（会误杀腾讯 CodeBuddy）`);
      assert.ok(!/trae|zcode|raccoon/i.test(c.exe), `${ch} 的进程名不得含其它客户端名`);
      assert.ok(/\.exe$/i.test(c.exe), `${ch} 进程名应为 .exe`);
      assert.ok(c.label && c.label.length > 0, `${ch} 需要显示名`);
    }
  });


  T("T2 clientOf 未知渠道回退到中国区且不抛", () => {
    assert.strictEqual(wb.clientOf("workbuddy").exe, "WorkBuddy.exe");
    assert.strictEqual(wb.clientOf("workbuddy_ai").exe, "WorkBuddyAI.exe");
    assert.strictEqual(wb.clientOf("nope").exe, "WorkBuddy.exe", "未知渠道应兜底而非抛错");
    assert.strictEqual(wb.clientOf(undefined).exe, "WorkBuddy.exe");
    assert.strictEqual(wb.clientOf(null).exe, "WorkBuddy.exe");
  });


  T("T3 isWorkbuddyRunning 返回 {running, main} 布尔结构且不抛", () => {
    for (const ch of ["workbuddy", "workbuddy_ai", "nope"]) {
      const r = wb.isWorkbuddyRunning(ch);
      assert.strictEqual(typeof r, "object");
      assert.strictEqual(typeof r.running, "boolean", `${ch}.running 应为布尔`);
      assert.strictEqual(typeof r.main, "boolean", `${ch}.main 应为布尔`);
      assert.strictEqual(r.running, r.main, "单进程渠道 running 与 main 应一致");
    }
  });


  T("T4 findWorkbuddyExe 不返回幽灵路径、不串区", () => {
    const a = wb.findWorkbuddyExe("workbuddy");
    const b = wb.findWorkbuddyExe("workbuddy_ai");
    for (const [ch, p] of [["workbuddy", a], ["workbuddy_ai", b]]) {
      assert.strictEqual(typeof p, "string", `${ch} 应返回字符串`);
      if (p) assert.ok(fs.existsSync(p), `${ch} 返回的路径必须真实存在：${p}`);
    }

    if (a) assert.ok(!/WorkBuddyAI\.exe$/i.test(a), `中国区返回了国际版程序：${a}`);
    if (b) assert.ok(!/[\\/]WorkBuddy\.exe$/i.test(b), `国际版返回了中国区程序：${b}`);
  });


  T("T5 未运行渠道的 killWorkbuddy 是无操作且返回 true", () => {
    if (!isWin) return;
    for (const ch of ["workbuddy", "workbuddy_ai"]) {
      if (wb.isWorkbuddyRunning(ch).running) {
        console.log(`      (跳过 ${ch}：本机正在运行，自测不关用户的客户端)`);
        continue;
      }
      assert.strictEqual(wb.killWorkbuddy(ch, 1500), true, `${ch} 未运行时关闭应返回 true`);
      assert.strictEqual(wb.isWorkbuddyRunning(ch).running, false, `${ch} 关闭后仍应为未运行`);
    }
  });


  T("T6 launchWorkbuddy 空路径返回 ok:false 且不抛不启动", () => {
    for (const empty of ["", undefined, null]) {
      const r = wb.launchWorkbuddy(empty);
      assert.strictEqual(r.ok, false, "空路径不得报成功");
      assert.ok(typeof r.message === "string" && r.message.length > 0, "应给出可读原因");
    }
  });

  console.log(`\n${fail === 0 ? "PASS" : "FAIL"}  pass=${pass} fail=${fail}`);
  if (failures.length) {
    console.log("失败项：");
    for (const f of failures) console.log(" - " + f);
  }
  process.exit(fail === 0 ? 0 : 1);
}

main();