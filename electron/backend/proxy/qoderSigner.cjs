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
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const config = require("../config.cjs");
const install = require("./qoderInstall.cjs");
const hostPlatform = require("../platform/index.cjs");

const ENTRY_MARK = "SY(),Bir(";
const WASM_MAGIC = "AGFzbQEAAAA";

const REQUIRED_FEATURES = ["wasmVar", "glueVar", "initAsync"];
const CACHE_VERSION = 4;


const BOOTSTRAP_NEAR_EOF = 8192;


function installResources(product) {
  return install.findResources(product) || "";
}


function fileHealth(file) {
  const out = { path: file || "", exists: false, readable: false, executable: false, mode: "" };
  if (!file) return out;
  try {
    const st = fs.statSync(file);
    out.exists = st.isFile();
    out.mode = `0${(st.mode & 0o777).toString(8)}`;
    try { fs.accessSync(file, fs.constants.R_OK); out.readable = true; } catch {   }
    if (hostPlatform.isWindows()) out.executable = out.exists;
    else {
      try { fs.accessSync(file, fs.constants.X_OK); out.executable = true; } catch {   }
    }
  } catch {   }
  return out;
}


function locate(product) {
  const res = install.findResources(product);
  if (!res) return null;


  for (const sdk of ["qoder-agent-sdk", "qoder-cn-agent-sdk"]) {
    const obf = path.join(res, "app.asar.unpacked", "node_modules", "@qoder-ai", sdk, "dist", "_worker", "qoder-worker-runtime.obf.mjs");
    if (!fs.existsSync(obf)) continue;
    let version = "0.4.3";
    try {
      const bm = JSON.parse(fs.readFileSync(path.join(res, "build-manifest.json"), "utf8"));
      if (bm && bm.productVersion) version = String(bm.productVersion);
    } catch {   }
    return { obf, version, resources: res, sdk };
  }
  return null;
}

function pickByStructure(text) {
  const pick = (res) => {
    for (const re of Array.isArray(res) ? res : [res]) {
      const m = text.match(re);
      if (m) return m[1];
    }
    return "";
  };
  const names = {

    wasmVar: pick([
      /([A-Za-z_$][\w$]*)="AGFzbQEAAAA/,
      /([A-Za-z_$][\w$]*)='AGFzbQEAAAA/,
      /([A-Za-z_$][\w$]*)=`AGFzbQEAAAA/,
    ]),

    loaderWasm: pick([
      /,\s*([A-Za-z_$][\w$]*)=b\(\(\)=>\{[A-Za-z_$][\w$]*=["'`]AGFzbQEAAAA/,
      /,\s*([A-Za-z_$][\w$]*)=(?:async\s+)?(?:[\w$]+\s*)?\([^)]*\)\s*(?:=>)?\s*\{[A-Za-z_$][\w$]*=["'`]AGFzbQEAAAA/,
    ]),


    glueVar: pick([
      /er\(([A-Za-z_$][\w$]*),\s*\{[^{}]{0,800}?QoderContext:\(\)=>/,
      /er\(\s*([A-Za-z_$][\w$]*)\s*,\s*\{[\s\S]{0,3000}?QoderContext\s*:\s*\(\)\s*=>/,
    ]),
    profileEnc: pick(/ProfileEncryptor:\s*\(\)\s*=>\s*([A-Za-z_$][\w$]*)/),
    initSync: pick(/initSync:\s*\(\)\s*=>\s*([A-Za-z_$][\w$]*)/),
  };

  const erAt = text.search(/er\(\s*[A-Za-z_$][\w$]*\s*,\s*\{[\s\S]{0,3000}?QoderContext\s*:\s*\(\)\s*=>/);
  if (erAt >= 0) {
    const m = text.slice(erAt, erAt + 3000).match(/default:\s*\(\)\s*=>\s*([A-Za-z_$][\w$]*)/);
    if (m) names.initAsync = m[1];
  }

  if (names.profileEnc) {
    const at = text.indexOf(names.profileEnc + "=class");
    if (at > 0) {
      const before = text.slice(Math.max(0, at - 1200), at);
      const m = before.match(/,([A-Za-z_$][\w$]*)=b\(\(\)=>\{$/) || before.match(/([A-Za-z_$][\w$]*)=b\(\(\)=>\{/) || before.match(/([A-Za-z_$][\w$]*)=[^{}]{0,200}\{$/);
      if (m) names.loaderGlue = m[1];
    }
  }
  if (!names.loaderGlue && names.glueVar) {

    const at = text.search(new RegExp(`er\\(\\s*${names.glueVar.replace(/\$/g, "\\$")}\\s*,`));
    if (at > 0) {
      const before = text.slice(0, at);
      const idx = before.lastIndexOf("=b(()=>{");
      if (idx > 0) {
        const m = before.slice(0, idx).match(/([A-Za-z_$][\w$]*)$/);
        if (m) names.loaderGlue = m[1];
      }
    }
  }

  const peKeyAt = names.profileEnc ? text.indexOf("ProfileEncryptor:()=>" + names.profileEnc) : -1;
  const regCall = (() => {
    if (peKeyAt <= 0) return null;
    const m = text.slice(0, peKeyAt).match(/([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*),\s*\{$/);
    return m ? { fn: m[1], varName: m[2], at: peKeyAt - m[0].length } : null;
  })();

  const wasmDeclAt = (() => {
    const m = text.match(/([A-Za-z_$][\w$]*)=["'`]AGFzbQEAAAA/);
    return m ? m.index : -1;
  })();
  if (regCall) {
    const seg = text.slice(regCall.at, regCall.at + 8000);
    const isGlueSeg = /default:\s*\(\)\s*=>/.test(seg) && new RegExp("initSync:\\s*\\(\\)\\s*=>").test(seg);

    if (!names.glueVar && isGlueSeg) names.glueVar = regCall.varName;

    if (!names.initAsync && isGlueSeg) {
      const m = seg.match(/default:\s*\(\)\s*=>\s*([A-Za-z_$][\w$]*)/);
      if (m) names.initAsync = m[1];
    }


    if (!names.loaderGlue) {
      const m = text.slice(0, regCall.at).match(/([A-Za-z_$][\w$]*)=[^{}]{0,200}\{$/);
      if (m) names.loaderGlue = m[1];
    }
  }


  if (!names.loaderWasm && wasmDeclAt > 0) {
    const m = text.slice(0, wasmDeclAt).match(/([A-Za-z_$][\w$]*)=[^{}]{0,200}\{$/);
    if (m) names.loaderWasm = m[1];
  }
  return names;
}

function findWorkerBootstrap(text) {
  const nearEof = (re) => {
    let m;
    let last = null;
    while ((m = re.exec(text))) {
      if (text.length - m.index <= BOOTSTRAP_NEAR_EOF) last = m.index;
    }
    return last;
  };
  const invocations = [
    ["async-call", /,\s*[A-Za-z_$][\w$]*\s*\(\s*async\s*\(\)\s*=>\s*\{/g],
    ["sites-ternary", /,\s*[^,;{}]{0,200}?===\s*process\.argv\[2\]\s*\?/g],
    ["argv-call", /,\s*[A-Za-z_$][\w$]*\s*\(\s*process\.argv/g],
  ];
  let best = null;
  for (const [anchor, re] of invocations) {
    const at = nearEof(re);
    if (at !== null && (!best || at > best.at)) best = { anchor, at, kind: "invocation" };
  }
  if (!best) {
    const at = nearEof(/process\.env\.QODERCLI_RUNTIME_PACKAGING\s*=\s*["']worker_mjs["']/g);
    if (at !== null) best = { anchor: "env", at, kind: "env" };
  }
  if (!best) return null;
  return { ...best, fromEnd: text.length - best.at };
}

function neutralizeWorkerBootstrap(text) {
  const hit = findWorkerBootstrap(text);
  if (!hit) return { text, bootstrap: null };


  return { text: `${text.slice(0, hit.at).trimEnd()}\n;\n`, bootstrap: hit };
}


function smokePatchedModule(file) {
  const code = [
    "try {",
    "  const m = await import(process.argv[1]);",
    "  await m.initGlue();",
    "  await new Promise((r) => setTimeout(r, 1200));",
    '  console.log("SIGNER-OK");',
    "  process.exit(0);",
    "} catch (e) {",
    '  console.error("SIGNER-ERR", e && (e.stack || e.message));',
    "  process.exit(8);",
    "}",
  ].join("\n");

  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code, pathToFileURL(file).href], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    timeout: 20000,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error) throw new Error(`签名器补丁自检启动失败：${r.error.message}`);
  if (r.status !== 0 || !/SIGNER-OK/.test(String(r.stdout || ""))) {
    const detail = String(r.stderr || r.stdout || "").replace(/\s+/g, " ").slice(-500);
    throw new Error(`签名器补丁自检失败（exit=${r.status}${r.signal ? ` signal=${r.signal}` : ""}）：${detail || "无输出"}`);
  }
}


function patchText(text) {
  const cut = text.indexOf(ENTRY_MARK);
  if (cut >= 0) {
    return `${text.slice(0, cut)}\nexport{t9 as initGlue,Hm as glue};\n`;
  }
  const n = pickByStructure(text);
  const missing = REQUIRED_FEATURES.filter((k) => !n[k]);
  if (missing.length) {
    const err = new Error(`Qoder worker 结构变化：通用提取缺 ${missing.join("/")}（客户端版本可能大改，需重新适配）`);

    err.qoderDiag = { entryMarkHit: false, hasInlineWasm: text.includes(WASM_MAGIC), features: n, missing };
    throw err;
  }


  const neutral = neutralizeWorkerBootstrap(text);
  const lines = [neutral.text, ""];
  if (n.loaderGlue) {
    lines.push(`try { ${n.loaderGlue}(); } catch (e) { /* 懒加载失败留给 initGlue 报错 */ }`);
  }
  if (n.loaderWasm) {
    lines.push(`try { ${n.loaderWasm}(); } catch (e) { /* 懒加载失败留给 initGlue 报错 */ }`);
  }
  lines.push(
    `export async function initGlue() { await ${n.initAsync}(Buffer.from(${n.wasmVar}, "base64")); }`,
    `export function glue() { return ${n.glueVar}; }`,
    "",
  );
  return lines.join("\n");
}

function cacheDir() {
  const d = path.join(config.dataDir(), "proxy", "qoder-signer");
  fs.mkdirSync(d, { recursive: true });
  return d;
}


function buildPatchedModule(product, loc) {
  if (!loc || !loc.obf) throw new Error(`${product} 客户端未安装或结构不匹配，无法提取签名器`);
  const st = fs.statSync(loc.obf);


  const hash = crypto.createHash("sha256").update(`${product}:${loc.sdk || ""}:${st.size}:${Math.floor(st.mtimeMs)}:v${CACHE_VERSION}`).digest("hex").slice(0, 16);
  const out = path.join(cacheDir(), `worker-${product}-${hash}.mjs`);
  if (fs.existsSync(out)) return out;
  const text = fs.readFileSync(loc.obf, "utf8");
  let patched;
  try {
    patched = patchText(text);
  } catch (e) {


    if (e && e.qoderDiag) {
      const d = e.qoderDiag;
      const hit = Object.keys(d.features || {}).filter((k) => d.features[k]);
      e.message +=
        `｜客户端版本=${loc.version} sdk=${loc.sdk || "?"} obf=${st.size}B` +
        `｜入口标记${d.entryMarkHit ? "命中" : "未命中"}，内嵌 wasm ${d.hasInlineWasm ? "在" : "不在"}，已命中特征=${hit.join(",") || "无"}` +
        `｜取证：node tools/proxy-qoder-probe.cjs`;
    }
    throw e;
  }
  const tmp = `${out}.tmp.${process.pid}.mjs`;
  fs.writeFileSync(tmp, patched, "utf8");
  try {


    const leftover = findWorkerBootstrap(patched);
    if (leftover && leftover.kind === "invocation") {
      throw new Error(`补丁仍包含 worker 启动入口（锚点=${leftover.anchor}，距末尾 ${leftover.fromEnd}B）`);
    }
    smokePatchedModule(tmp);
    fs.renameSync(tmp, out);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {   }
    throw new Error(`Qoder 签名器补丁不可用：${(e && e.message) || e}`);
  }

  try {
    for (const f of fs.readdirSync(cacheDir())) {
      if (f.startsWith(`worker-${product}-`) && f !== path.basename(out) && f.endsWith(".mjs") && !f.includes(".tmp.")) {
        fs.unlinkSync(path.join(cacheDir(), f));
      }
    }
  } catch {   }
  return out;
}

const signerCache = new Map();

async function loadGlue(product) {
  if (signerCache.has(product)) return signerCache.get(product);
  const p = (async () => {
    const loc = locate(product);
    if (!loc) return null;
    const mod = await import(pathToFileURL(buildPatchedModule(product, loc)).href);
    await mod.initGlue();
    return { glue: mod.glue(), version: loc.version, resources: loc.resources, sdk: loc.sdk };
  })();


  p.then((v) => {
    if (!v) signerCache.delete(product);
  }).catch(() => {
    signerCache.delete(product);
  });
  signerCache.set(product, p);
  return p;
}


async function available(product) {
  try {
    return !!(await loadGlue(product));
  } catch {
    return false;
  }
}

async function createSession({ product, token, uid, machineId }) {
  const loaded = await loadGlue(product);
  if (!loaded) throw new Error(`${product} 客户端未安装，无法签名（请先安装并登录对应版本）`);
  const { glue, version } = loaded;

  const seed = JSON.stringify({
    uid,
    security_oauth_token: token,
    organization_id: "",
    organization_tags: [],
    data_policy_agreed: true,
  });
  const runtime = JSON.parse(glue.generate_runtime_auth_fields(seed));
  const userAuth = {
    uid,
    encrypt_user_info: runtime.encrypt_user_info,
    key: runtime.key,
    organization_id: "",
    organization_tags: [],
    data_policy_agreed: true,
  };

  const ctx = new glue.QoderContext(machineId || "00000000-0000-0000-0000-000000000000", version, JSON.stringify(userAuth), "{}");
  ctx.refreshAuthFields(JSON.stringify(userAuth));

  return {
    version,

    prepareInferRequest(origin, bodyJson, modelKey, source = "system") {
      const r = ctx.prepareInferRequest(origin, bodyJson, modelKey, source);
      const headers = {};
      const pairs = r.headers instanceof Map ? [...r.headers.entries()] : Object.entries(r.headers || {});
      for (const [k, v] of pairs) headers[k] = String(v);
      return { url: r.url, headers, body: Buffer.from(r.body.buffer ?? r.body) };
    },

    modelCacheDecrypt(text, ownerUid) {
      return glue.model_cache_decrypt(text, ownerUid);
    },
    free() {
      try { ctx.free && ctx.free(); } catch {   }
    },
  };
}


async function describe(product) {
  const loc = locate(product);
  const info = {
    product,
    installed: !!loc,
    obf: loc ? loc.obf : null,
    version: loc ? loc.version : null,
    resources: loc ? loc.resources : null,
    sdk: loc ? loc.sdk : null,
    runtimeInfo: fileHealth(install.runtimeInfoPath(product)),
  };
  if (loc) {
    try {
      const loaded = await loadGlue(product);
      info.glueLoaded = !!loaded;
      info.exports = loaded ? Object.keys(loaded.glue).length : 0;
    } catch (e) {
      info.glueError = String((e && e.message) || e).slice(0, 160);
    }
  }
  return info;
}

function probe(product) {
  const loc = locate(product);
  const resources = installResources(product);
  const runtimeInfo = fileHealth(install.runtimeInfoPath(product));
  if (!loc) {
    return {
      product,
      installed: false,
      resources: resources || "",
      runtimeInfo,
      message:
        "客户端未安装，或 resources 目录未定位到（可用 AGENTHUB_QODER_RESOURCES / AGENTHUB_QODER_INTL_RESOURCES 直接指定 resources 目录）",
    };
  }
  const st = fs.statSync(loc.obf);
  const text = fs.readFileSync(loc.obf, "utf8");
  const entryAt = text.indexOf(ENTRY_MARK);
  const wasmAt = text.indexOf(WASM_MAGIC);
  const features = pickByStructure(text);
  const missing = REQUIRED_FEATURES.filter((k) => !features[k]);
  const bootstrap = findWorkerBootstrap(text);
  return {
    product,
    installed: true,
    version: loc.version,
    sdk: loc.sdk,
    obf: loc.obf,
    obfHealth: fileHealth(loc.obf),
    obfSize: st.size,
    obfMtime: new Date(Math.floor(st.mtimeMs)).toISOString(),
    resources,
    runtimeInfo,
    entryMark: { mark: ENTRY_MARK, hit: entryAt >= 0, offset: entryAt },
    inlineWasm: { magic: WASM_MAGIC, hit: wasmAt >= 0, offset: wasmAt },
    workerBootstrap: bootstrap ? { anchor: bootstrap.anchor, kind: bootstrap.kind, offset: bootstrap.at, fromEnd: bootstrap.fromEnd } : null,
    features,
    missing,
    path: entryAt >= 0 ? "截断路径（入口标记命中）" : missing.length ? "两条路径均失败" : "通用路径（结构提取成功，末尾入口已中和）",
    snippets: probeSnippets(text, entryAt),
  };
}


function probeSnippets(text, entryAt) {
  const near = (re) => {
    const m = text.match(re);
    return m ? text.slice(Math.max(0, m.index - 80), m.index + 220) : "";
  };
  return {
    wasmDecl: near(/([A-Za-z_$][\w$]*)=["'`]AGFzbQEAAAA/),
    wasmLoader: near(/,\s*([A-Za-z_$][\w$]*)=b\(\(\)=>\{[A-Za-z_$][\w$]*=["'`]AGFzbQEAAAA/),
    erCall: near(/er\(([A-Za-z_$][\w$]*),\s*\{[^{}]{0,800}?QoderContext:\(\)=>/),
    profileEnc: near(/ProfileEncryptor:\(\)=>([A-Za-z_$][\w$]*)/),
    entryMark: entryAt < 0 ? "" : text.slice(Math.max(0, entryAt - 160), entryAt + 160),
  };
}


async function diagnose(product, opts = {}) {
  const structural = probe(product);
  const result = {
    platform: hostPlatform.name,
    arch: hostPlatform.arch,
    structural,
  };
  if (opts.loadGlue && structural.installed) {
    try {
      result.loaded = await describe(product);
    } catch (error) {
      result.loadError = String((error && error.message) || error).slice(0, 300);
    }
  }
  return result;
}

module.exports = { locate, available, createSession, describe, diagnose, probe, installResources, fileHealth, buildPatchedModule, patchText, pickByStructure, findWorkerBootstrap };
