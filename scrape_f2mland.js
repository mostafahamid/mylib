const { extractMedia } = require('./source_media.cjs');
const fs = require('fs');
const { sleep, fetchText, extractTitle, extractDownloads, loadDeadSet } = require('./f2mland_lib.js');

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
        Object.assign(entry, extractMedia(html));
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
  const dead = loadDeadSet();
  urls = [...new Set(urls)].filter(u => /f2mland\.top\/\d+\//.test(u) || /f2mland\.top\/series\//.test(u));
  if (dead.size) {
    const before = urls.length;
    urls = urls.filter(u => !dead.has(u));
    console.log('Skipped known dead pages:', before - urls.length);
  }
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
      // A page that returns no download links (captcha or empty post) stays out of the library.
      if (!r.downloads.length) continue;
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
