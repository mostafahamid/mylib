// Backfills backdrop_path (b) and original title (on) into tmdb_cache.json
// for entries that were cached before those fields existed.
// Usage: TMDB_KEY=... TMDB_PROXY=http://127.0.0.1:10808 bun backfill_backdrop.js
import fs from "node:fs";
const KEY = process.env.TMDB_KEY || "";
const TOKEN = process.env.TMDB_TOKEN || "";
const LANG = process.env.TMDB_LANG || "fa-IR";
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 8));
const LIMIT = Number(process.env.LIMIT || 0);
const PROXY = process.env.TMDB_PROXY || "";
const CACHE_FILE = "tmdb_cache.json";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path) {
  const url = new URL("https://api.themoviedb.org/3" + path);
  url.searchParams.set("language", LANG);
  const headers = { accept: "application/json" };
  if (TOKEN) headers.authorization = "Bearer " + TOKEN;
  else url.searchParams.set("api_key", KEY);
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { headers, ...(PROXY ? { proxy: PROXY } : {}) });
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") || 2) * 1000;
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${path}`);
    return res.json();
  }
  throw new Error("rate limited");
}

const cache = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
cache.items = cache.items || {};

const jobs = [];
for (const [key, it] of Object.entries(cache.items)) {
  if (!it || it.miss) continue;
  if (!it.id || !it.m) continue;
  if (it.b && it.on) continue;
  jobs.push({ key, it });
}
console.log("jobs:", jobs.length);
const work = LIMIT ? jobs.slice(0, LIMIT) : jobs;
let cursor = 0, done = 0, updated = 0;

async function worker() {
  while (cursor < work.length) {
    const { key, it } = work[cursor++];
    try {
      const media = it.m === "tv" ? "tv" : "movie";
      const det = await api(`/${media}/${it.id}`);
      let changed = false;
      if (det.backdrop_path && !it.b) { cache.items[key].b = det.backdrop_path; changed = true; }
      const on = media === "tv" ? det.original_name : det.original_title;
      if (on && !it.on) { cache.items[key].on = on; changed = true; }
      if (changed) updated++;
    } catch (e) {
      console.error("fail", key, e.message);
    }
    done++;
    if (done % 500 === 0) {
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
      console.log(done, "/", work.length, "updated:", updated);
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
console.log("DONE done:", done, "updated:", updated);