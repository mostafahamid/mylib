// Fetches trending/popular lists from TMDB and stores tmdb ids.
// Run: TMDB_KEY=... TMDB_PROXY=http://127.0.0.1:10808 bun enrich_trending.js
import fs from "node:fs";

const KEY = process.env.TMDB_KEY || "";
const TOKEN = process.env.TMDB_TOKEN || "";
const PROXY = process.env.TMDB_PROXY || "";
const PAGES = Number(process.env.PAGES || 5);

if (!KEY && !TOKEN) { console.error("missing key"); process.exit(1); }

async function api(path, params = {}) {
  const url = new URL("https://api.themoviedb.org/3" + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  const headers = { accept: "application/json" };
  if (TOKEN) headers.authorization = "Bearer " + TOKEN;
  else url.searchParams.set("api_key", KEY);
  const res = await fetch(url, { headers, ...(PROXY ? { proxy: PROXY } : {}) });
  if (!res.ok) throw new Error(res.status + " " + res.statusText);
  return res.json();
}

const sets = { movie: { week: new Set(), month: new Set(), year: new Set() }, tv: { week: new Set(), month: new Set(), year: new Set() } };

async function collect(media, endpoint, target, pages) {
  for (let p = 1; p <= pages; p++) {
    const data = await api(endpoint, { page: p });
    for (const r of data.results || []) sets[media][target].add(r.id);
    if (p >= (data.total_pages || 1)) break;
  }
}

// week: trending
await collect("movie", "/trending/movie/week", "week", PAGES);
await collect("tv", "/trending/tv/week", "week", PAGES);
// month: popular
await collect("movie", "/movie/popular", "month", PAGES);
await collect("tv", "/tv/popular", "month", PAGES);
// year: top rated
await collect("movie", "/movie/top_rated", "year", PAGES);
await collect("tv", "/tv/top_rated", "year", PAGES);

const out = {
  movie: { week: [...sets.movie.week], month: [...sets.movie.month], year: [...sets.movie.year] },
  tv: { week: [...sets.tv.week], month: [...sets.tv.month], year: [...sets.tv.year] },
};
fs.writeFileSync("trending.json", JSON.stringify(out));
console.log("trending saved", Object.values(out).reduce((a,b)=>a+Object.values(b).reduce((x,y)=>x+y.length,0),0));
