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
/**
 * AgentHub · 记忆中枢（Memory Hub）
 * Copyright (c) 2026 沐晖 (HUIdada1)
 * https://github.com/0xbbdd/AgentHub
 * 本文件为开源项目 AgentHub 的组成部分，作者保留署名权；依据开源协议使用时禁止删除本声明。
 */

"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const TOOLS = require("./tools.cjs");

class MemoryHttpApi {
  constructor(service, runtimeFile, options = {}) {
    this.service = service;
    this.runtimeFile = runtimeFile;
    this.onEvent = options.onEvent || (() => {});
    this.server = null;
    this.port = 0;
    this.token = crypto.randomBytes(24).toString("hex");
  }

  start() {


    if (this.server) return Promise.resolve({ port: this.port });
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this._handle(req, res));
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        this.port = server.address().port;
        this.server = server;
        this._writeRuntime();
        resolve({ port: this.port });
      });
    });
  }

  _writeRuntime() {
    const payload = { port: this.port, token: this.token, pid: process.pid, startedAt: Date.now() };
    try {
      fs.mkdirSync(path.dirname(this.runtimeFile), { recursive: true });
      const tmp = `${this.runtimeFile}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      if (fs.existsSync(this.runtimeFile)) fs.rmSync(this.runtimeFile, { force: true });
      fs.renameSync(tmp, this.runtimeFile);
    } catch (e) {
      this.onEvent({ type: "error", detail: `本地 API 信息写入失败：${e.message}` });
    }
  }

  stop() {
    if (!this.server) return;
    try { this.server.close(); } catch {   }
    this.server = null;
    try { fs.rmSync(this.runtimeFile, { force: true }); } catch {   }
  }

  restart() {
    this.stop();
    return this.start();
  }

  status() {
    return { running: !!this.server, port: this.port, tokenReady: !!this.token, pid: process.pid };
  }

  _handle(req, res) {
    const send = (code, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
    };

    if (req.method === "GET" && req.url === "/healthz") return send(200, { ok: true, port: this.port });
    if (req.method !== "POST") return send(405, { ok: false, message: "只接受 POST" });

    const auth = req.headers["authorization"] || "";
    if (auth !== `Bearer ${this.token}`) return send(401, { ok: false, message: "鉴权失败" });

    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      if (tooLarge) return;

      chunks.push(chunk);
      size += chunk.length;
      if (size > 4 * 1024 * 1024) {
        tooLarge = true;


        req.pause();
        send(413, { ok: false, message: "请求体过大" });
        res.once("finish", () => req.destroy());
      }
    });
    req.on("end", () => {
      if (tooLarge) return;
      const raw = Buffer.concat(chunks).toString("utf8");
      let payload;
      try { payload = JSON.parse(raw || "{}"); } catch { return send(400, { ok: false, message: "JSON 解析失败" }); }
      const { tool, args, agent } = payload;
      this.dispatch(tool, args || {}, agent || "unknown")
        .then((result) => send(200, { ok: true, result }))
        .catch((e) => send(200, { ok: false, message: String(e && e.message || e) }));
    });
  }


  async dispatch(tool, args, agent) {
    const safeAgent = String(agent || "unknown").slice(0, 64).replace(/[^A-Za-z0-9_.-]/g, "_") || "unknown";
    const def = TOOLS.byName(tool);
    if (!def) throw new Error(`未知工具：${tool}`);
    try {
      const result = await def.run(this.service, args, safeAgent);
      this.service.index.beat(safeAgent, tool, true);
      return result;
    } catch (e) {

      try { this.service.index.beat(safeAgent, tool, false); } catch {   }
      throw e;
    }
  }
}

module.exports = { MemoryHttpApi };
