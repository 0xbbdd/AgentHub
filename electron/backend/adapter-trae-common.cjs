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
const { roamingAppData } = require("./platform-paths.cjs");
const sqlcipher = require("./sqlcipher.cjs");
const { normalizeModel, providerName } = require("./adapter-zcode.cjs");
const { rmTempDir, sweepStale } = require("./temp-util.cjs");
const { num } = require("./adapter-utils.cjs");

function appDataDir() {
  return roamingAppData();
}

function makeTraeAdapter(id, name, appDirName, envKey) {

  function defaultRoot() {
    return path.join(appDataDir(), appDirName);
  }

  function resolveRoot() {
    const env = String(process.env[envKey] || "").trim();
    return env ? path.resolve(env) : defaultRoot();
  }


  function dbFile(root) {
    return path.join(root, "ModularData", "ai-agent", "database.db");
  }


  function detect() {
    const root = resolveRoot();
    return fs.existsSync(dbFile(root)) ? root : null;
  }


  function validate(root) {
    try {
      return !!root && fs.statSync(dbFile(root)).size > 0;
    } catch {
      return false;
    }
  }


  function getDeviceId(root) {
    try {
      const text = fs.readFileSync(path.join(root, "machineid"), "utf8").trim();
      return text || null;
    } catch {
      return null;
    }
  }

  function copyToTemp(root) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dosage-trae-${id}-`));
    try {
      const src = dbFile(root);
      for (const suffix of ["", "-wal", "-shm"]) {
        const from = src + suffix;
        if (fs.existsSync(from)) {
          fs.copyFileSync(from, path.join(dir, "database.db" + suffix));
        }
      }
    } catch (e) {
      rmTempDir(dir);
      throw e;
    }
    sweepStale("dosage-trae-", dir);
    return { dir, db: path.join(dir, "database.db") };
  }

  function extract(root, deviceId, deviceName, since) {
    if (!validate(root)) throw new Error(`未找到 ${name} 数据库：${dbFile(root)}`);
    if (!sqlcipher.available()) {
      throw new Error(`${name} 数据源需要 SQLCipher 支持（resources/sqlcipher 缺失或损坏）`);
    }

    const { dir: tmpDir, db: tmpDb } = copyToTemp(root);
    let rows;
    try {
      let db;
      try {
        db = sqlcipher.open(tmpDb);
      } catch (e) {
        throw new Error(`${name} 数据库解密失败（密钥可能已变更）：${e.message}`);
      }

      const sinceSec = Math.floor((since > 0 ? since : 0) / 1000);
      try {
        rows = sqlcipher.queryAll(
          db,
          `SELECT turn_id, session_id, context, created_at, turn_status, agent_type
           FROM chat_turn
           WHERE context IS NOT NULL AND context != '' AND created_at > ${sinceSec}
           ORDER BY created_at`
        );
      } finally {
        sqlcipher.close(db);
      }
    } finally {

      rmTempDir(tmpDir);
    }

    const out = [];
    for (const row of rows) {
      if (!row.turn_id) continue;
      const startedAt = num(row.created_at) * 1000;
      if (!startedAt || startedAt <= since) continue;


      let usage = null;
      try {
        const ctx = JSON.parse(row.context);
        usage = ctx && typeof ctx === "object" && ctx.token_usage && typeof ctx.token_usage === "object"
          ? ctx.token_usage
          : null;
      } catch {
        continue;
      }
      if (!usage) continue;

      const input = num(usage.prompt_tokens);
      const output = num(usage.completion_tokens);
      const reasoning = num(usage.reasoning_tokens);

      if (input === 0 && output === 0 && reasoning === 0) continue;

      const status = row.turn_status === "completed" || row.turn_status === "success"
        ? "success"
        : String(row.turn_status || "success");

      out.push({
        id: `${deviceId}:${id}:${row.turn_id}`,
        deviceId,
        deviceName,
        source: id,
        providerId: providerName("trae", id),
        modelId: normalizeModel(id),
        sessionId: row.session_id || undefined,
        mode: row.agent_type || undefined,
        inputTokens: input,
        outputTokens: output,
        reasoningTokens: reasoning,
        cacheCreationTokens: num(usage.cache_creation_input_tokens),
        cacheReadTokens: num(usage.cache_read_input_tokens),
        startedAt,
        completedAt: startedAt,
        status,
      });
    }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }

  return { id, name, detect, validate, getDeviceId, extract };
}

module.exports = { makeTraeAdapter };
