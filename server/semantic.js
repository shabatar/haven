// Semantic (meaning-based) search using a local Ollama embedding model such as nomic-embed-text.
// Vectors are derived from user content, so they are stored as encrypted vault objects like everything else.

import { sha256 } from './crypto.js';

const CHUNK_CHARS = 1800;
const CHUNK_OVERLAP = 200;
const MAX_CHUNKS = 8;
const BATCH_DELAY_MS = 1500;
const MODEL_CACHE_MS = 60_000;

export class SemanticIndex {
  constructor(vault, { ollamaUrl }) {
    this.vault = vault;
    this.ollamaUrl = ollamaUrl;
    this.queue = new Set();
    this.vectors = new Map(); // itemId -> Float32Array[] (unit length)
    this.running = false;
    this.timer = null;
    this.lastError = null;
    this.modelCache = { name: null, at: 0 };
  }

  clear() {
    this.queue.clear();
    this.vectors.clear();
    clearTimeout(this.timer);
  }

  enabled() {
    return this.vault.unlocked && this.vault.get('settings')?.modules?.ai !== false;
  }

  async model() {
    const chosen = this.vault.get('settings')?.ai?.embedModel;
    if (chosen) return chosen;
    if (Date.now() - this.modelCache.at < MODEL_CACHE_MS) return this.modelCache.name;
    let name = null;
    try {
      const res = await fetch(`${this.ollamaUrl()}/api/tags`, { signal: AbortSignal.timeout(3000) });
      const { models = [] } = await res.json();
      const embedders = models.filter((m) => m.capabilities?.includes('embedding') || /embed/i.test(m.name));
      name = (embedders.find((m) => m.name.startsWith('nomic-embed')) ?? embedders[0])?.name ?? null;
    } catch { /* Ollama not running */ }
    this.modelCache = { name, at: Date.now() };
    return name;
  }

  async status() {
    const items = this.#items();
    const indexed = items.filter((i) => this.vault.get(embId(i.id))).length;
    return { model: await this.model(), indexed, total: items.length, pending: this.queue.size, running: this.running, error: this.lastError };
  }

  schedule(id) {
    if (!this.enabled()) return;
    this.queue.add(id);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.#run(), BATCH_DELAY_MS);
  }

  reindexAll({ force = false } = {}) {
    if (!this.enabled()) return;
    if (force) for (const o of this.vault.list()) if (o.kind === 'embedding') o.hash = 'stale';
    for (const item of this.#items()) this.queue.add(item.id);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.#run(), BATCH_DELAY_MS);
  }

  async remove(itemId) {
    this.vectors.delete(itemId);
    if (this.vault.get(embId(itemId))) await this.vault.remove(embId(itemId));
  }

  async search(query, k = 20) {
    const model = await this.model();
    if (!model) throw new Error('No embedding model installed. Run `ollama pull nomic-embed-text`.');
    const [q] = await this.#embed(model, [`search_query: ${query}`]);
    return this.#rank((vecs) => Math.max(...vecs.map((v) => dot(v, q))), k);
  }

  related(itemId, k = 6) {
    const own = this.#vectorsFor(itemId);
    if (!own?.length) return [];
    const centroid = normalize(own.reduce((acc, v) => { v.forEach((x, i) => { acc[i] += x; }); return acc; }, new Float32Array(own[0].length)));
    return this.#rank((vecs) => Math.max(...vecs.map((v) => dot(v, centroid))), k, itemId);
  }

  // ---- internals -----------------------------------------------------------------

  #items() {
    return this.vault.list().filter((o) => o.kind === 'item' && !o.trashedAt);
  }

  #rank(scoreFn, k, excludeId = null) {
    const results = [];
    for (const item of this.#items()) {
      if (item.id === excludeId) continue;
      const vecs = this.#vectorsFor(item.id);
      if (vecs?.length) results.push({ id: item.id, score: scoreFn(vecs) });
    }
    return results.sort((a, b) => b.score - a.score).slice(0, k);
  }

  #vectorsFor(itemId) {
    if (this.vectors.has(itemId)) return this.vectors.get(itemId);
    const emb = this.vault.get(embId(itemId));
    if (!emb) return null;
    const vecs = emb.vectors.map(decode);
    this.vectors.set(itemId, vecs);
    return vecs;
  }

  async #run() {
    if (this.running || !this.enabled()) return;
    const model = await this.model();
    if (!model) return;
    this.running = true;
    try {
      while (this.queue.size && this.vault.unlocked) {
        const [id] = this.queue;
        this.queue.delete(id);
        const item = this.vault.get(id);
        if (!item || item.kind !== 'item') { await this.remove(id); continue; }
        const chunks = chunk(itemText(item));
        const hash = sha256(`${model}\n${chunks.join('\n')}`);
        if (this.vault.get(embId(id))?.hash === hash) continue;
        if (!chunks.length) { await this.remove(id); continue; }
        const vecs = await this.#embed(model, chunks.map((c) => `search_document: ${c}`));
        if (!this.vault.unlocked) break;
        await this.vault.put({ id: embId(id), kind: 'embedding', itemId: id, model, hash, vectors: vecs.map(encode) });
        this.vectors.set(id, vecs);
      }
      this.lastError = null;
    } catch (err) {
      this.lastError = err.message;
      console.warn(`[semantic] indexing paused: ${err.message}`);
    } finally {
      this.running = false;
    }
  }

  async #embed(model, inputs) {
    const res = await fetch(`${this.ollamaUrl()}/api/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: inputs, truncate: true }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`Embedding failed: ${(await res.text()).slice(0, 200)}`);
    const { embeddings } = await res.json();
    return embeddings.map((v) => normalize(Float32Array.from(v)));
  }
}

export const embId = (itemId) => `emb_${itemId}`;

export function itemText(item) {
  const parts = [item.title, item.subject, item.caption, item.place, item.participants, item.preview?.title, item.preview?.description,
    item.aiDescription, item.fileName, (item.tags ?? []).map((t) => `#${t}`).join(' '),
    ...(item.tasks ?? []).map((t) => `- ${t.text}`), stripMarkdown(item.body ?? '')];
  return parts.filter(Boolean).join('\n').trim();
}

function stripMarkdown(md) {
  return md.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#>*_`~|]/g, '').replace(/\n{3,}/g, '\n\n');
}

function chunk(text) {
  if (!text) return [];
  const out = [];
  const title = text.split('\n')[0].slice(0, 120);
  for (let start = 0; start < text.length && out.length < MAX_CHUNKS; start += CHUNK_CHARS - CHUNK_OVERLAP) {
    const piece = text.slice(start, start + CHUNK_CHARS);
    out.push(start === 0 ? piece : `${title}\n${piece}`);
  }
  return out;
}

function normalize(v) {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

const encode = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
const decode = (s) => {
  const buf = Buffer.from(s, 'base64');
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
};
