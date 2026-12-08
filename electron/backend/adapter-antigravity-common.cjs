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
const { openReadOnly } = require("./temp-util.cjs");
const { homeDir, num } = require("./adapter-utils.cjs");


function creditsVal(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function readVarint(buf, i) {
  let v = 0n;
  let shift = 0n;
  while (true) {
    if (i >= buf.length) throw new Error("varint 越界");
    const b = buf[i++];
    v |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) return [Number(v), i];
    shift += 7n;
    if (shift > 63n) throw new Error("varint 过长");
  }
}


function parseFields(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    let tag;
    [tag, i] = readVarint(buf, i);
    const field = tag >> 3;
    const wt = tag & 7;
    if (field === 0) throw new Error("非法字段号");
    if (wt === 0) {
      let v;
      [v, i] = readVarint(buf, i);
      out.push({ field, wt, varint: v });
    } else if (wt === 1) {
      if (i + 8 > buf.length) throw new Error("double 越界");
      out.push({ field, wt, dbl: buf.readDoubleLE(i) });
      i += 8;
    } else if (wt === 2) {
      let len;
      [len, i] = readVarint(buf, i);
      if (i + len > buf.length) throw new Error("长度越界");
      out.push({ field, wt, data: buf.slice(i, i + len) });
      i += len;
    } else if (wt === 5) {
      if (i + 4 > buf.length) throw new Error("float 越界");
      out.push({ field, wt, flt: buf.readFloatLE(i) });
      i += 4;
    } else {
      throw new Error(`不支持的 wire type ${wt}`);
    }
  }
  return out;
}

function parseGenMetadata(buf) {
  let outer;
  try {
    outer = parseFields(buf);
  } catch {
    return null;
  }
  const metaF = outer.find((e) => e.field === 1 && e.wt === 2);
  if (!metaF) return null;
  let meta;
  try {
    meta = parseFields(metaF.data);
  } catch {
    return null;
  }
  const modelF = meta.find((e) => e.field === 19 && e.wt === 2);
  const usageF = meta.find((e) => e.field === 4 && e.wt === 2);
  if (!usageF) return null;
  let usage;
  try {
    usage = parseFields(usageF.data);
  } catch {
    return null;
  }
  const get = (n) => {
    const f = usage.find((e) => e.field === n && e.wt === 0);
    return f ? f.varint : null;
  };
  return {
    model: modelF ? modelF.data.toString("utf8") : null,
    credits: get(2),
    outputTokens: get(3),
    inputWatermark: get(5),
    reasoningTokens: get(9),
  };
}

function readGenMetadataRows(file) {
  let conn;
  try {
    conn = openReadOnly(file, "dosage-sync-ag-");

    return conn.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx").all();
  } catch {
    return null;
  } finally {
    if (conn) {
      try {
        conn.close();
      } catch {

      }
    }
  }
}


function log(kind, level, message, detail) {
  try {
    require("./db.cjs").addLog(kind, level, message, detail);
  } catch {

  }
}

function makeAdapter(id, name, homeSub, envKey) {
  function defaultBase() {
    return path.join(homeDir(), ".gemini", homeSub);
  }

  function resolveBase() {
    if (envKey) {
      const env = String(process.env[envKey] || "").trim();
      if (env) return path.resolve(env);
    }
    return defaultBase();
  }

  function detect() {
    const base = resolveBase();
    return fs.existsSync(path.join(base, "conversations")) ? base : null;
  }

  function validate(dir) {
    return !!dir && fs.existsSync(path.join(dir, "conversations"));
  }


  function getDeviceId(dir) {
    const base = typeof dir === "string" && dir ? dir : defaultBase();
    const file = path.join(base, "antigravity_state.pbtxt");
    try {
      const text = fs.readFileSync(file, "utf8");
      const m = text.match(/installation_uuid:\s*"?([-0-9a-fA-F]{8,})"?/);
      return m ? m[1] : null;
    } catch {
      return null;
    }
  }

  function extract(dir, deviceId, deviceName, since) {
    const convDir = path.join(dir, "conversations");
    let files;
    try {
      files = fs.readdirSync(convDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".db"));
    } catch (e) {
      log("extract", "warn", `${name} 会话目录不可读，已跳过`, e.message);
      return [];
    }

    const out = [];
    let skippedFiles = 0;
    for (const file of files) {
      const filePath = path.join(convDir, file.name);
      let mtime;
      try {
        mtime = fs.statSync(filePath).mtimeMs;
      } catch {
        skippedFiles++;
        continue;
      }
      if (since > 0 && mtime <= since) continue;

      const rows = readGenMetadataRows(filePath);
      if (!rows) {
        skippedFiles++;
        continue;
      }
      const conversationId = file.name.replace(/\.db$/, "");

      let prevWatermark = 0;
      for (const row of rows) {
        const parsed = parseGenMetadata(Buffer.from(row.data));
        if (!parsed) continue;
        const watermark = num(parsed.inputWatermark);
        const inputTokens = watermark >= prevWatermark ? watermark - prevWatermark : 0;
        if (watermark > 0) prevWatermark = watermark;
        out.push({
          id: `${deviceId}:${id}:${conversationId}:${row.idx}`,
          deviceId,
          deviceName,
          source: id,
          providerId: "Google",
          modelId: parsed.model || "unknown",
          sessionId: conversationId,
          inputTokens,
          outputTokens: num(parsed.outputTokens),
          reasoningTokens: num(parsed.reasoningTokens),
          cacheCreationTokens: 0,
          cacheReadTokens: 0,
          credits: creditsVal(parsed.credits),
          startedAt: Math.floor(mtime),
          completedAt: Math.floor(mtime),
          status: "success",
        });
      }
    }

    if (skippedFiles > 0) {
      log("extract", "info", `${name} 跳过 ${skippedFiles} 个不可读会话库（损坏或占用），不影响其余数据`);
    }
    out.sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
    return out;
  }

  return { id, name, detect, validate, getDeviceId, extract };
}

module.exports = {
  makeAdapter,
  readVarint,
  parseFields,
  parseGenMetadata,
};
