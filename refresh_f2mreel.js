// Incremental scraper for f2mreel.top.
// Uses the same quick-search API as f2mland.top, adds posts/series whose page
// is not covered by f2mland_links.json (or is there without any links), and
// stores them in f2mreel_links.json. Series pages keep their per-episode links.
//
// Run: bun refresh_f2mreel.js
const fs = require('fs');
const { fetchText } = require('./f2mland_lib.js');
const { cleanText, extractReelDownloads } = require('./f2mreel_lib.js');

const BASE = 'https://www.f2mreel.top';
const OUT_JSON = 'f2mreel_links.json';
const F2M_JSON = 'f2mland_links.json';
const LIMIT = Number(process.env.REEL_LIMIT || 1000);
const CONCURRENCY = Number(process.env.REEL_CONCURRENCY || 6);
const YEARS_BACK = Number(process.env.REEL_YEARS || 60);
const MAX_NEW = Number(process.env.REEL_MAX_NEW || 250);
const SORTS = ['release_date%3Adesc', 'modified_at%3Adesc'];

function urlPath(url) {
  return String(url || '').replace(BASE, '').replace(/^https?:\/\/[^/]+/, '').split('?')[0];
}

// Movies are /<id>/slug/, series are /series/slug/.
function itemKey(url) {
  const path = urlPath(url);
  const num = path.match(/^\/(\d+)\//);
  return num ? num[1] : path;
}

function isPostUrl(url) {
  return /^\/(\d+|series)\//.test(urlPath(url));
}

async function fetchListing(items, query, sort) {
  const url = `${BASE}/quick-search?q=${encodeURIComponent(query)}&sort=${sort}&limit=${LIMIT}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; MyLibraryBot/1.0)' },
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const list = Array.isArray(data) ? data : (data && (data.data || data.results)) || [];
      let added = 0;
      for (const item of list) {
        if (!isPostUrl(item && item.url)) continue;
        const key = itemKey(item.url);
        if (!key || items.has(key)) continue;
        items.set(key, item);
        added++;
      }
      return { count: list.length, added };
    } catch (e) {
      if (attempt === 2) {
        console.error(`listing ${query || sort} failed: ${e.message}`);
        return { count: 0, added: 0 };
      }
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  return { count: 0, added: 0 };
}

async function loadListing() {
  const items = new Map();
  for (const sort of SORTS) {
    const r = await fetchListing(items, '', sort);
    console.log(`listing ${sort}: ${r.count} items, ${r.added} new keys`);
  }
  const thisYear = new Date().getFullYear() + 1;
  let added = 0;
  for (let y = thisYear; y >= thisYear - YEARS_BACK; y--) {
    const r = await fetchListing(items, String(y), 'release_date%3Adesc');
    added += r.added;
  }
  console.log(`year queries: ${YEARS_BACK + 1} requests, ${added} new keys`);
  return items;
}

// Listing images are 360x480 thumbnails on the site's /wp-content/uploads;
// the original image is the same path without the -WxH suffix.
function imageOf(item) {
  let p = String((item && item.image) || '').trim();
  if (!p) return '';
  if (p.startsWith('//')) p = 'https:' + p;
  else if (!/^https?:\/\//i.test(p)) p = BASE + p;
  return p.replace(/-\d+x\d+(\.(?:jpe?g|png|webp|avif))(?=$|\?)/i, '$1');
}

function titleOf(item, type) {
  const label = type === 'series' ? 'سریال' : 'فیلم';
  // Keep the Persian name separately (title_fa) so Persian digits or words in
  // it never confuse TMDB name/year extraction. Some listing titles already
  // end with the release year; keep just one.
  const en = cleanText(item.title).replace(/\s+(?:19|20)\d\d\s*$/, '');
  const year = item.year ? String(item.year) : '';
  return `دانلود ${label} ${[en, year].filter(Boolean).join(' ')}`.trim();
}

function makeEntry(item, html) {
  const type = urlPath(item.url).startsWith('/series/') ? 'series' : 'movie';
  const found = extractReelDownloads(html);
  if (!found.downloads.length) return null;
  const imdb = /^tt\d+$/.test(String(item.imdb_id || '')) ? String(item.imdb_id) : '';
  return {
    url: BASE + urlPath(item.url),
    title: titleOf(item, type),
    downloads: found.downloads,
    dub: item.is_dubbled === true,
    hsub: item.is_hardsub === true,
    imdb,
    title_fa: cleanText(item.title_fa),
    year: Number(item.year) || 0,
    image: imageOf(item),
    type,
    error: null,
  };
}

async function fetchEntries(candidates) {
  const out = [];
  let i = 0;
  async function worker() {
    while (true) {
      const idx = i++;
      if (idx >= candidates.length) return;
      const item = candidates[idx];
      const url = BASE + urlPath(item.url);
      try {
        const html = await fetchText(url, 3);
        const entry = makeEntry(item, html);
        if (!entry) {
          console.log(`skip (no links): ${url}`);
          continue;
        }
        out.push(entry);
      } catch (e) {
        console.log(`skip (${e.message}): ${url}`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return out;
}

async function main() {
  const entries = fs.existsSync(OUT_JSON) ? JSON.parse(fs.readFileSync(OUT_JSON, 'utf8')) : [];
  const byUrl = new Map(entries.map((e) => [e.url, e]));
  const f2m = fs.existsSync(F2M_JSON) ? JSON.parse(fs.readFileSync(F2M_JSON, 'utf8')) : [];
  const f2mHasLinks = new Set();
  for (const e of f2m) {
    if ((e.downloads || []).some((d) => d && d.url)) f2mHasLinks.add(itemKey(e.url));
  }

  const listing = await loadListing();

  // Backfill covers for entries saved before images were stored (or whose
  // listing image was added later).
  let backfilled = 0;
  for (const e of entries) {
    if (e.image) continue;
    const item = listing.get(itemKey(e.url));
    const img = imageOf(item);
    if (img) { e.image = img; backfilled++; }
  }

  const candidates = [];
  for (const item of listing.values()) {
    const key = itemKey(item.url);
    if (f2mHasLinks.has(key)) continue; // already in the main source with links
    const url = BASE + urlPath(item.url);
    if (byUrl.has(url)) continue;
    candidates.push(item);
  }
  console.log(`listing posts: ${listing.size}, new pages to fetch: ${candidates.length}, covers backfilled: ${backfilled}`);

  const fresh = await fetchEntries(candidates.slice(0, MAX_NEW));
  if (!fresh.length && !backfilled) {
    console.log('nothing new, data unchanged');
    return;
  }
  for (const e of fresh) byUrl.set(e.url, e);
  const merged = [...byUrl.values()].sort((a, b) => a.url.localeCompare(b.url));
  fs.writeFileSync(OUT_JSON, JSON.stringify(merged, null, 2));
  const links = merged.reduce((n, e) => n + (e.downloads || []).length, 0);
  console.log(`added: ${fresh.length}, entries: ${merged.length}, links: ${links}, images: ${merged.filter((e) => e.image).length}`);
}

main().catch((e) => {
  console.error('f2mreel refresh failed:', e.message);
  process.exitCode = 1;
});
