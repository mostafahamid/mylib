// Backfills original_language / origin_country (and genres) into tmdb_cache.json.
// Run: TMDB_KEY=... TMDB_PROXY=http://127.0.0.1:10808 bun backfill_region.js
import fs from "node:fs";

const KEY = process.env.TMDB_KEY || "";
const TOKEN = process.env.TMDB_TOKEN || "";
const PROXY = process.env.TMDB_PROXY || "";
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 16));
const FORCE = process.env.FORCE === "1";

const cache = JSON.parse(fs.readFileSync("tmdb_cache.json", "utf8"));
cache.items = cache.items || {};

const jobs = Object.entries(cache.items).filter(([, v]) => {
  if (!v || v.miss || !v.id) return false;
  if (FORCE) return true;
  return !v.ol || !v.oc || !(v.g && v.g.length);
});
console.log(`entries needing region/genres: ${jobs.length}`);

async function api(item) {
  const path = `/${item.m === "tv" ? "tv" : "movie"}/${item.id}`;
  const url = new URL("https://api.themoviedb.org/3" + path);
  url.searchParams.set("language", "en-US");
  const headers = { accept: "application/json" };
  if (TOKEN) headers.authorization = "Bearer " + TOKEN;
  else url.searchParams.set("api_key", KEY);
  for (let i = 0; i < 5; i++) {
    const res = await fetch(url, { headers, ...(PROXY ? { proxy: PROXY } : {}) });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after") || 2) * 1000));
      continue;
    }
    if (!res.ok) throw new Error(res.status);
    return res.json();
  }
  throw new Error("rate limited");
}

let cursor = 0;
let done = 0;
let filled = 0;

async function worker() {
  while (cursor < jobs.length) {
    const [key, item] = jobs[cursor++];
    try {
      const data = await api(item);
      if (data.original_language) item.ol = data.original_language;
      if (Array.isArray(data.origin_country)) item.oc = data.origin_country;
      const names = (data.genres || []).map((g) => g.name).filter(Boolean);
      if (names.length && !(item.g && item.g.length)) item.g = names;
      filled++;
    } catch (e) {
      // leave as-is on failure
    }
    done++;
    if (done % 500 === 0) {
      fs.writeFileSync("tmdb_cache.json", JSON.stringify(cache));
      console.log(`${done}/${jobs.length} processed, touched: ${filled}`);
    }
  }
}

if (!KEY && !TOKEN) {
  console.error("Missing key");
  process.exit(1);
}

const started = Date.now();
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
fs.writeFileSync("tmdb_cache.json", JSON.stringify(cache));
const secs = Math.round((Date.now() - started) / 1000);
console.log(`DONE in ${secs}s - processed: ${done}, touched: ${filled}`);
console.log("next: bun build_site.js   then   (cd android && ./gradlew assembleDebug)");
