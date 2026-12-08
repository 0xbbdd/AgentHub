"use strict";
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { electronExecutable } = require("./electron-runtime.cjs");

const ROOT = path.resolve(__dirname, "..");
let viteServer = null;
let electronProcess = null;
let shuttingDown = false;

function stop(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (electronProcess && electronProcess.exitCode === null) electronProcess.kill();
  const closing = viteServer ? viteServer.close() : Promise.resolve();
  Promise.resolve(closing)
    .catch((err) => console.error("[dev] failed to close Vite:", err))
    .finally(() => process.exit(code));
}

function sandboxReady(executable) {
  if (process.platform !== "linux") return true;
  try {
    const helper = path.join(path.dirname(executable), "chrome-sandbox");
    const stat = fs.statSync(helper);
    return stat.uid === 0 && (stat.mode & 0o4000) !== 0;
  } catch {
    return false;
  }
}

async function main() {
  const { createServer } = await import("vite");
  viteServer = await createServer({
    configFile: path.join(ROOT, "vite.config.ts"),
    server: { port: 0, strictPort: true },
  });
  await viteServer.listen();
  viteServer.printUrls();

  const devUrl = viteServer.resolvedUrls?.local?.[0]?.replace(/\/$/, "");
  if (!devUrl) throw new Error("Vite did not expose a local development URL");

  const electron = electronExecutable(ROOT);
  const electronArgs = ["."];
  let sandboxNote = "";
  if (!sandboxReady(electron)) {
    electronArgs.push("--no-sandbox");
    sandboxNote = ` (chrome-sandbox not setuid root, running Electron with --no-sandbox)`;
  }
  console.log(`[dev] starting Electron with ${devUrl}${sandboxNote}`);
  const env = { ...process.env, VITE_DEV_SERVER_URL: devUrl };
  delete env.ELECTRON_RUN_AS_NODE;
  electronProcess = spawn(electron, electronArgs, {
    cwd: ROOT,
    env,
    stdio: "inherit",
  });
  electronProcess.once("error", (err) => {
    console.error("[dev] failed to start Electron:", err);
    stop(1);
  });
  electronProcess.once("exit", (code, signal) => {
    if (!shuttingDown) {
      console.log(signal ? `[dev] Electron stopped by ${signal}` : `[dev] Electron exited (${code ?? 0})`);
    }
    stop(code ?? (signal ? 1 : 0));
  });
}

process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));

main().catch((err) => {
  console.error("[dev] startup failed:", err);
  stop(1);
});
