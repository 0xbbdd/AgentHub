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
const hub = require("./hub.cjs");
const hostPlatform = require("./platform/index.cjs");

function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}


function linkType() {
  return hostPlatform.isWindows() ? "junction" : "symlink";
}


function normalizeTarget(t) {
  const s = String(t || "").replace(/^\\\\\?\\/, "").replace(/[\\/]+$/, "");
  return hostPlatform.isWindows() ? s.toLowerCase() : s;
}

function pointsTo(linkPath, expectedTarget) {
  try {
    return normalizeTarget(fs.readlinkSync(linkPath)) === normalizeTarget(expectedTarget);
  } catch {
    return false;
  }
}


function mount(skillName, toolDir, mode, mountName) {
  const name = mountName || skillName;
  const target = path.join(hub.skillsDir(), skillName);
  const linkPath = path.join(toolDir, name);
  if (!fs.existsSync(target)) return { action: "error", message: "中央真身不存在：" + target, linkPath };

  if (isLink(linkPath)) {
    if (pointsTo(linkPath, target)) return { action: "already", linkPath };
    return { action: "conflict-diff-link", linkPath, message: "现有链接指向别处：" + linkPath };
  }
  if (fs.existsSync(linkPath)) {
    return { action: "conflict-real-dir", linkPath, message: "工具目录已有同名真实目录：" + linkPath };
  }

  if (mode === "copy") {
    fs.cpSync(target, linkPath, { recursive: true });
    return { action: "copied", linkPath };
  }
  fs.symlinkSync(target, linkPath, hostPlatform.isWindows() ? "junction" : "dir");
  return fs.existsSync(linkPath) ? { action: "mounted", linkPath } : { action: "error", message: "链接创建失败", linkPath };
}

function unmount(linkPath, opts) {
  if (isLink(linkPath)) {
    fs.unlinkSync(linkPath);
    return { ok: true };
  }
  if (fs.existsSync(linkPath)) {
    if (opts && opts.allowCopy) {
      const skillDir = opts.centralDir || "";

      if (skillDir && fs.existsSync(skillDir)) {
        const scanner = require("./scanner.cjs");
        if (scanner.treeHash(linkPath) === scanner.treeHash(skillDir)) {
          hub.toTrash(linkPath, path.basename(linkPath));
          return { ok: true };
        }
        return { ok: false, message: "副本内容与中央不一致，已拒绝删除（请先手动处理）：" + linkPath };
      }
    }
    return { ok: false, message: "不是链接，拒绝删除真实目录：" + linkPath };
  }
  return { ok: true };
}

function verifyAll(manifest) {
  const rows = [];
  for (const name of Object.keys(manifest.skills || {})) {
    for (const mt of manifest.skills[name].mounts || []) {
      if (mt.enabled === false) continue;
      const isLinkNow = isLink(mt.path);
      let valid;
      if (mt.type === "copy") {

        valid = !isLinkNow && fs.existsSync(mt.path);
      } else {
        valid = isLinkNow && pointsTo(mt.path, path.join(hub.skillsDir(), name)) && fs.existsSync(mt.path);
      }
      rows.push({ skill: name, ...mt, isLink: isLinkNow, valid });
    }
  }
  return rows;
}

module.exports = { isLink, pointsTo, mount, unmount, verifyAll, linkType };
