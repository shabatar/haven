// Turns a web address into something readable: the site's name and a few words taken from the path.
// Pure string work, so a link looks good at once, before (or without) fetching the page's title.

const SITES = {
  'github.com': 'GitHub',
  'gist.github.com': 'GitHub Gist',
  'gitlab.com': 'GitLab',
  'youtube.com': 'YouTube',
  'youtu.be': 'YouTube',
  'stackoverflow.com': 'Stack Overflow',
  'reddit.com': 'Reddit',
  'old.reddit.com': 'Reddit',
  'twitter.com': 'X',
  'x.com': 'X',
  'medium.com': 'Medium',
  'npmjs.com': 'npm',
  'linkedin.com': 'LinkedIn',
  'news.ycombinator.com': 'Hacker News',
  'figma.com': 'Figma',
  'notion.so': 'Notion',
  'drive.google.com': 'Google Drive',
  'maps.google.com': 'Google Maps',
  'developer.mozilla.org': 'MDN',
  'arxiv.org': 'arXiv',
  'instagram.com': 'Instagram',
  'facebook.com': 'Facebook',
  'spotify.com': 'Spotify',
  'open.spotify.com': 'Spotify',
};

const GOOGLE_DOCS = { document: 'Google Docs', spreadsheets: 'Google Sheets', presentation: 'Google Slides', forms: 'Google Forms' };
const FILE_TYPES = /\.(pdf|docx?|xlsx?|pptx?|csv|zip|png|jpe?g|gif|svg|mp4|mp3)$/i;
const PAGE_EXT = /\.(html?|php|aspx?|jsp|cgi)$/i;
const FILLER = new Set(['index', 'default', 'home', 'en', 'en-us', 'en-gb', 'www', 'amp', 'p', 'post', 'posts', 'article', 'articles', 'blog', 'wiki', 'pages', 'page', 'view', 'edit', 'show', 'item', 'items', 'watch', 'status', 'dp', 'd', 's', 'c', 'u', 'share']);
const SEARCH_KEYS = ['q', 'query', 'search', 'search_query', 'k', 'keywords', 'term', 'text'];
const MAX = 70;

export function prettyUrl(href) {
  let url;
  try { url = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
  const segments = url.pathname.split('/').filter(Boolean).map(decode);
  const special = siteRules(host, segments, url);
  const site = special?.site ?? siteName(host);
  const label = special ? special.label : genericLabel(segments, url);
  return { site, host, label: clip(label ?? '') };
}

function siteName(host) {
  if (SITES[host]) return SITES[host];
  if (/(^|\.)wikipedia\.org$/.test(host)) return 'Wikipedia';
  if (/\.youtrack\.cloud$/.test(host)) return 'YouTrack';
  if (/\.atlassian\.net$/.test(host)) return 'Jira';
  if (/(^|\.)amazon\.[a-z.]+$/.test(host)) return 'Amazon';
  return host;
}

function siteRules(host, seg, url) {
  if (host === 'github.com' || host === 'gitlab.com') {
    const [owner, repo, kind, ...rest] = seg.filter((s) => s !== '-');
    if (!owner) return { label: '' };
    if (!repo) return { label: owner };
    const name = `${owner}/${repo}`;
    if ((kind === 'issues' || kind === 'pull' || kind === 'merge_requests') && /^\d+$/.test(rest[0] ?? '')) {
      return { label: `${name} ${kind === 'issues' ? '' : 'PR '}#${rest[0]}` };
    }
    if ((kind === 'blob' || kind === 'tree') && rest.length > 1) return { label: `${name} › ${rest.slice(1).join('/')}` };
    if (kind === 'commit' && rest[0]) return { label: `${name} @ ${rest[0].slice(0, 7)}` };
    if (kind && !['blob', 'tree'].includes(kind)) return { label: `${name} › ${kind}` };
    return { label: name };
  }
  if (/(^|\.)wikipedia\.org$/.test(host) && seg[0] === 'wiki' && seg[1]) return { label: words(seg.slice(1).join('/'), { capital: false }) };
  if (host === 'stackoverflow.com' || /\.stackexchange\.com$/.test(host)) {
    if (seg[0] === 'questions' && seg[2]) return { label: words(seg[2]) };
  }
  if (host === 'reddit.com' || host === 'old.reddit.com') {
    if (seg[0] === 'r' && seg[1]) {
      const slug = seg[2] === 'comments' && seg[4] ? ` · ${words(seg[4])}` : '';
      return { label: `r/${seg[1]}${slug}` };
    }
    if (seg[0] === 'u' || seg[0] === 'user') return { label: seg[1] ? `u/${seg[1]}` : '' };
  }
  if (host === 'docs.google.com' && GOOGLE_DOCS[seg[0]]) return { site: GOOGLE_DOCS[seg[0]], label: '' };
  if (host === 'youtube.com' || host === 'youtu.be') {
    if (seg[0]?.startsWith('@')) return { label: seg[0] };
    if (url.searchParams.get('search_query')) return { label: `Search: ${url.searchParams.get('search_query')}` };
    return { label: url.searchParams.has('list') && !url.searchParams.has('v') ? 'Playlist' : 'Video' };
  }
  if ((host === 'twitter.com' || host === 'x.com') && seg[0]) return { label: `@${seg[0]}${seg[1] === 'status' ? ' · post' : ''}` };
  if (host === 'npmjs.com' && seg[0] === 'package') return { label: seg.slice(1).join('/') };
  if (host === 'arxiv.org' && (seg[0] === 'abs' || seg[0] === 'pdf') && seg[1]) return { label: seg[1].replace(/\.pdf$/, '') };
  // Issue trackers: the issue key and its summary, when the address carries one.
  const key = seg.findIndex((s) => /^[A-Z][A-Z0-9]+-\d+$/.test(s));
  if (key >= 0) return { site: siteName(host), label: [seg[key], seg[key + 1] && words(seg[key + 1], { capital: false })].filter(Boolean).join(' ') };
  return null;
}

function genericLabel(segments, url) {
  for (const k of SEARCH_KEYS) {
    const term = url.searchParams.get(k)?.trim();
    if (term) return `Search: ${term}`;
  }
  // The last part of the path that reads as words, with its parent when it is very short.
  const useful = segments.filter((s) => !FILLER.has(s.toLowerCase()) && !looksLikeId(s));
  if (!useful.length) return '';
  const last = useful[useful.length - 1];
  const file = last.match(FILE_TYPES);
  if (file) return `${words(last.slice(0, -file[0].length))} (${file[1].toUpperCase().replace('JPEG', 'JPG')})`;
  const text = words(last);
  if (text.length < 12 && useful.length > 1) return `${words(useful[useful.length - 2])} › ${text}`;
  return text;
}

// Numbers, hashes, UUIDs and other machine-made tokens say nothing to a reader.
function looksLikeId(s) {
  const t = s.replace(PAGE_EXT, '');
  if (/^\d+$/.test(t)) return true;
  if (/^[0-9a-f-]{16,}$/i.test(t)) return true;
  if (/^[A-Za-z0-9_-]{10,}$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t) && !/[-_]/.test(t)) return true;
  return false;
}

export function words(slug, { capital = true } = {}) {
  let t = slug.replace(PAGE_EXT, '')
    .replace(/[-_+]+[0-9a-f]{8,}$/i, '') // trailing post id, as on Medium
    .replace(/^\d+[-_]/, '') // leading post id
    .replace(/[-_+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (capital && t && t === t.toLowerCase()) t = t[0].toUpperCase() + t.slice(1);
  return t;
}

function decode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function clip(s) {
  return s.length > MAX ? `${s.slice(0, MAX - 1).trimEnd()}…` : s;
}
