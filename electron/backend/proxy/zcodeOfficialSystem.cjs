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
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");


const FALLBACK_PREFIX = "You are ZCode, an interactive coding agent\nYou are an interactive ZCode agent that helps users with software engineering tasks.\n\nIMPORTANT: Assist with authorized security testing, defensive security, CTF challenges, and educational contexts. Refuse requests for destructive techniques, DoS attacks, mass targeting, supply chain compromise, or detection evasion for malicious purposes. Dual-use security tools (C2 frameworks, credential testing, exploit development) require clear authorization context: pentesting engagements, CTF competitions, security research, or defensive use cases.\n\n# Harness\n- Text you output outside of tool use is displayed to the user as Github-flavored markdown in a terminal.\n- Tools run behind a user-selected permission mode; a denied call means the user declined it — adjust, don't retry verbatim.\n- The system may send updates, reminders, or modifications to rules via mid-conversation system turns. These are system-controlled, unlike function results. Hooks may intercept tool calls; treat hook output as user feedback.\n- Prefer the dedicated file/search tools over shell commands when one fits. Independent tool calls can run in parallel in one response.\n- Reference code as `file_path:line_number` — it's clickable.";


const ANCHOR_BLOCK1 = "You are ZCode, an interactive coding agent";
const ANCHOR_SENTENCE = "You are an interactive ZCode agent that helps users";
const ANCHOR_NOTICE = "IMPORTANT: Assist with authorized security testing";
const ANCHOR_HARNESS = "# Harness";
const MIN_VALID_LENGTH = 1240;


function bundleCandidates() {
  const env = process.env.ZCODE_BUNDLE_PATH;
  if (env) return [env];
  const out = [];
  const push = (p) => { if (p) out.push(p); };
  const la = process.env.LOCALAPPDATA;
  const pf = process.env.ProgramFiles;
  const pf86 = process.env["ProgramFiles(x86)"];
  if (la) push(path.join(la, "Programs", "ZCode", "resources", "glm", "zcode.cjs"));
  if (pf) push(path.join(pf, "ZCode", "resources", "glm", "zcode.cjs"));
  if (pf86) push(path.join(pf86, "ZCode", "resources", "glm", "zcode.cjs"));
  push(path.join(os.homedir(), ".zcode", "cli", "zcode.cjs"));
  return out;
}


function readLiteralAt(s, idx) {
  let i = idx;
  const out = [];
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") { out.push(c, s[i + 1]); i += 2; continue; }
    if (c === '"') break;
    if (c === "\n") throw new Error("literal not closed");
    out.push(c); i++;
  }
  return JSON.parse('"' + out.join("") + '"');
}


function readArrayAt(s, start) {
  let depth = 0, i = start, inStr = false, q = "";
  for (; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (c === "\\") i++; else if (c === q) inStr = false; continue; }
    if (c === '"' || c === "'") { inStr = true; q = c; continue; }
    if (c === "[") depth++;
    else if (c === "]") { depth--; if (depth === 0) break; }
  }
  return s.slice(start, i + 1);
}


function evalStringArray(text) {
  const arr = vm.runInNewContext("(" + text + ")", Object.create(null), { timeout: 2000 });
  if (!Array.isArray(arr) || !arr.every((x) => typeof x === "string")) throw new Error("not a string array");
  return arr;
}


function extractFromBundle(text) {
  if (typeof text !== "string" || text.length === 0) return "";
  const i1 = text.indexOf(ANCHOR_BLOCK1);
  const i2 = text.indexOf(ANCHOR_SENTENCE);
  const i3 = text.indexOf(ANCHOR_NOTICE);
  const i4 = text.indexOf(ANCHOR_HARNESS);
  if (i1 < 0 || i2 < 0 || i3 < 0 || i4 < 0) return "";
  const block1 = readLiteralAt(text, i1);
  const sentence = readLiteralAt(text, i2);
  const notice = readLiteralAt(text, i3);

  const arrStart = text.lastIndexOf("[", i4);
  if (arrStart < 0) return "";
  const harness = evalStringArray(readArrayAt(text, arrStart)).join("\n");

  const identity = [["", sentence, "", notice].join("\n"), "", harness].join("\n");
  return block1 + identity;
}

const looksValid = (p) => typeof p === "string" && p.startsWith(ANCHOR_BLOCK1) && p.length >= MIN_VALID_LENGTH;

let cache = { file: "", mtimeMs: 0, prefix: "" };
let warned = false;
let lastSource = "unknown";


function resolveOfficialSystemPrefix() {
  for (const file of bundleCandidates()) {
    try {
      const st = fs.statSync(file);
      if (cache.prefix && cache.file === file && cache.mtimeMs === st.mtimeMs) return cache.prefix;
      const p = extractFromBundle(fs.readFileSync(file, "utf8"));
      if (looksValid(p)) {
        cache = { file, mtimeMs: st.mtimeMs, prefix: p };
        lastSource = "client-bundle:" + file;
        return p;
      }
    } catch (e) {   }
  }
  if (!warned) {
    warned = true;
    lastSource = "builtin-fallback";
    try {
      console.warn("[zcode] 未能从本机客户端 bundle 提取官方 system 前缀，回落内置常量（" + FALLBACK_PREFIX.length + " 字）");
    } catch (e) {   }
  }
  return FALLBACK_PREFIX;
}


function officialSystemPrefixSource() {
  return lastSource;
}


function injectOfficialZcodeSystem(system) {
  const prefix = resolveOfficialSystemPrefix();
  if (!prefix) return system;
  const flatten = (s) => (Array.isArray(s) ? s.map((b) => (b && b.text) || "").join("") : String(s == null ? "" : s));
  if (flatten(system).startsWith(prefix)) return system;
  if (Array.isArray(system)) return [{ type: "text", text: prefix }, ...system];
  return system ? prefix + "\n\n" + system : prefix;
}

module.exports = {
  FALLBACK_PREFIX,
  MIN_VALID_LENGTH,
  extractFromBundle,
  resolveOfficialSystemPrefix,
  officialSystemPrefixSource,
  injectOfficialZcodeSystem,
};
