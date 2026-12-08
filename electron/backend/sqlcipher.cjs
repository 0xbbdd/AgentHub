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
const hostPlatform = require("./platform/index.cjs");

let koffi = null;
function requireKoffi() {
  if (koffi) return koffi;
  try {
    koffi = require("koffi");
  } catch (e) {
    throw new Error(`无法加载 koffi 原生模块：${e.message}`);
  }
  return koffi;
}


const TRAE_DB_KEY = "3605f6691095a993f03d5009c918352ef5be31ae31e8f000212b81ff058da773";

let lib = null;
let loadError = null;

function nativeNames() {
  if (hostPlatform.isWindows()) {
    return { main: "sqlcipher.dll", deps: ["libcrypto-1_1-x64.dll", "libssl-1_1-x64.dll"] };
  }
  if (hostPlatform.isMac()) return { main: "libsqlcipher.dylib", deps: ["libcrypto.3.dylib"] };
  if (hostPlatform.isLinux()) return { main: "libsqlcipher.so", deps: ["libcrypto.so.3"] };
  return null;
}

function nativeDir() {
  const names = nativeNames();
  if (!names) return null;
  const roots = [];
  if (process.resourcesPath) roots.push(path.join(process.resourcesPath, "sqlcipher"));
  roots.push(path.join(__dirname, "..", "..", "resources", "sqlcipher"));
  for (const root of roots) {
    const dirs = [path.join(root, `${hostPlatform.name}-${hostPlatform.arch}`)];

    if (hostPlatform.isWindows() && hostPlatform.arch === "x64") dirs.push(root);
    for (const dir of dirs) {
      if (fs.existsSync(path.join(dir, names.main))) return dir;
    }
  }
  return null;
}


function ensureLib() {
  if (lib) return lib;
  if (loadError) throw loadError;
  try {
    const ffi = requireKoffi();
    const names = nativeNames();
    if (!names) throw new Error(`当前平台不支持 SQLCipher：${hostPlatform.name}-${hostPlatform.arch}`);
    const dir = nativeDir();
    if (!dir) throw new Error(`缺少 SQLCipher 原生库：resources/sqlcipher/${hostPlatform.name}-${hostPlatform.arch}/${names.main}`);
    for (const dep of names.deps) {
      const file = path.join(dir, dep);
      if (!fs.existsSync(file)) {
        throw new Error(`缺少 SQLCipher 依赖库：resources/sqlcipher/${hostPlatform.name}-${hostPlatform.arch}/${dep}`);
      }
      ffi.load(file);
    }
    const dll = ffi.load(path.join(dir, names.main));


    lib = {
      sqlite3_open: dll.func("int sqlite3_open(const char *filename, _Out_ void **ppDb)"),
      sqlite3_close: dll.func("int sqlite3_close(void *db)"),
      sqlite3_exec: dll.func("int sqlite3_exec(void *db, const char *sql, void *cb, void *arg, _Out_ char **errmsg)"),
      sqlite3_prepare_v2: dll.func("int sqlite3_prepare_v2(void *db, const char *sql, int nByte, _Out_ void **ppStmt, void *pzTail)"),
      sqlite3_step: dll.func("int sqlite3_step(void *stmt)"),
      sqlite3_finalize: dll.func("int sqlite3_finalize(void *stmt)"),
      sqlite3_column_count: dll.func("int sqlite3_column_count(void *stmt)"),
      sqlite3_column_type: dll.func("int sqlite3_column_type(void *stmt, int i)"),
      sqlite3_column_int64: dll.func("int64 sqlite3_column_int64(void *stmt, int i)"),
      sqlite3_column_double: dll.func("double sqlite3_column_double(void *stmt, int i)"),
      sqlite3_column_text: dll.func("const char *sqlite3_column_text(void *stmt, int i)"),
      sqlite3_column_name: dll.func("const char *sqlite3_column_name(void *stmt, int i)"),
      sqlite3_errmsg: dll.func("const char *sqlite3_errmsg(void *db)"),
    };
    return lib;
  } catch (e) {
    loadError = e;
    throw e;
  }
}


function available() {
  try {
    ensureLib();
    return true;
  } catch {
    return false;
  }
}

const SQLITE_OK = 0;
const SQLITE_ROW = 100;
const SQLITE_DONE = 101;

function checkRc(db, rc, what) {
  if (rc !== SQLITE_OK && rc !== SQLITE_DONE && rc !== SQLITE_ROW) {
    const msg = lib.sqlite3_errmsg(db) || `rc=${rc}`;
    throw new Error(`SQLCipher ${what} 失败: ${msg}`);
  }
}

function exec(db, sql) {
  const rc = lib.sqlite3_exec(db, sql, null, null, null);
  if (rc !== SQLITE_OK) {
    const msg = lib.sqlite3_errmsg(db) || `rc=${rc}`;
    throw new Error(`SQLCipher 执行失败: ${msg}`);
  }
}

function open(dbPath) {
  ensureLib();
  const out = [null];
  const rc = lib.sqlite3_open(dbPath, out);
  if (rc !== SQLITE_OK || !out[0]) {
    const errMsg = out[0] ? lib.sqlite3_errmsg(out[0]) : "";
    if (out[0]) {
      try { lib.sqlite3_close(out[0]); } catch {   }
    }
    throw new Error(`SQLCipher 打开失败: ${errMsg || `rc=${rc}`}`);
  }
  const db = out[0];
  try {

    exec(db, `PRAGMA key = "x'${TRAE_DB_KEY}'"`);

    exec(db, "SELECT count(*) FROM sqlite_master");
    return db;
  } catch (e) {
    lib.sqlite3_close(db);
    throw e;
  }
}


function close(db) {
  if (db) lib.sqlite3_close(db);
}

function queryAll(db, sql) {
  const out = [null];
  const rc = lib.sqlite3_prepare_v2(db, sql, -1, out, null);
  checkRc(db, rc, "prepare");
  const stmt = out[0];
  const rows = [];
  try {
    const ncol = lib.sqlite3_column_count(stmt);
    const names = [];
    for (let i = 0; i < ncol; i++) names.push(lib.sqlite3_column_name(stmt, i));

    while (true) {
      const stepRc = lib.sqlite3_step(stmt);
      if (stepRc === SQLITE_DONE) break;
      checkRc(db, stepRc, "step");
      const row = {};
      for (let i = 0; i < ncol; i++) {
        const t = lib.sqlite3_column_type(stmt, i);
        if (t === 1) row[names[i]] = Number(lib.sqlite3_column_int64(stmt, i));
        else if (t === 2) row[names[i]] = lib.sqlite3_column_double(stmt, i);
        else if (t === 3) row[names[i]] = lib.sqlite3_column_text(stmt, i);
        else row[names[i]] = null;
      }
      rows.push(row);
    }
  } finally {
    lib.sqlite3_finalize(stmt);
  }
  return rows;
}

module.exports = { available, open, close, queryAll, TRAE_DB_KEY };
