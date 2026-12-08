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

const DPOP_ALG = "ES256";
const DPOP_TYP = "dpop+jwt";

const b64url = (buf) => Buffer.from(buf).toString("base64url");


function pad32(bytes) {
  const b = Buffer.from(bytes);
  if (b.length === 32) return b;
  if (b.length > 32) return b.slice(b.length - 32);
  return Buffer.concat([Buffer.alloc(32 - b.length), b]);
}


function publicJwkOf(privateKey) {
  const point = crypto.createECDH("prime256v1");
  point.setPrivateKey(pad32(privateKey));
  const uncompressed = point.getPublicKey(null, "uncompressed");
  const x = uncompressed.slice(1, 33);
  const y = uncompressed.slice(33, 65);
  return { kty: "EC", crv: "P-256", x: b64url(x), y: b64url(y), d: "" };
}


function generateKeyPair() {
  for (let i = 0; i < 8; i++) {
    const seed = crypto.randomBytes(32);
    try {
      const point = crypto.createECDH("prime256v1");
      point.setPrivateKey(seed);
      const pubJwk = publicJwkOf(seed);
      const privateJwk = { ...pubJwk, d: b64url(seed) };
      return { privateKeyJwk: privateJwk, publicKeyJwk: pubJwk };
    } catch {
      continue;
    }
  }
  throw new Error("无法生成本机 P-256 密钥，请重试");
}


function keyFromPair(pair) {
  const priv = pair && pair.privateKeyJwk;
  if (!priv || priv.kty !== "EC" || priv.crv !== "P-256" || !String(priv.d || "").trim()) {
    throw new Error("CodeArts DPoP 私钥不完整（需要 EC / P-256 / d）");
  }
  const scalar = Buffer.from(String(priv.d).trim(), "base64url");
  const key = { privateKey: scalar, publicJwk: publicJwkOf(scalar) };
  const recordedX = pair.publicKeyJwk && String(pair.publicKeyJwk.x || "").trim();
  if (recordedX) {
    const norm = (v) => {
      try { return Buffer.from(String(v).trim(), "base64url").toString("base64url"); } catch { return String(v).trim(); }
    };
    if (norm(recordedX) !== norm(key.publicJwk.x) || norm(pair.publicKeyJwk.y || "") !== norm(key.publicJwk.y)) {
      throw new Error("CodeArts DPoP 公私钥不一致，请重新登录");
    }
  }
  return key;
}


function proof(pair, method, endpoint, nowMs) {
  const key = keyFromPair(pair);
  const header = { alg: DPOP_ALG, typ: DPOP_TYP, jwk: key.publicJwk };
  const jti = crypto.randomBytes(32).toString("hex");
  const payload = {
    htm: String(method || "POST").toUpperCase(),
    htu: String(endpoint || ""),
    iat: Math.floor((Number(nowMs) || Date.now()) / 1000),
    jti,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const digest = crypto.createHash("sha256").update(signingInput, "utf8").digest();
  const signature = crypto.sign("sha256", digest, {
    key: crypto.createPrivateKey({ key: buildPkcs8(key.privateKey), format: "der", type: "pkcs8" }),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${b64url(signature)}`;
}


function buildPkcs8(scalar) {

  const jwk = {
    kty: "EC", crv: "P-256",
    x: publicJwkOf(scalar).x, y: publicJwkOf(scalar).y, d: b64url(scalar),
  };
  return crypto.createPrivateKey({ key: jwk, format: "jwk" }).export({ format: "der", type: "pkcs8" });
}

module.exports = { generateKeyPair, proof, keyFromPair, publicJwkOf };
