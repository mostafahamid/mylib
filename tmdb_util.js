// Shared helpers: pull a TMDB-searchable name out of a messy title and key the cache.
// Used by enrich_tmdb.js (fetch) and build_site.js (merge).

const PERSIAN = /[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF\u200c]+/g;

const MARKETING = [
  /\s*بدون سانسور.*$/,
  /\s*با زیرنویس فارسی.*$/,
  /\s*زیرنویس فارسی.*$/,
  /\s*رایگان و کامل.*$/,
  /\s*کامل.*$/,
];

const PREFIX = /^(دانلود\s+)?(فیلم|سریال|انیمیشن|انیمه|دوبله|کالکشن|مراسم|استندآپ|استند)\s+/;

export function extractName(rawTitle) {
  let s = String(rawTitle || "");
  for (const re of MARKETING) s = s.replace(re, " ");
  // drop persian letters, keep latin + digits
  s = s.replace(PERSIAN, " ");
  s = s.replace(/[^A-Za-z0-9 &:._'’!?#,\-]+/g, " ");
  s = s.replace(/\s+/g, " ").trim();

  // a leading year, e.g. "2026 Filing for Love"
  s = s.replace(/^(19\d\d|20[0-2]\d)\s+/, "");
  // a trailing release year, e.g. "... 2026"
  s = s.replace(/\s+(19\d\d|20[0-2]\d)\s*$/, "");
  s = s.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9)]+$/g, "").replace(/\s+/g, " ").trim();

  if (s.replace(/[^A-Za-z]/g, "").length >= 2) return s;

  // titles that are only numbers, e.g. "1917", "12 12 12"
  return s.replace(/[^0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

// Persian-only titles can still match the fa-IR entries at TMDB.
export function persianName(rawTitle) {
  let s = String(rawTitle || "").replace(/\s+/g, " ").trim();
  s = s.replace(PREFIX, "");
  for (const re of MARKETING) s = s.replace(re, " ");
  s = s.replace(/[^\u0600-\u06FF\s]+/g, " ").replace(/\s+/g, " ").trim();
  return s.replace(/[^\u0600-\u06FF]/g, "").length >= 2 ? s : "";
}

export function searchName(rawTitle) {
  return extractName(rawTitle) || persianName(rawTitle);
}

export function normKey(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Same title from two sites must share one cache entry.
export function cacheKey(title, type, year) {
  const name = searchName(title);
  if (!name) return "";
  const media = type === 1 || type === "series" ? "tv" : "movie";
  return `${media}:${normKey(name)}:${year || 0}`;
}

// Score a TMDB search hit against our title/year.
export function scoreHit(hit, name, year, media) {
  const n = normKey(name);
  const hitName = normKey(hit.title || hit.name || "");
  const hitOrig = normKey(hit.original_title || hit.original_name || "");
  if (!n) return -1;

  let score = 0;
  if (hitName === n || hitOrig === n) score += 60;
  else if (hitName.startsWith(n) || n.startsWith(hitName)) score += 35;
  else {
    const words = n.split(" ").filter(Boolean);
    const hitWords = new Set(hitName.split(" ").filter(Boolean));
    const shared = words.filter((w) => hitWords.has(w)).length;
    score += (shared / words.length) * 30;
  }

  const date = hit.release_date || hit.first_air_date || "";
  const hitYear = date ? +date.slice(0, 4) : 0;
  if (year && hitYear) {
    const diff = Math.abs(hitYear - year);
    score += diff === 0 ? 40 : diff <= 1 ? 20 : -25;
  }
  if (media === "tv" && hit.first_air_date !== undefined) score += 5;
  if (media === "movie" && hit.release_date !== undefined) score += 5;
  score += Math.min(10, Math.log10((hit.vote_count || 0) + 1) * 4);
  return score;
}
