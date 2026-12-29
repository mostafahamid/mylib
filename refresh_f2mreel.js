// Incremental scraper for f2mreel.top.
// Uses the same quick-search API as f2mland.top and stores pages in
// f2mreel_links.json:
// - every series page (f2mland often has only the first episodes, while the
//   f2mreel page lists all released episodes with dub/sub options);
// - movie pages that are missing from f2mland (or have no links there).
// Pages are re-fetched when the listing's modified_at changes, so new episodes
// of an already stored series are picked up on the next run.
//
// Run: bun refresh_f2mreel.js
const fs = require('fs');
const { fetchText } = require('./f2mland_lib.js');
const { cleanText, extractReelDownloads } = require('./f2mreel_lib.js');

const BASE = 'https://www.f2mreel.top';
const OUT_JSON = 'f2mreel_links.json';
const F2M_JSON = 'f2mland_links.json';
const LIMIT = Number(process.env.REEL_LIMIT || 1000);
const CONCURRENCY = Number(process.env.REEL_CONCURRENCY || 8);
const YEARS_BACK = Number(process.env.REEL_YEARS || 60);
const MAX_NEW = Number(process.env.REEL_MAX_NEW || 0); // 0 = no cap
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

function isSeriesPath(url) {
  return urlPath(url).startsWith('/series/');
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
  const type = isSeriesPath(item.url) ? 'series' : 'movie';
  const found = extractReelDownloads(html);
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
    modified_at: Number(item.modified_at) || 0,
    type,
    error: null,
  };
}

// Returns [{ item, entry }] for pages that downloaded and parsed. A page with
// no download links still returns an entry with downloads: [] so it is stored
// (and not retried until modified_at changes); failed requests are left out.
async function fetchEntries(candidates) {
  const out = [];
  let i = 0;
  let done = 0;
  async function worker() {
    while (true) {
      const idx = i++;
      if (idx >= candidates.length) return;
      const item = candidates[idx];
      const url = BASE + urlPath(item.url);
      try {
        const html = await fetchText(url, 3);
        const entry = makeEntry(item, html);
        if (!entry.downloads.length) console.log(`no links: ${url}`);
        out.push({ item, entry });
      } catch (e) {
        console.log(`skip (${e.message}): ${url}`);
      }
      done++;
      if (done % 100 === 0) console.log(`progress: ${done}/${candidates.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return out;
}

async function main() {
  const { hasGap } = await import('./catalog_quality.mjs');
  const entries = fs.existsSync(OUT_JSON) ? JSON.parse(fs.readFileSync(OUT_JSON, 'utf8')) : [];
  const byUrl = new Map(entries.map((e) => [e.url, e]));
  const f2m = fs.existsSync(F2M_JSON) ? JSON.parse(fs.readFileSync(F2M_JSON, 'utf8')) : [];
  const f2mHasLinks = new Set();
  for (const e of f2m) {
    if ((e.downloads || []).some((d) => d && d.url)) f2mHasLinks.add(itemKey(e.url));
  }

  const listing = process.env.REEL_GAPS_ONLY === '1' ? new Map() : await loadListing();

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
    const url = BASE + urlPath(item.url);
    const existing = byUrl.get(url);
    const modified = Number(item.modified_at) || 0;
    const stale = !existing || (Number(existing.modified_at) || 0) !== modified;
    if (!stale) continue;
    if (isSeriesPath(item.url)) {
      // Always keep series pages up to date: new episodes arrive as updates.
      candidates.push(item);
    } else if (!f2mHasLinks.has(key) || existing) {
      // Movies: fill gaps in f2mland, and refresh movies this source tracks.
      candidates.push(item);
    }
  }
  console.log(`listing posts: ${listing.size}, pages to fetch: ${candidates.length}, covers backfilled: ${backfilled}`);

  const scheduled = new Set(candidates.map(x => itemKey(x.url)));
  const repairs = entries.filter(e => e.type === 'series' && !scheduled.has(itemKey(e.url)) &&
    hasGap(e.downloads));
  console.log('series with internal episode gaps:', repairs.length);
  for (const e of repairs) candidates.push({url:urlPath(e.url), repair:true});
  const batch = MAX_NEW > 0 ? candidates.slice(0, MAX_NEW) : candidates;
  const fresh = await fetchEntries(batch);
  if (!fresh.length && !backfilled) {
    console.log('nothing new, data unchanged');
    return;
  }
  let added = 0;
  let updated = 0;
  for (const { item, entry } of fresh) {
    const prev = byUrl.get(entry.url);
    if (item.repair) {
      const known = new Set(prev.downloads.map(d => `${d.season}:${d.episode}`));
      const extra = entry.downloads.filter(d => d.episode > 0 && !known.has(`${d.season}:${d.episode}`));
      if (extra.length) {
        prev.downloads.push(...extra);
        updated++;
        console.log('recovered episode links:', entry.url, extra.length);
      }
      continue;
    }
    if (!prev) added++;
    else updated++;
    if (prev && !entry.downloads.length && (prev.downloads || []).length) {
      // A temporarily empty page must not wipe already stored links.
      if (!prev.image && entry.image) prev.image = entry.image;
      continue;
    }
    if (prev?.type === 'series') {
      const present = new Set(entry.downloads.map(d => `${d.season}:${d.episode}:${d.dub}:${d.quality}`));
      for (const d of prev.downloads)
        if (!present.has(`${d.season}:${d.episode}:${d.dub}:${d.quality}`)) entry.downloads.push(d);
    }
    byUrl.set(entry.url, entry);
  }
  const merged = [...byUrl.values()].sort((a, b) => a.url.localeCompare(b.url));
  fs.writeFileSync(OUT_JSON, JSON.stringify(merged, null, 2));
  const links = merged.reduce((n, e) => n + (e.downloads || []).length, 0);
  console.log(`added: ${added}, updated: ${updated}, entries: ${merged.length}, links: ${links}, images: ${merged.filter((e) => e.image).length}`);
}

main().catch((e) => {
  console.error('f2mreel refresh failed:', e.message);
  process.exitCode = 1;
});
