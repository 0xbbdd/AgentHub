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


const MOD_ALIAS = {
  ctrl: "Ctrl", control: "Ctrl",
  alt: "Alt", option: "Alt",
  shift: "Shift",
  super: "Super", meta: "Super", cmd: "Super", command: "Super", win: "Super", windows: "Super",
};


const MOD_ORDER = ["Ctrl", "Alt", "Shift", "Super"];


const KEY_ALIAS = {

  "~": "`", "`": "`", "-": "-", "=": "=", "[": "[", "]": "]", "\\": "\\",
  ";": ";", "'": "'", ",": ",", ".": ".", "/": "/",
  space: "Space", tab: "Tab", enter: "Enter", return: "Enter",
  backspace: "Backspace", delete: "Delete", insert: "Insert",
  home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown",
  up: "Up", down: "Down", left: "Left", right: "Right",
  "+": "Plus", plus: "Plus", numpadadd: "numadd", numpadsub: "numsub",
};


function isCharKey(k) {
  if (/^[A-Za-z]$/.test(k)) return true;
  if (/^[0-9]$/.test(k)) return true;
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(k)) return true;
  return Object.prototype.hasOwnProperty.call(KEY_ALIAS, k.toLowerCase()) || Object.prototype.hasOwnProperty.call(KEY_ALIAS, k);
}

function normalize(input) {
  const raw = String(input == null ? "" : input).trim();
  if (!raw) return { ok: false, message: "快捷键不能为空" };

  const parts = raw.split("+").map((s) => s.trim()).filter((s) => s !== "");

  if (raw.includes("++")) {

    const cleaned = raw.split("+").map((s) => s.trim()).filter((s) => s !== "");
    parts.length = 0;
    parts.push(...cleaned, "+");
  }
  if (!parts.length) return { ok: false, message: "快捷键不能为空" };

  const mods = [];
  const keys = [];
  for (const p of parts) {
    const lower = p.toLowerCase();
    if (MOD_ALIAS[lower]) {
      const canonical = MOD_ALIAS[lower];
      if (!mods.includes(canonical)) mods.push(canonical);
    } else {
      keys.push(p);
    }
  }

  if (mods.length === 0) {
    return { ok: false, message: "必须包含至少一个功能键（Ctrl / Alt / Shift / Super）" };
  }
  if (keys.length === 0) {
    return { ok: false, message: "必须包含一个字符键（如 ~、A、1、F5）" };
  }
  if (keys.length > 1) {
    return { ok: false, message: `只能有一个字符键，当前给了 ${keys.length} 个：${keys.join(" / ")}` };
  }


  let key = keys[0];
  if (/^[A-Za-z]$/.test(key)) key = key.toUpperCase();
  else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) key = key.toUpperCase();
  else {
    const alias = KEY_ALIAS[key.toLowerCase()];
    if (alias) key = alias;
    else if (!isCharKey(key)) {
      return { ok: false, message: `不支持的字符键「${keys[0]}」（可用：字母、数字、F1-F24、以及 ~ \` - = [ ] \\ ; ' , . / 等符号）` };
    }
  }

  const ordered = MOD_ORDER.filter((m) => mods.includes(m));
  return { ok: true, accelerator: [...ordered, key].join("+") };
}


function validate(input) {
  return normalize(input);
}

function register(opts) {
  const { globalShortcut, accelerator, onTrigger, log } = opts || {};
  if (!globalShortcut || typeof globalShortcut.register !== "function") {
    return { ok: false, message: "当前环境不支持全局快捷键（无窗口环境，如 NAS 容器）" };
  }
  const v = normalize(accelerator);
  if (!v.ok) return v;


  try { globalShortcut.unregister(v.accelerator); } catch {   }

  let ok = false;
  try {
    ok = globalShortcut.register(v.accelerator, () => { try { onTrigger && onTrigger(); } catch (e) { log && log("shortcut-trigger-failed", String((e && e.message) || e)); } });
  } catch (e) {
    return { ok: false, message: `注册失败：${String((e && e.message) || e)}` };
  }

  if (!ok) {
    return { ok: false, accelerator: v.accelerator, message: `快捷键 ${v.accelerator} 已被其它程序占用，请换一个` };
  }
  log && log("shortcut-registered", v.accelerator);
  return { ok: true, accelerator: v.accelerator };
}


function unregister(globalShortcut, accelerator) {
  if (!globalShortcut || typeof globalShortcut.unregister !== "function") return false;
  try { globalShortcut.unregister(accelerator); return true; } catch { return false; }
}


function unregisterAll(globalShortcut) {
  if (!globalShortcut || typeof globalShortcut.unregisterAll !== "function") return false;
  try { globalShortcut.unregisterAll(); return true; } catch { return false; }
}


const DEFAULT_ACCELERATOR = "Alt+`";

const RETRY_MS = 30 * 1000;

function createRegistrar(deps) {
  const d = deps || {};
  const setTimer = d.setTimer || setTimeout;
  const clearTimer = d.clearTimer || clearTimeout;
  const retryMs = Number(d.retryMs) > 0 ? Number(d.retryMs) : RETRY_MS;

  let want = "";
  let active = false;
  let retryTimer = null;
  let notifiedConflict = false;

  const status = () => ({ accelerator: want, active, retrying: !!retryTimer, conflictNotified: notifiedConflict });

  function clearRetry() {
    if (retryTimer) { clearTimer(retryTimer); retryTimer = null; }
  }


  function scheduleRetry() {
    clearRetry();
    if (!want || active) return;
    retryTimer = setTimer(() => { retryTimer = null; attempt(); }, retryMs);

    if (retryTimer && typeof retryTimer.unref === "function") retryTimer.unref();
  }


  function attempt() {
    if (!want) return status();
    const r = register({
      globalShortcut: d.globalShortcut,
      accelerator: want,
      onTrigger: d.onTrigger,
      log: d.log,
    });
    if (r.ok) {
      const recovered = notifiedConflict;
      active = true;
      clearRetry();
      if (recovered) {
        notifiedConflict = false;
        d.log && d.log("shortcut-recovered", r.accelerator);

        try { d.notify && d.notify("AgentHub 快捷键已恢复", `${r.accelerator} 已可正常使用`); } catch {   }
      }
      return status();
    }
    active = false;

    if (/不支持/.test(r.message || "")) {
      d.log && d.log("shortcut-unsupported", r.message || "");
      return status();
    }

    if (!notifiedConflict) {
      notifiedConflict = true;
      d.log && d.log("shortcut-conflict", `${want} ${r.message || ""}`);
      try {
        d.notify && d.notify(
          "AgentHub 快捷键冲突",
          `${want} 已被其它程序占用，快捷键暂不可用；该程序释放后会自动恢复`
        );
      } catch {   }
    }
    scheduleRetry();
    return status();
  }

  return {

    set(accelerator) {
      const next = String(accelerator == null ? "" : accelerator).trim();

      if (active && want && want !== next) unregister(d.globalShortcut, want);
      active = false;
      notifiedConflict = false;
      clearRetry();
      want = next;
      if (!want) { d.log && d.log("shortcut-disabled", "用户未设置快捷键"); return status(); }

      const v = normalize(want);
      if (!v.ok) {
        d.log && d.log("shortcut-invalid", `${want} → ${v.message}`);
        want = "";
        return { ...status(), error: v.message };
      }
      want = v.accelerator;
      return attempt();
    },

    stop() {
      clearRetry();
      if (want) unregister(d.globalShortcut, want);
      want = "";
      active = false;
      notifiedConflict = false;
      return status();
    },

    retryNow() { return attempt(); },
    status,
  };
}

module.exports = {
  DEFAULT_ACCELERATOR,
  RETRY_MS,
  MOD_ORDER,
  normalize,
  validate,
  register,
  unregister,
  unregisterAll,
  createRegistrar,
};
