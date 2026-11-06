// Settings page and appearance handling.

import { h, toast, fmtBytes, modal, confirmDialog } from './util.js';
import { api } from './api.js';
import { store } from './store.js';
import { MODULES, TEMPLATES, ACCENTS, createFoldersFromTemplate } from './model.js';
import { getModels } from './llm.js';

function enableTouchId(done) {
  const pass = h('input', { class: 'input', type: 'password', placeholder: 'Vault passphrase', autocomplete: 'current-password' });
  const error = h('div', { class: 'error-text' });
  modal({
    title: 'Turn on Touch ID?',
    body: h('div', { class: 'stack' },
      h('p', {}, 'Your passphrase is not stored. Instead, a key that can open this vault is kept in your macOS Keychain on this Mac.'),
      h('p', { class: 'muted small' }, 'Convenient, but weaker than a passphrase alone: the vault can then also be opened through your Mac account, so someone who knows your macOS password could get in. Keep the passphrase too, because it is still the only way in on another computer. Changing it turns Touch ID off.'),
      h('div', { class: 'field' }, pass), error),
    actions: [{ label: 'Cancel' }, { label: 'Turn on', primary: true, onClick: async (close) => {
      error.textContent = '';
      const result = await window.havenDesktop.touchIdEnable(pass.value);
      if (result.ok) {
        pass.value = '';
        toast('Touch ID is on');
        close();
      } else if (result.error) error.textContent = result.error;
    } }],
    onClose: done,
  });
}

export function applyAppearance(settings = store.settings) {
  const a = settings?.appearance ?? {};
  const root = document.documentElement;
  if (a.theme && a.theme !== 'system') root.dataset.theme = a.theme;
  else delete root.dataset.theme;
  root.style.setProperty('--accent', a.accent || ACCENTS[0]);
}

export async function exportAll() {
  toast('Exporting…');
  try {
    await store.flush();
    const { path, count } = await api('/api/export', { method: 'POST' });
    const desktop = window.havenDesktop;
    toast(`Exported ${count} items to ${path.replace(/^\/Users\/[^/]+/, '~')}`, {
      timeout: 8000,
      ...(desktop ? { action: 'Show in Finder', onAction: () => desktop.reveal(path) } : {}),
    });
  } catch (err) {
    toast(`Export failed: ${err.message}`, { error: true });
  }
}

// ---- encrypted backup ----------------------------------------------------------------------

const passField = (placeholder, autocomplete = 'new-password') => h('input', { class: 'input', type: 'password', placeholder, autocomplete });

export function backupDialog() {
  const pass = passField('Backup passphrase (at least 8 characters)');
  const pass2 = passField('Repeat passphrase');
  const status = h('p', { class: 'muted small' });
  modal({
    title: '🔐 Create encrypted backup',
    body: h('div', { class: 'stack' },
      h('p', {}, 'Saves everything (notes, to-dos, folders, settings, photos and files) into a single encrypted ',
        h('code', {}, '.havenbackup'), ' file in your Downloads folder. Use it to move Haven to another computer or keep an offline copy.'),
      h('p', { class: 'muted small' }, 'Choose a passphrase for this backup. It can differ from your vault passphrase. Without it, the backup cannot be opened, so store it in your password manager.'),
      pass, pass2, status),
    actions: [{ label: 'Cancel' }, {
      label: 'Create backup', primary: true, onClick: async (close) => {
        if (pass.value.length < 8) return toast('Passphrase must be at least 8 characters', { error: true });
        if (pass.value !== pass2.value) return toast('Passphrases do not match', { error: true });
        status.textContent = 'Encrypting… this can take a while for large photo libraries.';
        try {
          await store.flush();
          const r = await api('/api/backup/export', { method: 'POST', body: { passphrase: pass.value } });
          close();
          const desktop = window.havenDesktop;
          if (r.missingBlobs) toast(`${r.missingBlobs} attachment(s) could not be read and are not in the backup`, { error: true, timeout: 10000 });
          toast(`Backup saved: ${r.items} items, ${r.blobs} attachments, ${fmtBytes(r.size)} → ${r.path.replace(/^\/Users\/[^/]+/, '~')}`, {
            timeout: 10000,
            ...(desktop ? { action: 'Show in Finder', onAction: () => desktop.reveal(r.path) } : {}),
          });
        } catch (err) {
          status.textContent = '';
          toast(`Backup failed: ${err.message}`, { error: true });
        }
      },
    }],
  });
}

export function restoreDialog() {
  const fileInput = h('input', { type: 'file', accept: '.havenbackup', class: 'input' });
  const pass = passField('Backup passphrase', 'current-password');
  const status = h('p', { class: 'muted small' });
  const m = modal({
    title: '📥 Restore from backup',
    body: h('div', { class: 'stack' },
      h('p', {}, 'Choose a ', h('code', {}, '.havenbackup'), ' file and enter its passphrase. You will see what it contains before anything changes.'),
      fileInput, pass, status),
    actions: [{ label: 'Cancel' }, {
      label: 'Check backup', primary: true, onClick: async () => {
        const file = fileInput.files[0];
        if (!file) return toast('Choose a backup file first', { error: true });
        if (!pass.value) return toast('Enter the backup passphrase', { error: true });
        status.textContent = `Uploading and verifying ${fmtBytes(file.size)}…`;
        try {
          const { token } = await api('/api/backup/upload', { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } });
          const info = await api('/api/backup/inspect', { method: 'POST', body: { token, passphrase: pass.value } });
          m.close();
          confirmRestore(info, pass.value);
        } catch (err) {
          status.textContent = '';
          toast(err.message, { error: true });
        }
      },
    }],
  });
}

function confirmRestore(info, passphrase) {
  let mode = 'merge';
  const choice = (value, title, desc) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: 'restore-mode', value, checked: value === mode, onchange: () => { mode = value; } }),
    h('div', {}, h('b', {}, title), h('div', { class: 'muted small' }, desc)));
  const stat = (n, label) => h('div', { class: 'stat' }, h('div', { class: 'stat-n' }, n), h('div', { class: 'muted small' }, label));
  modal({
    title: '✓ Backup verified',
    wide: true,
    body: h('div', { class: 'stack' },
      h('p', {}, `Created ${new Date(info.created).toLocaleString()}. The file is intact and the passphrase is correct.`),
      h('div', { class: 'stat-row' }, stat(info.items, 'items'), stat(info.folders, 'folders'), stat(info.blobs, 'attachments'),
        stat(info.newItems, 'new here'), stat(info.changedItems, 'newer in backup'), stat(info.newerHere, 'newer here')),
      choice('merge', 'Merge into this vault (recommended)', 'Adds what is missing. If an item exists in both, the most recently edited version is kept. Your settings stay as they are.'),
      choice('replace', 'Replace this vault', `Makes this vault an exact copy of the backup, including its settings.${info.onlyHere ? ` ${info.onlyHere} item(s) that exist only here will be deleted.` : ''}`)),
    actions: [{ label: 'Cancel' }, {
      label: 'Restore', primary: true, onClick: async (close) => {
        if (mode === 'replace' && info.onlyHere && !await confirmDialog(`${info.onlyHere} item(s) that are not in the backup will be permanently deleted. Continue?`, { confirmLabel: 'Replace vault', danger: true })) return;
        close();
        toast('Restoring…');
        try {
          await store.flush();
          const r = await api('/api/backup/import', { method: 'POST', body: { token: info.token, passphrase, mode } });
          await store.load();
          applyAppearance();
          const parts = [`${r.added} added`, `${r.updated} updated`, r.removed && `${r.removed} removed`, r.keptNewer && `${r.keptNewer} kept (newer here)`, r.unchanged && `${r.unchanged} already up to date`];
          toast(`Restored: ${parts.filter(Boolean).join(', ')}`, { timeout: 8000 });
        } catch (err) {
          toast(`Restore failed: ${err.message}`, { error: true });
        }
      },
    }],
  });
}

function indexStatus(el) {
  api('/api/search/status').then((st) => {
    if (!st.model) {
      el.replaceChildren(h('span', { class: 'muted small' }, 'No embedding model found. Run '), h('code', {}, 'ollama pull nomic-embed-text'), h('span', { class: 'muted small' }, ' to enable search by meaning.'));
      return;
    }
    const pct = st.total ? Math.round((st.indexed / st.total) * 100) : 100;
    el.replaceChildren(
      h('span', { class: st.error ? 'error-text small' : 'small' }, st.error ? `⚠ ${st.error}` : `${st.indexed} of ${st.total} items indexed (${pct}%) with ${st.model}${st.running || st.pending ? ' · indexing…' : ''}`),
      h('button', { class: 'btn small', onclick: async () => { await api('/api/search/reindex', { method: 'POST' }); toast('Rebuilding index in the background'); setTimeout(() => indexStatus(el), 1500); } }, 'Rebuild'));
    if (st.running || st.pending) setTimeout(() => el.isConnected && indexStatus(el), 2000);
  }).catch(() => {});
}

export function renderSettings({ lock }) {
  const s = store.settings;
  const save = () => { store.save(s); applyAppearance(s); };

  const section = (title, desc, ...content) => h('section', { class: 'card settings-section' }, h('h3', {}, title), desc && h('p', { class: 'muted small' }, desc), ...content);
  const row = (label, control, hint) => h('div', { class: 'settings-row' }, h('div', {}, h('div', {}, label), hint && h('div', { class: 'muted small' }, hint)), control);

  // Organisation
  const modules = h('div', { class: 'module-grid compact' }, Object.entries(MODULES).map(([key, m]) => h('label', { class: `module-card${s.modules[key] !== false ? ' active' : ''}` },
    h('input', { type: 'checkbox', checked: s.modules[key] !== false, onchange: (e) => { s.modules[key] = e.target.checked; e.target.parentElement.classList.toggle('active', e.target.checked); save(); } }),
    h('div', { class: 'module-icon' }, m.icon), h('div', {}, h('div', { class: 'module-name' }, m.label)))));
  const templateSelect = h('select', { class: 'select small' }, Object.entries(TEMPLATES).filter(([k]) => k !== 'blank').map(([k, t]) => h('option', { value: k }, t.name)));

  // AI
  const aiSlot = h('div', { class: 'muted' }, 'Checking…');
  getModels(true).then(({ available, models, error }) => {
    if (!available) { aiSlot.replaceChildren(error || 'Ollama not reachable.'); return; }
    const opts = (filter, selected) => [h('option', { value: '' }, 'Automatic'), ...models.filter(filter).map((m) => h('option', { value: m.name, selected: m.name === selected }, `${m.name} · ${m.params ?? ''}`))];
    aiSlot.replaceChildren(
      row('Assistant model', h('select', { class: 'select small', onchange: (e) => { s.ai.model = e.target.value; save(); } }, opts((m) => m.capabilities.includes('completion'), s.ai.model)), 'Used for chat, summaries and organising'),
      row('Vision model', h('select', { class: 'select small', onchange: (e) => { s.ai.visionModel = e.target.value; save(); } }, opts((m) => m.capabilities.includes('vision'), s.ai.visionModel)), 'Used to describe photos so you can search them'),
      row('Search-by-meaning model', h('select', { class: 'select small', onchange: (e) => { s.ai.embedModel = e.target.value; save(); } }, opts((m) => m.capabilities.includes('embedding'), s.ai.embedModel)), 'Finds related notes even when the words differ'),
      row('Meaning index', (() => { const el = h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Checking…')); indexStatus(el); return el; })()),
      h('p', { class: 'ok-text small' }, `✓ Connected to Ollama, ${models.length} models available.`));
  });

  // Security
  const cur = h('input', { class: 'input small', type: 'password', placeholder: 'Current passphrase', autocomplete: 'current-password' });
  const next = h('input', { class: 'input small', type: 'password', placeholder: 'New passphrase', autocomplete: 'new-password' });
  const next2 = h('input', { class: 'input small', type: 'password', placeholder: 'Repeat new passphrase', autocomplete: 'new-password' });

  // Touch ID (desktop app only)
  const desktop = window.havenDesktop;
  const touchIdSlot = h('div');
  let touchIdEnrolled = false;
  async function showTouchId() {
    if (!desktop?.touchIdState) return;
    const { supported, enrolled, sharedServer } = await desktop.touchIdState();
    touchIdEnrolled = enrolled;
    if (!supported && !enrolled && !sharedServer) return touchIdSlot.replaceChildren();
    touchIdSlot.replaceChildren(row('Unlock with Touch ID', h('input', {
      type: 'checkbox', checked: enrolled, disabled: !supported && !enrolled,
      onchange: async (e) => {
        if (e.target.checked) return enableTouchId(showTouchId);
        const result = await desktop.touchIdDisable();
        if (!result.ok) toast(result.error, { error: true });
        showTouchId();
      },
    }), sharedServer ? 'Not available while the browser version (npm start) is running. Stop it and reopen Haven.' : 'Your passphrase always works too'));
  }
  showTouchId().catch(() => {});

  // Storage
  const storage = h('div', { class: 'muted' }, 'Loading…');
  api('/api/info').then((info) => storage.replaceChildren(
    row('Vault location', h('code', { class: 'path' }, info.path)),
    row('Stored', h('span', {}, `${store.items().length} items · ${store.folders().length} folders · ${info.blobs} attachments · ${fmtBytes(info.bytes)}`)),
    row('Encrypted backup', h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: backupDialog }, '🔐 Create backup'),
      h('button', { class: 'btn small', onclick: restoreDialog }, '📥 Restore…')),
    'One encrypted file with everything, protected by its own passphrase. Use it to move to another computer or keep an offline copy.'),
    h('p', { class: 'muted small' }, 'You can also copy the vault folder itself anywhere (external drive, cloud). It is fully encrypted and opens with your vault passphrase.'),
    row('Export to Markdown', h('button', { class: 'btn small', onclick: exportAll }, '📤 Export everything'), 'Writes a readable, unencrypted copy (Markdown + attachments) to your Downloads folder')));

  return {
    el: h('div', { class: 'page settings' },
      h('header', { class: 'page-head' }, h('h1', {}, '⚙️ Settings')),
      section('Organisation', 'Choose which parts of Haven are visible. Turning a module off only hides it.', modules,
        row('Add folders from a template', h('div', { class: 'row' }, templateSelect, h('button', { class: 'btn small', onclick: async () => {
          const t = TEMPLATES[templateSelect.value];
          if (!await confirmDialog(`Add the “${t.name}” folders next to your existing ones? Nothing is removed.`, { confirmLabel: 'Add folders' })) return;
          createFoldersFromTemplate(t.folders);
          toast('Folders added');
        } }, 'Add')), 'Your existing folders stay as they are')),
      section('Appearance', null,
        row('Theme', h('div', { class: 'seg' }, ['system', 'light', 'dark'].map((t) => h('button', { class: `seg-btn${s.appearance.theme === t ? ' active' : ''}`, onclick: (e) => {
          s.appearance.theme = t;
          e.currentTarget.parentElement.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === e.currentTarget));
          save();
        } }, t[0].toUpperCase() + t.slice(1))))),
        row('Accent', h('div', { class: 'swatches' }, ACCENTS.map((c) => h('button', { class: `swatch big${s.appearance.accent === c ? ' active' : ''}`, style: { background: c }, onclick: (e) => {
          s.appearance.accent = c;
          e.currentTarget.parentElement.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('active', b === e.currentTarget));
          save();
        } }))))),
      section('Local AI', 'Haven talks only to Ollama on this computer. No data is sent to the internet.', aiSlot),
      section('Security', 'Data is encrypted with AES-256-GCM. Your passphrase is stretched with scrypt and never stored.',
        row('Auto-lock after', h('select', { class: 'select small', onchange: (e) => { s.security.autoLockMinutes = Number(e.target.value); save(); } },
          [[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [240, '4 hours'], [0, 'Never']].map(([v, l]) => h('option', { value: v, selected: s.security.autoLockMinutes === v }, l)))),
        row('Change passphrase', h('div', { class: 'stack narrow' }, cur, next, next2, h('button', { class: 'btn small', onclick: async () => {
          if (next.value.length < 8) return toast('New passphrase must be at least 8 characters', { error: true });
          if (next.value !== next2.value) return toast('New passphrases do not match', { error: true });
          try {
            await api('/api/passphrase', { method: 'POST', body: { current: cur.value, next: next.value } });
            cur.value = next.value = next2.value = '';
            const hadTouchId = touchIdEnrolled;
            await showTouchId();
            toast(hadTouchId ? 'Passphrase changed. Touch ID was turned off, so turn it on again below if you want it.' : 'Passphrase changed');
          } catch (err) { toast(err.message, { error: true }); }
        } }, 'Change passphrase'))),
        row('Lock now', h('button', { class: 'btn small', onclick: lock }, '🔒 Lock vault'), 'Shortcut: ⌘⇧L')),
      window.havenDesktop && section('Desktop app', null,
        row('Quick capture', h('kbd', {}, '⌃⌥Space'), 'Works from any app; also available from the menu bar icon'),
        row('Open at login', h('input', { type: 'checkbox', checked: window.havenDesktop.getLoginItem?.() ?? false, onchange: (e) => window.havenDesktop.setLoginItem?.(e.target.checked) }), 'Keeps the menu bar icon ready after you restart your Mac'),
        touchIdSlot),
      section('Storage & backup', null, storage)),
  };
}
