// Talking to the local model: model choice, streaming chat and JSON requests.
// Everything goes through the Haven server to Ollama and never leaves this computer.

import { api } from './api.js';
import { store } from './store.js';
import { h, modal, toast } from './util.js';

let modelsPromise = null;

export const forgetModels = () => { modelsPromise = null; };

export function getModels(refresh = false) {
  if (refresh || !modelsPromise) modelsPromise = api('/api/ai/models').catch((err) => ({ available: false, models: [], error: err.message }));
  return modelsPromise;
}

const PREFERRED = ['qwen3.6', 'qwen3', 'llama3.1', 'gemma3', 'mistral', 'gpt-oss:20b', 'qwen2.5'];

export async function pickModel(kind = 'text') {
  const { models } = await getModels();
  const usable = models.filter((m) => !m.capabilities.includes('embedding') || m.capabilities.includes('completion'));
  if (kind === 'vision') {
    const chosen = store.settings?.ai?.visionModel;
    if (chosen && usable.some((m) => m.name === chosen)) return chosen;
    return usable.find((m) => m.capabilities.includes('vision'))?.name ?? null;
  }
  const chosen = store.settings?.ai?.model;
  if (chosen && usable.some((m) => m.name === chosen)) return chosen;
  for (const p of PREFERRED) {
    const m = usable.find((x) => x.name.startsWith(p));
    if (m) return m.name;
  }
  return usable.find((m) => m.capabilities.includes('completion'))?.name ?? null;
}

async function thinkParam(model) {
  const { models } = await getModels();
  const m = models.find((x) => x.name === model);
  if (!m?.capabilities.includes('thinking')) return undefined;
  return model.startsWith('gpt-oss') ? 'low' : false;
}

export async function chat({ messages, model, format, onToken, signal, options = {} }) {
  model = model || await pickModel();
  if (!model) throw new Error('No local AI model found. Install one, e.g. `ollama pull llama3.1`.');
  const res = await api('/api/ai/chat', {
    method: 'POST', raw: true, signal,
    body: { model, messages, format, think: await thinkParam(model), options: { temperature: format ? 0.2 : 0.6, ...options } },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `AI request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.error) throw new Error(msg.error);
        const token = msg.message?.content;
        if (token) {
          full += token;
          onToken?.(token, full);
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return full;
}

export function parseJson(text) {
  try { return JSON.parse(text); } catch { /* fall through */ }
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* fall through */ } }
  throw new Error('The model did not return valid JSON. Try again or pick another model in Settings.');
}

export const SYSTEM = () => `You are Haven, a private assistant built into the user's personal notes app. Everything runs locally on their computer.
Today is ${new Date().toDateString()}. Be concise and practical. Format answers in Markdown.
Never invent facts about the user's notes; if the provided context doesn't contain the answer, say so.`;

// Ollama's default context window is small and silently drops the start of long prompts.
export function contextOptions(...texts) {
  const tokens = texts.reduce((n, t) => n + String(t ?? '').length, 0) / 3;
  const want = tokens * 2 + 2048; // prompt + an answer of similar length
  return { num_ctx: Math.min(32768, Math.max(8192, 2 ** Math.ceil(Math.log2(want)))) };
}

export async function runJson(title, prompt, { model, images, options } = {}) {
  const controller = new AbortController();
  const waiting = modal({
    title,
    body: h('div', { class: 'ai-result' }, h('div', { class: 'typing' }, h('span'), h('span'), h('span')), h('p', { class: 'muted' }, 'Thinking locally…')),
    onClose: () => controller.abort(),
  });
  try {
    const messages = [{ role: 'system', content: `${SYSTEM()}\nRespond with JSON only.` }, { role: 'user', content: prompt, ...(images ? { imageBlobIds: images } : {}) }];
    return parseJson(await chat({ messages, format: 'json', model, options, signal: controller.signal }));
  } finally {
    waiting.close();
  }
}

export function folderListForAI() {
  return store.folders().filter((f) => f.id !== 'inbox')
    .map((f) => `${f.id} | ${store.folderPath(f.id).map((p) => p.name).join(' / ')}${f.area ? ` | area: ${f.area}` : ''}`).join('\n');
}

// A cancelled request is the user's choice, not an error worth reporting.
export function reportAiError(err) {
  if (err.name !== 'AbortError') toast(err.message, { error: true });
}
