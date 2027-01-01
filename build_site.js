// Builds site/data-index.js + site/shards-N.js from f2mland_links.json + zardfilm_links.json
// Run: bun build_site.js
import { refreshPreviews } from "./refresh_previews.mjs";
import { fillStories, translateStories } from "./story_lookup.mjs";
import sourceMedia from "./source_media.cjs";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { collectDetails, describe } from "./catalog_details.mjs";

import { recoverLinks, matchSource } from "./recover_links.mjs";
import { extraEpisodes, mergeCards } from "./catalog_quality.mjs";
import { attachFiles } from "./donya_catalog.mjs";
import { addReel, updateZard, applyReelSwaps } from "./source_updates.mjs";
import { matches as reelMatches } from "./reel_restore.mjs";
import { health, unavailable } from "./check_catalog.mjs";
const missingFile = unavailable(health());
const edits = fs.existsSync("catalog_edits.json") ? JSON.parse(fs.readFileSync("catalog_edits.json", "utf8")) : {};
const changes = edits.titles || {};
const prior = new Map();
const previousFile = fs.existsSync(".tmp-previous.js") ? ".tmp-previous.js" : "site/data-index.js";
if (fs.existsSync(previousFile)) {
  const match = fs.readFileSync(previousFile, "utf8").match(/^window\.LIB_INDEX=(.+);$/m);
  if (match) try {
    for (const row of JSON.parse(match[1])) if (Array.isArray(row)) prior.set(row[12] || row[0], row);
  } catch { console.warn("Previous publication was incomplete, skipping change history"); }
}
import { cacheKey, extractName, normKey } from "./tmdb_util.js";
import { zipDirectory } from "./zip_site.js";

// Flat files in site/ (no subfolders): aapt2 on Windows writes asset paths with
// backslashes, which WebView cannot load from file:///android_asset/.
const OUT = "site";
const PER_SHARD = 150;
const MAX_MAIN = 3; // download buttons per title
const HAS_FA = /[\u0600-\u06FF]/;
const HAS_LATIN = /\p{Script=Latin}/u;

const TYPES = ["فیلم", "سریال", "انیمه", "انیمیشن", "کالکشن", "سایر"];

// TMDB returns genre names in English (fa-IR gives null), so translate them here.
const GENRE_FA = {
  Action: "اکشن",
  "Action & Adventure": "اکشن و ماجراجویی",
  Adventure: "ماجراجویی",
  Animation: "انیمیشن",
  Comedy: "کمدی",
  Crime: "جنایی",
  Documentary: "مستند",
  Drama: "درام",
  Family: "خانوادگی",
  Fantasy: "فانتزی",
  History: "تاریخی",
  Horror: "ترسناک",
  Kids: "کودکان",
  Music: "موسیقی",
  Mystery: "رازآلود",
  News: "خبری",
  Reality: "رئالیتی",
  Romance: "عاشقانه",
  "Sci-Fi & Fantasy": "علمی‌تخیلی و فانتزی",
  "Science Fiction": "علمی‌تخیلی",
  Soap: "سریال دنباله‌دار",
  "TV Movie": "فیلم تلویزیونی",
  Talk: "گفت‌وگومحور",
  Thriller: "هیجان‌انگیز",
  War: "جنگی",
  "War & Politics": "جنگی و سیاسی",
  Western: "وسترن",
};
const CODE = { movie: 0, series: 1, anime: 2, animation: 3, collection: 4, other: 5 };

const TAIL = [
  /\s*بدون سانسور\s+با\s+زیرنویس فارسی چسبیده\s*$/,
  /\s*بدون سانسور\s+و\s+زیرنویس فارسی\s*$/,
  /\s*بدون سانسور\s*$/,
  /\s*با\s+زیرنویس فارسی چسبیده\s*$/,
  /\s*زیرنویس فارسی چسبیده\s*$/,
  /\s*رایگان و کامل\s*$/,
  /\s*کامل و رایگان\s*$/,
  /\s*رایگان\s*$/,
];

function unescapeHtml(s) {
  return String(s || "")
    .replace(/&#0*39;|&#8217;|&rsquo;/g, "'")
    .replace(/&#0*34;|&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ");
}

function cleanTitle(raw) {
  let s = unescapeHtml(raw).replace(/\s+/g, " ").trim().replace(/^دانلود\s+/, "");
  let type = "other";
  const m = s.match(/^(فیلم|سریال|انیمیشن|انیمه|کالکشن|مراسم|استندآپ|استند)\s+/);
  if (m) {
    s = s.slice(m[0].length);
    type = { فیلم: "movie", سریال: "series", انیمیشن: "animation", انیمه: "anime", کالکشن: "collection" }[m[1]] || "other";
  }
  for (const re of TAIL) s = s.replace(re, "");
  return { title: s.replace(/\s+/g, " ").trim(), type };
}

function yearOf(title) {
  const m = title.match(/\b(19\d\d|20\d\d)\b/g);
  if (!m) return 0;
  const y = +m[m.length - 1];
  // titles like "Blade Runner 2099" are names, not release years
  return y >= 1900 && y <= 2028 ? y : 0;
}

function flags(q) {
  const t = String(q || "").toLowerCase();
  let f = 0;
  if (/2160|4k|\buhd\b/.test(t)) f |= 1;
  if (/1080/.test(t)) f |= 2;
  if (/720/.test(t)) f |= 4;
  if (/480/.test(t)) f |= 8;
  if (/دوبله|صوت|دوزبانه|dubbed|2dub|dual[.\-_ ]?audio/.test(t)) f |= 16;
  return f;
}

function qualityFromUrl(u) {
  const t = String(u || "").toLowerCase();
  if (/2160|4k/.test(t)) return "4K 2160p";
  if (/hq[_.\- ]?1080|1080p?[_.\- ]?hq/.test(t)) return "1080p HQ";
  if (/1080/.test(t)) return "1080p";
  if (/720/.test(t)) return "720p";
  if (/540/.test(t)) return "540p";
  if (/480/.test(t)) return "480p";
  if (/360/.test(t)) return "360p";
  // zardfilm download links carry the quality as a number (3=480, 4=720, 5=1080)
  const qm = t.match(/[?&]quality=(\d+)/);
  if (qm) return { 5: "1080p", 4: "720p", 3: "480p", 2: "480p", 1: "480p" }[qm[1]] || "";
  return "";
}

// ---------- link classification ----------
const EP_RE = /s\d{1,2}e\d{1,3}|[?&]episode=|\bقسمت\s*\d|فصل\s*\d/i;
const DUB_RE = /دوبله|دوزبانه|dubbed|dub\b|dual[.\-_ ]?audio|2dub/i;
const HARD_RE = /hardsub|hard[.\-_ ]?sub|چسبیده/i;
const SOFT_RE = /softsub|soft[.\-_ ]?sub|subbed|blusub|farsi[.\-_ ]?sub|\/sub\/|زیرنویس/i;
const NOSUB_RE = /no[.\-_ ]?sub|بدون[ \u200c]*زیر[ \u200c]*نویس/i;

function rankText(t) {
  t = String(t || "").toLowerCase();
  if (/2160|4k|uhd/.test(t)) return 4;
  if (/1080/.test(t)) return 3;
  if (/720/.test(t)) return 2;
  if (/540/.test(t)) return 1.5;
  if (/480/.test(t)) return 1;
  if (/360/.test(t)) return 0.5;
  const qm = t.match(/[?&]quality=(\d+)/);
  if (qm) return { 5: 3, 4: 2, 3: 1, 2: 1, 1: 1 }[qm[1]] || 0;
  return 0;
}

function rank(l) {
  return rankText((l.q || "") + " " + (l.u || ""));
}

function qLabel(l) {
  if (l.q) return l.q;
  const t = String(l.u || "").toLowerCase();
  if (/540/.test(t)) return "540p";
  if (/360/.test(t)) return "360p";
  const r = rank(l);
  return r === 4 ? "4K" : r === 3 ? "1080p" : r === 2 ? "720p" : r === 1 ? "480p" : "";
}

function subType(l) {
  const s = l.u + " " + l.l + " " + l.q;
  if (NOSUB_RE.test(s)) return "nosub";
  if (HARD_RE.test(s)) return "hard";
  if (SOFT_RE.test(s)) return "soft";
  // the post itself is a hardsub release (tag from refresh_f2mland.js)
  if (l.h) return "hard";
  return "";
}

function isDub(l) {
  // l.d: the whole post is a dubbed release (tag from refresh_f2mland.js)
  return l.d === 1 || DUB_RE.test(l.q + " " + l.l + " " + l.u);
}

// season + episode out of "S01E02", "?season=2&episode=5" or the label "قسمت 3"
const SE_RE = /s(\d{1,2})[.\-_ ]?e(\d{1,3})/i;
function epInfo(l) {
  // structured season/episode from the zardfilm parser
  if (l.season != null && l.episode != null && +l.episode > 0) {
    return { season: Math.max(1, +l.season), ep: +l.episode };
  }
  const s = (l.u || "") + " " + (l.l || "");
  let m = s.match(SE_RE);
  if (m) return { season: Math.max(1, +m[1]), ep: +m[2] };
  const em = l.u.match(/[?&]episode=(\d+)/i) || (l.l || "").match(/قسمت\s*(\d+)/) || (l.u || "").match(/قسمت\s*(\d+)/);
  if (!em) return null;
  const sm = l.u.match(/[?&]season=(\d+)/i) || (l.l || "").match(/فصل\s*(\d+)/);
  return { season: sm ? Math.max(1, +sm[1]) : 1, ep: +em[1] };
}

// season -> episode -> one link per quality
function buildSeasons(links) {
  const seasons = new Map();
  for (const l of links) {
    const info = epInfo(l);
    const s = info ? info.season : 0; // 0 = loose links, no episode number
    const e = info ? info.ep : 0;
    let eps = seasons.get(s);
    if (!eps) seasons.set(s, (eps = new Map()));
    for (const number of [e, ...extraEpisodes(l.u, s, e)]) {
      if (!eps.has(number)) eps.set(number, []);
      eps.get(number).push(number === e ? l : {...l, combined:true});
    }
  }

  const out = [];
  for (const [season, eps] of [...seasons].sort((a, b) => a[0] - b[0])) {
    const list = [];
    for (const [ep, arr] of [...eps].sort((a, b) => a[0] - b[0])) {
      const byQ = new Map();
      for (const l of arr) {
        // keep every distinct quality (1080p and 1080p HQ are different files);
        // dubbed links have no sub type, so f2mland's title-wide hard-sub flag
        // does not create a second dubbed copy next to the real dub link
        const dubFlag = isDub(l) ? 1 : 0;
        const key = l.restored ? l.u : `${qLabel(l)}|${dubFlag ? "dub" : subType(l)}|${dubFlag}|${!!l.combined}`;
        const prev = byQ.get(key);
        if (!prev || (missingFile(l.u) !== missingFile(prev.u) ? missingFile(prev.u) :
            String(l.u).length < String(prev.u).length)) byQ.set(key, l);
      }
      // normal releases first, then dubbed, each best quality first
      const sorted = [...byQ.values()].sort((a, b) =>
        (isDub(a) ? 1 : 0) - (isDub(b) ? 1 : 0) || Number(!!a.combined) - Number(!!b.combined) ||
        rank(b) - rank(a) || qLabel(a).localeCompare(qLabel(b))
      );
      list.push([ep, sorted.map((l) => [l.u, qLabel(l), subType(l), isDub(l) ? 1 : 0])]);
    }
    out.push([season, list]);
  }
  return out;
}

// Three quality buttons + every dubbed quality + one backup link.
// Episodic titles (series) keep every episode instead.
function curate(rawLinks) {
  const seen = new Set();
  const links = [];
  for (const l of rawLinks) {
    if (!l.u || seen.has(l.u)) continue;
    seen.add(l.u);
    links.push(l);
  }

  const episodic = links.some(l => l.explicit && epInfo(l)) || links.filter((l) => epInfo(l)).length >= 3;
  if (episodic) return { episodic: true, seasons: buildSeasons(links) };

  const byQuality = (a, b) => Number(missingFile(a.u)) - Number(missingFile(b.u)) ||
    rank(b) - rank(a) || String(a.u).length - String(b.u).length;
  const dubLinks = links.filter(isDub).sort(byQuality);
  const plain = links.filter((l) => !isDub(l)).sort(byQuality);

  const main = [];
  const usedRanks = new Set();
  for (const l of plain) {
    const r = rank(l);
    if (r && !usedRanks.has(r)) {
      usedRanks.add(r);
      main.push(l);
      if (main.length === MAX_MAIN) break;
    }
  }
  // fewer than three distinct qualities available: fill up with the best rest
  for (const l of plain) {
    if (main.length >= MAX_MAIN) break;
    if (!main.includes(l)) main.push(l);
  }
  // a dubbed-only post: keep a playable default, the dub list stays as is
  if (!main.length && dubLinks.length) main.push(dubLinks[0]);

  const dub = [];
  const dubRanks = new Set();
  for (const l of dubLinks) {
    const r = rank(l);
    // Links imported from the user's own files are always kept, even when the
    // online source already has a dubbed link of the same quality.
    if (dubRanks.has(r) && !l.local) continue;
    dubRanks.add(r);
    dub.push(l);
  }

  const taken = new Set([...main, ...dub].map((l) => l.u));
  const alt = plain.find((l) => !taken.has(l.u)) || dubLinks.find((l) => !taken.has(l.u)) || null;

  return { episodic: false, main, dub, alt };
}

const ser = (l) => [l.u, qLabel(l), l.sub ?? subType(l), ...(l.downloadOnly ? [l.d, "download"] : [])];

// ---------- collect ----------
// some scraped URLs carry HTML entities ("&#038;episode=3"), which break both the
// link and season/episode parsing
function fixUrl(u) {
  return String(u || "").replace(/&#0*38;|&amp;/g, "&").replace(/&#0*0?39;|&#8217;/g, "'").trim();
}

// Covers for titles TMDB does not have, taken from the source post (enrich_posters.js).
let posters = {};
try {
  posters = JSON.parse(fs.readFileSync("posters.json", "utf8"));
} catch (_) {}

const recs = new Map();
function push(title, type, links, tfa, img, source, metadata = {}) {
  const edit = changes[source] || {};
  if (edit.hidden) return;
  if (edit.links) links = edit.links.map(d => ({
    u: d.url, q: d.quality, l: d.label, d: Number(d.dub), h: Number(d.hsub), explicit: true
  }));
  const key = title.toLowerCase();
  let r = recs.get(key);
  if (!r) {
    r = { t: title, type, links: [] };
    recs.set(key, r);
  }
  if (!edit.links && matchSource(source)) r.match = source;
  if (/^https:\/\/www\.f2m(?:land|reel)\.top\//.test(source)) r.reelPath = new URL(source).pathname;
  if (edit.title) r.display = edit.title;
  if (!r.summary && metadata.summary) r.summary = metadata.summary;
  if (!r.trailer && metadata.trailer) r.trailer = metadata.trailer;
  if (edit.summary) r.summary = edit.summary;
  if (edit.trailer) r.trailer = edit.trailer;
  if (edit.introEnd) r.introEnd = edit.introEnd;
  if (edit.featured) r.featured = true;
  if (edit.updated) r.updated = Math.max(r.updated || 0, edit.updated);
  if (!r.tfa && tfa) r.tfa = tfa;
  if (!r.post && img) r.post = img;
  for (const raw of links) {
    const l = { ...raw, u: fixUrl(raw.u) };
    if (!l.u) continue;
    if (l.u === r.trailer || sourceMedia.isTrailer(l.u)) {
      if (!r.trailer && l.u.startsWith("https:")) r.trailer = l.u;
      continue;
    }
    if (!r.links.some((e) => e.u === l.u)) r.links.push(l);
  }
}

// f2mland and f2mreel use the same URL keys (/<id>/slug/ and /series/slug/).
// Map key -> title of the card f2mland already created, so an f2mreel entry
// for the same page adds its extra episode links to that card instead of
// creating a second card under a slightly different English title.
function sourceKey(u) {
  const p = String(u || "").replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/)[0];
  const num = p.match(/^\/(\d+)\//);
  if (num) return num[1];
  return p.replace(/\/+$/, "").toLowerCase();
}
const f2mTitleByKey = new Map();

// ---- source 1: f2mland ----
const f2m = JSON.parse(fs.readFileSync("f2mland_links.json", "utf8"));
for (const x of f2m) {
  const c = cleanTitle(x.title);
  if (!c.title) continue;
  let type = c.type;
  if (type === "other" && /\/series\//.test(x.url)) type = "series";
  // dub / hsub are title-level tags from the source (refresh_f2mland.js)
  const tag = { d: x.dub ? 1 : 0, h: x.hsub ? 1 : 0 };
  const links = (x.downloads || [])
    .filter((d) => d && d.url)
    .map((d) => ({ u: d.url, q: (d.quality || "").trim(), l: (d.label || "").trim(), s: 0, ...tag }));
  // Persian name from the source, used only when the page title has no Persian
  push(c.title, type, links, String(x.title_fa || "").trim(), posters[x.url] || "", x.url, x);
  const sk = sourceKey(x.url);
  if (sk) {
    const prev = f2mTitleByKey.get(sk);
    const has = links.length > 0;
    // keep the raw f2mland title: f2mreel cleans it the same way source 1 did
    if (!prev || (!prev.has && has)) f2mTitleByKey.set(sk, { title: x.title, type, has });
  }
}

// ---- source 2: zardfilm ----
const zf = JSON.parse(fs.readFileSync("zardfilm_links.json", "utf8"));
for (const x of zf) {
  const c = cleanTitle(x.title);
  if (!c.title) continue;
  let type = c.type;
  if (type === "other" && /\/series\//.test(x.url)) type = "series";
  const list = (x.downloads || []).filter(Boolean);
  const links = list.map((u) => {
    if (typeof u === "string") return { u, q: qualityFromUrl(u), l: "", s: 1 };
    const link = {
      u: u.url,
      q: (u.quality || qualityFromUrl(u.url) || "").trim(),
      l: (u.label || "").trim(),
      s: 1,
      d: u.dub ? 1 : 0,
    };
    if (u.season != null) link.season = u.season;
    if (u.episode != null) link.episode = u.episode;
    return link;
  });
  push(c.title, type, links, "", posters[x.url] || "", x.url, x);
}

// ---- source 3: f2mreel (posts/series missing from f2mland, refresh_f2mreel.js) ----
let reelLinks = [];
try {
  reelLinks = JSON.parse(fs.readFileSync("f2mreel_links.json", "utf8"));
} catch (_) {}
for (const x of reelLinks) {
  // Reuse the f2mland card's title when this page is already in f2mland.
  const mapped = f2mTitleByKey.get(sourceKey(x.url));
  const c = cleanTitle(mapped ? mapped.title : x.title);
  if (!c.title) continue;
  let type = mapped ? mapped.type : (x.type === "movie" || x.type === "series" ? x.type : c.type);
  if (type === "other" && /\/series\//.test(x.url || "")) type = "series";
  const links = (x.downloads || []).filter(Boolean).map((d) => {
    const link = {
      u: d.url,
      q: (d.quality || qualityFromUrl(d.url) || "").trim(),
      l: (d.label || "").trim(),
      s: 3,
      d: d.dub ? 1 : 0,
      h: d.hsub ? 1 : 0,
    };
    if (d.season != null) link.season = d.season;
    if (d.episode != null) link.episode = d.episode;
    return link;
  });
  // Pages that currently have no download links are stored too (so they are
  // not re-fetched), but they must not create empty cards here.
  if (!links.length) continue;
  push(c.title, type, links, String(x.title_fa || "").trim(), x.image || posters[x.url] || "", x.url, x);
}

// ---- source 4: local movie/series exports on the user's computer ----
// Written by import_local.js from movies.json / series.json / favorites.json.
// Entries are overlays: only links the online sources do not already have,
// reusing the online source's title so they merge into the same card.
let localLinks = [];
try {
  localLinks = JSON.parse(fs.readFileSync("local_links.json", "utf8"));
} catch (_) {}
const documentaries = JSON.parse(fs.readFileSync("documentary_links.json", "utf8"));
for (const x of [...localLinks, ...documentaries]) {
  const c = cleanTitle(x.title);
  if (!c.title) continue;
  let type = x.type === "movie" || x.type === "series" ? x.type : c.type;
  if (type === "other" && /\/series\//.test(x.url || "")) type = "series";
  const links = (x.downloads || []).filter(Boolean).map((d) => ({
    u: d.url,
    q: (d.quality || qualityFromUrl(d.url) || "").trim(),
    l: (d.label || "").trim(),
    s: 2,
    local: true,
    d: d.dub ? 1 : 0,
    h: d.hsub ? 1 : 0,
  }));
  push(c.title, type, links, String(x.title_fa || "").trim(), x.image || posters[x.url] || "", x.url || "", x);
}

for (const [source, edit] of Object.entries(changes)) {
  if (source.startsWith("manual:") && edit.title) push(edit.title, edit.type, [], "", edit.poster, source);
}

// ---- attach TMDB metadata (optional, built by enrich_tmdb.js) ----
let rows = [...recs.values()].map((r) => ({ ...r, y: yearOf(r.t) }));
let tmdb = { items: {} };
try {
  tmdb = JSON.parse(fs.readFileSync("tmdb_cache.json", "utf8"));
} catch (_) {}
// Older cache entries were stored under keys built from messy source titles
// (e.g. "movie:the transporter refueled 2015:2015"). Index the same cache by
// the title/year TMDB itself reports, so a source with a cleaner title still
// finds the existing TMDB id and merges into the same card.
const tmdbByName = new Map();
for (const hit of Object.values((tmdb && tmdb.items) || {})) {
  if (!hit || hit.miss || !hit.id || !hit.m) continue;
  const media = hit.m === "tv" ? "tv" : "movie";
  const y = Number(hit.y) || 0;
  for (const name of [hit.on, hit.n]) {
    const en = extractName(name || "");
    if (!en) continue;
    const k = `${media}:${normKey(en)}:${y}`;
    if (!tmdbByName.has(k)) tmdbByName.set(k, hit);
  }
}
let hits = 0;
for (const r of rows) {
  const key = cacheKey(r.t, r.type, r.y);
  let hit = key && tmdb.items && tmdb.items[key];
  // The legacy yearless cache resolved these Korean series to unrelated shows.
  if (key === "tv:the divorce insurance:0" && hit?.id === 64608)
    hit = tmdb.items["tv:the divorce insurance:2025"];
  if (key === "tv:true beauty:0" && hit?.id === 32945) {
    hit = null;
    r.y = 2020;
  }
  if (key === "tv:golden boy yali apkini:0" && hit?.id === 44570) {
    hit = null;
    r.y = 2022;
  }
  if ((!hit || hit.miss) && (r.type === "movie" || r.type === "series")) {
    const en = extractName(r.t);
    const media = r.type === "series" ? "tv" : "movie";
    const alt = en && tmdbByName.get(`${media}:${normKey(en)}:${r.y || 0}`);
    if (alt) hit = alt;
  }
  if (hit && !hit.miss) {
    r.tm = hit;
    hits++;
    if (!r.y && hit.y) r.y = hit.y;
  }
}
// Rows from older sources sometimes missed the cache key even though another
// row already resolved the same English title/year to a TMDB id. Let them
// inherit that id so both rows merge into one card (only when unambiguous).
const tmdbByRow = new Map();
for (const r of rows) {
  if (!r.tm) continue;
  const en = latinTitle(r.t);
  if (!en) continue;
  const k = `${r.tm.m}:${normKey(en)}:${r.y || 0}`;
  if (!tmdbByRow.has(k)) tmdbByRow.set(k, r.tm);
  else if (tmdbByRow.get(k) && tmdbByRow.get(k).id !== r.tm.id) tmdbByRow.set(k, null);
}
for (const r of rows) {
  if (r.tm || (r.type !== "movie" && r.type !== "series")) continue;
  const en = latinTitle(r.t);
  const media = r.type === "series" ? "tv" : "movie";
  const alt = en && tmdbByRow.get(`${media}:${normKey(en)}:${r.y || 0}`);
  if (alt) { r.tm = alt; hits++; }
}
if (hits) console.log("tmdb matches:", hits, "/", rows.length);

// Detach bad yearless cache hits before they can mix independent shows.
for (const r of rows) {
  if ((r.tm?.id === 108154 && (r.reelPath === "/series/agents-of-s-h-i-e-l-d/" || /^Agents of Mystery\b/i.test(r.t))) ||
      (r.tm?.id === 35242 && r.reelPath === "/series/yargi/") ||
      (r.tm?.id === 14396 && r.reelPath)) {
    r.tm = null;
    r.y = yearOf(r.t) || (/^Agents of Mystery\b/i.test(r.t) ? 2024 : 0) || ({"/series/yargi/":2021,"/series/the-head/":2020,
      "/series/the-night-agent/":2023,"/series/the-white-lotus/":2021})[r.reelPath] || 0;
  }
}
// ---- merge rows that point at the same TMDB id ----
const groups = new Map();
const mergedRows = [];
let mergeCount = 0;
for (const r of rows) {
  const id = r.tm ? `${r.tm.m}:${r.tm.id}` : "";
  if (!id) {
    mergedRows.push(r);
    continue;
  }
  const g = groups.get(id);
  if (!g) {
    r.rawCount = r.links.length;
    groups.set(id, r);
    mergedRows.push(r);
    continue;
  }
  mergeCount++;
  for (const field of ["display","summary","featured","trailer","introEnd","match"]) {
    if (r[field]) g[field] = r[field];
  }
  g.updated = Math.max(g.updated || 0, r.updated || 0);
  for (const l of r.links) if (!g.links.some((e) => e.u === l.u)) g.links.push(l);
  if (r.rawCount > g.rawCount) {
    g.rawCount = r.rawCount;
    g.t = r.t; // keep the richest title for the merged card
  }
  if (!g.y && r.y) g.y = r.y;
  if (!g.tfa && r.tfa) g.tfa = r.tfa;
  if (r.type === "series") g.type = "series";
}
console.log("merged duplicate cards:", mergeCount, "->", mergedRows.length, "cards");

// ---- rescue empty placeholder cards that duplicate a linked card ----
// Some TMDB/zardfilm placeholders have no links while the same title exists
// in f2mland/f2mreel under a differently ordered title
// (e.g. "Memories of the Alhambra 2018 خاطرات الحمرا" vs
// "خاطرات الحمرا Memories of the Alhambra"). Match by English title, type and
// year, then keep one card and move the links onto it. Ambiguous matches and
// rows with conflicting TMDB ids are left untouched.
const EPISODIC_TYPES = new Set(["series", "anime", "animation"]);
function sameKind(a, b) {
  return a === b || (EPISODIC_TYPES.has(a) && EPISODIC_TYPES.has(b));
}
function enKeys(r) {
  const out = new Set();
  const add = (v) => { const k = normKey(v); if (k) out.add(k); };
  add(titleEn(r));
  add(r.tm && r.tm.on);
  add(latinTitle(r.t));
  if (r.display) add(latinTitle(r.display));
  out.delete("full hd");
  return out;
}
const linkedByEn = new Map();
const addLinked = (key, r) => {
  let set = linkedByEn.get(key);
  if (!set) linkedByEn.set(key, (set = new Set()));
  set.add(r);
};
for (const r of mergedRows) if (r.links.length) for (const k of enKeys(r)) addLinked(k, r);
const gone = new Set();
let rescued = 0;
let rescuedLinks = 0;
for (const z of mergedRows) {
  if (gone.has(z) || z.links.length) continue;
  const matches = new Set();
  for (const k of enKeys(z)) {
    for (const l of linkedByEn.get(k) || []) {
      if (l === z || gone.has(l) || !l.links.length) continue;
      if (!sameKind(z.type, l.type)) continue;
      if (z.y && l.y && z.y !== l.y &&
          !(k === "true beauty" && z.y === 2021 && l.y === 2020 && z.t.includes("زیبایی حقیقی") && l.t.includes("زیبایی حقیقی"))) continue;
      matches.add(l);
    }
  }
  if (matches.size !== 1) continue;
  const l = [...matches][0];
  if (z.tm && l.tm && (z.tm.id !== l.tm.id || z.tm.m !== l.tm.m)) continue;
  // Keep the card that carries TMDB metadata; if neither has it, keep the
  // linked card. The other row's links/metadata move over and it is removed.
  const target = z.tm && !l.tm ? z : l;
  const source = target === z ? l : z;
  for (const link of source.links) if (!target.links.some((e) => e.u === link.u)) target.links.push(link);
  for (const f of ["display", "summary", "trailer", "featured", "introEnd", "match"]) {
    if (!target[f] && source[f]) target[f] = source[f];
  }
  if (!target.tfa && source.tfa) target.tfa = source.tfa;
  if (!target.post && source.post) target.post = source.post;
  if (!target.y && source.y) target.y = source.y;
  if (!target.tm && source.tm) target.tm = source.tm;
  if (target.type === "other" && source.type !== "other") target.type = source.type;
  target.updated = Math.max(target.updated || 0, source.updated || 0);
  gone.add(source);
  for (const k of enKeys(source)) { const set = linkedByEn.get(k); if (set) set.delete(source); }
  for (const k of enKeys(target)) addLinked(k, target);
  rescued++;
  rescuedLinks += source.links.length;
  if (process.env.RESCUE_LOG) console.log(`rescue: ${z.t} (${z.y}) <-> ${l.t} (${l.y}) -> keep ${target.t}`);
}
if (rescued) {
  const kept = mergedRows.filter((r) => !gone.has(r));
  mergedRows.length = 0;
  mergedRows.push(...kept);
  console.log("rescued empty cards:", rescued, "links moved:", rescuedLinks);
}

// ---- curate links and sort ----
const restored = process.env.RECOVER_LINKS === "0" ? 0 : await recoverLinks(mergedRows, f2m, changes);
for (const r of mergedRows) {
  r.cur = curate(r.links);
  r.id = r.tm?.id ? r.tm.m + ":" + r.tm.id :
    "local:" + createHash("sha256").update(r.type + "/" + r.t).digest("hex").slice(0,20);
}
const reviewed = JSON.parse(fs.readFileSync("reviewed_cards.json", "utf8"));
const archive = new Set(JSON.parse(fs.readFileSync("archive_ids.json","utf8")));
const pages = JSON.parse(fs.readFileSync("reel_restored.json","utf8"));
const prepared = mergeCards(mergedRows, reviewed);
const aliases = {nightAgent:["tv:129552","local:d09741efe83daf31456d"]};
const approved = new Set();
let restoredPages = 0;
for (const [pathname, imdb, id, ...duplicates] of reelMatches) {
  const page = pages[pathname];
  const target = prepared.find(r=>r.id===id);
  const edit = changes["https://www.f2mreel.top"+pathname];
  if (!target || !page || (imdb && page.imdb !== imdb) || edit?.hidden || edit?.links) continue;
  target.reelImage = page.image;
  target.summary = edit?.summary || page.summary;
  if (!page.downloads.length) continue;
  const related = prepared.filter(r=>r.id===id || duplicates.includes(r.id));
  target.searchAliases = related.filter(r=>r!==target && archive.has(r.id)).map(r=>r.t).join(" ");
  const known = new Set(related.flatMap(r=>
    r.cur.episodic ? r.cur.seasons.flatMap(([,eps])=>eps.flatMap(([,ls])=>ls.map(l=>l[0]))) :
      [...r.cur.main,...r.cur.dub,r.cur.alt].filter(Boolean).map(l=>l.u)).map(u=>u.split("?v=")[0]));
  const links = page.downloads.filter(d=>!known.has(d.url.split("?v=")[0])).map(d=>({u:d.url,q:d.quality,l:d.label,d:d.dub,h:d.hsub,
    season:d.season,episode:d.episode,s:3,explicit:true,restored:true}));
  const key = "local:reel:"+pathname;
  prepared.push({id:key,links,cur:curate(links)});
  aliases[pathname] = [id,key,...duplicates];
  for (const duplicate of duplicates) approved.add(duplicate);
  restoredPages++;
}
const combined = mergeCards(prepared,aliases,approved);
// Keep every reviewed encode, even when two files have the same resolution.
const streamwide = JSON.parse(fs.readFileSync("streamwide_links.json","utf8"));
for (const r of combined) {
  const entry = streamwide[r.id];
  if (!entry || !archive.has(r.id) || r.cur.episodic || Number(r.y || r.tm?.y) !== entry.year) continue;
  const known = new Set(r.links.map(l=>l.u));
  for (const [u,quality,checked] of entry.files) {
    if (known.has(u)) continue;
    const file = u.split("/").pop();
    const codec = /x265|hevc/i.test(file) ? " x265" : "";
    const q = quality + codec + (checked ? " · ابتدای فایل ویدیویی خوانده شد" : " · دریافت فایل تأیید نشد");
    const link = {u,q,l:"",explicit:true};
    r.links.push(link);
    (isDub(link) ? r.cur.dub : r.cur.main).push(link);
    known.add(u);
  }
  if (!r.cur.main.length && r.cur.dub.length) r.cur.main.push(r.cur.dub[0]);
}
console.log("Restored from verified Reel pages:", restoredPages);
console.log("reviewed duplicates merged:", mergedRows.length - combined.length);
// Append missing editions after curation so an import cannot displace a
// previous download, a dubbed edition or an episode of the same quality.
const donya = JSON.parse(fs.readFileSync("donya_links.json","utf8"));
donya.push(...JSON.parse(fs.readFileSync("donya_supplement.json","utf8")));
console.log("Donya file links:",attachFiles(combined,donya,ser));
const recentReel=JSON.parse(fs.readFileSync("reel_updates.json","utf8"));
console.log("New Film2Media links:",addReel(combined,recentReel,ser));
console.log("Zardfilm alternatives:",updateZard(combined,JSON.parse(fs.readFileSync("donya_alternatives.json","utf8")),
  zf,[...f2m,...reelLinks,...Object.values(pages),...recentReel],ser));
const swaps=JSON.parse(fs.readFileSync("reel_replacements.json","utf8"));
console.log("Verified Film2Media replacements:",applyReelSwaps(combined,swaps,zf,
  [...f2m,...reelLinks,...Object.values(pages),...recentReel],ser));
for (const r of combined) {
  r.episodes = r.cur.seasons?.reduce((n,[s,eps]) => n + (s ? eps.length : 0), 0) || 0;
  const before = prior.get(r.id) || prior.get(r.t) || prior.get([r.tfa, r.t].filter(Boolean).join(" "));
  const grew = before && before[14] != null && r.episodes > before[14];
  const fresh = prior.size && (!before || (!before[5] && r.links.length));
  r.updated = r.links.length ? Math.max(r.updated || 0, grew || fresh ? Date.now() : before?.[13] || 0) : 0;
  r.y = r.y || (r.tm && r.tm.y) || 0;
}

// newest added or updated first, then the rest by release year
// Keep explicitly archived titles after entries with downloads.
console.log("pending without links:", combined.filter(r => !r.links.length).length);
rows = combined.filter(r => r.links.length || archive.has(r.id)).sort((a, b) =>
  Number(!!b.links.length) - Number(!!a.links.length) ||
  (b.updated || 0) - (a.updated || 0) || b.y - a.y || a.t.localeCompare(b.t, "fa"));
rows.forEach((r, i) => (r._idx = i));

// ---- category mask per title (genres + region + trending) ----
let trending = { movie: {}, tv: {} };
try { trending = JSON.parse(fs.readFileSync("trending.json", "utf8")); } catch (_) {}
for (const k of ["movie", "tv"]) for (const p of ["week", "month", "year"]) trending[k][p] = new Set(trending[k][p] || []);
const GENRE_BIT = Object.fromEntries(Object.keys(GENRE_FA).map((g, i) => [g, i]));
const ASIAN_LANGS = new Set(["zh", "ja", "ko", "th", "vi", "id", "ms", "tl"]);
const ASIAN_COUNTRIES = new Set(["CN", "JP", "KR", "TH", "VN", "ID", "MY", "PH", "TW", "HK"]);
for (const r of rows) {
  let genreMask = 0;
  let specialMask = 0;
  const tm = r.tm || r.donya;
  if (tm) {
    for (const g of tm.g || []) {
      const b = GENRE_BIT[g];
      if (b !== undefined) genreMask |= (1 << b);
    }
    const ol = tm.ol;
    const oc = tm.oc || [];
    if (ASIAN_LANGS.has(ol) || oc.some((c) => ASIAN_COUNTRIES.has(c))) specialMask |= (1 << 0);
    if (ol === "tr" || oc.includes("TR")) specialMask |= (1 << 1);
    if ((ol === "hi" || ol === "ur") && oc.includes("IN")) specialMask |= (1 << 2);
    const media = tm.m === "tv" ? "tv" : "movie";
    const id = tm.id;
    if (id && trending[media].week.has(id)) specialMask |= (1 << 3);
    if (id && trending[media].month.has(id)) specialMask |= (1 << 4);
    if (id && trending[media].year.has(id)) specialMask |= (1 << 5);
  }
  r.catMask = genreMask;
  r.specialMask = specialMask;
}

if (Number(process.env.PREVIEW_LIMIT) > 0) await refreshPreviews(rows,Number(process.env.PREVIEW_LIMIT));
const previews = JSON.parse(fs.readFileSync("previews.json","utf8"));
const directPreviews = JSON.parse(fs.readFileSync("direct_previews.json","utf8"));
const previewIndex = JSON.parse(fs.readFileSync("preview-index.json","utf8"));
const details = await collectDetails(rows, trending);
const persian = fs.existsSync("stories_fa.json") ? JSON.parse(fs.readFileSync("stories_fa.json","utf8")) : {};
for (const row of rows) {
  if (previewIndex[row.id]?.[0] === row.y && previews[row.id]) row.preview = previews[row.id];
  const direct = directPreviews[row.id];
  if (direct && direct.year === row.y && !row.trailer) row.trailer = direct.src;
  if (!row.summary && details[row.id]?.overview) row.summary = details[row.id].overview;
}
await fillStories(rows,persian);
if (Number(process.env.TRANSLATE_LIMIT) > 0) await translateStories(rows,persian,Number(process.env.TRANSLATE_LIMIT));
for (const row of rows) {
  if (!row.summary && persian[row.t]) row.summary = persian[row.t];
  if (!/[آ-ی]/.test(row.summary || row.tm?.ov || "") && persian[row.id]) row.summary = persian[row.id];
}
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) {
  if (/^(shards-\d+\.js|data-index\.js)$/.test(f)) fs.rmSync(path.join(OUT, f), { force: true });
}
fs.rmSync(path.join(OUT, "data"), { recursive: true, force: true });

// Card title: add the source Persian name when the page title is Latin only.
const displayTitle = (r) => r.display || (!r.tfa || HAS_FA.test(r.t) ? r.t : `${r.tfa} ${r.t}`);

// Keep the English and Persian names apart so the UI can show them on two lines.
function latinTitle(text) {
  const s = String(text || "");
  if (!HAS_LATIN.test(s)) return "";
  const chunks = s.match(/[\p{Script=Latin}\p{N}\p{No}\p{P}\p{Zs}]+/gu) || [];
  let best = "";
  for (let c of chunks) {
    if (!HAS_LATIN.test(c)) continue;
    c = c.replace(/\s+/g, " ")
      .replace(/^[\s\-–—:.,;!?()\[\]{}"']+|[\s\-–—:.,;!?()\[\]{}"']+$/g, "")
      .replace(/^[^\p{Script=Latin}]+/u, "")
      .replace(/^(?:(?:19|20)\d{2}|\d{1,2})\s+(?=\p{Script=Latin})/u, "")
      .replace(/\s+(?:19|20)\d{2}\s*$/, "")
      .trim();
    if (c.length > best.length) best = c;
  }
  return best;
}
function persianTitle(text) {
  const s = String(text || "");
  if (!HAS_FA.test(s)) return "";
  const chunks = s.match(/[\u0600-\u06FF][\u0600-\u06FF\u200c\u200e\u200f0-9۰-۹\s:،؛.!؟\-–—()]*/g) || [];
  let best = "";
  for (let c of chunks) {
    c = c.replace(/\s+/g, " ").trim();
    if (c.length > best.length) best = c;
  }
  best = best.replace(/^[\s\-–—:.,؛،]+|[\s\-–—:.,؛،]+$/g, "").trim();
  for (let i = 0; i < 4; i++) {
    const next = best.replace(/^(?:دوبله\s+فارسی|فیلم|سریال|انیمیشن|انیمه|کالکشن|دانلود)\s+/, "").trim();
    if (next === best) break;
    best = next;
  }
  return best;
}
function titleEn(r) {
  const tm = r.tm || {};
  if (tm.m === "movie" && tm.id === 971968 && /^Being Maria\b/i.test(r.t)) return "Being Maria";
  for (const c of [tm.on, r.display, r.t, tm.n]) {
    if (!c || !HAS_LATIN.test(c)) continue;
    const clean = c === tm.on || c === tm.n ? String(c).trim() : latinTitle(c);
    if (clean && !/^full\s*hd$/i.test(clean)) return clean;
  }
  const fallback = String(tm.on || r.display || r.t || "").trim();
  return HAS_FA.test(fallback) ? "" : fallback;
}
function titleFa(r) {
  if (r.display && HAS_FA.test(r.display)) return String(r.display).trim();
  if (r.tm?.n && HAS_FA.test(r.tm.n)) return String(r.tm.n).trim();
  if (r.tfa && HAS_FA.test(r.tfa)) return String(r.tfa).trim();
  if (r.t && HAS_FA.test(r.t)) return persianTitle(r.t);
  return "";
}
for (const r of rows) {
  r._en = r.donya?.title || r.reelTitle || titleEn(r);
  r._fa = titleFa(r);
}

const index = [];
const posterCovers = fs.existsSync("poster_covers.json") ? JSON.parse(fs.readFileSync("poster_covers.json","utf8")) : {};
function catalogPoster(r) {
  const original = r.reelImage || r.tm?.p || r.post || "";
  const cached = posterCovers[r.id];
  if (cached && cached[0] === original && /^[a-f0-9]{24}$/.test(cached[1]) &&
      fs.existsSync(path.join(OUT,"covers",cached[1]+".webp"))) {
    return `https://app.khouzkhabar.cv/covers/${cached[1]}.webp`;
  }
  return original;
}
let totalLinks = 0;
let shardNo = 0;
for (let i = 0; i < rows.length; i += PER_SHARD) {
  const chunk = rows.slice(i, i + PER_SHARD);
  const data = {
    start: i,
    recs: chunk.map((r) => {
      const rec = {};
      if (r.cur.episodic) {
        rec.s = r.cur.seasons;
      } else {
        rec.d = r.cur.main.map(ser);
        if (r.cur.dub.length) rec.dub = r.cur.dub.map(ser);
        if (r.cur.alt) rec.alt = ser(r.cur.alt);
      }
      if (r.tm) {
        if (r.tm.ov) rec.ov = r.tm.ov;
        if (r.tm.g && r.tm.g.length) rec.g = r.tm.g.map((g) => GENRE_FA[g] || g);
        if (r.tm.n) rec.n = r.tm.n;
        if (r.tm.on) rec.on = r.tm.on;
        if (r.tm.b) rec.b = r.tm.b;
        if (r.tm.ad) rec.ad = r.tm.ad;
      }
      if (r.donya?.g?.length) rec.g = r.donya.g.map(g => GENRE_FA[g] || g);
      if (r.preview) rec.preview = r.preview;
      return Object.assign(rec, describe(r, details[r.id]));
    }),
  };
  fs.writeFileSync(path.join(OUT, `shards-${shardNo}.js`), `window.LIB_SHARD(${shardNo},${JSON.stringify(data)});`);

  for (const r of chunk) {
    let shown;
    if (r.cur.episodic) {
      shown = [];
      for (const [, eps] of r.cur.seasons) for (const [, links] of eps) shown.push(...links);
    } else {
      shown = [...new Set([...r.cur.main, ...r.cur.dub, ...(r.cur.alt ? [r.cur.alt] : [])])];
    }
    let f = 0;
    if (r.cur.episodic) {
      // episodic links are already compact arrays: [url, quality, sub, dub]
      for (const [, eps] of r.cur.seasons) {
        for (const [, links] of eps) {
          for (const l of links) f |= flags((l[1] || "") + " " + l[0] + (l[3] ? " dubbed" : ""));
        }
      }
    } else {
      for (const l of shown) f |= flags(qLabel(l) + " " + l.u + (isDub(l) ? " dubbed" : ""));
    }
    for (const link of shown) {
      const sub = Array.isArray(link) ? link[2] : subType(link);
      if (sub === "hard") f |= 64;
      if (sub === "soft" || sub === "hard") f |= 32;
    }
    totalLinks += shown.length;
    index.push([
      displayTitle(r),
      r.y,
      CODE[r.type] ?? 5,
      0, // source mask is gone: the UI must not show where a link came from
      f,
      shown.length,
      shardNo,
      catalogPoster(r),
      r.tm && r.tm.r ? Math.round(r.tm.r * 10) / 10 : 0,
      r.catMask || 0,
      r.specialMask || 0,
      (r.tm?.oc || r.donya?.oc || []).join(","),
      r.id,
      r.updated,
      r.episodes,
      r._en,
      r._fa,
      ...(r.searchAliases ? [r.searchAliases] : []),
    ]);
  }
  shardNo++;
}

const GENRE_LIST = Object.keys(GENRE_FA);
const categories = [
  { label: "همه", bit: -1 },
  { label: "آسیایی", bit: 27 },
  { label: "ترکی", bit: 28 },
  { label: "بالیوود", bit: 29 },
  { label: "محبوب این هفته", bit: 30 },
  { label: "محبوب این ماه", bit: 31 },
  { label: "محبوب این سال", bit: 32 },
  ...GENRE_LIST.map((g) => ({ label: GENRE_FA[g] || g, bit: GENRE_BIT[g] })),
];

// A pick always links to the same record and artwork across index reordering.
const spotlights = {
  "movie:687163": ["پروژه هیل مری","معلمی در سفینه‌ای دور از زمین به هوش می‌آید. او باید به یاد بیاورد چرا تنهاست و چگونه می‌تواند خورشید را نجات دهد."],
  "tv:95396": ["جداسازی","مارک خاطرات شغلی و شخصی‌اش را با جراحی از هم جدا کرده است. دیدار با یک همکار بیرون از اداره همه‌چیز را تغییر می‌دهد."],
  "movie:1170608": ["تل‌ماسه، قسمت سوم","سال‌ها پس از به قدرت رسیدن پل آتریدس، دشمنانش برای پایان دادن به فرمانروایی او بر امپراتوری متحد می‌شوند."],
  "movie:1184918": ["ربات وحشی","رباتی در جزیره‌ای دورافتاده به گل می‌نشیند و در میان جانوران جزیره، مراقبت از جوجه‌غازی یتیم را به عهده می‌گیرد."],
  "movie:157336": ["میان‌ستاره‌ای","با نابودی محصولات زمین، خلبانی به نام کوپر از دخترش جدا می‌شود تا آن‌سوی یک کرم‌چاله، خانه‌ای برای انسان‌ها پیدا کند."]
};
const byId = new Map(rows.map(row => [row.id,row]));
function homeItem(row) {
  const tm = row.tm || {};
  const fa = row._fa || row._en || tm.n || row.t;
  const en = row._en || tm.on || "";
  return {
    i:row._idx, fa, en: en !== fa ? en : "",
    b:tm.b, g:(tm.g || []).map(g => GENRE_FA[g] || g),
    ov:row.summary || details[row.id]?.overview || tm.ov || "",
    preview:row.preview || ""
  };
}
const ready = rows.filter(row => row.preview && row.links.length && row.tm?.b);
const pool = new Set([
  ...rows.filter(row => row.featured && row.links.length),
  ...Object.keys(spotlights).map(id => byId.get(id)).filter(row => ready.includes(row)),
  ...ready.filter(row => row.specialMask & 24),
  ...ready
]);
const featuredSeries = [];
for (const row of pool) {
  const item = homeItem(row);
  if (!row.featured && spotlights[row.id]) [item.fa,item.ov] = spotlights[row.id];
  if (row.featured || (/[آ-ی]/.test(item.fa) && /[آ-ی]/.test(item.ov))) featuredSeries.push(item);
  if (featuredSeries.length === 5) break;
}
const picks = new Set(featuredSeries.map(item => item.i));
const clips = ready.filter(row => !picks.has(row._idx) && /[آ-ی]/.test(row._fa || row.tm.n || ""))
  .sort((a,b) => (b.tm.r || 0) - (a.tm.r || 0)).slice(0,14)
  .map(row => ({i:row._idx,fa:row._fa || row.tm.n || row.t,b:row.tm.b,preview:row.preview}));
const meta = {
  titles: index.length,
  release: edits.release || null,
  restored,
  pending: combined.filter(r=>!r.links.length).length,
  missing: index.filter(row=>!row[5]).length,
  links: totalLinks,
  shards: shardNo,
  perShard: PER_SHARD,
  types: TYPES,
  categories: categories,
  built: new Date().toISOString().slice(0, 10),
};
fs.writeFileSync(
  path.join(OUT, "data-index.js"),
  `window.LIB_META=${JSON.stringify(meta)};\nwindow.LIB_INDEX=${JSON.stringify(index)};\nwindow.LIB_FEATURED=${JSON.stringify(featuredSeries)};\nwindow.LIB_CLIPS=${JSON.stringify(clips)};\n`
);

console.log("titles:", meta.titles, "links:", meta.links, "shards:", meta.shards);
console.log("index KB:", Math.round(fs.statSync(path.join(OUT, "data-index.js")).size / 1024));

// always ship a fresh upload package next to the site
const zip = zipDirectory(OUT, "site-upload.zip");
console.log(`site-upload.zip: ${zip.files} files, ${(zip.bytes / 1048576).toFixed(1)} MB`);
