// Encrypted backups: the whole vault (items, folders, settings, attachments) in one portable file,
// protected by a backup passphrase that is independent of the vault passphrase.
//
// File format (.havenbackup):
//   "HAVENBK1"                 8-byte magic
//   uint32 BE                  header length
//   header JSON                { app, version, created, kdf: { name, salt, N, r, p }, cipher }   (no user content)
//   records…                   uint32 BE length + AES-256-GCM ciphertext (crypto.encrypt format)
//
// Each record is encrypted with a key derived from the backup passphrase (scrypt). Its AAD binds it to
// the header, its position and whether it is the last record, so records cannot be reordered, swapped
// between backups, dropped or truncated without detection. Record plaintext starts with a type byte:
//   1 = object  (JSON)
//   2 = blob    (uint32 BE meta length + JSON { id, meta } + raw bytes)
//   3 = end     (JSON manifest with counts; always the final record)

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { deriveKey, encrypt, decrypt, randomBytes, sha256, KDF_PARAMS } from './crypto.js';

const MAGIC = Buffer.from('HAVENBK1');
const REC_OBJECT = 1;
const REC_BLOB = 2;
const REC_END = 3;
const MAX_HEADER = 64 * 1024;
const MAX_RECORD = 1024 * 1024 * 1024;
// Search embeddings are tied to this vault's model choice and are rebuilt after import.
const SKIP_KINDS = new Set(['embedding']);

export class BadBackupError extends Error {}

const recordAad = (headerHash, index, last) => `haven-backup:${headerHash}:${index}:${last ? 1 : 0}`;
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

export function backupDir() {
  return process.env.HAVEN_EXPORT_DIR || path.join(os.homedir(), 'Downloads');
}

export async function writeBackup(vault, passphrase) {
  const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-');
  const dir = backupDir();
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `Haven backup ${stamp}.havenbackup`);
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;

  const salt = randomBytes(16);
  const key = await deriveKey(passphrase, salt, KDF_PARAMS);
  const headerBuf = Buffer.from(JSON.stringify({
    app: 'haven', version: 1, created: new Date().toISOString(),
    kdf: { name: 'scrypt', salt: salt.toString('base64'), ...KDF_PARAMS }, cipher: 'aes-256-gcm',
  }), 'utf8');
  const headerHash = sha256(headerBuf);

  const objects = vault.list().filter((o) => !SKIP_KINDS.has(o.kind));
  const blobIds = new Set();
  for (const o of objects) for (const id of JSON.stringify(o).match(/b_[a-f0-9]{32}/g) ?? []) blobIds.add(id);

  const fh = await fs.open(tmp, 'w', 0o600);
  let index = 0;
  const writeRecord = async (type, body, last = false) => {
    const ct = encrypt(key, Buffer.concat([Buffer.from([type]), body]), recordAad(headerHash, index++, last));
    await fh.write(Buffer.concat([u32(ct.length), ct]));
  };

  const counts = { items: 0, folders: 0, other: 0, blobs: 0, missingBlobs: 0 };
  try {
    await fh.write(Buffer.concat([MAGIC, u32(headerBuf.length), headerBuf]));
    for (const o of objects) {
      await writeRecord(REC_OBJECT, Buffer.from(JSON.stringify(o), 'utf8'));
      if (o.kind === 'item') counts.items++;
      else if (o.kind === 'folder') counts.folders++;
      else counts.other++;
    }
    for (const id of blobIds) {
      let blob;
      try {
        blob = await vault.getBlob(id);
      } catch (err) {
        if (!vault.unlocked) throw err; // locked mid-way: fail rather than write an incomplete backup
        counts.missingBlobs++;
        continue;
      }
      const metaBuf = Buffer.from(JSON.stringify({ id, meta: blob.meta }), 'utf8');
      await writeRecord(REC_BLOB, Buffer.concat([u32(metaBuf.length), metaBuf, blob.data]));
      counts.blobs++;
    }
    await writeRecord(REC_END, Buffer.from(JSON.stringify(counts), 'utf8'), true);
    await fh.close();
    await fs.rename(tmp, file);
  } catch (err) {
    await fh.close().catch(() => {});
    await fs.rm(tmp, { force: true });
    throw err;
  } finally {
    key.fill(0);
  }
  const { size } = await fs.stat(file);
  return { path: file, size, ...counts };
}

// Reads and authenticates a backup, calling onObject / onBlob for every record.
// Throws BadBackupError for anything that is not an intact Haven backup or has the wrong passphrase.
export async function readBackup(file, passphrase, { onObject, onBlob } = {}) {
  const fh = await fs.open(file, 'r');
  let key = null;
  try {
    let pos = 0;
    const read = async (n) => {
      const buf = Buffer.alloc(n);
      const { bytesRead } = await fh.read(buf, 0, n, pos);
      pos += bytesRead;
      return bytesRead === n ? buf : null;
    };

    const magic = await read(MAGIC.length);
    if (!magic?.equals(MAGIC)) throw new BadBackupError('This is not a Haven backup file');
    const headerLen = (await read(4))?.readUInt32BE(0);
    if (!headerLen || headerLen > MAX_HEADER) throw new BadBackupError('Backup header is damaged');
    const headerBuf = await read(headerLen);
    if (!headerBuf) throw new BadBackupError('Backup header is damaged');
    let header;
    try { header = JSON.parse(headerBuf.toString('utf8')); } catch { throw new BadBackupError('Backup header is damaged'); }
    if (header.app !== 'haven' || header.version !== 1 || header.kdf?.name !== 'scrypt') throw new BadBackupError('Unsupported backup version');
    const { N, r, p } = header.kdf;
    if (![N, r, p].every(Number.isInteger) || N > 2 ** 20 || r > 32 || p > 16) throw new BadBackupError('Unsupported backup parameters');

    // The header is untrusted until the first record authenticates it, and scrypt rejects bad parameters.
    try {
      key = await deriveKey(passphrase, Buffer.from(String(header.kdf.salt), 'base64'), { N, r, p });
    } catch {
      throw new BadBackupError('Unsupported backup parameters');
    }
    const headerHash = sha256(headerBuf);
    const { size } = await fh.stat();

    for (let index = 0; ; index++) {
      const lenBuf = await read(4);
      if (!lenBuf) throw new BadBackupError('Backup is incomplete (file was cut off)');
      const len = lenBuf.readUInt32BE(0);
      if (len > MAX_RECORD || pos + len > size) throw new BadBackupError('Backup is incomplete (file was cut off)');
      const ct = await read(len);
      const last = pos === size;
      let plain;
      try {
        plain = decrypt(key, ct, recordAad(headerHash, index, last));
      } catch {
        throw new BadBackupError(index === 0 ? 'Wrong backup passphrase' : 'Backup is damaged or was modified');
      }
      const type = plain[0];
      const body = plain.subarray(1);
      if (type === REC_END) {
        if (!last) throw new BadBackupError('Backup is damaged or was modified');
        return { header, manifest: JSON.parse(body.toString('utf8')) };
      }
      if (last) throw new BadBackupError('Backup is incomplete (file was cut off)');
      if (type === REC_OBJECT) await onObject?.(JSON.parse(body.toString('utf8')));
      else if (type === REC_BLOB) {
        const metaLen = body.readUInt32BE(0);
        const { id, meta } = JSON.parse(body.subarray(4, 4 + metaLen).toString('utf8'));
        await onBlob?.(id, meta, body.subarray(4 + metaLen));
      }
    }
  } finally {
    key?.fill(0);
    await fh.close();
  }
}

// Dry run: verifies the whole file and reports what an import would do, without changing anything.
export async function inspectBackup(vault, file, passphrase) {
  const summary = { items: 0, folders: 0, blobs: 0, newItems: 0, changedItems: 0, newerHere: 0, trashed: 0, hasSettings: false };
  const ids = new Set();
  const { header, manifest } = await readBackup(file, passphrase, {
    onObject: (o) => {
      ids.add(o.id);
      if (o.kind === 'settings') summary.hasSettings = true;
      if (o.kind === 'folder') summary.folders++;
      if (o.kind !== 'item') return;
      summary.items++;
      if (o.trashedAt) summary.trashed++;
      const existing = vault.get(o.id);
      if (!existing) summary.newItems++;
      else if ((o.updatedAt ?? 0) > (existing.updatedAt ?? 0)) summary.changedItems++;
      else if ((o.updatedAt ?? 0) < (existing.updatedAt ?? 0)) summary.newerHere++;
    },
    onBlob: () => { summary.blobs++; },
  });
  const onlyHere = vault.list().filter((o) => o.kind === 'item' && !ids.has(o.id)).length;
  return { created: header.created, manifest, ...summary, onlyHere };
}

// mode "merge": adds everything new; for items/folders present on both sides the most recently edited
//               version wins; this vault's settings are kept.
// mode "replace": the vault becomes an exact copy of the backup (settings included).
export async function importBackup(vault, file, passphrase, { mode = 'merge', onRemove } = {}) {
  if (!['merge', 'replace'].includes(mode)) throw new Error('Unknown import mode');
  // Verify the entire file before touching the vault, so a damaged backup never half-applies.
  await readBackup(file, passphrase);

  const keep = new Set();
  const result = { added: 0, updated: 0, unchanged: 0, keptNewer: 0, blobs: 0 };
  await readBackup(file, passphrase, {
    onBlob: async (id, meta, data) => {
      if (await vault.importBlob(id, meta, data)) result.blobs++;
    },
    onObject: async (o) => {
      if (SKIP_KINDS.has(o.kind)) return;
      keep.add(o.id);
      const existing = vault.get(o.id);
      if (mode === 'merge' && existing) {
        if (o.kind === 'settings' || (existing.updatedAt ?? 0) === (o.updatedAt ?? 0)) { result.unchanged++; return; }
        if ((existing.updatedAt ?? 0) > (o.updatedAt ?? 0)) { result.keptNewer++; return; }
        result.updated++;
      } else {
        result[existing ? 'updated' : 'added']++;
      }
      await vault.put(o);
    },
  });
  if (mode === 'replace') {
    result.removed = 0;
    for (const o of vault.list()) {
      if (keep.has(o.id) || SKIP_KINDS.has(o.kind)) continue;
      await onRemove?.(o);
      await vault.remove(o.id);
      result.removed++;
    }
  }
  return result;
}
