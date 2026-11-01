// Encryption primitives for the vault.
//
// Key hierarchy:
//   passphrase --scrypt--> KEK (key-encryption key, never stored)
//   random 256-bit DEK (data-encryption key) wrapped by the KEK and stored in vault.json
// Every object and blob is encrypted with the DEK using AES-256-GCM, with the
// object id as additional authenticated data so files cannot be swapped around.

import crypto from 'node:crypto';

const FORMAT_VERSION = 1;
const IV_LEN = 12;
const TAG_LEN = 16;

export const KDF_PARAMS = { N: 2 ** 17, r: 8, p: 1 };

export function deriveKey(passphrase, salt, { N, r, p } = KDF_PARAMS) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(passphrase.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 512 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key));
  });
}

export function encrypt(key, plaintext, aad) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([FORMAT_VERSION]), iv, cipher.getAuthTag(), ciphertext]);
}

export function decrypt(key, payload, aad) {
  if (payload[0] !== FORMAT_VERSION) throw new Error('Unsupported encryption format');
  const iv = payload.subarray(1, 1 + IV_LEN);
  const tag = payload.subarray(1 + IV_LEN, 1 + IV_LEN + TAG_LEN);
  const ciphertext = payload.subarray(1 + IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export const randomBytes = (n) => crypto.randomBytes(n);
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
