# Haven

A private, local-first workspace for notes, to-dos, meeting notes, drawings & handwriting, links, photos, memories and documents, with a local AI assistant.
Everything is encrypted on your disk and nothing leaves your computer.

## Run it

**Mac app (recommended)**: `~/Applications/Haven.app`. Open it from Spotlight/Launchpad like any app.

```bash
cd haven
npm install            # first time only
npm run install-app    # (re)build and install ~/Applications/Haven.app
npm run app            # run the desktop app from source (development)
npm start              # or: browser version at http://localhost:4747
npm test               # run the test suite
npm run lint           # check the code with ESLint
```

Requires Node.js 20 or newer. [Ollama](https://ollama.com) is optional and powers the AI features.

The desktop app and the browser version share **the same vault** (`~/Library/Application Support/Haven/vault`).
Only one runs the server at a time; if one is already running, the other just connects to it.

### Desktop app extras
- **Menu bar icon** (house): Quick Capture, New Note, To-dos, Lock, Quit.
- **⌃⌥Space from any app** opens a floating **Quick Capture** box. Type a thought, paste a link or an image, or write `[] call mum fri !` for a task, then press Enter. Focus goes back to the app you were in.
- Closing the window keeps Haven running in the menu bar. ⌘Q quits and locks the vault.
- Native menus: ⌘N new note, ⌘⇧T to-do list, ⌘⇧M meeting notes, ⌘1–4 jump to Home / To-dos / Gallery / Inbox, ⌘, settings.
- Optional **Open at login** (Settings → Desktop app) starts Haven quietly in the menu bar.
- Optional **Unlock with Touch ID** (Settings → Desktop app) adds a button to the lock screen. Your passphrase keeps working. Not available while the browser version's server is running, because the app then only connects to it.

## First launch

1. **Create a passphrase.** It encrypts your vault and **cannot be recovered**, so keep it in a password manager.
2. **Pick a structure** (Work & Life, PARA, Life areas, Simple or Blank), then **customise it**: rename, nest, choose icons and mark folders as Work / Leisure / Personal.
3. **Choose modules**, then a **theme, auto-lock timeout and AI model**.

All of this can be changed later in ⚙️ Settings. Folders can be reorganised at any time by dragging them in the sidebar.

## Features

| | |
|---|---|
| ⌘K **Command palette** | Jump to any note, folder or action. Results include notes that match **by meaning**, not just by words. |
| 📝 **Notes** | Markdown with live preview, and **the preview is editable**: type, format and tick tasks right in it, and only the parts you edit are rewritten. **Paste a URL** and it becomes `[Page title](url)` with a preview card. Paste or drop images and files; rich text from Docs/Word/web is converted to Markdown. **Checkboxes in the preview are clickable.** |
| ✅ **To-dos** | Type naturally: `Call mum fri !`, `Pay rent by 1 dec`, `Review PR tomorrow !low`, `Book dentist next week`, and the date and priority are picked up as you type. Drag to reorder, undo deletes. The combined view groups tasks into Overdue, Today, Next 7 days and Later, filterable by Work / Leisure / Personal. |
| 🗓️ **Meeting notes** | Template with date and participants. ✨ **Organise meeting notes** structures raw notes, and **Extract action items** turns them into a to-do list with dates. |
| ✏️ **Drawings & handwriting** | Pressure-sensitive pen (Apple Pencil, tablet), highlighter, stroke eraser, paper styles, undo/redo and a palm-rejection "pen only" mode. Also available inside notes. |
| 🔗 **Links** | Title, description and image are fetched once and stored locally. Each card has **Open ↗** to go straight to the page. The Links page also lists **every link written in your notes**, meetings, to-dos and other items, with its page title, the items it appears in, and a filter. Includes "Copy as Markdown". In notes, a link written as a bare address shows its **page title** next to it, and every link shows its address on hover. |
| 🖼️ **Gallery & 💭 Memories** | Photos by month, a lightbox, and a memories timeline with place and mood. ✨ **Describe photo** makes images searchable by what's in them. |
| 📄 **Documents** | Inline preview of PDF, images, audio, video and text files, plus notes on each document. |
| 📋 **Templates** | Save comments, e-mails and messages you reuse. Put anything that changes in `{{double braces}}`; **Use** asks for those values, shows the result and copies it (e-mails can also open in your mail app). ⌘K finds a template and goes straight to filling it in. ✨ **Generate with AI** drafts a new one from a description, or improves an existing one, and you review it before it is saved. |
| ✨ **Assistant** (⌘J) | Local chat that searches your vault (by keyword **and** meaning) to answer questions. It can summarise, tidy, extract tasks, suggest tags/folders and **auto-file your Inbox**, but only after you approve. |
| 🔎 **Search by meaning** | Uses local embeddings (`nomic-embed-text`). Search shows exact matches plus a "Related by meaning" section, and every item shows **Related** items. The index updates automatically. |
| 📁 **Organising** | Nested folders with emoji and life areas, drag & drop, right-click menus, pins and a Trash with restore. **Multi-select:** hover a card and tick ✓ (or ⇧/⌘-click), then Move / Area / Tag / Pin / Trash in bulk. |
| 🪄 **Smart paste** (⌘⇧V) | Paste anything messy (e-mail, chat log, transcript, brain dump) and the local AI handles it. **In a note:** *Sort into sections* puts each piece under the heading where it belongs (e.g. meeting notes → Notes / Decisions / Action items with due dates); *Clean up & insert* reformats it as tidy Markdown at the cursor. **In a to-do list:** *Add as tasks* with dates and priorities. **Anywhere else:** *Split into new items* creates separate notes, to-do lists and links, each filed in a suitable folder. After a long normal paste, a toast offers to do this. You always review first (pieces can be edited or moved), Undo is available, and a check warns if links, numbers or e-mails went missing. |
| 🔀 **Rearrange sections** | ✨ AI → *Rearrange content between sections* moves a note's blocks to the headings where they belong. It only reorders: your text is never reworded or dropped. |
| 🔐 **Encrypted backup** | Settings → Storage & backup → *Create backup* writes everything (items, folders, settings, photos, files) into one `.havenbackup` file in Downloads, protected by its own passphrase. *Restore…* verifies the whole file first, shows what it contains, then **merges** it (newest edit wins, your settings stay) or **replaces** this vault. |
| 📤 **Export a note** | ⋯ → *Export or copy…* on a note, right-click on a card, or tick several cards and press *Export*. **Copy to clipboard** pastes with formatting into mail and documents, or use **Copy as Markdown**. **Save as PDF, Word (.docx), plain text or Markdown**. Several items become one document, with each starting on a new page in PDF and Word. PDF and Word include images; the clipboard, text and Markdown show a placeholder instead. Exported files are not encrypted. |
| 📤 **Export everything** | Settings → Export everything writes a readable Markdown + attachments copy (mirroring your folders) to Downloads. |

**Shortcuts:** `⌘K` palette · `/` search · `n` new note · `⌘J` assistant · `⌘⇧V` smart paste · `⌘⇧X` strikethrough · `⌘\` hide sidebar · `⌘⇧L` lock · `?` all shortcuts.

## Security model

- Decrypted attachments are sent with `no-store`, so the browser never writes them to its disk cache. Locking also clears decrypted content from the page, including assistant chats.
- The server binds to **127.0.0.1** only. It checks the Host header (blocks DNS rebinding), requires a custom header plus an origin check on writes (blocks CSRF), and sends a strict CSP.
- Every item, attachment, link-preview cache and **search embedding** is encrypted with **AES-256-GCM**. The data key is wrapped by a key derived from your passphrase with **scrypt**. File names are random IDs.
- The key exists **only in memory**. It is wiped on lock, after the auto-lock timeout (default 30 min) and on quit. Failed unlock attempts are rate-limited.
- **Touch ID is off by default and is a trade-off.** The passphrase is never stored. Turning it on (which needs the passphrase) adds a copy of the data key to `vault.json`, wrapped by a random device key that is encrypted by the macOS Keychain and stored outside the vault folder, so copies of the folder cannot use it. The Touch ID prompt itself is a check made by the app, not part of the encryption, so with this on the vault is protected by your macOS account and Keychain as well as your passphrase. Neither key ever reaches a web page or an HTTP route. Changing the passphrase turns Touch ID off.
- Uploaded HTML/SVG can never run scripts (they are sandboxed or forced to download).
- Desktop app: sandboxed renderer with no Node access and a minimal explicit bridge. Only clipboard and fullscreen permissions are granted. External links open in your browser, never inside the app.
- **AI** traffic only goes to Ollama on `localhost`. **Link previews** are the only feature that touches the internet: when a link is pasted, saved or shown in a note, the server fetches that page (results are cached for 7 days). Previews only reach public addresses, never `localhost` or your local network, so intranet links stay plain links.

## Backup

**Moving to another computer:** Settings → *Create backup* on the old Mac, copy the `.havenbackup` file over (AirDrop, USB, cloud: it's encrypted), then on the new Mac create a vault and use *Restore…*.
The backup uses AES-256-GCM with a scrypt-derived key from the backup passphrase. Every record is bound to the file header, its position and the end marker, so a modified, reordered or truncated file is rejected before anything is imported.

You can also copy `~/Library/Application Support/Haven/vault` anywhere (an external drive or the cloud is fine, since it's encrypted). Or use **Export** for a plain Markdown copy.
Overrides: `HAVEN_VAULT=/path`, `HAVEN_PORT=4747`.

## AI models (Ollama)

Chat uses your chosen model (default: the best one installed). Photo descriptions need a vision model (e.g. `qwen3.6`, `llava`). Search by meaning needs `nomic-embed-text` (`ollama pull nomic-embed-text`).
If Ollama isn't running, everything else works normally.

## Project layout

```
server/   server.js (HTTP API), vault.js (encrypted storage), crypto.js, backup.js (encrypted backup file), semantic.js (embeddings), preview.js, export.js
public/   index.html, styles.css, js/ (plain ES modules, no build step; llm.js talks to the model, smartpaste.js + sections.js for smart paste)
desktop/  main.js (Electron shell, tray, shortcut), preload.cjs, build.mjs, assets/
test/     node:test suites for the vault, backups, server security, link previews and smart-paste logic
```

## License

[MIT](LICENSE)
