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
const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const { DatabaseSync } = require("node:sqlite");
const { normalizeModel, providerName } = require("./adapter-zcode.cjs");
const crashlog = require("./crashlog.cjs");
const { rmTempDir, sweepStale } = require("./temp-util.cjs");

const ID = "dsh";
const NAME = "DeepSeek Harness";


const FLOW_SITE = "direct";


const WORKER_TIMEOUT_MS = 5 * 60 * 1000;

const { homeDir, localDateStr } = require("./adapter-utils.cjs");

function defaultDir() {
  return path.join(homeDir(), ".dsh");
}

function detect() {
  const dir = defaultDir();
  return fs.existsSync(dir) ? dir : null;
}

function validate(dir) {

  return fs.existsSync(path.join(dir, "tokenledger.sqlite")) || fs.existsSync(path.join(dir, "sessions"));
}

function getDeviceId(dir) {
  try {
    const value = fs.readFileSync(path.join(dir, ".anonymous-user-id"), "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

function readRows(dbFile) {
  const conn = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return conn.prepare(`
      SELECT sessionId, day, site, provider, model, inputTokens, outputTokens,
             cacheReadTokens, cacheWriteTokens, reasoningTokens
      FROM session_rollups
      ORDER BY day ASC, sessionId ASC
    `).all();
  } finally {
    conn.close();
  }
}

function readWithWalFallback(dir) {
  const dbFile = path.join(dir, "tokenledger.sqlite");
  try {
    return readRows(dbFile);
  } catch (directError) {
    sweepStale("dosage-sync-dsh-");
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dosage-sync-dsh-"));
    try {
      for (const suffix of ["", "-wal", "-shm"]) {
        const source = dbFile + suffix;
        if (fs.existsSync(source)) fs.copyFileSync(source, path.join(tempDir, `tokenledger.sqlite${suffix}`));
      }
      return readRows(path.join(tempDir, "tokenledger.sqlite"));
    } catch (fallbackError) {
      throw new Error(`读取 DeepSeek Harness 数据失败：${fallbackError.message || directError.message}`);
    } finally {
      rmTempDir(tempDir);
    }
  }
}

function sessionFileVersion(fileName) {
  if (fileName === "session.jsonl.zstd") return 1;
  const match = fileName.match(/^session\.v(\d+)\.jsonl\.zstd$/);
  return match ? Number(match[1]) : 0;
}


function listSessionFiles(dir) {
  const root = path.join(dir, "sessions");
  const out = [];
  let projects;
  try {
    projects = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const projectDir = path.join(root, project.name);
    let sessions;
    try {
      sessions = fs.readdirSync(projectDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const session of sessions) {
      if (!session.isDirectory() || !session.name.startsWith("session-")) continue;
      let files;
      try {
        files = fs.readdirSync(path.join(projectDir, session.name));
      } catch {
        continue;
      }
      let best = null;
      for (const fileName of files) {
        const version = sessionFileVersion(fileName);
        if (version === 0) continue;
        if (!best || version > best.version) best = { version, fileName };
      }
      if (!best) continue;
      const file = path.join(projectDir, session.name, best.fileName);
      let stat;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      out.push({
        rel: `${project.name}/${session.name}/${best.fileName}`,
        file,
        sessionId: session.name,
        version: best.version,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    }
  }
  return out;
}

function localDayStart(day) {
  const match = String(day || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const [y, m, d] = [+match[1], +match[2], +match[3]];

  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const value = new Date(y, m - 1, d).getTime();
  return Number.isFinite(value) ? value : null;
}


function flowRecord(sessionId, bucket, deviceId, deviceName) {
  const modelId = normalizeModel(bucket.model || "unknown");

  return {
    id: `${deviceId}:dsh:${sessionId}:${bucket.day}:${FLOW_SITE}:${bucket.provider}:${bucket.model}`,
    deviceId,
    deviceName,
    source: ID,
    providerId: providerName(bucket.provider, modelId),
    modelId,
    taskType: FLOW_SITE,
    sessionId,
    inputTokens: bucket.input + bucket.cacheRead,
    outputTokens: bucket.output,
    reasoningTokens: bucket.reasoning,
    cacheCreationTokens: bucket.cacheWrite,
    cacheReadTokens: bucket.cacheRead,
    startedAt: localDayStart(bucket.day),
    status: "success",
  };
}


function extract(dir, deviceId, deviceName, since) {
  if (!validate(dir)) throw new Error(`未找到 DeepSeek Harness 数据（tokenledger.sqlite 与 sessions 目录均不存在）：${dir}`);

  const minDay = since > 0 ? localDateStr(since - 86400000) : "";

  const out = [];

  if (fs.existsSync(path.join(dir, "tokenledger.sqlite"))) {
    for (const row of readWithWalFallback(dir)) {
      if (minDay && String(row.day || "") < minDay) continue;
      const startedAt = localDayStart(row.day);
      if (startedAt === null) continue;
      const modelId = normalizeModel(row.model || "unknown");
      const rawInput = row.inputTokens ?? 0;
      const cacheRead = row.cacheReadTokens ?? 0;
      const cacheWrite = row.cacheWriteTokens ?? 0;
      out.push({
        id: `${deviceId}:dsh:${row.sessionId}:${row.day}:${row.site}:${row.provider}:${row.model}`,
        deviceId,
        deviceName,
        source: ID,
        providerId: providerName(row.provider, modelId),
        modelId,
        taskType: row.site || undefined,
        sessionId: row.sessionId || undefined,
        inputTokens: rawInput + cacheRead,
        outputTokens: row.outputTokens ?? 0,
        reasoningTokens: row.reasoningTokens ?? 0,
        cacheCreationTokens: cacheWrite,
        cacheReadTokens: cacheRead,
        startedAt,
        status: "success",
      });
    }
  }
  return out;
}

const WORKER_SOURCE = `"use strict";
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { StringDecoder } = require("node:string_decoder");

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const FAST_FRAME_COMPRESSED = 8 * 1024 * 1024; // 压缩 ≤ 此值的帧走 sync 快路径；更大的帧流式解压避免整体驻留
// sync 一次解的输出上限（分配护栏）：超限自动转流式，绝不整帧丢弃。
// 旧版对解压超 32MB 的帧直接丢弃 = 该帧全部 usage 静默漏采；本版超限转流式照常入账。
const MAX_SYNC_OUTPUT = 64 * 1024 * 1024;
// 单行长度上限（usage 记录远小于此）：病态文件（如解压后整文件一行）不得把 carry 撑成无界内存
const MAX_LINE_BYTES = 4 * 1024 * 1024;

/** 会话流水文件版本：session.jsonl.zstd=1，session.vN.jsonl.zstd=N，其余忽略 */
function sessionFileVersion(fileName) {
  if (fileName === "session.jsonl.zstd") return 1;
  const match = fileName.match(/^session\\.v(\\d+)\\.jsonl\\.zstd$/);
  return match ? Number(match[1]) : 0;
}

/** 按 magic 枚举串联帧的起点（帧自包含，损坏/超限帧可独立跳过） */
function frameOffsets(buf) {
  const offsets = [];
  for (let at = buf.indexOf(MAGIC); at !== -1; at = buf.indexOf(MAGIC, at + 1)) offsets.push(at);
  return offsets;
}

/** 行汇：文本块喂进来按行分发，跨块/跨帧的半行用 carry 续接。
 *  任意时刻内存里只有「当前半行 + 当前块」，全文永不驻留——
 *  旧实现 decodeZstdFrames 把所有帧的解压文本攒进一个数组再统一 split，
 *  大会话文件直接把子进程堆打爆（issue 实测 0xE0000008 OOM，25 个 dump 同签名）。
 *  单行超 MAX_LINE_BYTES 视为病态数据：丢弃该行并计数（usage 记录远小于此），
 *  否则一条无换行的巨行会把 carry 撑成无界内存。 */
function makeLineSink(handleLine) {
  let carry = "";
  let dropping = false; // 正在丢弃超长行（等下一个换行符复位）
  let droppedLines = 0;
  return {
    push(text) {
      let at = 0;
      if (dropping) {
        const nl = text.indexOf("\\n");
        if (nl === -1) return;
        at = nl + 1;
        dropping = false;
      }
      const t = carry ? carry + text : text;
      carry = "";
      for (;;) {
        const nl = t.indexOf("\\n", at);
        if (nl === -1) {
          const rest = t.slice(at);
          if (rest.length > MAX_LINE_BYTES) { droppedLines++; dropping = true; } else carry = rest;
          return;
        }
        const line = t.slice(at, nl);
        at = nl + 1;
        if (line) handleLine(line);
      }
    },
    flush() { if (carry) { handleLine(carry); carry = ""; } },
    stats() { return { droppedLines }; },
  };
}

/** 大帧/超上限帧的流式解压：解压块即时喂行汇（内存 O(块)），多字节字符用 StringDecoder 跨块续接
 *  （逐块 toString("utf8") 会在块边界把 CJK 切成 U+FFFD——实测 20MB 帧出 30 处替换符）。
 *  喂入方式：一次性写满再 end，**不做 drain 背压互锁**——实测该运行时（Electron/Node 22.16）
 *  的 zstd 流解码在「写一块→等 drain→再写」的增量喂法下会误报 Data corruption（同一帧一次喂完
 *  则完全正确），且出错后不会再有 end、drain 也永远不来（旧实现就挂死在这里，5 分钟超时后才被父进程杀掉）。 */
function streamFrameToSink(buf, start, end, sink) {
  return new Promise((resolve, reject) => {
    const dec = zlib.createZstdDecompress();
    const sd = new StringDecoder("utf8");
    let failed = null;
    let bytes = 0;
    dec.on("error", (e) => { failed = e; reject(e); });
    dec.on("data", (c) => { if (failed) return; bytes += c.length; sink.push(sd.write(c)); });
    dec.on("end", () => { if (failed) return; sink.push(sd.end()); resolve(bytes); });
    for (let at = start; at < end; at += 1 << 20) {
      if (failed) return;
      dec.write(buf.subarray(at, Math.min(at + (1 << 20), end)));
    }
    if (!failed) dec.end();
  });
}

function localDateStr(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

/** 解析单个会话流水文件，usage 按（本地日, provider, model）聚合。
 *  流式：帧逐个解、行逐条喂（makeLineSink），内存 O(当前行)，全文与全帧列表永不驻留。
 *  返回 { buckets, frames, decompBytes, skippedFrames, droppedLines }；末四项仅供父进程诊断，不入账。 */
async function collectSessionUsage(file, version, sessionId) {
  const buckets = new Map();
  const seen = new Set();
  let route = null; // 会话级当前路由：官方只在请求发起/切换时落记录，之后持续生效
  const handleLine = (line) => {
      if (!line) return;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        return;
      }
      const data = o.data;
      if (!data) return;
      if (o.type === "request/context" && data.provider) {
        route = { provider: data.provider, model: data.model || "unknown" };
        return;
      }
      if (o.type === "request/header" && data.header && data.header.config && data.header.config.provider) {
        route = { provider: data.header.config.provider, model: data.header.config.model || "unknown" };
        return;
      }
      if (o.type === "model/selection" && data.provider) {
        route = { provider: data.provider, model: data.model || "unknown" };
        return;
      }
      if (o.type === "session/title-llm-request" && data.route && data.route.provider) {
        route = { provider: data.route.provider, model: data.route.model || "unknown" };
        return;
      }
      // usage 载体按文件版本区分：老格式（v1）在 assistant/chunk 且 assistant/message 重复携带
      // 同值，v3/v4 只在 assistant/message；版本分流后天然单倍，指纹去重仅作双写兜底
      let usage = null;
      let turn = "?";
      let step = "?";
      let msgSource = null;
      if (version >= 3) {
        if (o.type === "assistant/message" && data.usage) {
          usage = data.usage;
          turn = data.turn;
          step = data.step;
          msgSource = data.message && data.message.source;
        }
      } else if (o.type === "assistant/chunk" && data.chunk && data.chunk.type === "usage") {
        usage = data.chunk.usage;
        turn = data.turn;
        step = data.step;
      }
      if (!usage) return;
      if (!Number.isFinite(o.time) || o.time <= 0) return;
      const day = localDateStr(o.time);
      if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(day)) return;
      const input = usage.inputTokens ?? 0;
      const output = usage.outputTokens ?? 0;
      const cacheRead = usage.cacheReadTokens ?? 0;
      const cacheWrite = usage.cacheWriteTokens ?? 0;
      const reasoning = usage.reasoningTokens ?? 0;
      const fingerprint = turn + "|" + step + "|" + input + "|" + output + "|" + cacheRead + "|" + cacheWrite + "|" + reasoning;
      if (seen.has(fingerprint)) return;
      seen.add(fingerprint);
      const provider = (msgSource && msgSource.provider) || (route && route.provider) || "unknown";
      const model = (msgSource && msgSource.model) || (route && route.model) || "unknown";
      const key = day + "\\u0000" + provider + "\\u0000" + model;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { sessionId, day, provider, model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
        buckets.set(key, bucket);
      }
      bucket.input += input;
      bucket.output += output;
      bucket.cacheRead += cacheRead;
      bucket.cacheWrite += cacheWrite;
      bucket.reasoning += reasoning;
  };
  const sink = makeLineSink(handleLine);
  const buf = fs.readFileSync(file);
  const offsets = frameOffsets(buf);
  let decompBytes = 0;
  let skippedFrames = 0;
  for (let n = 0; n < offsets.length; n++) {
    const start = offsets[n];
    const end = n + 1 < offsets.length ? offsets[n + 1] : buf.length;
    try {
      if (end - start <= FAST_FRAME_COMPRESSED) {
        // 快路径：小帧 sync 一次解（实测帧均很小），带输出上限防病态帧无界分配。
        // 超上限（ERR_BUFFER_TOO_LARGE）转流式照常入账——旧版对超 32MB 的帧直接丢弃，
        // 那是整帧 usage 静默漏采
        let out;
        try {
          out = zlib.zstdDecompressSync(buf.subarray(start, end), { maxOutputLength: MAX_SYNC_OUTPUT });
        } catch (e) {
          if (e && e.code === "ERR_BUFFER_TOO_LARGE") { decompBytes += await streamFrameToSink(buf, start, end, sink); continue; }
          throw e;
        }
        decompBytes += out.length;
        sink.push(out.toString("utf8"));
      } else {
        // 大压缩帧：流式解压，块即时喂行汇，不整体驻留
        decompBytes += await streamFrameToSink(buf, start, end, sink);
      }
    } catch {
      // 单帧损坏/解码失败：跳过并计数（诊断字段回报父进程，不静默），其余帧照常入账
      skippedFrames++;
    }
  }
  sink.flush();
  const { droppedLines } = sink.stats();
  return { buckets: [...buckets.values()], frames: offsets.length, decompBytes, skippedFrames, droppedLines };
}

// 任务从 stdin 读入：{ files: [{ rel, file, version, sessionId }] }；NDJSON 逐文件回报，崩溃只丢当前文件
let taskText = "";
process.stdin.on("data", (chunk) => { taskText += chunk; });
process.stdin.on("end", async () => {
  let task;
  try {
    task = JSON.parse(taskText);
  } catch {
    process.exit(2); // 任务帧损坏：无可解析清单，直接失败交父进程按 chunk 失败处理
  }
  for (const item of task.files) {
    try {
      const r = await collectSessionUsage(item.file, item.version, item.sessionId);
      process.stdout.write(JSON.stringify({ ok: 1, rel: item.rel, buckets: r.buckets, frames: r.frames, decompBytes: r.decompBytes, skippedFrames: r.skippedFrames, droppedLines: r.droppedLines }) + "\\n");
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: 0, rel: item.rel, error: String(e && e.message || e) }) + "\\n");
    }
  }
  process.stdout.write(JSON.stringify({ done: 1 }) + "\\n");
});
`;

async function extractSessions(dir, deviceId, deviceName, index) {
  const known = (index && index.files) || {};
  const pending = [];
  for (const item of listSessionFiles(dir)) {
    const prev = known[item.rel];

    if (prev && prev[0] === item.size && prev[1] === Math.round(item.mtimeMs)) continue;
    pending.push(item);
  }
  if (pending.length === 0) return { records: [], settledFiles: new Map() };

  const out = [];
  const settledFiles = new Map();

  const CHUNK_FILES = 8;
  const CHUNK_BYTES = 4 * 1024 * 1024;
  const chunks = [];
  {
    let cur = [];
    let curBytes = 0;
    for (const item of pending) {
      cur.push(item);
      curBytes += item.size || 0;
      if (cur.length >= CHUNK_FILES || curBytes >= CHUNK_BYTES) { chunks.push(cur); cur = []; curBytes = 0; }
    }
    if (cur.length) chunks.push(cur);
  }
  let childFailed = false;
  let stderrTail = "";
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dosage-sync-dsh-worker-"));
  const workerFile = path.join(tempDir, "worker.cjs");
  try {
    fs.writeFileSync(workerFile, WORKER_SOURCE);
    for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
      const chunk = chunks[chunkIdx];
      const r = await new Promise((resolve) => {
        const cOut = [];
        const cSettled = new Map();
        const child = spawn(process.execPath, [workerFile], {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        });
        child.stdin.on("error", () => {   });
        child.stdin.write(JSON.stringify({
          files: chunk.map((item) => ({ rel: item.rel, file: item.file, version: item.version, sessionId: item.sessionId })),
        }));
        child.stdin.end();


        let buffer = "";


        const outDec = new StringDecoder("utf8");
        let err = "";
        let failed = false;
        let timedOut = false;
        const onLine = (line) => {
          if (!line.trim()) return;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            return;
          }
          if (msg.ok === 1 && Array.isArray(msg.buckets)) {
            const item = chunk.find((p) => p.rel === msg.rel);
            if (item) cSettled.set(msg.rel, [item.size, Math.round(item.mtimeMs)]);
            for (const bucket of msg.buckets) {
              cOut.push(flowRecord(bucket.sessionId, bucket, deviceId, deviceName));
            }


            const skip = Number(msg.skippedFrames) || 0;
            const dropped = Number(msg.droppedLines) || 0;
            if (skip || dropped) {
              crashlog.write("dsh-session-skip", `rel=${msg.rel} skippedFrames=${skip} droppedLines=${dropped} frames=${msg.frames || 0} decompBytes=${msg.decompBytes || 0}`);
            }
          }

        };
        child.stdout.on("data", (c) => {
          buffer += outDec.write(c);
          let at;
          while ((at = buffer.indexOf("\n")) !== -1) {
            onLine(buffer.slice(0, at));
            buffer = buffer.slice(at + 1);
          }
        });
        child.stderr.on("data", (c) => {

          err = (err + c.toString("utf8")).slice(-2000);
        });

        const timer = setTimeout(() => {
          try { child.kill(); } catch {   }
          timedOut = true;


          crashlog.write("dsh-worker-timeout", `chunk=${chunkIdx + 1}/${chunks.length} files=${chunk.length} rel=[${(chunk[0] && chunk[0].rel) || "?"} .. ${(chunk[chunk.length - 1] && chunk[chunk.length - 1].rel) || "?"}] settled=${cSettled.size} stderr=${err.trim().slice(-160)}`);
          resolve({ out: cOut, settled: cSettled, failed: true, err });
        }, WORKER_TIMEOUT_MS);
        timer.unref?.();
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          if (timedOut) return;

          if (code !== 0) {
            failed = true;
            crashlog.write("dsh-worker-exit", `chunk=${chunkIdx + 1}/${chunks.length} files=${chunk.length} rel=[${(chunk[0] && chunk[0].rel) || "?"} .. ${(chunk[chunk.length - 1] && chunk[chunk.length - 1].rel) || "?"}] code=${code} signal=${signal || ""} settled=${cSettled.size} stderr=${err.trim().slice(-160)}`);
          }
          resolve({ out: cOut, settled: cSettled, failed, err });
        });
        child.on("error", () => { clearTimeout(timer); resolve({ out: cOut, settled: cSettled, failed: true, err }); });
      });
      for (const [k, v] of r.settled) settledFiles.set(k, v);
      for (const rec of r.out) out.push(rec);
      if (r.failed) { childFailed = true; if (r.err.trim()) stderrTail = r.err; }
    }
  } finally {
    rmTempDir(tempDir);
  }

  if (childFailed && settledFiles.size === 0 && stderrTail.trim()) {
    throw new Error(`DeepSeek Harness 会话流水子进程解析失败：${stderrTail.trim().split("\n").pop().slice(0, 200)}`);
  }

  return { records: out, settledFiles };
}

function buildSessionsIndex(dir) {
  const files = {};
  for (const item of listSessionFiles(dir)) {
    files[item.rel] = [item.size, Math.round(item.mtimeMs)];
  }
  return { v: 1, files };
}

module.exports = { id: ID, name: NAME, detect, validate, getDeviceId, extract, extractSessions, buildSessionsIndex };
