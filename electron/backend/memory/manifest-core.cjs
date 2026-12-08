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

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const EXCLUDE_DIRS = [".trash", "_import", "index", "node_modules"];
const EXCLUDE_FILES = ["memory-runtime.json", "memory.config.local.json", ".bridge-token"];

function isLocalOnly(rel, localOnly) {
  if (!localOnly || !localOnly.length) return false;
  const m = /^projects\/([^/]+)\//.exec(rel);
  return !!m && localOnly.includes(m[1]);
}

function shouldSkip(rel, localOnly) {
  if (isLocalOnly(rel, localOnly)) return true;
  const segs = rel.split("/");
  if (segs.some((s) => EXCLUDE_DIRS.includes(s))) return true;
  const base = segs[segs.length - 1];
  if (EXCLUDE_FILES.includes(base)) return true;
  if (/\.bak(\.\d+)?$/.test(base)) return true;
  if (/\.old(\.\d+)?$/.test(base)) return true;
  if (/\.tmp(\.\d+)?$/.test(base)) return true;
  return false;
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}


function buildManifestSync(dir, opts = {}) {
  const localOnly = opts.localOnly || [];
  const out = {};
  const walk = (cur) => {
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      const rel = path.relative(dir, full).replace(/\\/g, "/");
      if (shouldSkip(rel, localOnly)) continue;
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        try {
          const st = fs.statSync(full);
          out[rel] = { size: st.size, mtime: Math.round(st.mtimeMs), hash: sha256File(full) };
        } catch {

        }
      }
    }
  };
  walk(dir);
  return out;
}

module.exports = { buildManifestSync, shouldSkip, isLocalOnly, EXCLUDE_DIRS, EXCLUDE_FILES };
