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
const path = require("node:path");

const SRC = String.raw`E:\idea work\用量记录同步\src\styles\global.css`;
const DST = path.join(__dirname, "..", "src", "styles", "sync.css");

const css = fs.readFileSync(SRC, "utf8");


const INHERIT_VARS = new Set(["--bg", "--text", "--text-2", "--text-3", "--accent", "--accent-strong", "--warn", "--glass-shadow"]);


const VAR_MAP = {
  "--accent-2": "var(--accent)",
  "--accent-soft": "var(--accent-dim)",
  "--accent-soft-2": "var(--accent-dim)",
  "--accent-soft-3": "var(--accent-line)",
  "--border": "var(--line)",
  "--border-strong": "var(--line-strong)",
  "--surface": "var(--panel)",
  "--surface-2": "var(--bg-soft)",
  "--surface-3": "var(--code-bg)",
  "--ok": "var(--accent)",
  "--err": "var(--danger)",
  "--grid": "var(--grid-dot)",
  "--scroll": "var(--text-3)",
  "--shadow": "none",
  "--shadow-lg": "0 14px 44px rgba(0, 0, 0, 0.5)",
  "--glow": "none",
  "--btn-sync-glow": "0 6px 18px var(--accent-dim)",
  "--ambient": "none",
  "--focus-ring": "0 0 0 3px var(--accent-dim)",
  "--sheen": "var(--glass-sheen)",
  "--sheen-sweep": "var(--glass-sheen)",
  "--sheen-line": "var(--accent-line)",
  "--glass-bg": "var(--glass-a)",
  "--glass-bg-strong": "var(--glass-b)",
  "--glass-border": "var(--glass-bd)",
  "--glass-highlight": "var(--glass-hi)",
  "--glass-glow": "none",
  "--glass-glow-strong": "none",
};


function parseVarBlock(blockBody) {
  const vars = new Map();
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m;
  while ((m = re.exec(blockBody))) vars.set(m[1], m[2].trim());
  return vars;
}


function buildVarRules(lightBody, darkBody) {
  const light = parseVarBlock(lightBody);
  const dark = parseVarBlock(darkBody);
  const lightOut = [];
  const darkOut = [];
  for (const [name] of light) {
    if (INHERIT_VARS.has(name)) continue;
    const mapped = VAR_MAP[name];
    if (mapped) {
      lightOut.push(`  ${name}: ${mapped};`);
      continue;
    }
    lightOut.push(`  ${name}: ${light.get(name)};`);
  }
  for (const [name] of dark) {
    if (INHERIT_VARS.has(name) || VAR_MAP[name]) continue;
    const dv = dark.get(name);
    if (light.get(name) !== dv) darkOut.push(`  ${name}: ${dv};`);
  }
  return (
    `/* ===== 用量同步模块变量（作用域 .sync-scope；主题色/文本/背景继承框架 token，明暗随框架切换） ===== */\n` +
    `.sync-scope {\n${lightOut.join("\n")}\n}\n` +
    (darkOut.length ? `:root[data-theme="dark"] .sync-scope {\n${darkOut.join("\n")}\n}\n` : "")
  );
}

function splitTopLevel(src) {
  const rules = [];
  let i = 0;
  const n = src.length;
  let cur = "";
  let curStart = 0;
  while (i < n) {
    const ch = src[i];
    if (ch === "{") {

      let depth = 1;
      let j = i + 1;
      while (j < n && depth > 0) {
        if (src[j] === "{") depth++;
        else if (src[j] === "}") depth--;
        j++;
      }

      let selStart = curStart;
      const full = src.slice(curStart, i);
      const stripped = full.replace(/^(\s|\/\*[^]*?\*\/)*/, "");
      selStart = i - stripped.length;
      rules.push({ selector: stripped.trim(), body: src.slice(i + 1, j - 1), start: selStart, end: j });
      cur = "";
      i = j;
      curStart = j;
    } else {
      cur += ch;
      i++;
    }
  }
  return rules;
}


function scopeSelector(sel) {
  return sel
    .split(",")
    .map((part) => {
      const p = part.trim();
      if (!p) return p;
      if (p === ":root") return ".sync-scope";
      const m = p.match(/^:root(\[data-theme="(?:light|dark)"\])$/);
      if (m) return `:root${m[1]} .sync-scope`;
      return `.sync-scope ${p}`;
    })
    .join(",\n");
}


const DROP_EXACT = new Set(["*", "html,\nbody,\n#app", "body", "button", ":focus-visible", "::selection"]);
function shouldDrop(sel) {
  const flat = sel.replace(/\s+/g, " ");
  if (flat === "*" || flat === "html, body, #app" || flat === "body" || flat === "button" || flat === ":focus-visible" || flat === "::selection") return true;
  if (/^body::(before|after)$/.test(flat)) return true;
  if (/^::-webkit-scrollbar/.test(flat)) return true;

  if (/^\.(app-shell|sidebar|main-col|content)\b/.test(flat)) return true;
  return false;
}

function transformBody(body) {

  const inner = splitTopLevel(body);

  if (!/\{/.test(body)) return body;
  let out = "";

  let rest = body;
  let result = "";
  const sub = splitTopLevel(body);
  let lastEnd = 0;

  const pieces = [];
  let cursor = 0;
  for (const r of sub) {
    const pre = body.slice(cursor, r.start);
    cursor = r.end;
    if (r.selector.startsWith("@keyframes")) {
      pieces.push(pre + r.selector + "{" + r.body + "}");
      continue;
    }
    if (r.selector.startsWith("@")) {
      pieces.push(pre + r.selector + "{" + transformBody(r.body) + "}");
      continue;
    }
    if (shouldDrop(r.selector)) {
      pieces.push(pre.replace(/\/\*[^]*?\*\//g, (x) => x));
      continue;
    }
    pieces.push(pre + scopeSelector(r.selector) + " {" + r.body + "}");
  }
  pieces.push(body.slice(cursor));
  return pieces.join("");
}

function main() {

  const lightMatch = css.match(/:root,\s*\n:root\[data-theme="light"\]\s*\{([^]*?)\n\}/);
  const darkMatch = css.match(/:root\[data-theme="dark"\]\s*\{([^]*?)\n\}/);
  if (!lightMatch || !darkMatch) throw new Error("变量块未匹配到");
  const varRules = buildVarRules(lightMatch[1], darkMatch[1]);


  const afterVars = css.slice(css.indexOf(darkMatch[0]) + darkMatch[0].length);
  const rules = splitTopLevel(afterVars);
  const out = [];
  let cursor = 0;
  for (const r of rules) {
    const pre = afterVars.slice(cursor, r.start);
    cursor = r.end;
    const sel = r.selector.trim();
    if (!sel) {
      out.push(pre);
      continue;
    }
    if (sel.startsWith("@keyframes")) {
      out.push(pre + sel + " {" + r.body + "}");
      continue;
    }
    if (sel.startsWith("@media") || sel.startsWith("@supports")) {
      out.push(pre + sel + " {" + transformBody(r.body) + "}");
      continue;
    }
    if (shouldDrop(sel)) {

      out.push(pre);
      continue;
    }
    out.push(pre + scopeSelector(sel) + " {" + r.body + "}");
  }
  out.push(afterVars.slice(cursor));

  const header = `/* ===== 用量同步模块样式（原「用量记录同步」global.css，脚本转换生成，勿手改）=====
   作用域：全部规则限定 .sync-scope 内生效，框架与其它模块零影响；
   主题：accent / 文本 / 背景继承框架 token（页面展示形式与原应用一致，仅主题色跟随框架）。
   页面壳（body/侧栏/滚动条等）与框架重复的全局样式已剔除。 */\n\n`;

  fs.writeFileSync(DST, header + varRules + out.join(""), "utf8");
  console.log("sync.css 生成完成，行数:", fs.readFileSync(DST, "utf8").split("\n").length);
}

main();
