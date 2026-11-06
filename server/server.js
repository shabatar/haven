// Haven local server. Binds to 127.0.0.1 only, serves the UI and an API over the encrypted vault.
//
// Security notes:
//  - Session is an HttpOnly, SameSite=Strict cookie issued after unlock; the key lives only in memory.
//  - Host header is checked to defeat DNS-rebinding; state-changing requests need the X-Haven header
//    (which forces a CORS preflight that we never approve) and a same-origin Origin if one is sent.
//  - The vault auto-locks after inactivity and wipes the decrypted cache.
//  - The AI proxy only talks to an Ollama instance on the loopback interface.

import http from 'node:http';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Vault, WrongPassphraseError } from './vault.js';
import { fetchPreview } from './preview.js';
import { randomBytes, safeEqual, sha256 } from './crypto.js';
import { SemanticIndex } from './semantic.js';
import { exportVault } from './export.js';
import { writeBackup, inspectBackup, importBackup, BadBackupError } from './backup.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const HOST = '127.0.0.1';
const MAX_JSON_BYTES = 25 * 1024 * 1024;
const MAX_BLOB_BYTES = 500 * 1024 * 1024;
const MAX_BACKUP_BYTES = 20 * 1024 * 1024 * 1024;
const STAGED_BACKUP_TTL_MS = 30 * 60 * 1000;
const PREVIEW_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';

// One vault location shared by the browser version (npm start) and the desktop app.
export function defaultVaultDir() {
  if (process.env.HAVEN_VAULT) return path.resolve(process.env.HAVEN_VAULT);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Haven', 'vault');
  return path.join(os.homedir(), '.haven', 'vault');
}

let PORT;
let VAULT_DIR;
let ALLOWED_HOSTS;
let ALLOWED_ORIGINS;
let vault;
let index;

const VENDOR = {
  '/vendor/marked.esm.js': path.join(ROOT, 'node_modules/marked/lib/marked.esm.js'),
  '/vendor/purify.es.mjs': path.join(ROOT, 'node_modules/dompurify/dist/purify.es.mjs'),
};

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon',
};

// Types safe to render inline from our own origin. Everything else is forced to download.
const INLINE_BLOB_TYPES = /^(image\/(png|jpe?g|gif|webp|avif|bmp|heic|heif)|application\/pdf|video\/[\w.+-]+|audio\/[\w.+-]+|text\/plain)$/;

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:",
  "media-src 'self' blob:", "connect-src 'self'", "frame-src 'self'", "object-src 'self'", "base-uri 'none'",
  "form-action 'none'", "frame-ancestors 'self'",
].join('; ');

let sessionToken = null;
let lastActivity = Date.now();
let failedUnlocks = 0;
let longOperations = 0; // backups and restores keep the vault unlocked until they finish

// Backup files uploaded for import wait here (between "inspect" and "import") under a random token.
const stagedBackups = new Map();

async function dropStagedBackup(token) {
  const staged = stagedBackups.get(token);
  stagedBackups.delete(token);
  if (staged) await fs.rm(staged.file, { force: true }).catch(() => {});
}

function lockVault(reason) {
  if (vault.unlocked) console.log(`[haven] vault locked (${reason})`);
  for (const token of stagedBackups.keys()) dropStagedBackup(token);
  index?.clear();
  vault.lock();
  sessionToken = null;
}

function afterUnlock() {
  setTimeout(() => index.reindexAll(), 1500);
}

setInterval(() => {
  if (!vault?.unlocked || longOperations) return;
  const minutes = Number(vault.get('settings')?.security?.autoLockMinutes ?? 30);
  if (minutes > 0 && Date.now() - lastActivity > minutes * 60_000) lockVault('inactivity');
  for (const [token, staged] of stagedBackups) if (Date.now() - staged.at > STAGED_BACKUP_TTL_MS) dropStagedBackup(token);
}, 30_000).unref();

// ---- helpers ---------------------------------------------------------------

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function streamToFile(req, file, limit) {
  const fh = await fs.open(file, 'w', 0o600);
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new HttpError(413, 'File too large');
      await fh.write(chunk);
    }
  } catch (err) {
    await fh.close();
    await fs.rm(file, { force: true });
    throw err;
  }
  await fh.close();
  return size;
}

async function readJson(req) {
  const buf = await readBody(req, MAX_JSON_BYTES);
  try { return buf.length ? JSON.parse(buf.toString('utf8')) : {}; } catch { throw new HttpError(400, 'Invalid JSON'); }
}

async function whileUnlocked(operation) {
  longOperations++;
  try {
    return await operation();
  } finally {
    longOperations--;
    lastActivity = Date.now();
  }
}

function decodeParam(value) {
  try { return decodeURIComponent(value); } catch { throw new HttpError(400, 'Malformed URL encoding'); }
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((p) => p.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, v.join('=')]));
}

function newSession() {
  sessionToken = randomBytes(32).toString('hex');
  lastActivity = Date.now();
  return sessionToken;
}

function startSession(res) {
  newSession();
  res.setHeader('set-cookie', `haven_s=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`);
}

function isAuthed(req) {
  const token = parseCookies(req.headers.cookie).haven_s;
  return Boolean(vault.unlocked && sessionToken && token && safeEqual(token, sessionToken));
}

function validatePassphrase(p) {
  if (typeof p !== 'string' || p.length < 8) throw new HttpError(400, 'Passphrase must be at least 8 characters');
}

function ollamaUrl() {
  const raw = vault.get('settings')?.ai?.url || DEFAULT_OLLAMA;
  const u = new URL(raw);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new HttpError(400, 'AI endpoint must be on this computer (localhost)');
  return u.origin;
}

// ---- static files ------------------------------------------------------------

async function serveStatic(req, res, pathname) {
  let file = VENDOR[pathname];
  if (!file) {
    const rel = pathname === '/' ? 'index.html' : decodeParam(pathname).replace(/^\/+/, '');
    file = path.join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Forbidden');
  }
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch {
    // SPA fallback
    if (!path.extname(pathname)) return serveStatic(req, res, '/');
    throw new HttpError(404, 'Not found');
  }
}

// ---- API -------------------------------------------------------------------------

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  if (req.method !== 'GET') {
    if (req.headers['x-haven'] !== '1') throw new HttpError(403, 'Missing X-Haven header');
    if (req.headers.origin && !ALLOWED_ORIGINS.has(req.headers.origin)) throw new HttpError(403, 'Bad origin');
  }

  // Unauthenticated endpoints
  if (route === 'GET /api/state') {
    return send(res, 200, { exists: vault.exists(), unlocked: isAuthed(req) });
  }
  if (route === 'POST /api/setup') {
    if (vault.exists()) throw new HttpError(409, 'Vault already exists');
    const { passphrase } = await readJson(req);
    validatePassphrase(passphrase);
    await vault.create(passphrase);
    startSession(res);
    afterUnlock();
    console.log(`[haven] new vault created at ${VAULT_DIR}`);
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /api/unlock') {
    const { passphrase } = await readJson(req);
    if (failedUnlocks > 0) await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** (failedUnlocks - 1))));
    try {
      await vault.unlock(String(passphrase ?? ''));
    } catch (err) {
      if (err instanceof WrongPassphraseError) {
        failedUnlocks++;
        throw new HttpError(401, 'Wrong passphrase');
      }
      throw err;
    }
    failedUnlocks = 0;
    startSession(res);
    afterUnlock();
    return send(res, 200, { ok: true });
  }

  if (!isAuthed(req)) throw new HttpError(401, 'Locked');
  lastActivity = Date.now();

  if (route === 'POST /api/lock') {
    lockVault('user');
    res.setHeader('set-cookie', 'haven_s=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /api/passphrase') {
    const { current, next } = await readJson(req);
    validatePassphrase(next);
    try {
      await vault.changePassphrase(String(current ?? ''), next);
    } catch (err) {
      if (err instanceof WrongPassphraseError) throw new HttpError(400, 'Current passphrase is wrong');
      throw err;
    }
    return send(res, 200, { ok: true });
  }
  if (route === 'GET /api/info') {
    return send(res, 200, await vault.stats());
  }
  if (route === 'GET /api/objects') {
    return send(res, 200, { objects: vault.list().filter((o) => o.kind !== 'linkpreview' && o.kind !== 'embedding') });
  }

  let m;
  if ((m = url.pathname.match(/^\/api\/objects\/([A-Za-z0-9_-]{1,80})$/))) {
    const id = m[1];
    if (req.method === 'PUT') {
      const obj = await readJson(req);
      if (obj.id !== id) throw new HttpError(400, 'Id mismatch');
      await vault.put(obj);
      if (obj.kind === 'item') index.schedule(id);
      if (obj.kind === 'settings') index.modelCache.at = 0;
      return send(res, 200, { ok: true });
    }
    if (req.method === 'DELETE') {
      if (vault.get(id)?.kind === 'item') await index.remove(id);
      await vault.remove(id);
      return send(res, 200, { ok: true });
    }
  }

  if (route === 'POST /api/blobs') {
    const data = await readBody(req, MAX_BLOB_BYTES);
    const name = decodeParam(req.headers['x-filename'] ?? 'file').slice(0, 255);
    const type = String(req.headers['content-type'] ?? 'application/octet-stream').split(';')[0].slice(0, 120);
    const id = await vault.putBlob(data, { name, type });
    return send(res, 200, { id, name, type, size: data.length });
  }
  if ((m = url.pathname.match(/^\/api\/blob\/(b_[a-f0-9]{32})$/)) && req.method === 'GET') {
    let blob;
    try { blob = await vault.getBlob(m[1]); } catch { throw new HttpError(404, 'Not found'); }
    const { type, name } = blob.meta;
    const safeName = encodeURIComponent(name || 'file');
    // no-store: a browser cache would keep the decrypted file on disk, readable after the vault locks.
    const headers = { 'cache-control': 'no-store', 'content-length': blob.data.length };
    if (INLINE_BLOB_TYPES.test(type) && url.searchParams.get('download') !== '1') {
      Object.assign(headers, { 'content-type': type, 'content-disposition': `inline; filename*=UTF-8''${safeName}` });
    } else if (type === 'image/svg+xml' && url.searchParams.get('download') !== '1') {
      Object.assign(headers, { 'content-type': type, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
    } else {
      Object.assign(headers, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${safeName}` });
    }
    res.writeHead(200, headers);
    return res.end(blob.data);
  }

  if (route === 'GET /api/preview') {
    const target = url.searchParams.get('url') ?? '';
    const cacheId = `lp_${sha256(target).slice(0, 40)}`;
    const cached = vault.get(cacheId);
    if (cached && Date.now() - cached.preview.fetchedAt < PREVIEW_TTL_MS && url.searchParams.get('refresh') !== '1') {
      return send(res, 200, cached.preview);
    }
    try {
      const preview = await fetchPreview(target, (data, type, source) => vault.putBlob(data, { type, name: `preview-${new URL(source).hostname}` }));
      await vault.put({ id: cacheId, kind: 'linkpreview', preview });
      return send(res, 200, preview);
    } catch (err) {
      throw new HttpError(502, `Could not fetch preview: ${err.message}`);
    }
  }

  // ---- semantic search ------------------------------------------------------------------
  if (route === 'GET /api/search') {
    const q = (url.searchParams.get('q') ?? '').trim().slice(0, 500);
    if (!q) return send(res, 200, { results: [] });
    try {
      return send(res, 200, { results: await index.search(q, Number(url.searchParams.get('k')) || 20) });
    } catch (err) {
      return send(res, 200, { results: [], error: err.message });
    }
  }
  if ((m = url.pathname.match(/^\/api\/related\/([A-Za-z0-9_-]{1,80})$/))) {
    return send(res, 200, { results: index.related(m[1], 6) });
  }
  if (route === 'GET /api/search/status') return send(res, 200, await index.status());
  if (route === 'POST /api/search/reindex') {
    index.reindexAll({ force: true });
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /api/export') {
    return send(res, 200, await exportVault(vault));
  }

  // ---- encrypted backup ---------------------------------------------------------------
  if (route === 'POST /api/backup/export') {
    const { passphrase } = await readJson(req);
    validatePassphrase(passphrase);
    return send(res, 200, await whileUnlocked(() => writeBackup(vault, passphrase)));
  }
  if (route === 'POST /api/backup/upload') {
    const dir = path.join(VAULT_DIR, 'imports');
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const token = randomBytes(16).toString('hex');
    const file = path.join(dir, `${token}.havenbackup`);
    await whileUnlocked(() => streamToFile(req, file, MAX_BACKUP_BYTES));
    stagedBackups.set(token, { file, at: Date.now() });
    return send(res, 200, { token });
  }
  if (route === 'POST /api/backup/inspect') {
    const { token, passphrase } = await readJson(req);
    const staged = stagedBackups.get(String(token ?? ''));
    if (!staged) throw new HttpError(410, 'The uploaded backup expired. Choose the file again.');
    try {
      return send(res, 200, { token, ...await whileUnlocked(() => inspectBackup(vault, staged.file, String(passphrase ?? ''))) });
    } catch (err) {
      await dropStagedBackup(token);
      if (err instanceof BadBackupError) throw new HttpError(400, err.message);
      throw err;
    }
  }
  if (route === 'POST /api/backup/import') {
    const { token, passphrase, mode } = await readJson(req);
    const staged = stagedBackups.get(String(token ?? ''));
    if (!staged) throw new HttpError(410, 'The uploaded backup expired. Choose the file again.');
    let result;
    try {
      result = await whileUnlocked(() => importBackup(vault, staged.file, String(passphrase ?? ''), {
        mode, onRemove: (o) => (o.kind === 'item' ? index.remove(o.id) : null),
      }));
    } catch (err) {
      if (err instanceof BadBackupError) throw new HttpError(400, err.message);
      throw err;
    } finally {
      await dropStagedBackup(token);
    }
    index.modelCache.at = 0;
    index.reindexAll();
    console.log(`[haven] backup imported (${mode}): ${JSON.stringify(result)}`);
    return send(res, 200, result);
  }

  // ---- local AI (Ollama) -------------------------------------------------------------
  if (route === 'GET /api/ai/models') {
    try {
      const r = await fetch(`${ollamaUrl()}/api/tags`, { signal: AbortSignal.timeout(3000) });
      const { models = [] } = await r.json();
      return send(res, 200, {
        available: true,
        models: models.map((x) => ({ name: x.name, size: x.size, params: x.details?.parameter_size, capabilities: x.capabilities ?? [] })),
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      return send(res, 200, { available: false, models: [], error: 'Ollama is not running. Start it with `ollama serve`.' });
    }
  }
  if (route === 'POST /api/ai/chat') {
    const body = await readJson(req);
    const messages = [];
    for (const msg of body.messages ?? []) {
      const out = { role: msg.role, content: String(msg.content ?? '') };
      if (Array.isArray(msg.imageBlobIds) && msg.imageBlobIds.length) {
        out.images = [];
        for (const id of msg.imageBlobIds.slice(0, 4)) out.images.push((await vault.getBlob(id)).data.toString('base64'));
      }
      messages.push(out);
    }
    const payload = { model: body.model, messages, stream: true, options: body.options ?? {} };
    if (body.format) payload.format = body.format;
    if (body.think !== undefined) payload.think = body.think;

    const controller = new AbortController();
    res.on('close', () => controller.abort());
    let upstream;
    try {
      upstream = await fetch(`${ollamaUrl()}/api/chat`, {
        method: 'POST', body: JSON.stringify(payload), headers: { 'content-type': 'application/json' }, signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, 'Ollama is not reachable. Start it with `ollama serve`.');
    }
    if (!upstream.ok) throw new HttpError(upstream.status, (await upstream.text()).slice(0, 500));
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
    try {
      for await (const chunk of upstream.body) {
        res.write(chunk);
        lastActivity = Date.now();
      }
    } catch { /* client aborted */ }
    return res.end();
  }

  throw new HttpError(404, 'Unknown endpoint');
}

// ---- server ------------------------------------------------------------------------

async function handle(req, res) {
  res.setHeader('content-security-policy', CSP);
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('cross-origin-opener-policy', 'same-origin');
  res.setHeader('cross-origin-resource-policy', 'same-origin');
  try {
    if (!ALLOWED_HOSTS.has(req.headers.host ?? '')) throw new HttpError(403, 'Forbidden host');
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else await serveStatic(req, res, url.pathname);
  } catch (err) {
    const status = err.status ?? 500;
    if (status === 500) console.error('[haven]', err);
    if (!res.headersSent) send(res, status, { error: err.message });
    else res.end();
  }
}

// Starts the server. Used by the CLI (npm start) and by the desktop app.
export function startServer({ port = Number(process.env.HAVEN_PORT || 4747), vaultDir = defaultVaultDir() } = {}) {
  PORT = port;
  VAULT_DIR = vaultDir;
  ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
  ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map((h) => `http://${h}`));
  vault = new Vault(VAULT_DIR);
  index = new SemanticIndex(vault, { ollamaUrl });
  fs.rm(path.join(VAULT_DIR, 'imports'), { recursive: true, force: true }).catch(() => {}); // leftovers from a crash
  const server = http.createServer(handle);
  server.requestTimeout = 0; // loopback only, and uploading a large backup can take longer than the default
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, () => resolve({
      server,
      url: `http://localhost:${PORT}`,
      vaultDir: VAULT_DIR,
      isUnlocked: () => vault.unlocked,
      lock: () => lockVault('desktop'),
      // Touch ID, for the desktop app in this process only. Deliberately not HTTP routes: no page ever handles the key.
      hasDeviceKey: () => vault.hasDeviceKey(),
      removeDeviceKey: () => vault.removeDeviceKey(),
      addDeviceKey: async (passphrase, key) => {
        if (!vault.unlocked) throw new Error('Vault is locked');
        return vault.addDeviceKey(passphrase, key);
      },
      unlockWithDeviceKey: async (key) => {
        await vault.unlockWithDeviceKey(key);
        failedUnlocks = 0;
        const token = newSession();
        afterUnlock();
        return token;
      },
    }));
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    const { url, vaultDir } = await startServer();
    console.log(`\n  Haven is running at ${url}`);
    console.log(`  Vault: ${vaultDir}`);
    console.log('  Only reachable from this computer. Press Ctrl+C to stop.\n');
    if (process.argv.includes('--open') && process.platform === 'darwin') execFile('open', [url]);
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    console.log('Haven is already running (maybe the desktop app). Opening it…');
    if (process.argv.includes('--open') && process.platform === 'darwin') execFile('open', [`http://localhost:${process.env.HAVEN_PORT || 4747}`]);
  }
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { lockVault('shutdown'); process.exit(0); });
}
