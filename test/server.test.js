import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startServer } from '../server/server.js';

const PORT = 47991;
let tmp;
let running;
let cookie = '';

// Raw requests: fetch() would not let a test set Host or Origin.
function call(method, url, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: PORT, method, path: url,
      headers: { host: `localhost:${PORT}`, ...(cookie ? { cookie } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const post = (url, json, headers = {}) => call('POST', url, {
  headers: { 'x-haven': '1', 'content-type': 'application/json', ...headers }, body: JSON.stringify(json),
});

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'haven-server-'));
  process.env.HAVEN_EXPORT_DIR = tmp;
  running = await startServer({ port: PORT, vaultDir: path.join(tmp, 'vault') });
  const res = await post('/api/setup', { passphrase: 'test passphrase' });
  assert.equal(res.status, 200);
  cookie = res.headers['set-cookie'][0].split(';')[0];
});

after(async () => {
  running.lock();
  running.server.closeAllConnections();
  await new Promise((resolve) => running.server.close(resolve));
  await fs.rm(tmp, { recursive: true, force: true });
});

test('a foreign Host header is refused (DNS rebinding)', async () => {
  assert.equal((await call('GET', '/api/state', { headers: { host: 'evil.example' } })).status, 403);
});

test('writes need the custom header and our origin (CSRF)', async () => {
  assert.equal((await call('POST', '/api/lock')).status, 403);
  assert.equal((await post('/api/lock', {}, { origin: 'https://evil.example' })).status, 403);
});

test('a bad session cookie gets nothing', async () => {
  const res = await call('GET', '/api/objects', { headers: { cookie: 'haven_s=forged' } });
  assert.equal(res.status, 401);
});

test('pages get a strict content security policy', async () => {
  const { headers } = await call('GET', '/');
  const csp = headers['content-security-policy'];
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe/);
  assert.equal(headers['x-content-type-options'], 'nosniff');
});

test('static files cannot escape the public folder', async () => {
  for (const url of ['/..%2f..%2fpackage.json', '/%2e%2e/server/server.js', '/js/../../package.json']) {
    const res = await call('GET', url);
    assert.ok(!res.text.includes('"name": "haven"') && !res.text.includes('createServer'), url);
  }
  assert.equal((await call('GET', '/%E0%A4%A')).status, 400);
});

test('decrypted attachments are never cached, and active content is not served inline', async () => {
  const upload = async (type, body) => JSON.parse((await call('POST', '/api/blobs', {
    headers: { 'x-haven': '1', 'content-type': type, 'x-filename': 'file%20name' }, body,
  })).text).id;
  const image = await call('GET', `/api/blob/${await upload('image/png', 'png bytes')}`);
  assert.equal(image.headers['cache-control'], 'no-store');
  assert.equal(image.headers['content-type'], 'image/png');
  const html = await call('GET', `/api/blob/${await upload('text/html', '<script>alert(1)</script>')}`);
  assert.equal(html.headers['content-type'], 'application/octet-stream');
  assert.match(html.headers['content-disposition'], /^attachment/);
  const svg = await call('GET', `/api/blob/${await upload('image/svg+xml', '<svg/>')}`);
  assert.match(svg.headers['content-security-policy'], /sandbox/);
});

test('backup round trip over the API', async () => {
  const put = await call('PUT', '/api/objects/note1', {
    headers: { 'x-haven': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'note1', kind: 'item', type: 'note', body: 'hello', updatedAt: 5 }),
  });
  assert.equal(put.status, 200);
  assert.equal((await post('/api/backup/export', { passphrase: 'short' })).status, 400);
  const exported = JSON.parse((await post('/api/backup/export', { passphrase: 'backup passphrase' })).text);
  assert.ok(exported.items >= 1);

  const upload = await call('POST', '/api/backup/upload', { headers: { 'x-haven': '1' }, body: await fs.readFile(exported.path) });
  const { token } = JSON.parse(upload.text);
  const stagedFile = path.join(running.vaultDir, 'imports', `${token}.havenbackup`);
  await fs.access(stagedFile);

  const inspected = JSON.parse((await post('/api/backup/inspect', { token, passphrase: 'backup passphrase' })).text);
  assert.equal(inspected.items, exported.items);
  const imported = JSON.parse((await post('/api/backup/import', { token, passphrase: 'backup passphrase', mode: 'merge' })).text);
  assert.equal(imported.unchanged, exported.items + exported.folders + exported.other);
  await assert.rejects(fs.access(stagedFile)); // consumed
  assert.equal((await post('/api/backup/import', { token, passphrase: 'backup passphrase' })).status, 410);

  const second = JSON.parse((await call('POST', '/api/backup/upload', { headers: { 'x-haven': '1' }, body: await fs.readFile(exported.path) })).text);
  assert.equal((await post('/api/backup/inspect', { token: second.token, passphrase: 'wrong passphrase' })).status, 400);
  assert.equal((await post('/api/backup/inspect', { token: second.token, passphrase: 'backup passphrase' })).status, 410);
});

test('locking ends the session', async () => {
  assert.equal((await post('/api/lock', {})).status, 200);
  assert.equal((await call('GET', '/api/objects')).status, 401);
  assert.equal((await post('/api/unlock', { passphrase: 'test passphrase' })).status, 200);
});

test('a device key starts a session for the desktop app, and no HTTP route takes one', async () => {
  const key = crypto.randomBytes(32);
  await running.addDeviceKey('test passphrase', key);
  assert.equal(await running.hasDeviceKey(), true);
  running.lock();
  assert.equal(running.isUnlocked(), false);
  await assert.rejects(running.addDeviceKey('test passphrase', key), /locked/i);
  await assert.rejects(running.unlockWithDeviceKey(crypto.randomBytes(32)));
  assert.equal(running.isUnlocked(), false);

  // Sending the key as a passphrase must not open the vault.
  assert.equal((await post('/api/unlock', { passphrase: key.toString('base64'), deviceKey: key.toString('base64') })).status, 401);

  const token = await running.unlockWithDeviceKey(key);
  cookie = `haven_s=${token}`;
  assert.equal(JSON.parse((await call('GET', '/api/state')).text).unlocked, true);
  assert.equal((await call('GET', '/api/objects')).status, 200);
  await running.removeDeviceKey();
});
