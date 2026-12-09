// Backfill broadcast weekday ("air day") for cached TV titles.
// Usage: TMDB_KEY=... TMDB_PROXY=http://127.0.0.1:10808 bun backfill_airday.js
import fs from "node:fs";

const KEY = process.env.TMDB_KEY || "";
const TOKEN = process.env.TMDB_TOKEN || "";
const PROXY = process.env.TMDB_PROXY || "";
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 8));
const CACHE_FILE = "tmdb_cache.json";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path) {
  const url = new URL("https://api.themoviedb.org/3" + path);
  if (TOKEN) {} else url.searchParams.set("api_key", KEY);
  const headers = { accept: "application/json" };
  if (TOKEN) headers.authorization = "Bearer " + TOKEN;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { headers, ...(PROXY ? { proxy: PROXY } : {}) });
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") || 2) * 1000;
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return res.json();
  }
  throw new Error("rate limited");
}

const cache = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
cache.items = cache.items || {};

const DAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];

function airDay(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr + "T00:00:00Z");
  if (isNaN(d.getTime())) return "";
  return DAYS[d.getUTCDay()];
}

const jobs = [];
for (const [key, v] of Object.entries(cache.items)) {
  if (!v || v.miss) continue;
  if (v.m !== "tv") continue;
  if (v.ad) continue;
  if (!v.id) continue;
  jobs.push({ key, id: v.id });
}
console.log("tv items needing air day:", jobs.length);

let cursor = 0;
let done = 0;
let updated = 0;
async function worker() {
  while (cursor < jobs.length) {
    const job = jobs[cursor++];
    try {
      const det = await api(`/tv/${job.id}`);
      const adDate = (det.next_episode_to_air && det.next_episode_to_air.air_date) || det.first_air_date || "";
      const ad = airDay(adDate);
      if (ad) { cache.items[job.key].ad = ad; updated++; }
      if (det.status) cache.items[job.key].st = det.status;
    } catch (e) {
      // ignore
    }
    done++;
    if (done % 100 === 0) {
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
      console.log(`${done}/${jobs.length} updated:${updated}`);
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
console.log("DONE. updated:", updated, "/", jobs.length);