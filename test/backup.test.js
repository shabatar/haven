import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Vault } from '../server/vault.js';
import { BadBackupError, importBackup, inspectBackup, writeBackup } from '../server/backup.js';

let tmp;
let source;
let blobId;
let backup;

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'haven-backup-'));
  process.env.HAVEN_EXPORT_DIR = tmp;
  source = new Vault(path.join(tmp, 'source'));
  await source.create('source-passphrase');
  blobId = await source.putBlob(Buffer.from('image bytes'), { name: 'x.png', type: 'image/png' });
  await source.put({ id: 'settings', kind: 'settings', theme: 'dark', updatedAt: 1 });
  await source.put({ id: 'folder', kind: 'folder', name: 'Work', updatedAt: 1 });
  await source.put({ id: 'withBlob', kind: 'item', type: 'note', body: `![](/api/blob/${blobId})`, updatedAt: 100 });
  await source.put({ id: 'shared', kind: 'item', type: 'note', body: 'from backup', updatedAt: 100 });
  await source.put({ id: 'emb_shared', kind: 'embedding', itemId: 'shared', vectors: [] });
  backup = (await writeBackup(source, 'backup-passphrase')).path;
});

after(() => fs.rm(tmp, { recursive: true, force: true }));

async function targetVault(name) {
  const vault = new Vault(path.join(tmp, name));
  await vault.create('target-passphrase');
  await vault.put({ id: 'shared', kind: 'item', type: 'note', body: 'edited later', updatedAt: 200 });
  await vault.put({ id: 'onlyHere', kind: 'item', type: 'note', body: 'local', updatedAt: 1 });
  await vault.put({ id: 'settings', kind: 'settings', theme: 'light', updatedAt: 500 });
  return vault;
}

test('the file contains no readable user content', async () => {
  const raw = await fs.readFile(backup);
  for (const secret of ['image bytes', 'from backup', 'Work']) assert.equal(raw.includes(secret), false);
});

test('inspect reports what an import would do and changes nothing', async () => {
  const vault = await targetVault('inspect');
  const info = await inspectBackup(vault, backup, 'backup-passphrase');
  assert.equal(info.items, 2);
  assert.equal(info.newItems, 1);
  assert.equal(info.newerHere, 1);
  assert.equal(info.onlyHere, 1);
  assert.equal(info.blobs, 1);
  assert.equal(vault.get('withBlob'), undefined);
});

test('merge keeps the newest edit and local settings, and restores blobs under the new key', async () => {
  const vault = await targetVault('merge');
  const result = await importBackup(vault, backup, 'backup-passphrase');
  assert.equal(result.keptNewer, 1);
  assert.equal(vault.get('shared').body, 'edited later');
  assert.equal(vault.get('settings').theme, 'light');
  assert.equal(vault.get('onlyHere').body, 'local');
  vault.lock();
  await vault.unlock('target-passphrase');
  assert.equal((await vault.getBlob(blobId)).data.toString(), 'image bytes');
});

test('replace makes the vault an exact copy of the backup', async () => {
  const vault = await targetVault('replace');
  const removed = [];
  const result = await importBackup(vault, backup, 'backup-passphrase', { mode: 'replace', onRemove: (o) => removed.push(o.id) });
  assert.equal(result.removed, 1);
  assert.deepEqual(removed, ['onlyHere']);
  assert.equal(vault.get('shared').body, 'from backup');
  assert.equal(vault.get('settings').theme, 'dark');
});

test('search embeddings are not exported', async () => {
  const vault = await targetVault('embeddings');
  await importBackup(vault, backup, 'backup-passphrase');
  assert.equal(vault.get('emb_shared'), undefined);
});

async function rejects(bytes, message) {
  const file = path.join(tmp, 'bad.havenbackup');
  await fs.writeFile(file, bytes);
  await assert.rejects(inspectBackup(source, file, 'backup-passphrase'), (err) => err instanceof BadBackupError && message.test(err.message));
}

// Offsets of each length-prefixed record after the header.
function recordOffsets(buf) {
  const offsets = [];
  let pos = 12 + buf.readUInt32BE(8);
  while (pos < buf.length) { offsets.push(pos); pos += 4 + buf.readUInt32BE(pos); }
  return offsets;
}

test('wrong passphrase is rejected', async () => {
  await assert.rejects(inspectBackup(source, backup, 'not-the-passphrase'), /Wrong backup passphrase/);
});

test('other files are rejected', () => rejects(Buffer.from('definitely not a backup'), /not a Haven backup/));

test('a modified record is rejected', async () => {
  const buf = Buffer.from(await fs.readFile(backup));
  buf[buf.length - 20] ^= 1;
  await rejects(buf, /damaged or was modified/);
});

test('a modified header is rejected', async () => {
  const buf = Buffer.from(await fs.readFile(backup));
  const i = buf.indexOf('2'); // a digit of the creation date
  buf[i] = '3'.charCodeAt(0);
  await rejects(buf, /Wrong backup passphrase|damaged/);
});

test('a truncated file is rejected, even at a record boundary', async () => {
  const buf = await fs.readFile(backup);
  await rejects(buf.subarray(0, recordOffsets(buf).at(-1)), /damaged|cut off/);
  await rejects(buf.subarray(0, buf.length - 5), /cut off/);
});

test('reordered records are rejected', async () => {
  const buf = await fs.readFile(backup);
  const [a, b, c] = recordOffsets(buf);
  await rejects(Buffer.concat([buf.subarray(0, a), buf.subarray(b, c), buf.subarray(a, b), buf.subarray(c)]), /Wrong backup passphrase|damaged/);
});

test('absurd scrypt parameters in the untrusted header are refused', async () => {
  const buf = await fs.readFile(backup);
  const headerLen = buf.readUInt32BE(8);
  const header = JSON.parse(buf.subarray(12, 12 + headerLen).toString());
  header.kdf.N = 3; // not a power of two
  const newHeader = Buffer.from(JSON.stringify(header));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(newHeader.length);
  await rejects(Buffer.concat([buf.subarray(0, 8), len, newHeader, buf.subarray(12 + headerLen)]), /Unsupported backup parameters/);
});

test('locking mid-export fails instead of writing an incomplete backup', async () => {
  const vault = new Vault(path.join(tmp, 'locking'));
  await vault.create('locking-passphrase');
  const id = await vault.putBlob(Buffer.from('x'), { name: 'x', type: 'text/plain' });
  await vault.put({ id: 'note', kind: 'item', body: id });
  const original = vault.getBlob.bind(vault);
  vault.getBlob = async (blob) => { vault.lock(); return original(blob); };
  await assert.rejects(writeBackup(vault, 'backup-passphrase'), /locked/);
});
