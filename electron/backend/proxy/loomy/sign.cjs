/**
 * ============================================================
 *  作者：沐晖
 *  日期：2026-10-21
 *  版权声明：本代码归沐晖所有。
 *    · 禁止滥用本人代码（含用于违法违规、恶意攻击、侵犯他人权益等用途）；
 *    · 禁止在未经本人授权的情况下直接搬运本代码（含复制、转载、用于商业项目）。
 *    此注释为版权与授权声明，禁止删除。
 * ============================================================
 */

"use strict";

const crypto = require("node:crypto");
const endpoints = require("./endpoints.cjs");

const CONTENT_TYPE = "application/json";


const UNRESERVED = /^[A-Za-z0-9\-_.!~*'()]$/;

function escapePathSegment(segment) {
  let out = "";
  for (const ch of segment) {
    if (UNRESERVED.test(ch)) out += ch;
    else {
      for (const byte of Buffer.from(ch, "utf8")) out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}


function buildEscapedPath(path) {
  let clean = String(path || "");
  if (!clean.startsWith("/")) clean = "/" + clean;
  if (clean.length > 1 && clean.endsWith("/")) clean = clean.slice(0, -1);
  return clean.split("/").map(escapePathSegment).join("/");
}


function utcDateString() {
  return new Date().toUTCString();
}


function contentMd5(bodyString) {
  if (!bodyString) return "";
  return crypto.createHash("md5").update(bodyString, "utf8").digest("base64");
}

function signedHeaders(method, path, body) {
  const bodyString = body == null ? "" : JSON.stringify(body);
  const md5 = contentMd5(bodyString);
  const date = utcDateString();
  const nonce = crypto.randomUUID();
  const stringToSign = [
    String(method || "POST").toUpperCase(),
    buildEscapedPath(path),
    "",
    md5,
    CONTENT_TYPE,
    date,
    nonce,
    "",
    "",
  ].join("\n");

  const signature = crypto
    .createHmac("sha1", endpoints.accessKeySecret())
    .update(stringToSign, "utf8")
    .digest("base64");

  const headers = {
    Authorization: `account ${endpoints.accessKeyId()}:${signature}`,
    Date: date,
    Nonce: nonce,
  };
  if (md5) headers["Content-MD5"] = md5;
  return headers;
}

module.exports = { signedHeaders, buildEscapedPath };
