// Fetches a web page and extracts Open Graph / Twitter / HTML metadata for link previews.
// Preview images are downloaded once and stored as encrypted blobs, so viewing a note
// never contacts third-party servers.
//
// URLs come from untrusted content (pasted text, notes, redirects, og:image tags), so requests may
// only reach public addresses. The check runs when connecting, on the address actually used, which
// also stops DNS rebinding. Otherwise a page could make Haven probe localhost or the home network.

import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const MAX_HTML_BYTES = 1.5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 8000;
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36 HavenLinkPreview/1.0';
const BLOCKED_MESSAGE = 'Previews are only fetched from public internet addresses';

const blocked = new net.BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) blocked.addSubnet(network, prefix, 'ipv6');

export function isPublicAddress(address) {
  const family = net.isIP(address);
  return family !== 0 && !blocked.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err);
    const addresses = Array.isArray(address) ? address.map((a) => a.address) : [address];
    if (!addresses.every(isPublicAddress)) return callback(new Error(BLOCKED_MESSAGE));
    callback(null, address, family);
  });
}

function request(url, headers) {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublicAddress(host)) return reject(new Error(BLOCKED_MESSAGE));
    const client = url.protocol === 'https:' ? https : http;
    client.get(url, { headers, lookup: guardedLookup, signal: AbortSignal.timeout(TIMEOUT_MS) }, resolve).on('error', reject);
  });
}

// Follows redirects by hand so that every hop is checked. The caller must consume or destroy the response.
async function open(rawUrl, headers) {
  let url = new URL(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http(s) links are supported');
    const res = await request(url, { 'user-agent': USER_AGENT, ...headers });
    const { location } = res.headers;
    if (res.statusCode >= 300 && res.statusCode < 400 && location) {
      res.destroy();
      url = new URL(location, url);
      continue;
    }
    if (res.statusCode >= 400) {
      res.destroy();
      throw new Error(`The site answered with status ${res.statusCode}`);
    }
    return { res, finalUrl: url.href, contentType: res.headers['content-type'] ?? '' };
  }
  throw new Error('Too many redirects');
}

async function readLimited(res, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > limit) {
      chunks.push(chunk.subarray(0, chunk.length - (size - limit)));
      return { data: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(chunk);
  }
  return { data: Buffer.concat(chunks), truncated: false };
}

async function readImage(res, contentType, source, storeImage) {
  const { data, truncated } = await readLimited(res, MAX_IMAGE_BYTES);
  return truncated ? null : storeImage(data, contentType, source);
}

function fileNameOf(url, fallback) {
  const last = new URL(url).pathname.split('/').pop();
  if (!last) return fallback;
  try { return decodeURIComponent(last); } catch { return last; }
}

export async function fetchPreview(rawUrl, storeImage) {
  const { res, finalUrl, contentType } = await open(rawUrl, { accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'accept-language': 'en' });
  const url = new URL(rawUrl).href;
  const base = { url, finalUrl, siteName: new URL(finalUrl).hostname.replace(/^www\./, ''), fetchedAt: Date.now() };

  if (contentType.startsWith('image/')) {
    return { ...base, title: fileNameOf(finalUrl, base.siteName), image: await readImage(res, contentType, finalUrl, storeImage) };
  }
  if (!contentType.includes('html')) {
    res.destroy();
    return { ...base, title: fileNameOf(finalUrl, base.siteName), description: contentType };
  }

  const html = (await readLimited(res, MAX_HTML_BYTES)).data.toString('utf8');
  const meta = parseMeta(html);
  const title = meta['og:title'] || meta['twitter:title'] || matchTitle(html) || base.siteName;
  const description = meta['og:description'] || meta['twitter:description'] || meta.description || '';
  const imageUrl = meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || meta['twitter:image:src'];

  let image = null;
  if (imageUrl) {
    try {
      const img = await open(new URL(imageUrl, finalUrl));
      if (img.contentType.startsWith('image/') && !img.contentType.includes('svg')) {
        image = await readImage(img.res, img.contentType, img.finalUrl, storeImage);
      } else {
        img.res.destroy();
      }
    } catch (err) { console.warn(`[preview] image skipped: ${err.message}`); }
  }

  return {
    ...base,
    title: clean(title).slice(0, 300),
    description: clean(description).slice(0, 500),
    siteName: clean(meta['og:site_name'] || base.siteName).slice(0, 100),
    image,
  };
}

function parseMeta(html) {
  const meta = {};
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = {};
    for (const m of tag.matchAll(/([a-zA-Z:_-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? '';
    }
    const key = (attrs.property || attrs.name || '').toLowerCase();
    if (key && attrs.content && !(key in meta)) meta[key] = decodeEntities(attrs.content);
  }
  return meta;
}

function matchTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]) : '';
}

function clean(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? whole;
  });
}
