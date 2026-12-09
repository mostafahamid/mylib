const fs = require('fs');

const BASE = 'https://www.f2mland.top';
const OUT_JSON = 'f2mland_links.json';
const OUT_TXT = 'f2mland_links.txt';
const CHECKPOINT = 'f2mland_checkpoint.json';
const CONCURRENCY = 30;
const MAX_ROUNDS = 8;

const SITEMAPS = [
  'post-sitemap.xml',
  ...Array.from({ length: 9 }, (_, i) => `post-sitemap${i + 2}.xml`),
  'series-sitemap.xml',
  'series-sitemap2.xml',
];

// hosts that are never download links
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

async function processUrls(urls, concurrency, onProgress) {
  let idx = 0;
  const results = [];
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= urls.length) return;
      const url = urls[i];
      const entry = { url, title: '', downloads: [], error: null };
      try {
        const html = await fetchText(url);
        entry.title = extractTitle(html);
        entry.downloads = extractDownloads(html);
      } catch (e) {
        entry.error = e.message;
      }
      results.push(entry);
      onProgress();
    }
  }
  const workers = [];
  for (let w = 0; w < concurrency; w++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

async function main() {
  let urls = [];
  for (const sm of SITEMAPS) {
    try {
      const xml = await fetchText(`${BASE}/${sm}`);
      const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim());
      for (const u of locs) urls.push(u.replace('https://www.myf2ms.top', BASE));
    } catch (e) {
      console.error('sitemap fail', sm, e.message);
    }
  }
  urls = [...new Set(urls)].filter(u => /f2mland\.top\/\d+\//.test(u) || /f2mland\.top\/series\//.test(u));
  if (process.env.LIMIT) urls = urls.slice(0, Number(process.env.LIMIT));
  console.log('Total content URLs:', urls.length);

  let allResults = [];
  const done = new Set();
  if (fs.existsSync(CHECKPOINT)) {
    try {
      const cp = JSON.parse(fs.readFileSync(CHECKPOINT, 'utf8'));
      const seen = new Set();
      for (const r of (cp.results || [])) {
        if (seen.has(r.url)) continue;
        seen.add(r.url);
        if (r.error) continue;
        allResults.push(r);
        done.add(r.url);
      }
      console.log('Resumed successes:', done.size);
    } catch (e) { console.error('checkpoint unreadable', e.message); }
  }

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const todo = urls.filter(u => !done.has(u));
    if (!todo.length) { console.log('All done.'); break; }
    console.log('Round', round, 'todo:', todo.length);
    let processed = 0;
    const timer = setInterval(() => console.log(`  ${processed}/${todo.length} (${done.size} done total)`), 15000);
    const results = await processUrls(todo, CONCURRENCY, () => processed++);
    clearInterval(timer);
    for (const r of results) {
      if (r.error) continue;
      allResults.push(r);
      done.add(r.url);
    }
    const fullResults = allResults.slice();
    for (const u of urls) {
      if (!done.has(u)) fullResults.push({ url: u, title: '', downloads: [], error: 'pending' });
    }
    fs.writeFileSync(CHECKPOINT, JSON.stringify({ results: fullResults, done: [...done] }));
    const remaining = urls.filter(u => !done.has(u)).length;
    console.log('After round', round, 'done:', done.size, 'remaining:', remaining);
    if (!remaining) break;
    await sleep(4000);
  }

  allResults.sort((a, b) => a.url.localeCompare(b.url));
  fs.writeFileSync(OUT_JSON, JSON.stringify(allResults, null, 2));

  let flat = '';
  let totalLinks = 0;
  for (const r of allResults) {
    flat += '### ' + (r.title || r.url) + '\n';
    flat += 'Page: ' + r.url + '\n';
    for (const d of r.downloads) {
      flat += d.quality ? `[${d.quality}] ` : '';
      if (d.label) flat += `(${d.label}) `;
      flat += d.url + '\n';
      totalLinks++;
    }
    flat += '\n';
  }
  fs.writeFileSync(OUT_TXT, flat);

  const missing = urls.length - allResults.length;
  console.log('DONE. Pages:', allResults.length, '/', urls.length, 'errors:', missing);
  console.log('Total download links:', totalLinks);
}

main().catch(e => { console.error(e); process.exit(1); });
