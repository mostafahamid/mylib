// Covers for titles that TMDB does not have: the poster of the source post.
// Reads f2mland_links.json, asks the source's quick-search API for each post's
// image, and writes posters.json { postUrl: imageUrl }. Pages without an image
// in the API are opened once (POSTER_FETCH_MAX pages per run) and read from
// their og:image tag. build_site.js uses this file when TMDB has no poster.
//
//   node enrich_posters.js
//   POSTER_FETCH_MAX=600 node enrich_posters.js     also open that many pages
const fs = require("fs");

const BASE = "https://www.f2mland.top";
const LINKS = "f2mland_links.json";
const ZLINKS = "zardfilm_links.json";
const MANUAL = "posters_manual.json";
const OUT = "posters.json";
const YEARS_BACK = Number(process.env.REFRESH_YEARS || 60);
const LIMIT = Number(process.env.REFRESH_LIMIT || 500);
const FETCH_MAX = Number(process.env.POSTER_FETCH_MAX || 0);
const CONCURRENCY = Number(process.env.POSTER_CONCURRENCY || 4);

const SORTS = ["release_date%3Adesc", "modified_at%3Adesc"];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// /12345/slug/ -> "12345"; /series/slug/ -> "/series/slug/"
function entryKey(url) {
  const path = String(url || "").replace(BASE, "").split("?")[0];
  const num = path.match(/^\/(\d+)\//);
  if (num) return num[1];
  return path;
}

function absolute(img) {
  const s = String(img || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  return BASE + (s.startsWith("/") ? "" : "/") + s;
}

// image of every post in the source listing
async function listImages() {
  const map = new Map();
  async function query(q, label) {
    const url = `${BASE}/quick-search?q=${encodeURIComponent(q)}&sort=release_date%3Adesc&limit=${LIMIT}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (compatible; MyLibraryBot/1.0)" } });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        const list = Array.isArray(data) ? data : (data && (data.data || data.results)) || [];
        for (const item of list) {
          if (item.type && item.type !== "post") continue;
          const key = entryKey(item.url);
          const img = absolute(item.image);
          if (key && img && !map.has(key)) map.set(key, img);
        }
        return list.length;
      } catch (e) {
        if (attempt === 2) {
          console.error(`listing ${label} failed: ${e.message}`);
          return 0;
        }
        await sleep(1500 * (attempt + 1));
      }
    }
    return 0;
  }

  for (const sort of SORTS) console.log(`listing ${sort}: ${await query("", sort)} items`);
  const thisYear = new Date().getFullYear() + 1;
  for (let y = thisYear; y >= thisYear - YEARS_BACK; y--) await query(String(y), `year ${y}`);
  console.log(`listing images: ${map.size} posts`);
  return map;
}

// One page, one goal: the og:image tag. Short timeout, no retries, so a slow
// page cannot fill memory in a long run.
async function pageImage(url) {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "fa-IR,fa;q=0.9,en;q=0.8",
      },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return "";
    const html = await res.text();
    const m =
      html.match(/<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
    return m ? absolute(m[1]) : "";
  } catch (_) {
    return "";
  }
}

async function main() {
  if (!fs.existsSync(LINKS)) {
    console.log("no f2mland_links.json, nothing to do");
    return;
  }
  let entries = JSON.parse(fs.readFileSync(LINKS, "utf8"));
  // an old run may have stored the same post twice
  const seen = new Set();
  entries = entries.filter((e) => {
    if (!e.url || seen.has(e.url)) return false;
    seen.add(e.url);
    return true;
  });

  // covers that no automatic step can find (awards posters from Wikipedia) stay
  // in posters_manual.json and are merged into every run
  const manual = (() => {
    try {
      return JSON.parse(fs.readFileSync(MANUAL, "utf8"));
    } catch (_) {
      return {};
    }
  })();
  const previous = { ...manual, ...(() => {
    try {
      return JSON.parse(fs.readFileSync(OUT, "utf8"));
    } catch (_) {
      return {};
    }
  })() };

  const images = await listImages();
  const out = {};
  let fromList = 0;
  const missing = [];
  for (const e of entries) {
    const img = images.get(entryKey(e.url));
    if (img) {
      out[e.url] = img;
      fromList++;
    } else if (previous[e.url]) {
      out[e.url] = previous[e.url]; // found on an earlier run
    } else {
      missing.push(e);
    }
  }
  // save the listing result first, so a later crash keeps the work
  fs.writeFileSync(OUT, JSON.stringify({ ...previous, ...out }, null, 1));

  const save = () => fs.writeFileSync(OUT, JSON.stringify({ ...previous, ...out }, null, 1));
  const fromPage = await pagesFor(missing, out, save, FETCH_MAX);

  // ---- second source: zardfilm - the rest of the site's titles ----
  let zMissing = [];
  if (process.env.PAUSE_ZARDFILM !== "1" && !fs.existsSync(".pause-zardfilm") && fs.existsSync(ZLINKS)) {
    let zEntries = [];
    try {
      zEntries = JSON.parse(fs.readFileSync(ZLINKS, "utf8"));
    } catch (_) {}
    for (const e of zEntries) {
      if (!e || !e.url) continue;
      if (out[e.url] || previous[e.url]) {
        out[e.url] = out[e.url] || previous[e.url];
      } else {
        zMissing.push(e);
      }
    }
    const zFound = await pagesFor(zMissing, out, save, FETCH_MAX, true);
    console.log(`zardfilm: ${zEntries.length} posts, ${zMissing.length} without cover, ${zFound} found now`);
  }

  const merged = { ...previous, ...out };
  fs.writeFileSync(OUT, JSON.stringify(merged, null, 1));

  const still = entries.filter((e) => !out[e.url]).length;
  console.log(`entries: ${entries.length}, cover from listing: ${fromList}, cover from page: ${fromPage}`);
  console.log(`posters.json: ${Object.keys(merged).length} covers, f2mland without cover: ${still}`);
}

// Opens posts one by one and stores the cover of each hit.
async function pagesFor(missing, out, save, budget, isZardfilm) {
  if (!budget || !missing.length) return 0;
  const todo = missing.slice(0, budget);
  let i = 0;
  let saved = 0;
  let found = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, 6) }, async () => {
    while (true) {
      const idx = i++;
      if (idx >= todo.length) return;
      let img = await pageImage(todo[idx].url);
      if (img && isZardfilm) img = await uprightZardfilm(img);
      if (img) {
        out[todo[idx].url] = img;
        found++;
      }
      if (++saved % 100 === 0) {
        save();
        console.log(`  progress: ${saved}/${todo.length}, covers: ${found}`);
      }
    }
  });
  await Promise.all(workers);
  save();
  console.log(`pages opened: ${todo.length}, images found: ${found}`);
  return found;
}

// zardfilm shares a wide "-h-" image; the poster shape "-v-" is next to it.
async function uprightZardfilm(url) {
  if (!/-h-zardfilm/i.test(url)) return url;
  const vertical = url.replace(/-h-zardfilm/i, "-v-zardfilm");
  try {
    const res = await fetch(vertical, { method: "HEAD", signal: AbortSignal.timeout(10000) });
    if (res.ok) return vertical;
  } catch (_) {}
  return url;
}

main().catch((e) => {
  console.error("poster update failed:", e.message);
  process.exitCode = 0;
});
