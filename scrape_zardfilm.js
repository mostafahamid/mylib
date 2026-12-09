const fs = require('fs');

const OUT_JSON = 'zardfilm_links.json';
const CHECKPOINT = 'zardfilm_checkpoint.json';
const CONCURRENCY = 20;
const MAX_ROUNDS = 6;

function sleep(ms){return new Promise(r=>setTimeout(r,ms));}

async function fetchText(url, retries=6) {
  for (let i=0;i<retries;i++){
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' }
      });
      if (res.status === 429) {
        const ra = res.headers.get('retry-after');
        const wait = ra ? (isNaN(ra) ? 5000 : Number(ra)*1000) : (3000 + i*2000);
        await sleep(Math.min(wait, 15000));
        continue;
      }
      if (!res.ok) throw new Error('HTTP '+res.status);
      return await res.text();
    } catch(e) {
      if (i === retries-1) throw e;
      await sleep(1000*(i+1));
    }
  }
  throw new Error('max retries');
}

function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return '';
  return m[1].replace(/<[^>]+>/g,'').replace(/\s+/g,' ').trim();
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
  const re = /href="(https?:\/\/[^"]+)"/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const u = m[1];
    if (isDownloadLink(u)) set.add(u);
  }
  const re2 = /href='(https?:\/\/[^']+)'/gi;
  while ((m = re2.exec(html)) !== null) {
    const u = m[1];
    if (isDownloadLink(u)) set.add(u);
  }
  return [...set];
}

async function processUrls(urls, concurrency) {
  let idx = 0;
  const results = [];
  const errors = [];
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= urls.length) return;
      const url = urls[i];
      let entry = { url, title: '', downloads: [], error: null };
      try {
        const html = await fetchText(url);
        entry.title = extractTitle(html);
        entry.downloads = extractDownloads(html);
      } catch(e) {
        entry.error = e.message;
      }
      results.push(entry);
      if (entry.error) errors.push(url);
      if ((i+1) % 50 === 0) {
        console.log('Progress:', i+1, '/', urls.length, 'errs:', errors.length);
      }
    }
  }
  const workers = [];
  for (let w=0; w<concurrency; w++) workers.push(worker());
  await Promise.all(workers);
  return { results, errors };
}

async function main() {
  // Build URL list
  let urls = [];
  const sitemaps = ['https://zardfilm.in/post-sitemap.xml'];
  for (let i=2;i<=12;i++) sitemaps.push('https://zardfilm.in/post-sitemap'+i+'.xml');
  for (const sm of sitemaps) {
    try {
      const xml = await fetchText(sm);
      const matches = xml.match(/https:\/\/zardfilm\.in\/movie\/[^<\s]+/g) || [];
      for (const u of matches) urls.push(u);
    } catch(e) { console.error('sitemap fail', sm, e.message); }
  }
  urls = [...new Set(urls)];
  console.log('Total movie URLs:', urls.length);

  // Load checkpoint, keep only successes
  let allResults = [];
  let done = new Set();
  if (fs.existsSync(CHECKPOINT)) {
    try {
      const cp = JSON.parse(fs.readFileSync(CHECKPOINT,'utf8'));
      const seen = new Set();
      for (const r of (cp.results || [])) {
        if (seen.has(r.url)) continue;
        seen.add(r.url);
        if (r.error) continue; // retry failures
        allResults.push(r);
        done.add(r.url);
      }
      console.log('Resumed successes:', done.size);
    } catch(e) {}
  }

  // Rounds
  for (let round=1; round<=MAX_ROUNDS; round++) {
    const todo = urls.filter(u => !done.has(u));
    if (!todo.length) { console.log('All done.'); break; }
    console.log('Round', round, 'todo:', todo.length, 'concurrency 20');
    const { results, errors } = await processUrls(todo, 20);
    for (const r of results) {
      if (r.error) continue;
      allResults.push(r);
      done.add(r.url);
    }
    // save checkpoint
    const failedEntries = todo.filter(u=>!done.has(u)).map(u=>({url:u,title:'',downloads:[],error:'pending'}));
    fs.writeFileSync(CHECKPOINT, JSON.stringify({results: allResults.concat(failedEntries.map(u=>({url:u.url,title:'',downloads:[],error:'pending'}))), done:[...done]}, null, 2));
    // Actually save full results list including pending as errors for next round tracking
    const fullResults = allResults.slice();
    for (const u of todo) {
      if (!done.has(u)) fullResults.push({url:u,title:'',downloads:[],error:'pending'});
    }
    fs.writeFileSync(CHECKPOINT, JSON.stringify({results: fullResults, done:[...done]}));
    const remaining = urls.filter(u=>!done.has(u)).length;
    console.log('After round', round, 'done:', done.size, 'remaining:', remaining, 'round errors:', errors.length);
    if (!remaining) break;
    await sleep(5000);
  }

  // Final save: only successes in OUT_JSON; keep checkpoint
  fs.writeFileSync(OUT_JSON, JSON.stringify(allResults, null, 2));
  // flat file
  let flat = '';
  for (const r of allResults) {
    flat += '### ' + (r.title || r.url) + '\n';
    flat += 'Page: ' + r.url + '\n';
    for (const d of r.downloads) flat += d + '\n';
    flat += '\n';
  }
  fs.writeFileSync('zardfilm_links.txt', flat);
  console.log('DONE. Successes:', allResults.length, 'of', urls.length);
}

main().catch(e => { console.error(e); process.exit(1); });
