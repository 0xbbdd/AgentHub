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
const zlib = require("node:zlib");

const BLOCK = 512;

function writeOctal(buf, off, len, num) {
  buf.write(num.toString(8).padStart(len - 1, "0"), off, "ascii");
  buf[off + len - 1] = 0;
}

function cstr(buf) {
  const i = buf.indexOf(0);
  return (i < 0 ? buf : buf.subarray(0, i)).toString("utf8");
}


function splitHeaderPath(rel) {
  if (Buffer.byteLength(rel, "utf8") <= 100) return { name: rel, prefix: "" };
  const segs = rel.split("/");
  let name = "";
  let i = segs.length - 1;
  while (i >= 0 && Buffer.byteLength(segs[i] + (name ? "/" : "") + name, "utf8") <= 100) {
    name = segs[i] + (name ? "/" : "") + name;
    i--;
  }
  const head = segs.slice(0, i + 1).join("/");
  if (!name || Buffer.byteLength(head, "utf8") > 155) {
    throw new Error(`技能内文件路径过长：${rel}`);
  }
  return { name, prefix: head };
}

function makeHeader(rel, size, mtimeSec) {
  const h = Buffer.alloc(BLOCK);
  const { name, prefix } = splitHeaderPath(rel);
  h.write(name, 0, "utf8");
  h.write(prefix, 345, "utf8");
  writeOctal(h, 100, 8, 0o644);
  writeOctal(h, 108, 8, 0);
  writeOctal(h, 116, 8, 0);
  writeOctal(h, 124, 12, size);
  writeOctal(h, 136, 12, mtimeSec);
  h[156] = 0x30;
  h.write("ustar\0", 257, "ascii");
  h.write("00", 263, "ascii");
  h.fill(0x20, 148, 156);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, "0"), 148, "ascii");
  h[154] = 0;
  h[155] = 0x20;
  return h;
}


function packDir(dir, outFile) {


  const scanner = require("./scanner.cjs");
  const files = [];
  scanner.collectFiles(dir, "", files);
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return packFiles(files, outFile);
}


function packFiles(files, outFile) {
  const chunks = [];
  let packedCount = 0;
  for (const f of files) {
    try {
      const st = fs.statSync(f.abs);
      if (!st.isFile()) continue;
      const buf = fs.readFileSync(f.abs);
      chunks.push(makeHeader(f.rel.replace(/\\/g, "/"), buf.length, Math.floor(st.mtimeMs / 1000)));
      chunks.push(buf);
      chunks.push(Buffer.alloc((BLOCK - (buf.length % BLOCK)) % BLOCK));
      packedCount++;
    } catch {

    }
  }
  chunks.push(Buffer.alloc(BLOCK * 2));
  fs.writeFileSync(outFile, zlib.gzipSync(Buffer.concat(chunks)));
  return packedCount;
}


function safeJoin(destDir, name) {
  const segs = String(name).replace(/\\/g, "/").split("/").filter(Boolean);
  if (!segs.length) throw new Error(`压缩包内路径为空`);
  if (segs.some((s) => s === ".." || s.includes(":"))) throw new Error(`压缩包内路径非法：${name}`);
  return path.join(destDir, ...segs);
}

function headerName(h) {
  const name = cstr(h.subarray(0, 100));
  const prefix = cstr(h.subarray(345, 500));
  return prefix ? `${prefix}/${name}` : name;
}


function unpack(tgzFile, destDir) {
  const raw = zlib.gunzipSync(fs.readFileSync(tgzFile));
  let off = 0;
  let count = 0;
  while (off + BLOCK <= raw.length) {
    const h = raw.subarray(off, off + BLOCK);
    off += BLOCK;
    if (h.every((b) => b === 0)) continue;
    const size = parseInt(cstr(h.subarray(124, 136)) || "0", 8) || 0;
    const dest = safeJoin(destDir, headerName(h));
    if (h[156] === 0x35) {
      fs.mkdirSync(dest, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, raw.subarray(off, off + size));


      const mtimeSec = parseInt(cstr(h.subarray(136, 148)) || "0", 8) || 0;
      if (mtimeSec > 0) {
        try {
          fs.utimesSync(dest, mtimeSec, mtimeSec);
        } catch {   }
      }
      count++;
    }
    off += Math.ceil(size / BLOCK) * BLOCK;
  }
  return count;
}

module.exports = { packDir, packFiles, unpack, packDirAsync, packFilesAsync, unpackAsync };

const WORKER_BOOT = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-tarpack-"));
try {
  for (const [name, src] of Object.entries(workerData.sources)) {
    fs.writeFileSync(path.join(dir, name), src);
  }
  const mod = require(path.join(dir, workerData.entry));
  const result = mod[workerData.fn](...workerData.args);
  parentPort.postMessage({ ok: true, result });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
`;

const DEFAULT_WORKER_TIMEOUT_MS = 300000;


function runInWorker(fn, args, timeoutMs = DEFAULT_WORKER_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let worker = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const done = (err, result) => {
      if (settled) return;
      settled = true;
      cleanup();
      err ? reject(err) : resolve(result);
    };

    try {
      const { Worker } = require("node:worker_threads");
      worker = new Worker(WORKER_BOOT, {
        eval: true,
        workerData: {
          sources: {
            "tarpack.cjs": fs.readFileSync(__filename, "utf8"),
            "scanner.cjs": fs.readFileSync(path.join(__dirname, "scanner.cjs"), "utf8"),
          },
          entry: "tarpack.cjs",
          fn,
          args,
        },
      });
    } catch (e) {
      done(new Error(`打包工作线程启动失败：${String((e && e.message) || e)}`));
      return;
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try { worker.terminate(); } catch {}
        done(new Error(`打包工作线程执行超时（${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);
    }

    worker.on("message", (m) => {
      if (m && m.ok) done(null, m.result);
      else done(new Error((m && m.error) || "打包工作线程返回异常结果"));
    });
    worker.on("error", (e) => done(new Error(`打包工作线程出错：${String((e && e.message) || e)}`)));
    worker.on("exit", (code) => {
      if (!settled && code !== 0) done(new Error(`打包工作线程异常退出（code ${code}）`));
    });
  });
}


function packDirAsync(dir, outFile, timeoutMs) {
  return runInWorker("packDir", [dir, outFile], timeoutMs);
}


function packFilesAsync(files, outFile, timeoutMs) {
  return runInWorker("packFiles", [files, outFile], timeoutMs);
}


function unpackAsync(tgzFile, destDir, timeoutMs) {
  return runInWorker("unpack", [tgzFile, destDir], timeoutMs);
}