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

const COMPRESS_THRESHOLD_BASE64 = 60 * 1024;
const TARGET_OUTPUT_BYTES = 120 * 1024;
const MAX_DIMENSION = 1568;
const MIN_DIMENSION = 896;
const JPEG_QUALITY = 80;
const MIN_QUALITY = 55;
const MAX_ATTEMPTS = 4;
const DATA_URL_PREFIX = "data:image/";

function electronCodec() {
  let api = null;
  try {

    const electron = require("electron");
    if (electron && electron.nativeImage) api = electron.nativeImage;
  } catch {
    api = null;
  }
  if (!api) return null;
  return {
    decode(buffer) {
      const img = api.createFromBuffer(buffer);
      if (!img || img.isEmpty()) return null;
      const size = img.getSize();
      if (!size || !size.width || !size.height) return null;
      return { img, width: size.width, height: size.height };
    },
    resize(handle, maxDimension) {
      const { img, width, height } = handle;
      if (width <= maxDimension && height <= maxDimension) return handle;
      const scale = Math.min(maxDimension / width, maxDimension / height);
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));
      const resized = img.resize({ width: targetWidth, height: targetHeight, quality: "best" });
      if (!resized || resized.isEmpty()) return null;
      const size = resized.getSize();
      return { img: resized, width: size.width, height: size.height };
    },
    encodeJpeg(handle, quality) {
      const buf = handle.img.toJPEG(quality);
      return buf && buf.length ? Buffer.from(buf) : null;
    },
  };
}

let codec = null;
let codecResolved = false;


function setCodec(next) {
  codec = next;
  codecResolved = true;
}

function activeCodec() {
  if (!codecResolved) {
    codec = electronCodec();
    codecResolved = true;
  }
  return codec;
}


function imageDataUrlBody(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(DATA_URL_PREFIX)) return null;
  const rest = dataUrl.slice(DATA_URL_PREFIX.length);
  const separator = rest.indexOf(";");
  if (separator < 0) return null;
  const subtype = rest.slice(0, separator);
  if (!subtype || !/^[A-Za-z0-9.+-]+$/.test(subtype)) return null;
  const tail = rest.slice(separator);
  if (!tail.startsWith(";base64,")) return null;
  const body = tail.slice(";base64,".length);
  if (!body || !/^[A-Za-z0-9+/=\r\n]+$/.test(body)) return null;
  return body;
}


function compressIfNeeded(dataUrl) {
  const body = imageDataUrlBody(dataUrl);
  if (!body) return dataUrl;
  if (body.length < COMPRESS_THRESHOLD_BASE64) return dataUrl;
  const impl = activeCodec();
  if (!impl) return dataUrl;
  let input;
  try {
    input = Buffer.from(body.replace(/[\r\n]/g, ""), "base64");
  } catch {
    return dataUrl;
  }
  if (!input.length) return dataUrl;
  let decoded = null;
  try {
    decoded = impl.decode(input);
  } catch {
    decoded = null;
  }
  if (!decoded) return dataUrl;

  let dimension = MAX_DIMENSION;
  let quality = JPEG_QUALITY;
  let output = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let encoded = null;
    try {
      const scaled = impl.resize(decoded, dimension);
      if (scaled) encoded = impl.encodeJpeg(scaled, quality);
    } catch {
      encoded = null;
    }
    if (!encoded) return dataUrl;
    output = encoded;
    if (encoded.length <= TARGET_OUTPUT_BYTES) break;
    quality = Math.max(MIN_QUALITY, quality - 15);
    if (attempt >= 1) dimension = Math.max(MIN_DIMENSION, Math.floor((dimension * 3) / 4));
  }
  if (!output || output.length >= input.length) return dataUrl;
  return `data:image/jpeg;base64,${output.toString("base64")}`;
}

function compressMessages(messages) {
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (!block || block.type !== "image_url") continue;
      const url = block.imageUrl && block.imageUrl.url;
      if (typeof url !== "string" || !url.startsWith("data:image/")) continue;
      const next = compressIfNeeded(url);
      if (next !== url) block.imageUrl.url = next;
    }
  }
  return messages;
}

module.exports = {
  compressIfNeeded,
  compressMessages,
  setCodec,
  __internals: { imageDataUrlBody, COMPRESS_THRESHOLD_BASE64, TARGET_OUTPUT_BYTES, MAX_DIMENSION, MIN_DIMENSION, JPEG_QUALITY, MIN_QUALITY, MAX_ATTEMPTS },
};
