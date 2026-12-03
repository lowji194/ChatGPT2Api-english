/**
 * totp_generator.js — Thuật toán sinh mã 2FA TOTP chuẩn RFC 6238
 * Sử dụng thuần node:crypto, zero dependencies.
 */

import crypto from "node:crypto";

/**
 * Chuyển chuỗi Secret Key Base32 sang Buffer
 */
export function base32ToBuffer(base32) {
  if (!base32 || typeof base32 !== "string") return Buffer.alloc(0);
  const clean = base32.replace(/[\s=-]/g, "").toUpperCase();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes = [];

  for (let i = 0; i < clean.length; i++) {
    const val = alphabet.indexOf(clean[i]);
    if (val === -1) continue;
    value = (value << 5) | val;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/**
 * Sinh mã OTP 6 số theo thời gian thực (giống Google Authenticator)
 * @param {string} secret - Khóa bí mật 2FA Base32
 * @param {number} [timeStep=30] - Chu kỳ giây (OpenAI mặc định là 30s)
 * @returns {string} Mã 6 số (ví dụ: "737805")
 */
export function generateTOTP(secret, timeStep = 30) {
  if (!secret) return "";
  const key = base32ToBuffer(secret);
  if (key.length === 0) return "";

  const epoch = Math.floor(Date.now() / 1000);
  const counter = Math.floor(epoch / timeStep);
  const buf = Buffer.alloc(8);
  buf.writeBigInt64BE(BigInt(counter));

  const hmac = crypto.createHmac("sha1", key);
  hmac.update(buf);
  const digest = hmac.digest();

  const offset = digest[digest.length - 1] & 0x0f;
  const code = ((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000)
    .toString()
    .padStart(6, "0");

  return code;
}
