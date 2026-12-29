// Imports movie/series exports that live on this computer (movies.json,
// series.json, favorites.json from the old MyLip/AvaMovie-style backup) into
// local_links.json, adding only titles/links that the online sources do not
// already have.
//
// Usage: node import_local.js <file.json> [more files...]
// Safe to re-run: links/titles that are already in f2mland_links.json,
// zardfilm_links.json or local_links.json are skipped.
const fs = require("node:fs");
const path = require("node:path");

const OUT = "local_links.json";

// Reverse of build_site.js GENRE_FA: Persian label -> TMDB genre name.
const GENRE_EN = {
  "اکشن": "Action",
  "ماجراجویی": "Adventure",
  "انیمیشن": "Animation",
  "کمدی": "Comedy",
  "جنایی": "Crime",
  "مستند": "Documentary",
  "درام": "Drama",
  "خانوادگی": "Family",
  "فانتزی": "Fantasy",
  "تاریخی": "History",
  "ترسناک": "Horror",
  "موزیکال": "Music",
  "معمایی": "Mystery",
  "رمانتیک": "Romance",
  "علمی تخیلی": "Science Fiction",
  "فیلم تلویزیونی": "TV Movie",
  "هیجان انگیز": "Thriller",
  "جنگی": "War",
  "وسترن": "Western",
};
const COUNTRY = {
  "ترکیه": "TR", "امریکا": "US", "آمریکا": "US", "آلمان": "DE", "انگلیس": "GB", "بریتانیا": "GB",
  "فرانسه": "FR", "ایتالیا": "IT", "اسپانیا": "ES", "کره جنوبی": "KR", "ژاپن": "JP", "چین": "CN",
  "هند": "IN", "کانادا": "CA", "استرالیا": "AU", "ایران": "IR", "برزیل": "BR", "مکزیک": "MX",
  "لهستان": "PL", "روسیه": "RU", "دانمارک": "DK", "سوئد": "SE", "نروژ": "NO",
};
const LANG = { TR: "tr", US: "en", GB: "en", CA: "en", AU: "en", IR: "fa", DE: "de", FR: "fr", IT: "it", ES: "es", KR: "ko", JP: "ja", CN: "zh", IN: "hi" };

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (fallback !== undefined) return fallback;
    throw e;
  }
};
const normUrl = (u) => String(u || "").trim().replace(/&amp;/g, "&");
const downloadUrls = (e) =>
  (e.downloads || []).map((d) => normUrl(typeof d === "string" ? d : d && d.url)).filter(Boolean);

const STOP = new Set(["the", "a", "an", "of", "and", "in", "on", "to", "for", "with", "at", "by", "from", "film", "movie", "series", "part", "full", "hd", "fhd", "farsi", "dubbed", "dub", "duble", "dooble", "sub", "dl", "www", "com", "net", "org", "ir", "mkv", "mp4", "x264", "x265", "web", "webdl", "bluray", "brrip", "hdr", "dual", "audio", "media", "film2media", "dts", "aac", "hevc", "psa", "rarbg", "evo", "ddp", "atmos", "imax", "yify", "galaxyrg", "pahe", "rmt", "bit", "tommy", "tepes", "yts", "softsub", "hardsub", "subbed", "avamovie", "film2media"]);

function latinTokens(raw) {
  return (String(raw || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&#?\w+;/g, " ")
    .replace(/[\u0600-\u06FF\u200c-\u200f]/g, " ")
    .replace(/\b(?:19|20)\d\d\b/g, " ")
    .replace(/(?:^|[^a-z])[ivx]{2,4}(?:[^a-z]|$)/g, " ")
    .toLowerCase().match(/[a-z]+/g) || [])
    .filter((t) => t.length > 2 && !STOP.has(t));
}

const yearsIn = (raw) => new Set((String(raw || "").match(/\b(?:19|20)\d\d\b/g) || []));
const fileNames = (e) =>
  downloadUrls(e).map((u) => {
    try { return decodeURIComponent(u.split(/[?#]/)[0].split("/").pop() || ""); } catch { return ""; }
  });

// Tokens from the title and from the file names of its download links, so
// "The Mountain 2" (file The.Mountain.II.2016...) meets the source title
// "Dag 2016 کوهستان" (Dag) whose file is The.Mountain.2.2016...
function matchTokens(e) {
  const files = fileNames(e);
  const title = new Set(latinTokens(e.title || ""));
  const file = new Set(latinTokens(files.join(" ")));
  const years = yearsIn([e.title || "", ...files].join(" "));
  if (e.year) years.add(Number(e.year));
  return { title, file, years };
}

// Pick the existing source title this record belongs to: release year must be
// compatible (when both sides have one) and the title or download file names
// must share a word. Title matches beat file-name matches.
function findSameTitle(knownTitles, item) {
  const m = matchTokens(item);
  let best = null;
  let bestScore = 0;
  for (const e of knownTitles) {
    if (!e.tokens) continue;
    if (e.type && item.type && e.type !== item.type) continue;
    if (m.years.size && e.tokens.years.size && ![...m.years].some((y) => e.tokens.years.has(y))) continue;
    const titleShared = [...m.title].filter((t) => e.tokens.title.has(t));
    // File names only help when the shared word is also in this record's own
    // title (e.g. "The Mountain 2" vs a source file named The.Mountain.2.2016),
    // otherwise release-group tags like YTS would match unrelated titles.
    const fileInFile = [...m.file].filter((t) => m.title.has(t) && e.tokens.file.has(t));
    const fileInTitle = [...m.file].filter((t) => m.title.has(t) && e.tokens.title.has(t));
    const distinctiveFile = [...fileInFile, ...fileInTitle].some((t) => t.length >= 6);
    if (!titleShared.length && !distinctiveFile) continue;
    const exactYear = m.years.size && [...m.years].some((y) => e.tokens.years.has(y)) ? 1 : 0;
    const score = titleShared.length * 4 + Math.min(fileInFile.length, 3) * 2 + Math.min(fileInTitle.length, 3) + exactYear;
    if (score > bestScore) {
      best = e;
      bestScore = score;
    }
  }
  return best;
}

function qualityOf(source) {
  const t = String((source && source.quality) || "") + " " + String((source && source.url) || "");
  if (/2160|\b4k\b|uhd/i.test(t)) return "4K 2160p";
  if (/1080/.test(t)) return "1080p";
  if (/720/.test(t)) return "720p";
  if (/480/.test(t)) return "480p";
  return "";
}

function summaryFrom(description) {
  const lines = String(description || "").split(/\r?\n/);
  const start = lines.findIndex((l) => /خلاصه\s*(فیلم|سریال)/.test(l));
  if (start >= 0) {
    const out = [];
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) {
        if (out.length) break;
        continue;
      }
      out.push(line);
    }
    if (out.length) return out.join(" ");
  }
  return "";
}

function normalize(record, file) {
  const description = String(record.description || "");
  const fa = description.match(/نام پارسی(?:\s+سریال)?\s*:\s*([^\r\n]+)/);
  const countries = (record.country || []).map((c) => COUNTRY[String(c.title || "").trim()]).filter(Boolean);
  const genres = (record.genres || []).map((g) => GENRE_EN[String(g.title || "").trim()]).filter(Boolean);
  const downloads = (record.sources || [])
    .filter((s) => s && /^https?:\/\//i.test(s.url || ""))
    .map((s) => {
      const url = normUrl(s.url);
      const probe = String(s.quality || "") + " " + url;
      const dub = /دوبله|duble|dubbed|\bdub\b|dual[.\-_ ]?audio/i.test(probe);
      const soft = /زیرنویس|softsub|soft[.\-_ ]?sub|subbed/i.test(probe) && !/چسبیده|hardsub|hard[.\-_ ]?sub/i.test(probe);
      return {
        url,
        quality: qualityOf(s),
        label: dub ? "دوبله فارسی" : soft ? "زیرنویس فارسی" : "دانلود مستقیم",
        dub: dub ? 1 : 0,
        hsub: /چسبیده|hardsub|hard[.\-_ ]?sub/i.test(probe) ? 1 : 0,
      };
    });
  return {
    url: `local:${path.basename(file)}#${record.id}`,
    sourceFile: path.basename(file),
    sourceId: record.id,
    type: record.type === "movie" ? "movie" : "series",
    title: String(record.title || "").trim(),
    title_fa: fa ? fa[1].trim() : "",
    year: Number(record.year) || 0,
    imdb: Number(record.imdb) || 0,
    rating: Number(record.rating) || 0,
    summary: summaryFrom(description),
    image: String(record.image || ""),
    cover: String(record.cover || ""),
    genres,
    countries,
    lang: LANG[countries[0]] || "",
    downloads,
  };
}

function main() {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error("Usage: node import_local.js <movies.json> <series.json> [favorites.json] ...");
    process.exit(1);
  }
  const f2m = readJson("f2mland_links.json", []);
  const zf = readJson("zardfilm_links.json", []);
  const local = readJson(OUT, []);

  const knownUrls = new Set();
  const knownTitles = [];
  for (const [source, arr] of [["f2m", f2m], ["zf", zf], ["local", local]]) {
    for (const e of arr) {
      for (const u of downloadUrls(e)) knownUrls.add(u);
      const type = e.type || (/\/series\//.test(e.url || "") ? "series" : /\/movie\//.test(e.url || "") ? "movie" : "");
      knownTitles.push({ source, title: e.title, type, tokens: matchTokens(e) });
    }
  }

  const byUrl = new Map(local.map((e) => [e.url, e]));
  const report = [];

  for (const file of files) {
    const raw = readJson(file);
    const records = Array.isArray(raw) ? raw : [raw];
    for (const record of records) {
      const item = normalize(record, file);
      if (!item.title) continue;
      const tokens = matchTokens(item);
      const sameTitle = findSameTitle(knownTitles, item);
      const newLinks = item.downloads.filter((d) => !knownUrls.has(d.url));
      const existing = byUrl.get(item.url);
      const target = existing || item;

      if (existing) {
        for (const d of newLinks) if (!existing.downloads.some((x) => x.url === d.url)) existing.downloads.push(d);
        for (const k of ["title_fa", "summary", "image", "cover", "imdb", "rating", "year", "genres", "countries", "lang"]) {
          if ((!existing[k] || (Array.isArray(existing[k]) && !existing[k].length)) && item[k]) existing[k] = item[k];
        }
      } else if (newLinks.length) {
        // Overlay entry: only the links this computer has that no source has.
        // When it belongs to an existing source title, reuse that title text so
        // build_site.js merges the links into the same card instead of adding
        // a duplicate.
        const merged = sameTitle && sameTitle.source !== "local";
        const overlay = {
          ...item,
          title: merged ? sameTitle.title : item.title,
          downloads: merged ? newLinks : item.downloads,
        };
        local.push(overlay);
        byUrl.set(overlay.url, overlay);
      }

      for (const d of newLinks) knownUrls.add(d.url);
      if (!existing && newLinks.length) knownTitles.push({ source: "local", title: item.title, tokens });
      report.push({
        title: item.title,
        type: item.type,
        year: item.year,
        links: item.downloads.length,
        addedLinks: existing ? newLinks.length : newLinks.length ? (sameTitle && sameTitle.source !== "local" ? newLinks.length : item.downloads.length) : 0,
        status: existing ? "updated" : !item.downloads.length ? "no-links" : sameTitle ? "overlay-on-existing" : "new-title",
        matches: sameTitle ? `${sameTitle.source}: ${sameTitle.title}` : "",
      });
    }
  }

  fs.writeFileSync(OUT, JSON.stringify(local, null, 1) + "\n");
  console.log(JSON.stringify({ entries: local.length, report }, null, 1));
}

main();
