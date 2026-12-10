// Finds f2mland entries that have no download links and checks why:
// deleted (404/410), captcha / security challenge, or a page with no links.
// Writes the dead ones to f2mland_dead.json; remove_f2mland_dead.js then
// drops them from the library data.
//
// Usage: node check_dead_f2mland.js [--all]

const fs = require('fs');
const { fetchText } = require('./f2mland_lib.js');

const IN_JSON = 'f2mland_links.json';
const OUT_JSON = 'f2mland_dead.json';
const CONCURRENCY = Number(process.env.CHECK_CONCURRENCY || 10);

const CAPTCHA_RE = /captcha|cf-chl|cf_chl|just a moment|attention required|access denied|درخواست شما با چالش امنیتی/i;
// The challenge page keeps the site header and a generic title.
const CAPTCHA_TITLES = ['پروفایل کاربری'];

function isCaptcha(html) {
  if (CAPTCHA_RE.test(html)) return true;
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
  return CAPTCHA_TITLES.includes(title);
}

async function classify(url) {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'fa-IR,fa;q=0.9,en;q=0.8',
      },
    });
    if (res.status === 404 || res.status === 410) return { url, status: res.status, reason: 'deleted' };
    if (!res.ok) return { url, status: res.status, reason: 'http ' + res.status };
    const html = await res.text();
    if (isCaptcha(html)) return { url, status: res.status, reason: 'captcha' };
    return { url, status: res.status, reason: 'alive' };
  } catch (e) {
    return { url, status: 0, reason: 'error: ' + e.message };
  }
}

async function main() {
  const all = JSON.parse(fs.readFileSync(IN_JSON, 'utf8'));
  const onlyAll = process.argv.includes('--all');
  const targets = all.filter((e) => onlyAll || !(e.downloads || []).length).map((e) => e.url);
  console.log('entries:', all.length, 'to check:', targets.length);

  const results = [];
  let i = 0;
  let done = 0;
  async function worker() {
    while (true) {
      const idx = i++;
      if (idx >= targets.length) return;
      const r = await classify(targets[idx]);
      results.push(r);
      done++;
      if (done % 20 === 0) console.log(`  ${done}/${targets.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  results.sort((a, b) => a.url.localeCompare(b.url));
  const counts = {};
  for (const r of results) counts[r.reason] = (counts[r.reason] || 0) + 1;
  console.log('result:', JSON.stringify(counts));

  const dead = results.filter((r) => r.reason === 'deleted' || r.reason === 'captcha' || r.reason.startsWith('http') || r.reason.startsWith('error'));
  fs.writeFileSync(OUT_JSON, JSON.stringify(dead.map((r) => ({ url: r.url, reason: r.reason, status: r.status })), null, 2));
  console.log('dead entries written:', dead.length, '->', OUT_JSON);
  const alive = results.filter((r) => r.reason === 'alive');
  console.log('alive but without links:', alive.length);
}

main().catch((e) => { console.error(e); process.exit(1); });
