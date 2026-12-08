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
const { normalizeModel, providerName } = require("./adapter-zcode.cjs");
const { homeDir, num, toMs } = require("./adapter-utils.cjs");


function creditsOf(usage) {
  if (usage.credits === null || usage.credits === undefined) return null;
  const n = Number(usage.credits);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function makeQoderAdapter(id, name, dirName, envKey) {
  function defaultDir() {
    return path.join(homeDir(), dirName);
  }

  function resolveDir() {
    const env = String(process.env[envKey] || "").trim();
    return env ? path.resolve(env) : defaultDir();
  }

  function detect() {
    const dir = resolveDir();
    return fs.existsSync(dir) ? dir : null;
  }


  function validate(dir) {
    return !!dir && fs.existsSync(path.join(dir, "projects"));
  }

  function getDeviceId(dir) {
    try {
      const text = fs.readFileSync(path.join(dir, "installation_id"), "utf8").trim();
      return text || null;
    } catch {
      return null;
    }
  }

  function mapModel(rawModel) {
    const raw = String(rawModel || "unknown");
    const isCustom = raw.startsWith("qoder-custom-");
    const realModel = isCustom && raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
    const modelId = normalizeModel(realModel);
    const providerId = isCustom ? providerName("custom", modelId) : "Qoder";
    return { modelId, providerId };
  }

  function extract(dir, deviceId, deviceName, since) {
    if (!validate(dir)) throw new Error(`未找到 ${name} 转录数据目录：${path.join(dir, "projects")}`);
    const projectsDir = path.join(dir, "projects");
    let projectDirs = [];
    try {
      projectDirs = fs.readdirSync(projectsDir, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      return [];
    }

    const out = [];
    for (const project of projectDirs) {
      let files = [];
      try {
        files = fs.readdirSync(path.join(projectsDir, project.name), { withFileTypes: true })
          .filter((e) => e.isFile() && e.name.endsWith(".jsonl"));
      } catch {
        continue;
      }
      for (const file of files) {
        const filePath = path.join(projectsDir, project.name, file.name);
        if (since > 0) {
          try {
            if (fs.statSync(filePath).mtimeMs <= since) continue;
          } catch {

          }
        }
        let lines;
        try {
          lines = fs.readFileSync(filePath, "utf8").split("\n");
        } catch {
          continue;
        }
        const fallbackSession = file.name.replace(/\.jsonl$/, "");
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          const line = lines[lineIdx];
          if (!line.trim()) continue;
          let evt;
          try {
            evt = JSON.parse(line);
          } catch {
            continue;
          }
          if (!evt || evt.type !== "assistant") continue;
          const msg = evt.message;
          const usage = msg && typeof msg === "object" ? msg.usage : null;
          if (!usage || typeof usage !== "object") continue;
          const startedAt = toMs(evt.timestamp);
          if (startedAt === null || startedAt <= since) continue;


          const srcId = typeof evt.uuid === "string" && evt.uuid ? evt.uuid
            : typeof usage.request_id === "string" && usage.request_id ? `${usage.request_id}#${lineIdx}` : null;
          if (!srcId) continue;

          const { modelId, providerId } = mapModel(msg.model);
          out.push({
            id: `${deviceId}:${id}:${srcId}`,
            deviceId,
            deviceName,
            source: id,
            providerId,
            modelId,
            sessionId: typeof evt.sessionId === "string" && evt.sessionId ? evt.sessionId : fallbackSession,
            mode: typeof evt.entrypoint === "string" && evt.entrypoint ? evt.entrypoint : undefined,
            inputTokens: num(usage.input_tokens),
            outputTokens: num(usage.output_tokens),
            reasoningTokens: 0,
            cacheCreationTokens: num(usage.cache_creation_input_tokens),
            cacheReadTokens: num(usage.cache_read_input_tokens),
            credits: creditsOf(usage),
            startedAt,
            status: msg.stop_reason === "end_turn" || !msg.stop_reason ? "success" : String(msg.stop_reason),
          });
        }
      }
    }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }

  return { id, name, detect, validate, getDeviceId, extract };
}

module.exports = { makeQoderAdapter };
