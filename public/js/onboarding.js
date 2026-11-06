// Lock screen (create / unlock vault) and the first-run wizard where the user shapes their workspace.

import { h, toast } from './util.js';
import { api } from './api.js';
import { store } from './store.js';
import { TEMPLATES, MODULES, AREAS, ACCENTS, defaultSettings, ensureInbox, createFoldersFromTemplate, newItem } from './model.js';
import { getModels, pickModel } from './llm.js';
import { applyAppearance } from './settings.js';

export function renderLockScreen({ exists, onUnlocked }) {
  const pass = h('input', { class: 'input', type: 'password', placeholder: 'Passphrase', autocomplete: exists ? 'current-password' : 'new-password' });
  const pass2 = !exists && h('input', { class: 'input', type: 'password', placeholder: 'Repeat passphrase', autocomplete: 'new-password' });
  const error = h('div', { class: 'error-text' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, exists ? 'Unlock' : 'Create my vault');

  const form = h('form', { class: 'lock-form', onsubmit: async (e) => {
    e.preventDefault();
    error.textContent = '';
    if (!exists) {
      if (pass.value.length < 8) return (error.textContent = 'Use at least 8 characters. A short sentence works great.');
      if (pass.value !== pass2.value) return (error.textContent = 'The passphrases do not match.');
    }
    btn.disabled = true;
    btn.textContent = exists ? 'Unlocking…' : 'Creating…';
    try {
      await api(exists ? '/api/unlock' : '/api/setup', { method: 'POST', body: { passphrase: pass.value } });
      pass.value = '';
      if (pass2) pass2.value = '';
      onUnlocked();
    } catch (err) {
      error.textContent = err.message;
      btn.disabled = false;
      btn.textContent = exists ? 'Unlock' : 'Create my vault';
      pass.select();
    }
  } },
  h('div', { class: 'lock-logo' }, h('img', { src: '/icon.svg', alt: '' })),
  h('h1', {}, exists ? 'Welcome back' : 'Welcome to Haven'),
  h('p', { class: 'muted' }, exists
    ? 'Your vault is locked. Enter your passphrase to decrypt it.'
    : 'Your private space for notes, tasks, drawings, photos and documents. Everything stays on this computer, encrypted with a passphrase only you know.'),
  pass, pass2, error, btn,
  !exists && h('p', { class: 'muted small' }, '⚠️ There is no password reset. If you forget it, your data cannot be recovered. Store it in your password manager.'));

  // Passphrase unlock stays available whatever happens here.
  const desktop = window.havenDesktop;
  if (exists && desktop?.touchIdState) {
    desktop.touchIdState().then(({ supported, enrolled }) => {
      if (!supported || !enrolled) return;
      const touch = h('button', { class: 'btn wide', type: 'button', onclick: async () => {
        error.textContent = '';
        touch.disabled = true;
        const result = await desktop.touchIdUnlock();
        touch.disabled = false;
        if (result.ok) onUnlocked();
        else if (result.error) error.textContent = result.error;
      } }, 'Unlock with Touch ID');
      btn.after(touch);
    }).catch(() => {});
  }

  setTimeout(() => { if (!form.contains(document.activeElement)) pass.focus(); }, 50);
  return h('div', { class: 'lock-screen' }, form);
}

// ---- wizard -----------------------------------------------------------------------------

export function renderWizard({ onDone }) {
  const settings = defaultSettings();
  const draft = { template: 'worklife', folders: structuredClone(TEMPLATES.worklife.folders) };
  let step = 0;
  const root = h('div', { class: 'wizard' });

  const steps = [
    { title: 'How do you like to organise?', render: stepTemplate },
    { title: 'Make it yours', render: stepFolders },
    { title: 'What should Haven do for you?', render: stepModules },
    { title: 'Look, feel & assistant', render: stepLook },
  ];

  function render() {
    const s = steps[step];
    root.replaceChildren(h('div', { class: 'wizard-card' },
      h('div', { class: 'wizard-steps' }, steps.map((_, i) => h('span', { class: `dot${i === step ? ' active' : i < step ? ' done' : ''}` }))),
      h('h1', {}, s.title),
      s.render(),
      h('div', { class: 'wizard-nav' },
        step > 0 ? h('button', { class: 'btn', onclick: () => { step--; render(); } }, '← Back') : h('span'),
        step < steps.length - 1
          ? h('button', { class: 'btn primary', onclick: () => { step++; render(); } }, 'Continue →')
          : h('button', { class: 'btn primary', onclick: finish }, 'Start using Haven ✨'))));
  }

  function stepTemplate() {
    return h('div', {},
      h('p', { class: 'muted' }, 'Pick a starting structure. You can rename, add or remove anything on the next step and at any time later.'),
      h('div', { class: 'template-grid' }, Object.entries(TEMPLATES).map(([key, t]) => h('button', {
        class: `template-card${draft.template === key ? ' active' : ''}`,
        onclick: () => { draft.template = key; draft.folders = structuredClone(t.folders); render(); },
      }, h('div', { class: 'template-name' }, t.name), h('div', { class: 'muted small' }, t.desc),
      h('div', { class: 'template-preview' }, h('div', {}, '📥 Inbox'), t.folders.map((f) => h('div', {}, `${f.icon} ${f.name}`,
        f.children?.length ? h('div', { class: 'template-children' }, f.children.map((c) => `${c.icon} ${c.name}`).join(' · ')) : null)))))));
  }

  function stepFolders() {
    const tree = h('div', { class: 'folder-tree-editor' });
    const renderTree = () => {
      tree.replaceChildren(
        h('div', { class: 'fte-row fixed' }, h('span', { class: 'fte-emoji' }, '📥'), h('span', {}, 'Inbox'), h('span', { class: 'muted small' }, 'always there: new things land here first')),
        ...draft.folders.map((f, i) => folderRow(f, draft.folders, i, 0)),
        h('button', { class: 'btn small', onclick: () => { draft.folders.push({ name: 'New folder', icon: '📁', children: [] }); renderTree(); } }, '+ Add folder'));
    };
    const folderRow = (f, list, index, depth) => {
      const emoji = h('input', { class: 'fte-emoji-input', value: f.icon, maxLength: 4, title: 'Icon (emoji)', oninput: (e) => { f.icon = e.target.value; } });
      const name = h('input', { class: 'input small grow', value: f.name, oninput: (e) => { f.name = e.target.value; } });
      const area = h('select', { class: 'select small', title: 'Life area', onchange: (e) => { f.area = e.target.value || null; } },
        h('option', { value: '' }, 'No area'), Object.entries(AREAS).map(([k, a]) => h('option', { value: k, selected: f.area === k }, `${a.icon} ${a.label}`)));
      return h('div', { class: 'fte-node', style: { marginLeft: `${depth * 24}px` } },
        h('div', { class: 'fte-row' }, emoji, name, area,
          depth < 2 && h('button', { class: 'icon-btn small', title: 'Add subfolder', onclick: () => { (f.children ??= []).push({ name: 'New subfolder', icon: '📁', area: f.area }); renderTree(); } }, '+'),
          h('button', { class: 'icon-btn small', title: 'Remove', onclick: () => { list.splice(index, 1); renderTree(); } }, '×')),
        ...(f.children ?? []).map((c, ci) => folderRow(c, f.children, ci, depth + 1)));
    };
    renderTree();
    return h('div', {}, h('p', { class: 'muted' }, 'Rename folders, pick icons, nest them, and tag each with a life area (Work, Leisure, Personal) so to-dos and notes can be filtered that way.'), tree);
  }

  function stepModules() {
    return h('div', {},
      h('p', { class: 'muted' }, 'Turn on what you need. Hidden modules keep their data; you can switch them back on in Settings.'),
      h('div', { class: 'module-grid' }, Object.entries(MODULES).map(([key, m]) => {
        const input = h('input', { type: 'checkbox', checked: settings.modules[key], onchange: (e) => { settings.modules[key] = e.target.checked; card.classList.toggle('active', e.target.checked); } });
        const card = h('label', { class: `module-card${settings.modules[key] ? ' active' : ''}` }, input,
          h('div', { class: 'module-icon' }, m.icon), h('div', {}, h('div', { class: 'module-name' }, m.label), h('div', { class: 'muted small' }, m.desc)));
        return card;
      })));
  }

  function stepLook() {
    const aiSlot = h('div', { class: 'ai-detect muted' }, 'Looking for local AI models…');
    getModels(true).then(async ({ available, models }) => {
      if (!available) {
        aiSlot.replaceChildren('Ollama is not running right now. Haven works fine without it; start ', h('code', {}, 'ollama serve'), ' any time to enable the assistant.');
        return;
      }
      const best = await pickModel();
      settings.ai.model = settings.ai.model || best;
      const vision = models.find((m) => m.capabilities.includes('vision'))?.name ?? '';
      settings.ai.visionModel = settings.ai.visionModel || vision;
      aiSlot.replaceChildren(h('div', { class: 'ok-text' }, `✓ Found ${models.length} local models.`),
        h('label', { class: 'inline-field' }, h('span', {}, 'Assistant model'),
          h('select', { class: 'select small', onchange: (e) => { settings.ai.model = e.target.value; } },
            models.filter((m) => m.capabilities.includes('completion')).map((m) => h('option', { value: m.name, selected: m.name === settings.ai.model }, `${m.name} · ${m.params ?? ''}`)))));
    });
    return h('div', { class: 'stack' },
      h('div', { class: 'field' }, h('label', {}, 'Theme'), h('div', { class: 'seg' }, ['system', 'light', 'dark'].map((t) =>
        h('button', { class: `seg-btn${settings.appearance.theme === t ? ' active' : ''}`, onclick: (e) => {
          settings.appearance.theme = t;
          e.currentTarget.parentElement.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === e.currentTarget));
          applyAppearance(settings);
        } }, t[0].toUpperCase() + t.slice(1))))),
      h('div', { class: 'field' }, h('label', {}, 'Accent colour'), h('div', { class: 'swatches' }, ACCENTS.map((c) =>
        h('button', { class: `swatch big${settings.appearance.accent === c ? ' active' : ''}`, style: { background: c }, onclick: (e) => {
          settings.appearance.accent = c;
          e.currentTarget.parentElement.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('active', b === e.currentTarget));
          applyAppearance(settings);
        } })))),
      h('div', { class: 'field' }, h('label', {}, 'Auto-lock after inactivity'), h('select', { class: 'select small', onchange: (e) => { settings.security.autoLockMinutes = Number(e.target.value); } },
        [[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [240, '4 hours'], [0, 'Never']].map(([v, l]) => h('option', { value: v, selected: settings.security.autoLockMinutes === v }, l)))),
      settings.modules.ai && h('div', { class: 'field' }, h('label', {}, 'Local AI (Ollama)'), aiSlot));
  }

  async function finish() {
    settings.template = draft.template;
    settings.setupDone = true;
    await store.saveNow(settings);
    ensureInbox();
    createFoldersFromTemplate(cleanFolders(draft.folders));
    store.save(newItem('note', { folderId: 'inbox', title: 'Welcome to Haven 👋', body: WELCOME, pinned: true }), { immediate: true });
    await store.flush();
    toast('Your space is ready');
    onDone();
  }

  render();
  return root;
}

function cleanFolders(list) {
  return list.filter((f) => f.name?.trim()).map((f) => ({ ...f, name: f.name.trim(), icon: f.icon?.trim() || '📁', children: cleanFolders(f.children ?? []) }));
}

const WELCOME = `Everything here is **encrypted on your disk** and never leaves this computer.

### Quick tips
- **Paste a link** into a note: it becomes a titled Markdown link with a preview card.
- **Paste or drop images & files** into a note, a folder, or the Gallery.
- **Drag cards** onto folders in the sidebar to move them. Right-click a card for more.
- Click **✏️** in the editor toolbar to sketch or handwrite inside a note.
- Start a Home capture with \`[]\` to add a quick task.
- **✨ AI** on any item: summarise, organise meeting notes, extract to-dos, suggest tags or a folder. All local via Ollama.
- **⌘⇧V (smart paste)** lets the AI sort pasted text into a note's sections or split it into new items.
- \`⌘K\` jumps to search, \`⌘J\` opens the assistant, \`⌘⇧L\` locks the vault.

Feel free to delete this note.`;
