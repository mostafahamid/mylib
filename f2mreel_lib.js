// Helpers for the f2mreel.top source.
// Movie pages have normal download anchors (handled by f2mland_lib.extractDownloads);
// series pages embed a JSON block with CDN bases and per-episode links instead.
const { extractDownloads } = require('./f2mland_lib.js');

const DUB_RE = /دوبله|dubbed|dub\b|duble|dual[.\-_ ]?audio/i;
const HARD_RE = /hardsub|hard[.\-_ ]?sub|چسبیده/i;
const SOFT_RE = /softsub|soft[.\-_ ]?sub|subbed|farsi[.\-_ ]?sub|\/sub\/|زیرنویس/i;

function cleanText(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#0*39;|&#8217;|&rsquo;/g, "'")
    .replace(/&#0*34;|&quot;/g, '"')
    .replace(/&#0*38;|&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function qualityOf(url, given) {
  const t = `${given || ''} ${url || ''}`.toLowerCase();
  if (/2160|\b4k\b|uhd/.test(t)) return '4K';
  if (/1080/.test(t)) return '1080p';
  if (/720/.test(t)) return '720p';
  if (/540/.test(t)) return '540p';
  if (/480/.test(t)) return '480p';
  if (/360/.test(t)) return '360p';
  return String(given || '').trim();
}

function linkFlags(url, label) {
  const probe = `${url || ''} ${label || ''}`;
  const dub = DUB_RE.test(probe) && !/زیرنویس/.test(label || '');
  const hsub = HARD_RE.test(probe);
  const soft = SOFT_RE.test(probe) || hsub;
  return { dub: dub ? 1 : 0, hsub: hsub ? 1 : 0, soft };
}

// Download anchors on movie pages.
function normalizeMovieDownloads(html) {
  return extractDownloads(html).map((d) => {
    const flag = linkFlags(d.url, d.label);
    const label = flag.dub ? 'دوبله فارسی' : flag.soft ? 'زیرنویس فارسی' : (d.label || 'دانلود مستقیم');
    return {
      url: d.url,
      quality: qualityOf(d.url, d.quality),
      label,
      dub: flag.dub,
      hsub: flag.hsub,
    };
  });
}

// Series pages: <script type="application/json">{"base":{...},"seasons":[{"types":{"dub":[{q,spec,eps:[[ep,ep,0,size,0,baseId,path,fileId],...]}]}}]}
// The season number is not in the tuple; it is in the file path (S01E02), so
// read it from there and fall back to the outer season index.
function parseSeriesDownloads(html) {
  const out = [];
  const seen = new Set();
  for (const m of html.matchAll(/<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    if (!data || !Array.isArray(data.seasons)) continue;
    const bases = data.base || {};
    for (let si = 0; si < data.seasons.length; si++) {
      const season = data.seasons[si];
      for (const [kind, groups] of Object.entries(season.types || {})) {
        for (const group of groups || []) {
          for (const ep of group.eps || []) {
            const base = bases[ep[5]];
            const rel = ep[6];
            if (!base || !rel) continue;
            const url = String(base).replace(/\/?$/, '/') + String(rel).replace(/^\//, '');
            if (seen.has(url)) continue;
            seen.add(url);
            const se = url.match(/S(\d{1,2})[.\-_ ]?E(\d{1,3})/i);
            const episode = se ? +se[2] : (Number(ep[1]) || 0);
            const seasonNo = se ? +se[1] : si + 1;
            const isDub = kind === 'dub';
            out.push({
              url,
              quality: qualityOf(url, group.q),
              label: isDub ? 'دوبله فارسی' : 'زیرنویس فارسی',
              dub: isDub ? 1 : 0,
              hsub: 0,
              season: seasonNo,
              episode,
            });
          }
        }
      }
    }
  }
  return out;
}

function extractReelDownloads(html) {
  const series = parseSeriesDownloads(html);
  if (series.length) return { type: 'series', downloads: series };
  return { type: 'movie', downloads: normalizeMovieDownloads(html) };
}

module.exports = { cleanText, qualityOf, extractReelDownloads, parseSeriesDownloads, normalizeMovieDownloads };
