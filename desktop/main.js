// Haven desktop app (Electron). Runs the same local server in-process and shows it in native windows,
// adds a menu bar icon and a global quick-capture shortcut.

import { app, BrowserWindow, Tray, Menu, globalShortcut, session, shell, ipcMain, nativeImage, nativeTheme, screen, dialog, systemPreferences, safeStorage } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server/server.js';
import { WrongPassphraseError } from '../server/vault.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.HAVEN_PORT || 4747);
const CAPTURE_SHORTCUT = 'Control+Alt+Space';
const STATE_FILE = () => path.join(app.getPath('userData'), 'window-state.json');
const DEVICE_KEY_FILE = () => path.join(app.getPath('userData'), 'touchid.key');
const ALLOWED_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);
const QUIT_FLUSH_TIMEOUT_MS = 1500;
const LOCK_FLUSH_TIMEOUT_MS = 1500;

let base = null;
let server = null;
let mainWin = null;
let captureWin = null;
let tray = null;
let quitting = false;
let editsFlushed = false;
let returnFocusOnCaptureClose = false;

const hasInstanceLock = app.requestSingleInstanceLock();
app.setName('Haven');
if (!hasInstanceLock) app.quit();
app.on('second-instance', () => showMain());

function isOurs(url) {
  try { return new URL(url).origin === base; } catch { return false; }
}

// ---- windows ---------------------------------------------------------------------------------

function webPreferences(withPreload = true) {
  return {
    ...(withPreload ? { preload: path.join(DIR, 'preload.cjs') } : {}),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    spellcheck: true,
  };
}

// Keep every window on our own origin: external links open in the default browser.
function harden(win) {
  const wc = win.webContents;
  wc.on('will-navigate', (e, url) => {
    if (!isOurs(url)) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`${base}/api/blob/`)) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 1000, height: 800, webPreferences: webPreferences(false) } };
    }
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('did-create-window', (child) => harden(child));
}

function loadWindowState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8')); } catch { return {}; }
}

function saveWindowState() {
  if (!mainWin || mainWin.isDestroyed()) return;
  try { fs.writeFileSync(STATE_FILE(), JSON.stringify({ bounds: mainWin.getNormalBounds(), maximized: mainWin.isMaximized() })); } catch { /* not critical */ }
}

function createMain() {
  const state = loadWindowState();
  mainWin = new BrowserWindow({
    width: 1280, height: 840, ...(state.bounds ?? {}), minWidth: 380, minHeight: 480,
    title: 'Haven',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 14 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141518' : '#f6f6f3',
    show: false,
    webPreferences: webPreferences(),
  });
  harden(mainWin);
  if (state.maximized) mainWin.maximize();
  mainWin.loadURL(`${base}/#/home`);
  mainWin.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) mainWin.show(); });
  for (const ev of ['resize', 'move']) mainWin.on(ev, debounce(saveWindowState, 500));
  mainWin.on('close', (e) => {
    saveWindowState();
    if (!quitting) { e.preventDefault(); mainWin.hide(); }
  });
}

function showMain(hash) {
  if (!mainWin || mainWin.isDestroyed()) createMain();
  if (hash) send(mainWin, 'navigate', hash);
  mainWin.show();
  mainWin.focus();
}

function createCapture() {
  captureWin = new BrowserWindow({
    width: 580, height: 236, frame: false, transparent: true, resizable: false, movable: true, alwaysOnTop: true,
    skipTaskbar: true, show: false, fullscreenable: false, minimizable: false, maximizable: false,
    type: 'panel', hasShadow: true, webPreferences: webPreferences(),
  });
  harden(captureWin);
  captureWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  captureWin.loadURL(`${base}/#/capture`);
  captureWin.on('blur', () => hideCapture(false));
  captureWin.on('closed', () => { captureWin = null; });
}

function toggleCapture() {
  if (captureWin?.isVisible()) return hideCapture(true);
  if (!captureWin) createCapture();
  returnFocusOnCaptureClose = !BrowserWindow.getFocusedWindow();
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { x, y, width } = display.workArea;
  const [w] = captureWin.getSize();
  captureWin.setPosition(Math.round(x + (width - w) / 2), Math.round(y + display.workArea.height * 0.22));
  captureWin.show();
  captureWin.focus();
  captureWin.webContents.focus();
}

function hideCapture(returnFocus) {
  if (!captureWin?.isVisible()) return;
  captureWin.hide();
  // Hand focus back to whatever app the user was in before pressing the shortcut.
  if (returnFocus && returnFocusOnCaptureClose && !mainWin?.isVisible()) app.hide();
}

function send(win, cmd, arg) {
  if (win && !win.isDestroyed()) win.webContents.send('haven-command', cmd, arg);
}

// ---- menus ---------------------------------------------------------------------------------

function createAppMenu() {
  const nav = (hash) => () => showMain(hash);
  const newItem = (type) => () => { showMain(); send(mainWin, 'new', type); };
  const template = [
    { label: 'Haven', submenu: [
      { role: 'about' },
      { type: 'separator' },
      { label: 'Settings…', accelerator: 'Cmd+,', click: nav('#/settings') },
      { label: 'Lock Vault', accelerator: 'Cmd+Shift+L', click: lockEverywhere },
      { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' },
      { label: 'Quit Haven', accelerator: 'Cmd+Q', click: quit },
    ] },
    { label: 'File', submenu: [
      { label: 'New Note', accelerator: 'Cmd+N', click: newItem('note') },
      { label: 'New To-do List', accelerator: 'Cmd+Shift+T', click: newItem('todo') },
      { label: 'New Meeting Notes', accelerator: 'Cmd+Shift+M', click: newItem('meeting') },
      { label: 'New Drawing', click: newItem('drawing') },
      { type: 'separator' },
      { label: 'Quick Capture', accelerator: CAPTURE_SHORTCUT, click: toggleCapture },
      { type: 'separator' },
      { role: 'close' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Command Palette…   ⌘K', click: () => { showMain(); send(mainWin, 'palette'); } },
      { label: 'Home', accelerator: 'Cmd+1', click: nav('#/home') },
      { label: 'To-dos', accelerator: 'Cmd+2', click: nav('#/todos') },
      { label: 'Gallery', accelerator: 'Cmd+3', click: nav('#/gallery') },
      { label: 'Inbox', accelerator: 'Cmd+4', click: nav('#/folder/inbox') },
      { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
      ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }]),
    ] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(DIR, 'assets', 'trayTemplate.png'));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip('Haven');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Quick Capture', accelerator: CAPTURE_SHORTCUT, click: toggleCapture },
    { label: 'Open Haven', click: () => showMain() },
    { type: 'separator' },
    { label: 'New Note', click: () => { showMain(); send(mainWin, 'new', 'note'); } },
    { label: 'To-dos', click: () => showMain('#/todos') },
    { type: 'separator' },
    { label: 'Lock Vault', click: lockEverywhere },
    { type: 'separator' },
    { label: 'Quit Haven', click: quit },
  ]));
}

// The page locks itself so unsaved edits are written first; the timeout covers a page that cannot respond.
function lockEverywhere() {
  send(mainWin, 'lock');
  setTimeout(() => {
    server?.lock();
    send(mainWin, 'locked');
    send(captureWin, 'locked');
  }, LOCK_FLUSH_TIMEOUT_MS);
}

function quit() {
  quitting = true;
  app.quit();
}

// ---- IPC (only from our own pages) -------------------------------------------------------------

const fromUs = (e) => isOurs(e.senderFrame?.url);

ipcMain.on('capture:close', (e) => {
  if (!fromUs(e)) return;
  hideCapture(true);
  send(mainWin, 'reload');
});
ipcMain.on('reveal', (e, p) => {
  if (!fromUs(e) || typeof p !== 'string') return;
  const downloads = path.join(os.homedir(), 'Downloads');
  if (path.resolve(p).startsWith(downloads + path.sep)) shell.showItemInFolder(p);
});
ipcMain.on('flushed', (e) => { if (fromUs(e)) app.quit(); });
ipcMain.on('login-item:get', (e) => { e.returnValue = fromUs(e) ? app.getLoginItemSettings().openAtLogin : false; });
ipcMain.on('login-item:set', (e, value) => {
  if (fromUs(e)) app.setLoginItemSettings({ openAtLogin: Boolean(value), args: ['--hidden'] });
});

// ---- PDF export --------------------------------------------------------------------------------

function freeDownloadPath(name, ext) {
  const dir = process.env.HAVEN_EXPORT_DIR || path.join(os.homedir(), 'Downloads');
  let candidate = path.join(dir, `${name}${ext}`);
  for (let n = 2; fs.existsSync(candidate); n++) candidate = path.join(dir, `${name} ${n}${ext}`);
  return candidate;
}

// The page has already switched to its print layer. printToPDF applies the print styles.
ipcMain.handle('pdf:save', async (e, name) => {
  if (!fromUs(e)) return { ok: false, error: 'Not allowed' };
  try {
    const file = freeDownloadPath(path.basename(String(name)).replace(/^\.+/, '') || 'Haven export', '.pdf');
    const data = await e.sender.printToPDF({ pageSize: 'A4', printBackground: false, generateDocumentOutline: true, margins: { top: 0.8, bottom: 0.8, left: 0.8, right: 0.8 } });
    fs.writeFileSync(file, data, { mode: 0o600 });
    return { ok: true, path: file, name: path.basename(file) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ---- Touch ID ----------------------------------------------------------------------------------
// A random device key, encrypted by the macOS Keychain (safeStorage), unwraps a copy of the vault's data key.
// The passphrase is never stored, and neither key ever reaches a page. Needs the server in this process:
// when Haven is attached to a server started with `npm start`, it has no way to hand that server a key.

const canUseTouchId = () => Boolean(server) && systemPreferences.canPromptTouchID();

function handle(channel, fn) {
  ipcMain.handle(channel, (e, ...args) => (fromUs(e) ? fn(...args) : { ok: false, error: 'Not allowed' }));
}

handle('touchid:state', async () => ({
  supported: canUseTouchId(),
  sharedServer: !server,
  enrolled: Boolean(server) && fs.existsSync(DEVICE_KEY_FILE()) && await server.hasDeviceKey(),
}));

handle('touchid:enable', async (passphrase) => {
  if (!canUseTouchId()) return { ok: false, error: 'Touch ID is not available right now.' };
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: 'The macOS Keychain is not available.' };
  try {
    await systemPreferences.promptTouchID('turn on Touch ID unlock');
  } catch {
    return { ok: false, cancelled: true };
  }
  const key = crypto.randomBytes(32);
  try {
    fs.writeFileSync(DEVICE_KEY_FILE(), safeStorage.encryptString(key.toString('base64')), { mode: 0o600 });
    await server.addDeviceKey(String(passphrase ?? ''), key);
    return { ok: true };
  } catch (err) {
    fs.rmSync(DEVICE_KEY_FILE(), { force: true });
    return { ok: false, error: err instanceof WrongPassphraseError ? 'Wrong passphrase' : `Could not turn on Touch ID: ${err.message}` };
  } finally {
    key.fill(0);
  }
});

handle('touchid:disable', async () => {
  if (!server) return { ok: false, error: 'Quit the browser version of Haven first.' };
  await server.removeDeviceKey();
  fs.rmSync(DEVICE_KEY_FILE(), { force: true });
  return { ok: true };
});

handle('touchid:unlock', async () => {
  if (!canUseTouchId()) return { ok: false, error: 'Touch ID is not available right now. Use your passphrase.' };
  try {
    await systemPreferences.promptTouchID('unlock your vault');
  } catch {
    return { ok: false, cancelled: true };
  }
  try {
    const key = Buffer.from(safeStorage.decryptString(fs.readFileSync(DEVICE_KEY_FILE())), 'base64');
    try {
      const token = await server.unlockWithDeviceKey(key);
      await session.defaultSession.cookies.set({ url: base, name: 'haven_s', value: token, path: '/', httpOnly: true, sameSite: 'strict' });
    } finally {
      key.fill(0);
    }
    return { ok: true };
  } catch (err) {
    console.error(`[haven] Touch ID unlock failed: ${err.message}`);
    return { ok: false, error: 'Touch ID could not open the vault. Use your passphrase, then turn Touch ID on again in Settings.' };
  }
});

// ---- lifecycle ---------------------------------------------------------------------------------

app.whenReady().then(async () => {
  if (!hasInstanceLock) return;
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(ALLOWED_PERMISSIONS.has(permission) && isOurs(details.requestingUrl ?? wc.getURL()));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => ALLOWED_PERMISSIONS.has(permission) && isOurs(origin));
  try {
    server = await startServer({ port: PORT });
    base = server.url;
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    // A browser-version Haven server is already running on this port: use it.
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/state`);
      const state = res.ok ? await res.json() : null;
      if (typeof state?.exists === 'boolean') base = `http://localhost:${PORT}`;
    } catch { /* not ours */ }
    if (!base) {
      dialog.showErrorBox('Haven', `Port ${PORT} is used by another program. Set HAVEN_PORT to a free port.`);
      app.quit();
      return;
    }
  }
  createAppMenu();
  createTray();
  createMain();
  createCapture();
  if (!globalShortcut.register(CAPTURE_SHORTCUT, toggleCapture)) console.warn(`[haven] could not register ${CAPTURE_SHORTCUT}`);
});

app.on('activate', () => showMain());
// Gives the page a moment to write edits that are still waiting for their save timer.
app.on('before-quit', (e) => {
  quitting = true;
  saveWindowState();
  if (editsFlushed || !mainWin || mainWin.isDestroyed()) return;
  editsFlushed = true;
  e.preventDefault();
  send(mainWin, 'flush');
  setTimeout(() => app.quit(), QUIT_FLUSH_TIMEOUT_MS);
});
app.on('will-quit', () => { globalShortcut.unregisterAll(); server?.lock(); });

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
