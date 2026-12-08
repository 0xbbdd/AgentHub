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
const platform = require("./platform/index.cjs");


let pending = null;


const SDK_LOAD_TIMEOUT_MS = 15000;

const SOLVE_WATCHDOG_MS = 120000;

function jsStr(v) {
  return JSON.stringify(v == null ? "" : v).replace(/</g, "\\u003c");
}


function captchaHtml(sceneId, region, prefix) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>ZCode 人机校验</title>
<style>
  html,body{margin:0;background:#0f172a;color:#e2e8f0;font-family:system-ui,"PingFang SC","Microsoft YaHei UI",sans-serif;user-select:none}
  .wrap{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;gap:14px;padding:24px;box-sizing:border-box}
  .icon-wrap{display:flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:12px;background:rgba(59,130,246,0.12);border:1px solid rgba(59,130,246,0.25)}
  .dot{width:12px;height:12px;border-radius:50%;background:#38bdf8;animation:pulse 1.2s infinite}
  .dot.ok{background:#22c55e}.dot.err{background:#ef4444}
  @keyframes pulse{50%{opacity:.35}}
  .cap-card{display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center}
  #cap-status{font-size:14px;font-weight:500;color:#f8fafc}
  #cap-detail{font-size:12px;color:#94a3b8;max-width:320px;word-break:break-all;line-height:1.5}
  #cap-btn{margin-top:6px;padding:9px 24px;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:13px;font-weight:500;cursor:pointer;box-shadow:0 4px 12px rgba(37,99,235,0.3);transition:all .2s}
  #cap-btn:hover{background:#1d4ed8}
  #cap-btn[hidden]{display:none}
</style></head><body><div class="wrap">
<div class="icon-wrap"><div class="dot" id="cap-dot"></div></div>
<div class="cap-card">
  <div id="cap-status">正在准备人机校验…</div>
  <div id="cap-detail">请在弹出的阿里云验证码界面完成验证</div>
</div>
<div id="cap-holder"></div>
<button id="cap-btn" hidden>点击完成验证</button>
</div>
<script>
  var SDK_URL = "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js";
  var SDK_LOAD_TIMEOUT_MS = ${SDK_LOAD_TIMEOUT_MS};
  var $dot = document.getElementById("cap-dot"), $status = document.getElementById("cap-status"),
      $detail = document.getElementById("cap-detail"), $btn = document.getElementById("cap-btn");
  function status(t, tone){ $status.textContent = t; $dot.className = "dot" + (tone === "ok" ? " ok" : tone === "err" ? " err" : ""); }
  function detail(t){ $detail.textContent = t || ""; }
  var submitted = false, timer = 0;
  function submitParam(param){
    if (submitted || !param) return;
    submitted = true;
    clearTimeout(timer);
    status("校验通过，正在恢复账号…", "ok");
    detail("验证码核销完成，窗口即将自动关闭");
    window.__zcodeCaptchaSubmit(String(param));
  }
  function interactive(why){
    clearTimeout(timer);
    status("请点击下方按钮完成验证");
    detail("无感验证未通过或需交互确认");
    $btn.hidden = false;
    $btn.focus();
    if (why && typeof why === "string") detail(String(why).slice(0, 120));
  }
  function fail(msg){ status(msg, "err"); detail("可关闭本窗口后重新点击「过码」"); window.__zcodeCaptchaFail(msg); }
  function loadSdk(){
    return new Promise(function(resolve, reject){
      var settled = false;
      var timeout = setTimeout(function(){
        if (settled) return;
        settled = true;
        s.onload = s.onerror = null;
        try { s.remove(); } catch (e) {}
        reject(new Error("验证码 SDK 加载超时（" + Math.round(SDK_LOAD_TIMEOUT_MS / 1000) + "s）：请检查网络（o.alicdn.com 需可达）后重试"));
      }, SDK_LOAD_TIMEOUT_MS);
      var s = document.createElement("script");
      s.src = SDK_URL;
      s.async = true;
      s.onload = function(){ if (settled) return; settled = true; clearTimeout(timeout); resolve(); };
      s.onerror = function(){ if (settled) return; settled = true; clearTimeout(timeout); reject(new Error("验证码 SDK 加载失败（请检查网络后重试）")); };
      document.head.appendChild(s);
    });
  }
  loadSdk().then(function(){
    window.AliyunCaptchaConfig = { region: ${jsStr(region || "")}, prefix: ${jsStr(prefix || "")} };
    status("正在进行人机校验…");
    window.initAliyunCaptcha({
      SceneId: ${jsStr(sceneId || "")},
      mode: "popup",
      language: "zh-CN",
      showErrorTip: false,
      element: "#cap-holder",
      button: "#cap-btn",
      getInstance: function(instance){
        if (instance && typeof instance.startTracelessVerification === "function") {
          instance.startTracelessVerification();
          timer = setTimeout(function(){ interactive(); }, 4000);
        } else { interactive(); }
      },
      success: function(param){ submitParam(typeof param === "string" ? param : (param && param.captchaVerifyParam)); },
      fail: function(p){ interactive(p); },
      onError: function(p){ interactive(p); }
    });
  }).catch(function(e){ fail(e && e.message || "验证码 SDK 初始化失败"); });
</script></body></html>`;
}

function solveCaptcha(cfg, opts) {
  if (!cfg || !cfg.sceneId) return Promise.resolve({ ok: false, message: "验证码配置缺失（sceneId 为空）" });

  if (!platform.isElectron) {
    return Promise.resolve({ ok: false, needCaptcha: true, message: "无图形环境无法过人机校验；请在桌面版号池页手动领取（账号经号池同步过来）" });
  }

  const { BrowserWindow, ipcMain } = require("electron");
  if (pending) {
    return pending.then(() => solveCaptcha(cfg, opts), () => solveCaptcha(cfg, opts));
  }
  const forceShow = !!(opts && opts.forceShow);
  const run = new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 440,
      height: 380,
      show: forceShow,
      center: true,
      resizable: false,
      maximizable: false,
      alwaysOnTop: forceShow,
      autoHideMenuBar: true,
      title: "ZCode 人机校验（阿里云验证码）",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: require("path").join(__dirname, "zcodeCapturePreload.cjs"),
      },
    });
    if (forceShow) {
      try { win.focus(); } catch {   }
    }
    let settled = false;

    let showTimer = null;
    let watchdog = null;
    const done = (result) => {
      if (settled) return;
      settled = true;
      if (showTimer) clearTimeout(showTimer);
      if (watchdog) clearTimeout(watchdog);
      try { ipcMain.removeAllListeners("zcode-captcha-submit"); ipcMain.removeAllListeners("zcode-captcha-fail"); } catch {   }
      try { if (!win.isDestroyed()) win.destroy(); } catch {   }
      resolve(result);
    };


    watchdog = setTimeout(() => {
      done({ ok: false, message: `人机校验超时（${Math.round(SOLVE_WATCHDOG_MS / 1000)}s 未完成），窗口已自动关闭，请重试` });
    }, SOLVE_WATCHDOG_MS);

    if (!forceShow) {
      showTimer = setTimeout(() => {
        try { if (!win.isDestroyed() && !settled) { win.show(); win.focus(); } } catch {   }
      }, 1200);
    }
    ipcMain.once("zcode-captcha-submit", (_e, param) => {
      done({ ok: true, verifyParam: String(param || ""), region: String(cfg.region || "") });
    });
    ipcMain.once("zcode-captcha-fail", (_e, message) => {
      done({ ok: false, message: String(message || "人机校验失败") });
    });
    win.on("closed", () => done({ ok: false, message: "已取消人机校验" }));
    win.webContents.on("did-fail-load", (_e, code, desc) => done({ ok: false, message: `验证页加载失败：${desc || code}` }));

    win.webContents.on("render-process-gone", () => done({ ok: false, message: "验证页进程异常退出，请重试" }));
    win.on("unresponsive", () => done({ ok: false, message: "验证页无响应，已关闭，请重试" }));
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(captchaHtml(cfg.sceneId, cfg.region, cfg.prefix))}`).catch((e) => done({ ok: false, message: String((e && e.message) || e) }));
  });
  pending = run.finally(() => {
    pending = null;
  });
  return run;
}

module.exports = { solveCaptcha };
