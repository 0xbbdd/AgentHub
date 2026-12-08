/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-12-08
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const { rmTempDir, sweepStale } = require("../../temp-util.cjs");

const WORKER_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const TEMP_PREFIX = "agenthub-dsh-import-";

const WORKER_SOURCE = `"use strict";
const fs = require("node:fs");
const zlib = require("node:zlib");
const [input, output] = process.argv.slice(2);
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const MAX_INPUT_BYTES = 256 * 1024 * 1024;
if (fs.statSync(input).size > MAX_INPUT_BYTES) {
  process.stderr.write("会话文件超过 256MB，已跳过以避免内存溢出\\n");
  process.exit(2);
}
const buf = fs.readFileSync(input);
const out = fs.openSync(output, "w");
try {
  const offsets = [];
  for (let at = buf.indexOf(MAGIC); at !== -1; at = buf.indexOf(MAGIC, at + 1)) offsets.push(at);
  if (!offsets.length) {
    // 兼容用户手工导出的明文 JSONL（没有 zstd frame magic）
    fs.writeSync(out, buf);
  } else {
    for (let i = 0; i < offsets.length; i++) {
      const start = offsets[i];
      const end = i + 1 < offsets.length ? offsets[i + 1] : buf.length;
      try {
        const plain = zlib.zstdDecompressSync(buf.subarray(start, end));
        fs.writeSync(out, plain);
      } catch (e) {
        process.stderr.write(String((e && e.message) || e) + "\\n");
      }
    }
  }
} finally {
  fs.closeSync(out);
}
`;

function walkSessionFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile() && /^session.*\.jsonl(?:\.zstd)?$/i.test(e.name)) out.push(full);
    }
  }
  return out.sort();
}

function fileKey(sourcePath, file) {
  return path.relative(sourcePath, file).replace(/\\/g, "/");
}

function probeSource(source) {
  const out = { ...source, exists: false, sizeBytes: 0, items: 0, format: "dsh", note: "" };
  if (!source.path) return { ...out, note: "未配置路径" };
  try {
    const st = fs.statSync(source.path);
    out.exists = true;
    if (!st.isDirectory()) {
      out.sizeBytes = st.size;
      out.items = 1;
      return out;
    }
    const files = walkSessionFiles(source.path).slice(0, 5000);
    out.items = files.length;
    out.sizeBytes = files.reduce((sum, file) => {
      try { return sum + fs.statSync(file).size; } catch { return sum; }
    }, 0);
  } catch {
    out.exists = false;
  }
  return out;
}

function detectSource(source) {
  if (!source.path || !fs.existsSync(source.path)) return { ok: false, message: "路径不存在" };
  const st = fs.statSync(source.path);
  const files = st.isDirectory() ? walkSessionFiles(source.path) : [source.path];
  return {
    ok: true,
    kind: "dsh",
    files: files.length,
    sample: files.slice(0, 5).map((file) => path.relative(source.path, file).replace(/\\/g, "/")),
  };
}

function flattenContent(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return value && typeof value === "object" ? value.text || "" : "";
  return value
    .map((part) => (typeof part === "string" ? part : part && typeof part === "object" ? part.text || "" : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

function isHarnessNoise(text) {
  return /^<(system-reminder|environment_context)[\s>]/.test(String(text == null ? "" : text).trim());
}

function parseTime(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return v > 1e12 ? v : v * 1000;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : 0;
}


function messageOf(obj) {
  if (!obj || typeof obj !== "object") return null;
  if (obj.type === "user/message") {
    const sourceKind = obj.data && obj.data.source && obj.data.source.kind;
    if (sourceKind && sourceKind !== "user") return null;
    const content = flattenContent(obj.data && obj.data.content);
    return content ? { role: "user", content } : null;
  }
  if (obj.type === "assistant/message") {
    const msg = obj.data && obj.data.message;
    const parts = Array.isArray(msg && msg.content) ? msg.content : [];
    const content = parts
      .filter((part) => part && part.type === "text" && part.text)
      .map((part) => String(part.text))
      .join("\n")
      .trim();
    return content ? { role: "assistant", content } : null;
  }
  return null;
}

function readLines(file, onLine) {
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(1024 * 1024);
  const decoder = new StringDecoder("utf8");
  let carry = "";
  let dropped = 0;
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      const text = decoder.write(buf.subarray(0, n));
      const parts = (carry + text).split("\n");
      carry = parts.pop() || "";
      for (const line of parts) {
        if (!line) continue;
        if (line.length > MAX_LINE_BYTES) { dropped++; continue; }
        onLine(line);
      }
      if (carry.length > MAX_LINE_BYTES) { carry = ""; dropped++; }
    }
    const tail = carry + decoder.end();
    if (tail) onLine(tail);
  } finally {
    fs.closeSync(fd);
  }
  return { dropped };
}

function decompressToTemp(input, tempDir, index) {
  const output = path.join(tempDir, `session-${index}.jsonl`);
  const workerFile = path.join(tempDir, "worker.cjs");
  if (!fs.existsSync(workerFile)) fs.writeFileSync(workerFile, WORKER_SOURCE);
  const r = spawnSync(process.execPath, [workerFile, input, output], {
    timeout: WORKER_TIMEOUT_MS,
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const tail = (r.stderr || Buffer.alloc(0)).toString("utf8").trim().split("\n").pop();
    throw new Error(tail || `zstd 子进程退出（code ${r.status}）`);
  }

  let inputSize = 0;
  let outputSize = 0;
  try { inputSize = fs.statSync(input).size; } catch {   }
  try { outputSize = fs.statSync(output).size; } catch {   }
  if (inputSize > 0 && outputSize === 0) throw new Error("zstd 解压结果为空，保留游标待下轮重试");
  return output;
}

function parse(source, cursor, opts, onItem) {
  const root = source.path;
  if (!root || !fs.existsSync(root)) return { items: 0, nextCursor: cursor, note: "路径不存在" };
  const st = fs.statSync(root);
  const files = st.isDirectory() ? walkSessionFiles(root) : [root];
  const oldFiles = { ...((cursor && cursor.files) || {}) };
  const maxFiles = Math.max(1, Number(opts.maxFiles || 300));
  const state = files.map((file) => {
    let stat;
    try { stat = fs.statSync(file); } catch { stat = null; }
    const key = fileKey(root, file);
    const prev = oldFiles[key] && typeof oldFiles[key] === "object" ? oldFiles[key] : null;
    const size = stat ? stat.size : 0;
    const mtime = stat ? Math.round(stat.mtimeMs) : 0;
    return { file, key, size, mtime, prev, changed: !prev || prev.size !== size || prev.mtime !== mtime };
  });
  const pending = state.filter((x) => x.changed);
  const chosen = pending.slice(0, maxFiles);
  let more = pending.length > chosen.length;
  let emitted = 0;
  let scanned = 0;
  const nextFiles = { ...oldFiles };
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
  sweepStale(TEMP_PREFIX, tempDir);
  try {
    for (let i = 0; i < chosen.length; i++) {
      const item = chosen[i];
      scanned++;
      let lastSeq = Number(item.prev && item.prev.lastSeq);
      if (!Number.isFinite(lastSeq)) lastSeq = -1;
      let maxSeq = lastSeq;
      let sessionId = "";
      let sessionCwd = "";
      let lines = 0;
      let output;
      try {
        output = decompressToTemp(item.file, tempDir, i);
      } catch {

        continue;
      }
      try {
        readLines(output, (line) => {
          let obj;
          try { obj = JSON.parse(line); } catch { return; }
          lines++;
          if (obj.type === "session") {
            if (obj.id) sessionId = String(obj.id);
            if (obj.cwd) sessionCwd = String(obj.cwd);
            return;
          }
          const seq = Number(obj.seq);
          if (Number.isFinite(seq)) {
            if (seq <= lastSeq) return;
            maxSeq = Math.max(maxSeq, seq);
          }
          const msg = messageOf(obj);
          if (!msg) return;
          const content = msg.content.trim();
          if (!content || content.length < 20 || isHarnessNoise(content)) return;
          const created = parseTime(obj.time) || parseTime(obj.createdAt) || 0;
          const cwd = (obj.data && obj.data.cwd) || obj.cwd || sessionCwd || "";
          onItem({
            source: source.id,
            title: content.split("\n")[0].slice(0, 80),
            body: content,
            role: msg.role,
            session: sessionId || (obj.data && obj.data.sessionId) || "",
            created,
            cwd,
            origin: `dsh:${sessionId || item.key}#${Number.isFinite(seq) ? seq : lines}`,
          });
          emitted++;
        });
      } catch {

        continue;
      }
      nextFiles[item.key] = { size: item.size, mtime: item.mtime, lastSeq: maxSeq };
    }
  } finally {
    rmTempDir(tempDir);
  }
  const liveKeys = new Set(files.map((file) => fileKey(root, file)));
  for (const key of Object.keys(nextFiles)) {
    if (!liveKeys.has(key)) delete nextFiles[key];
  }
  return {
    items: emitted,
    files: scanned,
    more,
    nextCursor: { ...(cursor || {}), files: nextFiles },
  };
}

module.exports = { probeSource, detectSource, parse, walkSessionFiles, messageOf };
