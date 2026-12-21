const { extractMedia } = require('./source_media.cjs');
// Re-reads old zardfilm pages that were stored as a flat list of URLs and
// replaces their downloads with structured entries (quality, season, episode, dub).
// Needed for series pages with upera/gapfilm links, where the URL alone does not
// carry the episode number or quality.
//
//   node repair_zardfilm.js            all needed pages
//   LIMIT=50 node repair_zardfilm.js   only the first N pages (test run)
const fs = require('fs');
const { extractTitle, extractDownloads } = require('./zardfilm_lib.js');

const FILE = 'zardfilm_links.json';
const CONCURRENCY = Number(process.env.CONCURRENCY || 6);
const LIMIT = Number(process.env.LIMIT || 0);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchText(url, retries = 4) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept-Language': 'fa-IR,fa;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(25000),
      });
      if (res.status === 429 || res.status === 503) {
        const ra = res.headers.get('retry-after');
        const wait = ra ? (isNaN(ra) ? 5000 : Number(ra) * 1000) : 2000 + i * 2000;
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

function needsRepair(e) {
  if (!e || !Array.isArray(e.downloads)) return false;
  // pages stored without links: check them again, the source may have added links
  if (!e.downloads.length) return true;
  const hasOld = e.downloads.some((d) => typeof d === 'string' && /gapfilm|upera/.test(d));
  if (!hasOld) return false;
  if (/سریال/.test(e.title || '')) return true;
  const ids = new Set();
  for (const d of e.downloads) {
    const m = typeof d === 'string' && d.match(/upera\.tv\/(\d+)-/);
    if (m) ids.add(m[1]);
  }
  return ids.size > 1;
}

async function main() {
  if (!fs.existsSync(FILE)) return console.log('no zardfilm_links.json');
  const entries = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  let todo = entries.filter(needsRepair);
  if (LIMIT) todo = todo.slice(0, LIMIT);
  console.log('pages to repair:', todo.length);
  if (!todo.length) return;

  let done = 0;
  let changed = 0;
  let failed = 0;
  let cursor = 0;
  const save = () => fs.writeFileSync(FILE, JSON.stringify(entries, null, 2));

  const worker = async () => {
    while (true) {
      const i = cursor++;
      if (i >= todo.length) return;
      const e = todo[i];
      try {
        const html = await fetchText(e.url);
        const downloads = extractDownloads(html);
        if (downloads.length) {
          e.downloads = downloads;
          Object.assign(e, extractMedia(html));
          if (!e.title) e.title = extractTitle(html);
          changed++;
        }
      } catch (err) {
        failed++;
      }
      done++;
      if (done % 25 === 0) {
        save();
        console.log(`progress ${done}/${todo.length} changed: ${changed} failed: ${failed}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  save();
  console.log(`DONE ${done}/${todo.length} changed: ${changed} failed: ${failed}`);

  // keep the flat text file in sync
  let flat = '';
  for (const r of entries) {
    flat += '### ' + (r.title || r.url) + '\n';
    flat += 'Page: ' + r.url + '\n';
    for (const d of r.downloads || []) flat += (typeof d === 'string' ? d : d.url) + '\n';
    flat += '\n';
  }
  fs.writeFileSync('zardfilm_links.txt', flat);
}

main().catch((e) => {
  console.error('repair failed:', e.message);
  process.exitCode = 1;
});
