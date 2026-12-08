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
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

let failures = 0;
function assert(cond, label, extra) {
  if (cond) {
    console.log("  ok   " + label);
  } else {
    failures++;
    console.error("  FAIL " + label + (extra ? " —— " + extra : ""));
  }
}


function entry(configName, displayName, extra) {
  return {
    config_name: configName,
    display_config: { display_name: displayName, model_capability: "chat_model" },
    ...(extra || {}),
  };
}

async function main() {
  const r = [];

  r.push(entry("glm-5.3", "GLM-5.3"));
  r.push(entry("kimi-k3", "Kimi-K3"));

  r.push({ config_name: "minimax-m3", display_config: { display_name: "MiniMax-M3" } });


  r.push(entry("browser_use_subagent", "Browser Use Subagent", { is_invisible_to_user: true }));
  r.push(entry("summary", ""));
  r.push(entry("glm-5-turbo", "GLM-5 Turbo", { config_switch: false }));

  r.push(entry("glm-5.3-flash", "GLM-5.3-Flash"));

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, config_info_list: r }));
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;


  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trae-catalog-"));
  const locFile = path.join(os.homedir(), ".Dosage_sync.location");
  const prevLoc = fs.existsSync(locFile) ? fs.readFileSync(locFile, "utf8") : null;
  fs.writeFileSync(locFile, JSON.stringify({ path: dir }));
  try {
    const rules = require("../electron/backend/proxy/rules.cjs");
    const cfgPath = path.join(rules.rulesDir(), "headers.json");
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    cfg.trae.modelsUrl = `http://127.0.0.1:${port}/api/ide/v1/get_detail_param`;
    cfg.trae.mirrorModelsUrl = "";
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    rules.reload("headers.json");

    const adapters = require("../electron/backend/proxy/adapters.cjs");
    const trae = adapters.get("trae");
    const out = await trae.fetchModels({ id: "t1", uid: "u1" }, { token: "tk" });
    assert(out && out.ok === true, "目录拉取成功", JSON.stringify(out && out.message));
    const ids = (out.models || []).map((m) => m.id);
    console.log("  解析结果：" + JSON.stringify(ids));

    assert(ids.includes("glm-5.3") && ids.includes("kimi-k3"), "普通模型保留");
    assert(ids.includes("minimax-m3"), "字段缺省（无 is_invisible_to_user / config_switch）的模型保留");
    assert(!ids.includes("browser_use_subagent"), "is_invisible_to_user=true 被滤掉");
    assert(!ids.includes("summary"), "display_name 为空的占位模板被滤掉");
    assert(!ids.includes("glm-5-turbo"), "config_switch=false 的已下线模型被滤掉");
    assert(ids.includes("glm-5.3-flash"), "名字相近但字段正常的模型不被误杀（前缀匹配教训）");


    const glm = (out.models || []).find((m) => m.id === "glm-5.3");
    assert(glm && glm.name === "GLM-5.3", "展示名取 display_config.display_name");
  } finally {
    server.close();
    if (prevLoc === null) fs.rmSync(locFile, { force: true });
    else fs.writeFileSync(locFile, prevLoc);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log(failures ? `\nRESULT: ${failures} failed` : "\nTrae 目录过滤自测全过");


  process.exitCode = failures ? 1 : 0;
  const t = setTimeout(() => process.exit(failures ? 1 : 0), 5000);
  t.unref();
}

main().catch((e) => {
  console.error("自测异常：" + (e && e.stack ? e.stack : e));
  process.exit(1);
});
