// Scrape titles from bamabin.com sitemaps via proxy.
// Download links on bamabin are behind a subscription, so this collects titles only.
// Usage: TMDB_PROXY=http://127.0.0.1:10808 bun scrape_bamabin.js
import fs from "node:fs";

const PROXY = process.env.TMDB_PROXY || process.env.PROXY || "";
const OUT_JSON = "bamabin_links.json";
const LIMIT = Number(process.env.LIMIT || 0);
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY || 10));

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function fetchText(url, retries = 4) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, ...(PROXY ? { proxy: PROXY } : {}) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.text();
    } catch (e) {
      if (i === retries - 1) throw e;
      await sleep(1000 * (i + 1));
    }
  }
  throw new Error("max retries");
}

async function main() {
  // collect sitemap urls
  const idx = await fetchText("https://bamabin.com/sitemap_index.xml");
  const smUrls = [...idx.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim())
    .filter((u) => /movies-sitemap|series-sitemap|animations-sitemap|anime-sitemap/.test(u));
  console.log("sitemaps:", smUrls.length);

  let urls = [];
  for (const sm of smUrls) {
    try {
      const xml = await fetchText(sm);
      const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim())
        .filter((u) => /\/movies\/[^/]+\/$|\/series\/[^/]+\/$/.test(u));
      urls.push(...locs);
    } catch (e) { console.error("sitemap fail", sm, e.message); }
  }
  urls = [...new Set(urls)];
  if (LIMIT) urls = urls.slice(0, LIMIT);
  console.log("content urls:", urls.length);

  const results = [];
  let cursor = 0;
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= urls.length) return;
      const url = urls[i];
      const entry = { url, title: "", downloads: [] };
      try {
        const html = await fetchText(url);
        const tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        entry.title = tm ? tm[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() : "";
        // look for any direct media/download urls
        const links = new Set();
        for (const m of html.matchAll(/href="(https?:\/\/[^"]+)"/gi)) {
          const u = m[1];
          if (/\.(mp4|mkv|avi|mov|webm)(\?|$)/i.test(u)) links.add(u);
        }
        entry.downloads = [...links];
      } catch (e) { entry.error = e.message; }
      results.push(entry);
      if ((i + 1) % 50 === 0) console.log("progress", i + 1, "/", urls.length);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2));
  const withLinks = results.filter((r) => r.downloads && r.downloads.length).length;
  console.log("DONE. pages:", results.length, "with free download links:", withLinks);
}

main().catch((e) => { console.error(e); process.exit(1); });