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
const { localAppData } = require("./platform-paths.cjs");
const { normalizeModel, providerName } = require("./adapter-zcode.cjs");
const { num, toMs } = require("./adapter-utils.cjs");

const ID = "codebuddy";
const NAME = "CodeBuddy";

function candidateRoots() {
  const out = [];
  const env = String(process.env.CODEBUDDY_DATA_HOME || "").trim();
  if (env) out.push(path.resolve(env));
  const root = localAppData();
  out.push(path.join(root, "CodeBuddyExtension"));
  out.push(path.join(root, "CodeBuddyExtension CN"));

  return [...new Set(out)];
}


function detect() {
  for (const dir of candidateRoots()) {
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}


function validate(dir) {
  return !!dir && fs.existsSync(path.join(dir, "Data"));
}

function getDeviceId() {
  return null;
}

function findHistoryDirs(root) {
  const out = [];
  const dataDir = path.join(root, "Data");
  if (!fs.existsSync(dataDir)) return out;
  let level1 = [];
  try {
    level1 = fs.readdirSync(dataDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return out;
  }
  const pushIfHistory = (dir, user) => {
    try {
      const historyDir = path.join(dir, "history");
      if (fs.existsSync(historyDir) && fs.statSync(historyDir).isDirectory()) {
        out.push({ historyDir, userDir: user });
      }
    } catch {

    }
  };
  for (const user of level1) {
    const userDir = path.join(dataDir, user.name);
    let level2 = [];
    try {
      level2 = fs.readdirSync(userDir, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      continue;
    }
    for (const app of level2) {
      const appDir = path.join(userDir, app.name);

      pushIfHistory(appDir, user.name);
      let level3 = [];
      try {
        level3 = fs.readdirSync(appDir, { withFileTypes: true }).filter((e) => e.isDirectory());
      } catch {
        continue;
      }
      for (const inst of level3) {
        pushIfHistory(path.join(appDir, inst.name), user.name);
      }
    }
  }
  return out;
}

function buildModelMap(sessionDir) {
  const map = new Map();
  const msgDir = path.join(sessionDir, "messages");
  let files = [];
  try {
    files = fs.readdirSync(msgDir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".json"));
  } catch {
    return map;
  }
  for (const f of files) {
    try {
      const msg = JSON.parse(fs.readFileSync(path.join(msgDir, f.name), "utf8"));

      let extra = msg && typeof msg === "object" ? msg.extra : null;
      if (typeof extra === "string") {
        try {
          extra = JSON.parse(extra);
        } catch {
          continue;
        }
      }
      if (!extra || typeof extra !== "object") continue;
      if (typeof extra.requestId === "string" && extra.requestId && typeof extra.modelId === "string" && extra.modelId) {
        map.set(extra.requestId, extra.modelId);
      }
    } catch {

    }
  }
  return map;
}

function extract(dir, deviceId, deviceName, since) {
  if (!validate(dir)) throw new Error(`未找到 CodeBuddy 会话数据目录：${path.join(dir, "Data")}`);

  const out = [];
  for (const { historyDir, userDir } of findHistoryDirs(dir)) {
    let projects = [];
    try {
      projects = fs.readdirSync(historyDir, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      continue;
    }
    for (const project of projects) {
      const projectDir = path.join(historyDir, project.name);
      let sessions = [];
      try {
        sessions = fs.readdirSync(projectDir, { withFileTypes: true }).filter((e) => e.isDirectory());
      } catch {
        continue;
      }
      for (const session of sessions) {
        const sessionDir = path.join(projectDir, session.name);
        const indexFile = path.join(sessionDir, "index.json");
        if (!fs.existsSync(indexFile)) continue;
        if (since > 0) {
          try {
            if (fs.statSync(indexFile).mtimeMs <= since) continue;
          } catch {

          }
        }

        let index;
        try {
          index = JSON.parse(fs.readFileSync(indexFile, "utf8"));
        } catch {
          continue;
        }
        const requests = Array.isArray(index?.requests) ? index.requests : [];
        if (requests.length === 0) continue;


        let modelMap = null;
        const ensureModelMap = () => {
          if (!modelMap) modelMap = buildModelMap(sessionDir);
          return modelMap;
        };

        for (let i = 0; i < requests.length; i++) {
          const req = requests[i];
          if (!req || typeof req !== "object") continue;
          const usage = req.usage && typeof req.usage === "object" ? req.usage : null;
          if (!usage) continue;
          const startedAt = toMs(req.startedAt);
          if (startedAt === null || startedAt <= since) continue;

          if (num(usage.inputTokens) === 0 && num(usage.outputTokens) === 0) continue;

          const rawModel = ensureModelMap().get(String(req.id ?? "")) || "unknown";
          const modelId = normalizeModel(rawModel);
          const reqId = typeof req.id === "string" && req.id ? req.id : `seq${i}`;
          out.push({


            id: `${deviceId}:codebuddy:${userDir}:${session.name}:${reqId}:${i}`,
            deviceId,
            deviceName,
            source: ID,

            providerId: providerName("tencent", modelId),
            modelId,
            sessionId: session.name,
            inputTokens: num(usage.inputTokens),
            outputTokens: num(usage.outputTokens),
            reasoningTokens: 0,
            cacheCreationTokens: 0,
            cacheReadTokens: 0,
            startedAt,
            completedAt: startedAt,
            status: req.state === "complete" ? "success" : String(req.state || "success"),
          });
        }
      }
    }
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

module.exports = { id: ID, name: NAME, detect, validate, getDeviceId, extract };
