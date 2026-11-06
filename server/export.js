// Exports the decrypted vault as a plain folder of Markdown files and attachments,
// mirroring the user's folder structure. Only ever runs when the user asks for it.

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const safe = (s) => String(s || 'Untitled').replace(/[/\\?%*:|"<>\n\r\t]/g, '-').replace(/^\.+/, '').trim().slice(0, 120) || 'Untitled';

export async function exportVault(vault) {
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
  const root = path.join(process.env.HAVEN_EXPORT_DIR || path.join(os.homedir(), 'Downloads'), `Haven export ${stamp}`);
  await fs.mkdir(root, { recursive: true });

  const objects = vault.list();
  const folders = new Map(objects.filter((o) => o.kind === 'folder').map((f) => [f.id, f]));
  const folderPath = (id) => {
    const parts = [];
    for (let f = folders.get(id); f; f = folders.get(f.parentId)) parts.unshift(safe(f.name));
    return parts.length ? path.join(root, ...parts) : path.join(root, 'Inbox');
  };

  let count = 0;
  const used = new Set();
  const unique = (p) => {
    let candidate = p;
    for (let n = 2; used.has(candidate); n++) candidate = p.replace(/(\.[^./]+)?$/, ` ${n}$1`);
    used.add(candidate);
    return candidate;
  };

  for (const item of objects.filter((o) => o.kind === 'item' && !o.trashedAt)) {
    const dir = folderPath(item.folderId);
    await fs.mkdir(dir, { recursive: true });
    const title = item.title || item.caption || item.fileName || item.preview?.title || (item.body ?? '').split('\n')[0] || item.type;

    // Attachments referenced from the body or item fields.
    const attachDir = path.join(dir, 'attachments');
    const blobFiles = new Map();
    const blobIds = new Set(JSON.stringify(item).match(/b_[a-f0-9]{32}/g) ?? []);
    for (const id of blobIds) {
      try {
        const { meta, data } = await vault.getBlob(id);
        await fs.mkdir(attachDir, { recursive: true });
        const file = unique(path.join(attachDir, safe(meta.name || id)));
        await fs.writeFile(file, data);
        blobFiles.set(id, path.relative(dir, file).split(path.sep).join('/'));
      } catch { /* missing blob, skip */ }
    }

    const front = [
      '---', `type: ${item.type}`, item.createdAt && `created: ${new Date(item.createdAt).toISOString()}`, item.updatedAt && `updated: ${new Date(item.updatedAt).toISOString()}`,
      item.date && `date: ${item.date}`, item.area && `area: ${item.area}`, item.category && `category: ${item.category}`, item.subject && `subject: ${JSON.stringify(item.subject)}`, item.url && `url: ${item.url}`, item.place && `place: ${item.place}`,
      item.participants && `participants: ${item.participants}`, item.tags?.length && `tags: [${item.tags.join(', ')}]`, '---', '',
    ].filter(Boolean);
    const fileTitle = String(title).replaceAll('~~', ''); // the markers stay in the Markdown, not the file name
    const lines = [...front, `# ${title}`, ''];
    if (item.preview?.description) lines.push(`> ${item.preview.description}`, '');
    if (item.caption && item.type !== 'photo') lines.push(item.caption, '');
    if (item.blobId && blobFiles.has(item.blobId)) lines.push(item.type === 'photo' ? `![${title}](<${blobFiles.get(item.blobId)}>)` : `[📎 ${item.fileName || 'file'}](<${blobFiles.get(item.blobId)}>)`, '');
    for (const p of item.photos ?? []) if (blobFiles.has(p.blobId)) lines.push(`![](<${blobFiles.get(p.blobId)}>)`);
    if (item.tasks?.length) lines.push(...item.tasks.map((t) => `- [${t.done ? 'x' : ' '}] ${t.text}${t.due ? ` (due ${t.due})` : ''}${t.priority === 'high' ? ' ⚑' : ''}`), '');
    if (item.aiDescription) lines.push(`*AI description:* ${item.aiDescription}`, '');
    lines.push((item.body ?? '').replace(/\/api\/blob\/(b_[a-f0-9]{32})/g, (m, id) => (blobFiles.has(id) ? `<${blobFiles.get(id)}>` : m)));

    await fs.writeFile(unique(path.join(dir, `${safe(fileTitle)}.md`)), lines.join('\n'));
    if (item.type === 'drawing' && item.thumb?.startsWith('data:image/jpeg;base64,')) {
      await fs.writeFile(unique(path.join(dir, `${safe(fileTitle)}.jpg`)), Buffer.from(item.thumb.split(',')[1], 'base64'));
    }
    count++;
  }
  return { path: root, count };
}
