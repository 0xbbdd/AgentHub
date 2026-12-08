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
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const AAD_DOMAIN = Buffer.from("WB-AAD\0", "ascii");
const SCHEME = "sym-v1";
const STANDARD_FORMAT_ID = { file: "WBEF1", field: "WBEV1", record: "WBER1", stream: "WBES1" };
const FRAMING_CODE = { file: 1, field: 2, record: 3, stream: 4 };


const PROTECTOR_KEY_B64 = "x0qvnfCRBKXgsf0C0cKx6lhuQGaESTPzJ5chxojUQFU=";
const PROTECTOR_KEY_ID = "9127dea1b44020a7";

function encodeUint32(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32BE(v);
  return b;
}
function encodeLengthPrefixed(v) {
  const b = Buffer.from(v, "utf8");
  return Buffer.concat([encodeUint32(b.length), b]);
}
function encodeOptionalUint64(v) {
  if (v === undefined) return Buffer.from([0]);
  const b = Buffer.allocUnsafe(9);
  b[0] = 1;
  b.writeBigUInt64BE(v, 1);
  return b;
}

function buildAad(keyId, suite, framing) {
  return Buffer.concat([
    AAD_DOMAIN,
    Buffer.from([1]),
    encodeLengthPrefixed(STANDARD_FORMAT_ID[framing]),
    encodeLengthPrefixed(SCHEME),
    encodeUint32(suite),
    encodeLengthPrefixed(keyId),
    Buffer.from([FRAMING_CODE[framing]]),
    encodeOptionalUint64(undefined),
    Buffer.from([0]),
  ]);
}
function deriveKeyId(key) {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
}


function protectorKey() {
  const key = Buffer.from(PROTECTOR_KEY_B64, "base64");
  if (key.length !== 32 || deriveKeyId(key) !== PROTECTOR_KEY_ID) return null;
  return key;
}

function openEnvelope(input, key, framing = "field") {
  try {
    const env = typeof input === "string" ? JSON.parse(Buffer.from(input, "base64").toString("utf8")) : input;
    if (!env || typeof env !== "object") return null;
    const nonce = Buffer.from(env.nonce, "base64");
    const authTag = Buffer.from(env.authTag, "base64");
    const ciphertext = Buffer.from(env.ciphertext, "base64");
    if (nonce.length !== 12 || authTag.length !== 16) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    decipher.setAAD(buildAad(String(env.keyId), Number(env.suite ?? 1), framing));
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    return null;
  }
}


function sealEnvelope(plaintext, key, keyId, framing = "field") {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(buildAad(keyId, 1, framing));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const envelope = {
    suite: 1,
    keyId,
    nonce: nonce.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
  return Buffer.from(JSON.stringify(envelope), "utf8").toString("base64");
}

function isEncryptedWrapper(value) {
  return (
    !!value &&
    typeof value === "object" &&
    value.$wbEncrypted === 1 &&
    typeof value.envelope === "string"
  );
}


function decryptField(wrapper, framing = "field") {
  if (!isEncryptedWrapper(wrapper)) return null;
  const key = protectorKey();
  if (!key) return null;
  const plain = openEnvelope(wrapper.envelope, key, framing);
  return plain ? plain.toString("utf8") : null;
}


function encryptField(text, framing = "field") {
  const key = protectorKey();
  if (!key) throw new Error("保护密钥不可用");
  return { $wbEncrypted: 1, envelope: sealEnvelope(Buffer.from(String(text), "utf8"), key, PROTECTOR_KEY_ID, framing) };
}

function keyblobPath() {
  return path.join(os.homedir(), ".workbuddy", "keyblob");
}

function unwrapKeyblobMasterKey() {
  try {
    const wire = JSON.parse(fs.readFileSync(keyblobPath(), "utf8"));
    const slot = (wire.slots || []).find((s) => s.type === "static-v1" && (!s.protectorKeyId || s.protectorKeyId === PROTECTOR_KEY_ID));
    if (!slot || typeof slot.wrapped !== "string") return null;
    const key = protectorKey();
    if (!key) return null;
    const master = openEnvelope(slot.wrapped, key, "file");
    if (!master || master.length !== 32 || deriveKeyId(master) !== wire.keyId) return null;
    return { keyId: wire.keyId, key: master };
  } catch {
    return null;
  }
}


function cryptoStatus() {
  const key = protectorKey();
  return {
    protectorAvailable: !!key,
    protectorKeyId: key ? PROTECTOR_KEY_ID : "",
    masterKeyAvailable: !!unwrapKeyblobMasterKey(),
  };
}

module.exports = {
  PROTECTOR_KEY_ID,
  protectorKey,
  openEnvelope,
  sealEnvelope,
  isEncryptedWrapper,
  decryptField,
  encryptField,
  unwrapKeyblobMasterKey,
  keyblobPath,
  cryptoStatus,
  deriveKeyId,
};
