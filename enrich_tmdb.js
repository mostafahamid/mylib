// Fetches poster / overview / rating / genres from TMDB and stores them in
// tmdb_cache.json. The API key never leaves this machine; the site only gets data.
//
// Usage:
//   TMDB_KEY=<v3 api key>    bun enrich_tmdb.js
//   TMDB_TOKEN=<v4 read token> bun enrich_tmdb.js
//
// Options (env):
//   DRY=1              parse titles only, no network
//   LIMIT=200          stop after N lookups (test run)
//   CONCURRENCY=8      parallel requests (default 8)
//   TMDB_LANG=fa-IR    language for overviews (default fa-IR, falls back to en-US)
//   TMDB_PROXY=http://127.0.0.1:10808   route requests through a local VPN/proxy
//                      (TMDB is blocked on some networks)
//   FORCE=1            ignore existing cache entries
import fs from "node:fs";
import { searchName, cacheKey, scoreHit } from "./tmdb_util.js";

const KEY = process.env.TMDB_KEY || "";
const TOKEN = process.env.TMDB_TOKEN || "";
const LANG = process.env.TMDB_LANG || "fa-IR";
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 8));
const LIMIT = Number(process.env.LIMIT || 0);
const FORCE = process.env.FORCE === "1";
const DRY = process.env.DRY === "1";
const PROXY = process.env.TMDB_PROXY || "";
const CACHE_FILE = "tmdb_cache.json";
const MIN_SCORE = 45;

// ---------- read titles from the built index ----------
function readIndex() {
  const src = fs.readFileSync("site/data-index.js", "utf8");
  const m = src.match(/LIB_INDEX=(\[[\s\S]*?\]);/);
  if (!m) throw new Error("LIB_INDEX not found in site/data-index.js");
  return JSON.parse(m[1]);
}

// ---------- http ----------
let rateLimited = 0;
async function api(path, params = {}, lang = LANG) {
  const url = new URL("https://api.themoviedb.org/3" + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  url.searchParams.set("language", lang);
  const headers = { accept: "application/json" };
  if (TOKEN) headers.authorization = "Bearer " + TOKEN;
  else url.searchParams.set("api_key", KEY);

  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { headers, ...(PROXY ? { proxy: PROXY } : {}) });
    if (res.status === 429) {
      rateLimited++;
      const wait = Number(res.headers.get("retry-after") || 2) * 1000;
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${path}`);
    return res.json();
  }
  throw new Error("rate limited");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- main ----------
const index = readIndex();
const cache = (() => {
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
  } catch (_) {
    return { lang: LANG, genres: {}, items: {} };
  }
})();
cache.items = cache.items || {};
cache.genres = cache.genres || {};
cache.lang = LANG;

if (DRY) {
  const rows = index.filter((r) => r[1] >= 2015).slice(0, 25);
  console.log("DRY RUN - parsed search names:");
  for (const r of rows) {
    console.log(String(r[1]).padEnd(5), "|", r[0].slice(0, 48).padEnd(48), "=>", searchName(r[0]));
  }
  const withName = index.filter((r) => searchName(r[0])).length;
  console.log(`\nparseable: ${withName} / ${index.length}`);
  process.exit(0);
}

if (!KEY && !TOKEN) {
  console.error("Missing key. Run: TMDB_KEY=<your v3 key> bun enrich_tmdb.js");
  console.error("   or:  TMDB_TOKEN=<your v4 read token> bun enrich_tmdb.js");
  process.exit(1);
}

// genre id -> name
async function loadGenres() {
  for (const [media, path] of [["movie", "/genre/movie/list"], ["tv", "/genre/tv/list"]]) {
    if (cache.genres[media]) continue;
    const data = await api(path);
    cache.genres[media] = Object.fromEntries((data.genres || []).map((g) => [g.id, g.name]));
  }
}

function save() {
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
}

const jobs = [];
const seen = new Set();
for (const row of index) {
  const key = cacheKey(row[0], row[2], row[1]);
  if (!key || seen.has(key)) continue;
  seen.add(key);
  if (!FORCE && cache.items[key]) continue;
  jobs.push({ key, title: row[0], type: row[2], year: row[1] });
}

console.log(`index: ${index.length} | unique lookups to do: ${jobs.length} | cache: ${Object.keys(cache.items).length}`);

let done = 0;
let matched = 0;
const work = LIMIT ? jobs.slice(0, LIMIT) : jobs;
let cursor = 0;

async function worker() {
  while (cursor < work.length) {
    const job = work[cursor++];
    const name = searchName(job.title);
    const media = job.type === 1 ? "tv" : "movie";
    try {
      // site titles carry noise ("Shrek 5 2027 5", "#Love 2026 #"),
      // so try the full name, then drop trailing tokens.
      const tokens = name.split(" ").filter(Boolean);
      const variants = [name];
      if (tokens.length > 2) variants.push(tokens.slice(0, -1).join(" "));
      if (tokens.length > 3) variants.push(tokens.slice(0, -2).join(" "));

      let best = null;
      let bestScore = -1;
      for (const query of variants) {
        const params = { query, include_adult: "false" };
        if (job.year) {
          if (media === "tv") params.first_air_date_year = job.year;
          else params.year = job.year;
        }
        let results = (await api(`/search/${media}`, params)).results || [];

        // retry without the year when nothing came back
        if (!results.length && job.year) {
          delete params.year;
          delete params.first_air_date_year;
          results = (await api(`/search/${media}`, params)).results || [];
        }

        for (const hit of results.slice(0, 8)) {
          const s = scoreHit(hit, query, job.year, media);
          if (s > bestScore) {
            bestScore = s;
            best = hit;
          }
        }
        if (bestScore >= MIN_SCORE) break;
      }

      if (best && bestScore >= MIN_SCORE) {
        const genres = cache.genres[media] || {};
        cache.items[job.key] = {
          id: best.id,
          m: media,
          p: best.poster_path || "",
          b: best.backdrop_path || "",
          r: best.vote_average || 0,
          ov: best.overview || "",
          g: (best.genre_ids || []).map((id) => genres[id]).filter(Boolean),
          n: (media === "tv" ? best.name : best.title) || "",
          on: (media === "tv" ? best.original_name : best.original_title) || "",
          y: +((best.release_date || best.first_air_date || "").slice(0, 4) || 0) || 0,
          ol: best.original_language || "",
          oc: (best.origin_country || []).map((c) => String(c).toUpperCase()),
        };
        matched++;

        // for TV, fetch detail to derive the broadcast weekday (air day)
        if (media === "tv") {
          try {
            const det = await api(`/tv/${best.id}`, {}, LANG);
            if (det.backdrop_path) cache.items[job.key].b = det.backdrop_path;
            const adDate = (det.next_episode_to_air && det.next_episode_to_air.air_date) || det.first_air_date || "";
            if (adDate) {
              const days = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
              // Date.getDay(): 0=Sunday; map to Persian weekday names above (index by getDay)
              const d = new Date(adDate + "T00:00:00Z");
              if (!isNaN(d.getTime())) cache.items[job.key].ad = days[d.getUTCDay()];
            }
            if (det.status) cache.items[job.key].st = det.status;
          } catch (_) {}
        }

        // overview missing in the requested language? try english once
        if (!cache.items[job.key].ov) {
          const alt = await api(media === "tv" ? `/tv/${best.id}` : `/movie/${best.id}`, {}, "en-US");
          if (alt && alt.overview) cache.items[job.key].ov = alt.overview;
        }
      } else {
        // remember the miss so reruns stay fast
        cache.items[job.key] = { miss: 1 };
      }
    } catch (e) {
      console.error("fail:", job.key, e.message);
    }

    done++;
    if (done % 200 === 0) {
      save();
      const pct = ((done / work.length) * 100).toFixed(1);
      console.log(`${done}/${work.length} (${pct}%) matched: ${matched} rate-limited: ${rateLimited}`);
    }
  }
}

await loadGenres();
const started = Date.now();
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
save();

const secs = Math.round((Date.now() - started) / 1000);
console.log(`DONE in ${secs}s - lookups: ${done}, matched: ${matched}, misses: ${done - matched}`);
console.log(`cache file: ${CACHE_FILE} (${(fs.statSync(CACHE_FILE).size / 1048576).toFixed(1)} MB)`);
console.log("next: bun build_site.js   then   (cd android && ./gradlew assembleDebug)");
