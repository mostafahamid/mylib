// Quick check for new posts on zardfilm.
// The slow full crawl (scrape_zardfilm.js) only runs once a week, so new films
// waited days before they reached the site. This script reads the sitemaps,
// finds the pages that are not in zardfilm_links.json yet, and adds them.
// Run: node refresh_zardfilm.js   (REFRESH_MAX_NEW caps the pages per run)

const fs = require('fs');

const OUT_JSON = 'zardfilm_links.json';
const OUT_TXT = 'zardfilm_links.txt';
const BASE = 'https://zardfilm.in';
const CONCURRENCY = 6;
const MAX_NEW = Number(process.env.REFRESH_MAX_NEW || 300);
const SITEMAPS = [BASE + '/post-sitemap.xml'];
for (let i = 2; i <= 12; i++) SITEMAPS.push(BASE + '/post-sitemap' + i + '.xml');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function fetchText(url, retries = 4) {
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
      await sleep(800 * (i + 1));
    }
  }
  throw new Error('max retries');
}

function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return '';
  return m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function isDownloadLink(u) {
  if (!u) return false;
  if (u.includes('downloadf')) return true;
  if (/\.(mp4|mkv|avi|mov|webm|mp3|m4a|zip|rar|7z)(\?|$)/i.test(u)) return true;
  if (/\/download\b/i.test(u)) return true;
  return false;
}

function extractDownloads(html) {
  const set = new Set();
  for (const re of [/href="(https?:\/\/[^"]+)"/gi, /href='(https?:\/\/[^']+)'/gi]) {
    let m;
    while ((m = re.exec(html)) !== null) {
      const u = m[1].replace(/&amp;/g, '&');
      if (isDownloadLink(u)) set.add(u);
    }
  }
  return [...set];
}

async function main() {
  if (!fs.existsSync(OUT_JSON)) {
    console.log('no zardfilm_links.json yet, nothing to update');
    return;
  }
  const entries = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'));
  const have = new Set(entries.map((e) => e.url));

  const urls = new Set();
  let sitemapsRead = 0;
  for (const sm of SITEMAPS) {
    try {
      const xml = await fetchText(sm);
      const found = xml.match(/https:\/\/zardfilm\.in\/movie\/[^<\s]+/g) || [];
      for (const u of found) urls.add(u);
      sitemapsRead++;
    } catch (e) {
      console.log('sitemap fail', sm, e.message);
    }
  }
  const missing = [...urls].filter((u) => !have.has(u));
  console.log(`sitemaps: ${sitemapsRead}, movie urls: ${urls.size}, stored: ${entries.length}, new: ${missing.length}`);

  const todo = missing.slice(0, MAX_NEW);
  const fresh = [];
  let idx = 0;
  let failed = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= todo.length) return;
      const url = todo[i];
      try {
        const html = await fetchText(url);
        const downloads = extractDownloads(html);
        if (!downloads.length) { failed++; continue; }
        fresh.push({ url, title: extractTitle(html), downloads, error: null });
      } catch (e) {
        failed++;
        console.log(`skip (${e.message}): ${url}`);
      }
    }
  }
  const workers = [];
  for (let w = 0; w < CONCURRENCY; w++) workers.push(worker());
  await Promise.all(workers);

  if (!fresh.length) {
    console.log(`added: 0 (skipped ${failed}), data unchanged`);
    return;
  }

  const all = entries.concat(fresh).sort((a, b) => String(a.url).localeCompare(String(b.url)));
  fs.writeFileSync(OUT_JSON, JSON.stringify(all, null, 2));

  let flat = '';
  for (const r of all) {
    flat += '### ' + (r.title || r.url) + '\n';
    flat += 'Page: ' + r.url + '\n';
    for (const d of (r.downloads || [])) flat += (typeof d === 'string' ? d : d.url) + '\n';
    flat += '\n';
  }
  fs.writeFileSync(OUT_TXT, flat);
  console.log(`added: ${fresh.length}, skipped: ${failed}, now: ${all.length}`);
}

main().catch((e) => {
  console.error('refresh failed:', e.message);
  process.exitCode = 0;
});
