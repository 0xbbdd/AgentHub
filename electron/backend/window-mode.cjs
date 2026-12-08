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


const ACTIONS = Object.freeze(["quit", "hide", "destroy"]);

function decideCloseAction(input) {
  const it = input || {};
  if (it.quitting === true) return "quit";

  if (it.trayAvailable === false) return "quit";


  if (it.minimizeToTray !== true) return "destroy";
  return it.lightweightMode === true ? "destroy" : "hide";
}


function releasesRenderer(action) {
  return action === "destroy";
}

function lightweightToggleState(input) {
  const it = input || {};
  if (it.trayAvailable === false) {
    return { enabled: false, reason: "系统托盘不可用：关闭窗口将直接退出，轻量模式不可用" };
  }
  if (it.minimizeToTray !== true) {
    return { enabled: false, reason: "已关闭「关闭最小化到托盘」：关窗本身就会释放界面，无需轻量模式" };
  }
  return { enabled: true, reason: "" };
}

module.exports = { ACTIONS, decideCloseAction, releasesRenderer, lightweightToggleState };
