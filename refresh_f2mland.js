const { extractMedia } = require('./source_media.cjs');
// Quick update for the f2mland source.
// Reads the source's quick-search API, adds posts that are missing from
// f2mland_links.json, and tags every entry with dub / hardsub / imdb / Persian title.
// Runs before build_site.js; a failure never stops the update pipeline.

const fs = require('fs');
const { fetchText, extractTitle, extractDownloads, loadDeadSet } = require('./f2mland_lib.js');

const BASE = 'https://www.f2mland.top';
const OUT_JSON = 'f2mland_links.json';
const LIMIT = Number(process.env.REFRESH_LIMIT || 500);
const CONCURRENCY = Number(process.env.REFRESH_CONCURRENCY || 6);
// The API returns at most 1000 items per query and ignores page/offset.
// Old posts are reached with one query per year, newest first.
const YEARS_BACK = Number(process.env.REFRESH_YEARS || 60);
// Upper bound of new pages fetched in one run, so a run stays fast.
const MAX_NEW = Number(process.env.REFRESH_MAX_NEW || 200);

const SORTS = ['release_date%3Adesc', 'modified_at%3Adesc'];

function itemKey(item) {
  const num = String(item.url || '').match(/^\/(\d+)\//);
  if (num) return num[1];
  const path = String(item.url || '').split('?')[0];
  return path ? path : '';
}

// Key of a stored entry, built the same way as itemKey().
// A post URL is /12345/slug/; a series URL is /series/slug/ (no numeric id).
function entryKey(url) {
  const path = String(url || '').replace(BASE, '').split('?')[0];
  const num = path.match(/^\/(\d+)\//);
  if (num) return num[1];
  return path;
}

// Drop repeated entries: keep one per URL and merge their download lists.
function dedupe(list) {
  const byUrl = new Map();
  for (const e of list) {
    const prev = byUrl.get(e.url);
    if (!prev) {
      byUrl.set(e.url, e);
      continue;
    }
    const seen = new Set((prev.downloads || []).map((d) => d.url));
    for (const d of (e.downloads || [])) {
      if (!seen.has(d.url)) { prev.downloads.push(d); seen.add(d.url); }
    }
    for (const k of ['dub', 'hsub', 'imdb', 'title_fa']) {
      if (prev[k] === undefined && e[k] !== undefined) prev[k] = e[k];
    }
    if (!prev.title && e.title) prev.title = e.title;
  }
  return [...byUrl.values()];
}

async function fetchListing(items, query, label) {
  const url = `${BASE}/quick-search?q=${encodeURIComponent(query)}&sort=release_date%3Adesc&limit=${LIMIT}`;
  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; MyLibraryBot/1.0)' },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const list = Array.isArray(data) ? data : (data && (data.data || data.results)) || [];
    let added = 0;
    for (const item of list) {
      const key = itemKey(item);
      if (!key || items.has(key)) continue;
      items.set(key, item);
      added++;
    }
    return { count: list.length, added };
  } catch (e) {
    console.error(`listing ${label} failed: ${e.message}`);
    return { count: 0, added: 0 };
  }
}

async function loadListing() {
  const items = new Map();
  for (const sort of SORTS) {
    const r = await fetchListing(items, '', sort);
    console.log(`listing ${sort}: ${r.count} items, ${r.added} new keys`);
  }

  const thisYear = new Date().getFullYear() + 1;
  let yearsAdded = 0;
  for (let y = thisYear; y >= thisYear - YEARS_BACK; y--) {
    const r = await fetchListing(items, String(y), `year ${y}`);
    yearsAdded += r.added;
  }
  console.log(`year queries: ${YEARS_BACK + 1} requests, ${yearsAdded} new keys`);
  return items;
}

function tagsOf(item) {
  const tags = {};
  if (item.is_dubbled === true) tags.dub = true;
  if (item.is_hardsub === true) tags.hsub = true;
  if (item.imdb_id && /^tt\d+$/.test(String(item.imdb_id))) tags.imdb = String(item.imdb_id);
  const tfa = String(item.title_fa || '').trim();
  if (tfa) tags.title_fa = tfa;
  return tags;
}

async function fetchNewEntries(missing) {
  const out = [];
  let i = 0;
  async function worker() {
    while (true) {
      const idx = i++;
      if (idx >= missing.length) return;
      const { url } = missing[idx];
      try {
        const html = await fetchText(url, 3);
        const downloads = extractDownloads(html);
        if (!downloads.length) {
          console.log(`skip (no links): ${url}`);
          continue;
        }
        out.push({ url, title: extractTitle(html), downloads, ...extractMedia(html), error: null });
      } catch (e) {
        console.log(`skip (${e.message}): ${url}`);
      }
    }
  }
  const workers = [];
  for (let w = 0; w < CONCURRENCY; w++) workers.push(worker());
  await Promise.all(workers);
  return out;
}

async function main() {
  if (!fs.existsSync(OUT_JSON)) {
    console.log('no f2mland_links.json yet, nothing to update');
    return;
  }
  let entries = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'));
  const listing = await loadListing();
  const dead = loadDeadSet();
  if (dead.size) {
    for (const [key, item] of listing) {
      const u = item.url && item.url.startsWith('http') ? item.url : BASE + (item.url || '');
      if (dead.has(u)) listing.delete(key);
    }
  }
  if (!listing.size) {
    console.log('listing empty, keep data as is');
    return;
  }

  const beforeDedupe = entries.length;
  entries = dedupe(entries);
  if (entries.length !== beforeDedupe) console.log(`removed ${beforeDedupe - entries.length} duplicate entries`);

  const have = new Set();
  for (const e of entries) {
    const key = entryKey(e.url);
    if (key) have.add(key);
  }

  const missing = [];
  for (const [key, item] of listing) {
    if (have.has(key)) continue;
    const url = item.url && item.url.startsWith('http') ? item.url : BASE + (item.url || '');
    if (!url.startsWith(BASE) || !/^\/(\d+|series)\//.test(String(item.url || ''))) continue;
    missing.push({ url, key });
  }
  console.log(`entries: ${entries.length}, new posts found: ${missing.length}`);

  const fresh = await fetchNewEntries(missing.slice(0, MAX_NEW));
  for (const e of fresh) {
    const item = listing.get(entryKey(e.url));
    entries.push({ ...e, ...(item ? tagsOf(item) : {}) });
  }

  let tagged = 0;
  let dubCount = 0;
  let subCount = 0;
  let imdbCount = 0;
  for (const e of entries) {
    const item = listing.get(entryKey(e.url));
    if (!item) continue;
    const tags = tagsOf(item);
    let changed = false;
    for (const [k, v] of Object.entries(tags)) {
      if (e[k] !== v) { e[k] = v; changed = true; }
    }
    if (changed) tagged++;
    if (e.dub) dubCount++;
    if (e.hsub) subCount++;
    if (e.imdb) imdbCount++;
  }

  if (!fresh.length && !tagged) {
    console.log('nothing new, data unchanged');
    return;
  }

  entries.sort((a, b) => a.url.localeCompare(b.url));
  fs.writeFileSync(OUT_JSON, JSON.stringify(entries, null, 2));
  console.log(`added: ${fresh.length}, retagged: ${tagged}`);
  console.log(`with tags -> dub: ${dubCount}, hardsub: ${subCount}, imdb: ${imdbCount}`);
}

main().catch(e => {
  console.error('refresh failed:', e.message);
  process.exitCode = 0;
});
