import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Vault, WrongPassphraseError } from '../server/vault.js';

let tmp;
before(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'haven-vault-')); });
after(() => fs.rm(tmp, { recursive: true, force: true }));

async function newVault(name) {
  const vault = new Vault(path.join(tmp, name));
  await vault.create('correct horse');
  return vault;
}

test('objects survive lock and unlock, and are encrypted on disk', async () => {
  const vault = await newVault('roundtrip');
  await vault.put({ id: 'a', kind: 'item', body: 'top secret' });
  const raw = await fs.readFile(path.join(vault.objectsDir, 'a.enc'));
  assert.equal(raw.includes('top secret'), false);
  vault.lock();
  assert.equal(vault.unlocked, false);
  assert.equal(vault.get('a'), undefined);
  await vault.unlock('correct horse');
  assert.equal(vault.get('a').body, 'top secret');
});

test('a wrong passphrase is rejected and changing it works', async () => {
  const vault = await newVault('passphrase');
  await vault.put({ id: 'a', kind: 'item' });
  await assert.rejects(vault.changePassphrase('wrong', 'new passphrase'), WrongPassphraseError);
  await vault.changePassphrase('correct horse', 'new passphrase');
  vault.lock();
  await assert.rejects(vault.unlock('correct horse'), WrongPassphraseError);
  await vault.unlock('new passphrase');
  assert.ok(vault.get('a'));
});

test('encrypted files cannot be swapped between objects', async () => {
  const vault = await newVault('swap');
  await vault.put({ id: 'a', kind: 'item', body: 'A' });
  await vault.put({ id: 'b', kind: 'item', body: 'B' });
  await fs.copyFile(path.join(vault.objectsDir, 'a.enc'), path.join(vault.objectsDir, 'b.enc'));
  const error = console.error;
  console.error = () => {};
  vault.lock();
  await vault.unlock('correct horse');
  console.error = error;
  assert.equal(vault.get('b'), undefined);
  assert.equal(vault.unreadableObjects, 1);
});

test('ids that could escape the vault folder are refused', async () => {
  const vault = await newVault('ids');
  await assert.rejects(vault.put({ id: '../evil', kind: 'item' }), /Invalid object id/);
  await assert.rejects(vault.remove('../evil'), /Invalid object id/);
  await assert.rejects(vault.getBlob('../evil'), /Invalid blob id/);
  await assert.rejects(vault.importBlob('../evil', {}, Buffer.alloc(1)), /Invalid blob id/);
});

async function ageBlob(vault, id) {
  const old = new Date(Date.now() - 48 * 3600 * 1000);
  await fs.utimes(path.join(vault.blobsDir, `${id}.enc`), old, old);
}

test('old unreferenced blobs are collected, referenced ones kept', async () => {
  const vault = await newVault('orphans');
  const used = await vault.putBlob(Buffer.from('used'), { name: 'u' });
  const orphan = await vault.putBlob(Buffer.from('orphan'), { name: 'o' });
  await vault.put({ id: 'a', kind: 'item', body: used });
  await ageBlob(vault, used);
  await ageBlob(vault, orphan);
  vault.lock();
  await vault.unlock('correct horse');
  assert.ok(await vault.getBlob(used));
  await assert.rejects(vault.getBlob(orphan));
});

test('no blob is collected while any object is unreadable', async () => {
  const vault = await newVault('unreadable');
  const blob = await vault.putBlob(Buffer.from('precious'), { name: 'p' });
  await vault.put({ id: 'a', kind: 'item', body: blob });
  await ageBlob(vault, blob);
  const file = path.join(vault.objectsDir, 'a.enc');
  const raw = await fs.readFile(file);
  raw[raw.length - 1] ^= 1;
  await fs.writeFile(file, raw);
  const error = console.error;
  console.error = () => {};
  vault.lock();
  await vault.unlock('correct horse');
  console.error = error;
  assert.equal((await vault.getBlob(blob)).data.toString(), 'precious');
});

test('a device key opens the vault, and only the right one does', async () => {
  const vault = await newVault('device-key');
  await vault.put({ id: 'a', kind: 'item', body: 'hello' });
  const deviceKey = crypto.randomBytes(32);
  assert.equal(await vault.hasDeviceKey(), false);
  await assert.rejects(vault.addDeviceKey('wrong passphrase', deviceKey), WrongPassphraseError);
  assert.equal(await vault.hasDeviceKey(), false);
  await vault.addDeviceKey('correct horse', deviceKey);
  assert.equal(await vault.hasDeviceKey(), true);
  vault.lock();

  await assert.rejects(vault.unlockWithDeviceKey(crypto.randomBytes(32)), WrongPassphraseError);
  assert.equal(vault.unlocked, false);
  await vault.unlockWithDeviceKey(deviceKey);
  assert.equal(vault.get('a').body, 'hello');
  vault.lock();
  await vault.unlock('correct horse'); // the passphrase keeps working
  assert.equal(vault.get('a').body, 'hello');
});

test('neither key is written to vault.json in the clear', async () => {
  const vault = await newVault('device-key-disk');
  const deviceKey = crypto.randomBytes(32);
  await vault.addDeviceKey('correct horse', deviceKey);
  const raw = await fs.readFile(vault.metaPath, 'utf8');
  assert.equal(raw.includes(deviceKey.toString('base64')), false);
  assert.equal(raw.includes(vault.key.toString('base64')), false);
  assert.equal(raw.includes('correct horse'), false);
});

test('removing the device key or changing the passphrase stops it working', async () => {
  const vault = await newVault('device-key-off');
  const deviceKey = crypto.randomBytes(32);
  await vault.addDeviceKey('correct horse', deviceKey);
  await vault.removeDeviceKey();
  assert.equal(await vault.hasDeviceKey(), false);
  await assert.rejects(vault.unlockWithDeviceKey(deviceKey), WrongPassphraseError);

  await vault.addDeviceKey('correct horse', deviceKey);
  await vault.changePassphrase('correct horse', 'battery staple');
  assert.equal(await vault.hasDeviceKey(), false);
  await assert.rejects(vault.unlockWithDeviceKey(deviceKey), WrongPassphraseError);
  await vault.unlock('battery staple');
});
