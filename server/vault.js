// Encrypted on-disk vault.
//
// Layout:
//   vault.json        KDF parameters + wrapped data key (no user content)
//   objects/<id>.enc  one encrypted JSON document per folder / item / setting
//   blobs/<id>.enc    encrypted binary attachments (photos, documents, sketches)
//
// File names are random ids, so nothing about the content leaks from the directory listing.

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { deriveKey, encrypt, decrypt, randomBytes, KDF_PARAMS } from './crypto.js';

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const BLOB_ID_RE = /^b_[a-f0-9]{32}$/;
const BLOB_REF_RE = /b_[a-f0-9]{32}/g;
const ORPHAN_BLOB_GRACE_MS = 24 * 60 * 60 * 1000;
const DEVICE_KEY_AAD = 'haven-dek-device';

export class WrongPassphraseError extends Error {}

export class Vault {
  constructor(dir) {
    this.dir = dir;
    this.key = null;
    this.objects = new Map();
    this.unreadableObjects = 0;
  }

  get metaPath() { return path.join(this.dir, 'vault.json'); }
  get objectsDir() { return path.join(this.dir, 'objects'); }
  get blobsDir() { return path.join(this.dir, 'blobs'); }
  get unlocked() { return this.key !== null; }

  exists() { return existsSync(this.metaPath); }

  async create(passphrase) {
    if (this.exists()) throw new Error('Vault already exists');
    for (const d of [this.dir, this.objectsDir, this.blobsDir]) await fs.mkdir(d, { recursive: true, mode: 0o700 });
    const dek = randomBytes(32);
    await this.#writeMeta(passphrase, dek, new Date().toISOString());
    this.key = dek;
    this.objects = new Map();
  }

  async unlock(passphrase) {
    const meta = JSON.parse(await fs.readFile(this.metaPath, 'utf8'));
    await this.#open(await this.#unwrap(meta, passphrase));
  }

  // A second wrapping of the data key, for unlocking without the passphrase (Touch ID in the desktop app).
  // The device key itself is kept outside the vault folder, so copies of the folder cannot use this.
  async addDeviceKey(passphrase, deviceKey) {
    const meta = JSON.parse(await fs.readFile(this.metaPath, 'utf8'));
    const dek = await this.#unwrap(meta, passphrase);
    try {
      meta.deviceKey = { wrappedKey: encrypt(deviceKey, dek, DEVICE_KEY_AAD).toString('base64') };
      await atomicWrite(this.metaPath, JSON.stringify(meta, null, 2));
    } finally {
      dek.fill(0);
    }
  }

  async removeDeviceKey() {
    const meta = JSON.parse(await fs.readFile(this.metaPath, 'utf8'));
    delete meta.deviceKey;
    await atomicWrite(this.metaPath, JSON.stringify(meta, null, 2));
  }

  async hasDeviceKey() {
    try {
      return Boolean(JSON.parse(await fs.readFile(this.metaPath, 'utf8')).deviceKey);
    } catch {
      return false;
    }
  }

  async unlockWithDeviceKey(deviceKey) {
    const meta = JSON.parse(await fs.readFile(this.metaPath, 'utf8'));
    if (!meta.deviceKey) throw new WrongPassphraseError('Device unlock is not turned on');
    let key;
    try {
      key = decrypt(deviceKey, Buffer.from(meta.deviceKey.wrappedKey, 'base64'), DEVICE_KEY_AAD);
    } catch {
      throw new WrongPassphraseError('Wrong device key');
    }
    await this.#open(key);
  }

  async #open(key) {
    this.key?.fill(0);
    this.key = key;
    await this.#loadAll();
    await this.#collectOrphanBlobs();
  }

  lock() {
    this.key?.fill(0);
    this.key = null;
    this.objects = new Map();
  }

  // Rewriting the metadata also drops any device key: a new passphrase turns Touch ID off until it is enabled again.
  async changePassphrase(oldPassphrase, newPassphrase) {
    const meta = JSON.parse(await fs.readFile(this.metaPath, 'utf8'));
    const dek = await this.#unwrap(meta, oldPassphrase);
    try {
      await this.#writeMeta(newPassphrase, dek, meta.created);
    } finally {
      dek.fill(0);
    }
  }

  async #unwrap(meta, passphrase) {
    const kek = await deriveKey(passphrase, Buffer.from(meta.kdf.salt, 'base64'), meta.kdf);
    try {
      return decrypt(kek, Buffer.from(meta.wrappedKey, 'base64'), 'haven-dek');
    } catch {
      throw new WrongPassphraseError('Wrong passphrase');
    } finally {
      kek.fill(0);
    }
  }

  async #writeMeta(passphrase, dek, created) {
    const salt = randomBytes(16);
    const kek = await deriveKey(passphrase, salt, KDF_PARAMS);
    const meta = {
      app: 'haven',
      version: 1,
      created,
      kdf: { name: 'scrypt', salt: salt.toString('base64'), ...KDF_PARAMS },
      cipher: 'aes-256-gcm',
      wrappedKey: encrypt(kek, dek, 'haven-dek').toString('base64'),
    };
    kek.fill(0);
    await atomicWrite(this.metaPath, JSON.stringify(meta, null, 2));
  }

  async #loadAll() {
    this.objects = new Map();
    this.unreadableObjects = 0;
    for (const file of await fs.readdir(this.objectsDir)) {
      if (!file.endsWith('.enc')) continue;
      const id = file.slice(0, -4);
      try {
        const plain = decrypt(this.key, await fs.readFile(path.join(this.objectsDir, file)), `obj:${id}`);
        this.objects.set(id, JSON.parse(plain.toString('utf8')));
      } catch (err) {
        this.unreadableObjects++;
        console.error(`[vault] could not read object ${id}: ${err.message}`);
      }
    }
  }

  // ---- objects -----------------------------------------------------------

  list() { return [...this.objects.values()]; }

  get(id) { return this.objects.get(id); }

  async put(obj) {
    this.#requireUnlocked();
    if (!obj || typeof obj !== 'object' || !ID_RE.test(obj.id ?? '')) throw new Error('Invalid object id');
    const payload = encrypt(this.key, Buffer.from(JSON.stringify(obj), 'utf8'), `obj:${obj.id}`);
    await atomicWrite(path.join(this.objectsDir, `${obj.id}.enc`), payload);
    this.objects.set(obj.id, obj);
    return obj;
  }

  async remove(id) {
    this.#requireUnlocked();
    if (!ID_RE.test(id)) throw new Error('Invalid object id');
    const obj = this.objects.get(id);
    await fs.rm(path.join(this.objectsDir, `${id}.enc`), { force: true });
    this.objects.delete(id);
    if (obj) await this.#removeUnreferencedBlobs(blobRefs(obj));
  }

  // ---- blobs -------------------------------------------------------------

  async putBlob(data, meta) {
    this.#requireUnlocked();
    const id = `b_${randomBytes(16).toString('hex')}`;
    const metaBuf = Buffer.from(JSON.stringify({ ...meta, size: data.length, created: Date.now() }), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32BE(metaBuf.length);
    const payload = encrypt(this.key, Buffer.concat([header, metaBuf, data]), `blob:${id}`);
    await atomicWrite(path.join(this.blobsDir, `${id}.enc`), payload);
    return id;
  }

  // Restores a blob under its original id (used by backup import). Existing blobs are left alone.
  async importBlob(id, meta, data) {
    this.#requireUnlocked();
    if (!BLOB_ID_RE.test(id)) throw new Error('Invalid blob id');
    const file = path.join(this.blobsDir, `${id}.enc`);
    if (existsSync(file)) return false;
    const metaBuf = Buffer.from(JSON.stringify(meta ?? {}), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32BE(metaBuf.length);
    await atomicWrite(file, encrypt(this.key, Buffer.concat([header, metaBuf, data]), `blob:${id}`));
    return true;
  }

  async getBlob(id) {
    this.#requireUnlocked();
    if (!BLOB_ID_RE.test(id)) throw new Error('Invalid blob id');
    const plain = decrypt(this.key, await fs.readFile(path.join(this.blobsDir, `${id}.enc`)), `blob:${id}`);
    const metaLen = plain.readUInt32BE(0);
    return {
      meta: JSON.parse(plain.subarray(4, 4 + metaLen).toString('utf8')),
      data: plain.subarray(4 + metaLen),
    };
  }

  async #removeUnreferencedBlobs(ids) {
    if (!ids.size) return;
    const stillUsed = new Set();
    for (const o of this.objects.values()) for (const ref of blobRefs(o)) stillUsed.add(ref);
    for (const id of ids) {
      if (!stillUsed.has(id)) await fs.rm(path.join(this.blobsDir, `${id}.enc`), { force: true });
    }
  }

  // Blobs uploaded but never referenced (e.g. an image pasted into a note that was then removed)
  // are cleaned up after a grace period, so in-progress edits are never affected.
  async #collectOrphanBlobs() {
    // An object we could not read may reference any blob, so nothing can be called an orphan.
    if (this.unreadableObjects) return;
    const used = new Set();
    for (const o of this.objects.values()) for (const ref of blobRefs(o)) used.add(ref);
    for (const file of await fs.readdir(this.blobsDir)) {
      const id = file.replace(/\.enc$/, '');
      if (!BLOB_ID_RE.test(id) || used.has(id)) continue;
      const full = path.join(this.blobsDir, file);
      const { mtimeMs } = await fs.stat(full);
      if (Date.now() - mtimeMs > ORPHAN_BLOB_GRACE_MS) await fs.rm(full, { force: true });
    }
  }

  async stats() {
    const sizeOf = async (dir) => {
      let total = 0, count = 0;
      for (const f of await fs.readdir(dir)) {
        total += (await fs.stat(path.join(dir, f))).size;
        count++;
      }
      return { total, count };
    };
    const [objects, blobs] = await Promise.all([sizeOf(this.objectsDir), sizeOf(this.blobsDir)]);
    return { path: this.dir, objects: objects.count, blobs: blobs.count, bytes: objects.total + blobs.total };
  }

  #requireUnlocked() {
    if (!this.key) throw new Error('Vault is locked');
  }
}

function blobRefs(obj) {
  return new Set(JSON.stringify(obj).match(BLOB_REF_RE) ?? []);
}

async function atomicWrite(file, data) {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const fh = await fs.open(tmp, 'w', 0o600);
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}
