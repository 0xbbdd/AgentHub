
"use strict";

const os = require("node:os");
const path = require("node:path");

const SUPPORTED = new Set(["win32", "darwin", "linux"]);

function platformName(value) {
  return SUPPORTED.has(value) ? value : "unknown";
}

function normalizeHome(home) {
  return home || os.homedir();
}

function homeDir(home) {
  return normalizeHome(home);
}

function windowsRoaming(home, env) {
  return env.APPDATA || path.join(home, "AppData", "Roaming");
}

function windowsLocal(home, env) {
  return env.LOCALAPPDATA || path.join(home, "AppData", "Local");
}

function macAppSupport(home) {
  return path.join(home, "Library", "Application Support");
}

function linuxConfig(home, env) {
  return env.XDG_CONFIG_HOME || path.join(home, ".config");
}

function linuxData(home, env) {
  return env.XDG_DATA_HOME || path.join(home, ".local", "share");
}

function assertSupported(name) {
  if (!SUPPORTED.has(name)) {
    throw new Error(`不支持的平台目录语义：${name || "(empty)"}`);
  }
}


function roamingAppData(opts = {}) {
  const name = platformName(opts.platform || process.platform);
  const env = opts.env || process.env;
  const home = normalizeHome(opts.home);
  assertSupported(name);

  if (env.APPDATA) return env.APPDATA;
  if (name === "win32") return windowsRoaming(home, env);
  if (name === "darwin") return macAppSupport(home);
  return linuxConfig(home, env);
}


function localAppData(opts = {}) {
  const name = platformName(opts.platform || process.platform);
  const env = opts.env || process.env;
  const home = normalizeHome(opts.home);
  assertSupported(name);

  if (env.LOCALAPPDATA) return env.LOCALAPPDATA;
  if (name === "win32") return windowsLocal(home, env);
  if (name === "darwin") return macAppSupport(home);
  return linuxData(home, env);
}


function configHome(opts = {}) {
  return roamingAppData(opts);
}


function dataHome(opts = {}) {
  return localAppData(opts);
}


function autostartDir(opts = {}) {
  const name = platformName(opts.platform || process.platform);
  const env = opts.env || process.env;
  const home = normalizeHome(opts.home);
  assertSupported(name);
  if (name === "linux") return path.join(linuxConfig(home, env), "autostart");
  if (name === "darwin") return path.join(home, "Library", "LaunchAgents");
  return path.join(windowsRoaming(home, env), "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
}


function caseInsensitiveByDefault(platform) {
  return platformName(platform) === "win32";
}

module.exports = {
  SUPPORTED,
  platformName,
  homeDir,
  roamingAppData,
  localAppData,
  configHome,
  dataHome,
  autostartDir,
  caseInsensitiveByDefault,
};
