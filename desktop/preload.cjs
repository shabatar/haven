// Minimal, explicit bridge between Haven's pages and the desktop shell. No Node APIs are exposed.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('havenDesktop', {
  isDesktop: true,
  closeCapture: () => ipcRenderer.send('capture:close'),
  flushed: () => ipcRenderer.send('flushed'),
  reveal: (p) => ipcRenderer.send('reveal', String(p)),
  getLoginItem: () => ipcRenderer.sendSync('login-item:get'),
  setLoginItem: (value) => ipcRenderer.send('login-item:set', Boolean(value)),
  savePdf: (name) => ipcRenderer.invoke('pdf:save', String(name)),
  touchIdState: () => ipcRenderer.invoke('touchid:state'),
  touchIdEnable: (passphrase) => ipcRenderer.invoke('touchid:enable', String(passphrase)),
  touchIdDisable: () => ipcRenderer.invoke('touchid:disable'),
  touchIdUnlock: () => ipcRenderer.invoke('touchid:unlock'),
  onCommand: (fn) => ipcRenderer.on('haven-command', (_event, cmd, arg) => fn(cmd, arg)),
});
