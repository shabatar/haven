// Thin wrapper over the local server API.

const lockedListeners = new Set();
export const onLocked = (fn) => lockedListeners.add(fn);

export async function api(path, { method = 'GET', body, headers = {}, raw = false, signal } = {}) {
  const res = await fetch(path, {
    method,
    signal,
    credentials: 'same-origin',
    headers: {
      ...(method !== 'GET' ? { 'x-haven': '1' } : {}),
      ...(body !== undefined && !(body instanceof Blob) ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
  });
  if (res.status === 401 && path !== '/api/unlock') lockedListeners.forEach((fn) => fn());
  if (raw) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const blobUrl = (id) => `/api/blob/${id}`;

export async function uploadBlob(file, name = file.name || 'file') {
  return api('/api/blobs', {
    method: 'POST',
    body: file,
    headers: { 'content-type': file.type || 'application/octet-stream', 'x-filename': encodeURIComponent(name) },
  });
}

const PREVIEW_RETRY_MS = 5 * 60_000;
const previewCache = new Map();

// Failures stay cached for a while: note previews re-render as you type and must not refetch each time.
export function getPreview(url) {
  if (!previewCache.has(url)) {
    const p = api(`/api/preview?url=${encodeURIComponent(url)}`).catch((err) => {
      setTimeout(() => { if (previewCache.get(url) === p) previewCache.delete(url); }, PREVIEW_RETRY_MS);
      throw err;
    });
    previewCache.set(url, p);
  }
  return previewCache.get(url);
}

export const clearPreviewCache = () => previewCache.clear();

export const semanticSearch = (q, k = 20) => api(`/api/search?q=${encodeURIComponent(q)}&k=${k}`);
export const relatedItems = (id) => api(`/api/related/${encodeURIComponent(id)}`);
