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
const discovery = require("../electron/backend/proxy/discovery.cjs");
const rules = require("../electron/backend/proxy/rules.cjs");

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https") ? require("node:https") : require("node:http");
    lib.get(url, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    }).on("error", reject);
  });
}

async function begin() {
  const p = new Promise((resolve) => {
    discovery.beginOAuth("trae", resolve).then((r) => {
      resolve.__r = r;
      resolve(r);
    });
  });
  const r = await discovery.beginOAuth("trae", (res) => {});
  return r;
}

(async () => {
  rules.init();


  let done1 = null;
  const r1 = await new Promise((resolve) => {
    discovery.beginOAuth("trae", (res) => { done1 = res; }).then(resolve);
  });
  log(`会话1: ok=${r1.ok} port=${r1.port}`);
  const probe1 = await httpGet(`http://127.0.0.1:${r1.port}/authorize`);
  log(`  空参探测: HTTP ${probe1.status} 挂起页=${probe1.body.includes("正在等待授权结果")}`);
  const err1 = await httpGet(`http://127.0.0.1:${r1.port}/authorize?error=access_denied&error_description=test`);
  await sleep(300);
  log(`  error 参数: HTTP ${err1.status} onDone=${JSON.stringify(done1)}`);
  log(`  断言1: 空探测后会话仍存活(error 参数能被处理)=${done1 !== null && done1.ok === false}`);


  let done2 = null;
  const r2 = await new Promise((resolve) => {
    discovery.beginOAuth("trae", (res) => { done2 = res; }).then(resolve);
  });
  log(`\n会话2: port=${r2.port}`);
  const probe2 = await httpGet(`http://127.0.0.1:${r2.port}/authorize`);
  log(`  空参探测: HTTP ${probe2.status} 挂起页=${probe2.body.includes("正在等待授权结果")}`);
  await httpGet(`http://127.0.0.1:${r2.port}/authorize?refreshToken=bad-token&userInfo=${encodeURIComponent(JSON.stringify({ UserID: "123", ScreenName: "测试" }))}`);
  await sleep(2500);
  log(`  凭据回调后 onDone: ${JSON.stringify(done2)}`);
  log(`  断言2: 空探测后带凭据回调照常进入换令牌流程=${done2 !== null}`);


  let done3 = null;
  const r3 = await new Promise((resolve) => {
    discovery.beginOAuth("trae", (res) => { done3 = res; }).then(resolve);
  });
  log(`\n会话3: port=${r3.port}`);
  const noCred = await discovery.submitCallbackUrl("http://127.0.0.1:1/authorize", "trae");
  log(`  粘贴无凭据URL: ${JSON.stringify(noCred)} 断言3a=${noCred.ok === false && /解析|凭据/.test(noCred.message)}`);
  const hashForm = await discovery.submitCallbackUrl("http://127.0.0.1:1/authorize#refreshToken=hash-bad-token", "trae");
  await sleep(200);


  log(`  粘贴hash形态URL: ${JSON.stringify(hashForm)} 断言3b(hash被解析并进入换令牌流程)=${hashForm.ok === false && done3 !== null}`);


  let done4 = null;
  await new Promise((resolve) => {
    discovery.beginOAuth("trae", (res) => { done4 = res; }).then(resolve);
  });
  const authCodeInfoForm = await discovery.submitCallbackUrl(
    `http://127.0.0.1:1/authorize?authCodeInfo=${encodeURIComponent(JSON.stringify({ AuthCode: "some-code" }))}`,
    "trae"
  );
  await sleep(200);
  log(`  粘贴authCodeInfo形态: ${JSON.stringify(authCodeInfoForm)} onDone=${JSON.stringify(done4)}`);

  log(`  断言3c(authCodeInfo被解析并进入授权码换令牌流程)=${authCodeInfoForm.ok === false && done4 !== null}`);
  await discovery.cancelOAuth();


  log(`\n断言4: 挂起页含hash回捞脚本=${probe1.body.includes("location.hash") && probe1.body.includes("location.replace")}`);

  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
