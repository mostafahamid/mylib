// Shared helpers for f2mland/f2my source pages.
// Used by scrape_f2mland.js (full sitemap crawl) and refresh_f2mland.js (quick-search update).

const IGNORE_HOSTS = [
  'www.f2mland.top', 'f2mland.top', 'www.myf2ms.top', 'myf2ms.top',
  'intocdn.top', 'www.instagram.com', 'instagram.com', 't.me', 'telegram.me',
  'ble.ir', 'subzone.ir', 'www.google.com', 'google.com', 'fonts.googleapis.com',
  'www.aparat.com', 'youtube.com', 'www.youtube.com', 'twitter.com', 'x.com',
  'www.facebook.com', 'imdb.com', 'www.imdb.com', 'wa.me', 'whatsapp.com',
];

const MEDIA_RE = /\.(mkv|mp4|avi|mov|webm|m4v|ts|m3u8|mp3|m4a|aac|flac|zip|rar|7z|srt|ass|sub)(\?|#|$)/i;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function fetchText(url, retries = 5) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept-Language': 'fa-IR,fa;q=0.9,en;q=0.8',
        },
      });
      if (res.status === 429 || res.status === 503) {
        const ra = res.headers.get('retry-after');
        const wait = ra ? (isNaN(ra) ? 5000 : Number(ra) * 1000) : (2000 + i * 2000);
        await sleep(Math.min(wait, 12000));
        continue;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.text();
    } catch (e) {
      if (i === retries - 1) throw e;
      await sleep(700 * (i + 1));
    }
  }
  throw new Error('max retries');
}

function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return '';
  return m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function hostOf(u) {
  try { return new URL(u).host.toLowerCase(); } catch { return ''; }
}

function isIgnored(u) {
  const h = hostOf(u);
  return IGNORE_HOSTS.includes(h);
}

// Download links: anchors (or data/dl URLs) on external hosts, media files,
// plus playlist/season folder links under abrtech-style CDN hosts.
function extractDownloads(html) {
  const out = [];
  const seen = new Set();
  const push = (url, label, quality) => {
    url = url.replace(/&amp;/g, '&').trim();
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, label: label || '', quality: quality || '' });
  };

  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const attrs = m[1];
    const text = m[2].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    const hm = attrs.match(/href\s*=\s*"([^"]+)"/i) || attrs.match(/href\s*=\s*'([^']+)'/i);
    if (!hm) continue;
    const url = hm[1].replace(/&amp;/g, '&');
    if (!/^https?:\/\//i.test(url)) continue;
    if (isIgnored(url)) continue;

    // quality of the enclosing download row, if any
    let quality = '';
    const before = html.slice(Math.max(0, m.index - 1200), m.index);
    const qm = [...before.matchAll(/کیفیت\s*:?\s*<\/span>\s*<span[^>]*>([^<]{1,60})<\/span>/g)].pop();
    if (qm) quality = qm[1].trim();

    const isMedia = MEDIA_RE.test(url);
    const hasDownloadAttr = /\bdownload\b/i.test(attrs);
    const isCdnFolder = !/\.[a-z0-9]{2,5}(\?|$)/i.test(new URL(url).pathname) && /abrtech|cdn|dl\.|download/i.test(url);
    if (isMedia || hasDownloadAttr || isCdnFolder || /download|getfile|dl\./i.test(url)) {
      push(url, text, quality);
    }
  }

  // inline handleDownloadClick('URL') buttons (KMPlayer etc.)
  const fnRe = /handleDownloadClick\(\s*['"](https?:\/\/[^'"]+)['"]/gi;
  while ((m = fnRe.exec(html)) !== null) push(m[1], 'KMPlayer', '');

  return out;
}

// Pages that returned a captcha or a dead page when last checked.
// check_dead_f2mland.js writes this list; the crawlers skip these URLs.
function loadDeadSet(file = 'f2mland_dead.json') {
  try {
    const fs = require('fs');
    if (!fs.existsSync(file)) return new Set();
    return new Set(JSON.parse(fs.readFileSync(file, 'utf8')).map((e) => e.url));
  } catch {
    return new Set();
  }
}

module.exports = { IGNORE_HOSTS, MEDIA_RE, sleep, fetchText, extractTitle, hostOf, isIgnored, extractDownloads, loadDeadSet };
