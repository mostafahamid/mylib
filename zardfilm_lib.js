// Shared zardfilm page parser: title, structured download links (quality, season, episode, dub).
// Used by scrape_zardfilm.js, refresh_zardfilm.js and repair_zardfilm.js.

function toLatinDigits(s) {
  return String(s || "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

function decodeHtml(s) {
  return String(s || "")
    .replace(/&#0*38;|&amp;/g, "&")
    .replace(/&#0*39;|&#8217;|&rsquo;/g, "'")
    .replace(/&#0*34;|&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .trim();
}

function stripTags(s) {
  return String(s || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function extractTitle(html) {
  const m = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return "";
  return stripTags(m[1]);
}

function qualityFromAttr(q) {
  const t = String(q || "").toLowerCase();
  if (t === "1080hq" || t === "hq_1080" || t === "1080p-hq") return "1080p HQ";
  if (t === "480") return "480p";
  if (t === "720") return "720p";
  if (t === "1080") return "1080p";
  if (t === "2160" || t === "4k") return "4K 2160p";
  return "";
}

function qualityFromUrl(u) {
  const t = String(u || "").toLowerCase();
  if (/2160|4k/.test(t)) return "4K 2160p";
  if (/hq[_.\- ]?1080|1080p?[_.\- ]?hq/.test(t)) return "1080p HQ";
  if (/1080/.test(t)) return "1080p";
  if (/720/.test(t)) return "720p";
  if (/480/.test(t)) return "480p";
  const m = t.match(/[?&]quality=(\d+)/);
  if (m) return { 5: "1080p", 4: "720p", 3: "480p", 2: "480p", 1: "480p" }[m[1]] || "";
  return "";
}

function isDownloadLink(u) {
  if (!u) return false;
  if (u.includes("downloadf")) return true;
  if (/\.(mp4|mkv|avi|mov|webm|mp3|m4a|zip|rar|7z)(\?|$)/i.test(u)) return true;
  if (/\/download\b/i.test(u)) return true;
  return false;
}

function getAttr(attrs, name) {
  const re = new RegExp(name + '\\s*=\\s*"([^"]*)"', "i");
  const m = String(attrs || "").match(re);
  return m ? decodeHtml(m[1]) : "";
}

// One page -> structured downloads:
//   [{ url, quality, label, season, episode, dub }]
// Series pages have episode rows inside season blocks and subtitle/dub version boxes;
// movie pages have one row per quality.
function extractDownloads(html) {
  html = String(html || "");
  const out = [];
  const seen = new Set();
  const add = (url, q, season, ep, dub, force, label = "") => {
    url = decodeHtml(url);
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    // player/store/affiliate pages, not downloadable files (verified dead, 404)
    if (/^https?:\/\/(?:[^/]*\.)?upera\.tv\/(?:stream|embed)\//i.test(url)) return;
    if (/^https?:\/\/upera\.shop\//i.test(url)) return;
    if (/^https?:\/\/[^/]*funofilm\.ir\/streaming\//i.test(url)) return;
    if (/^https?:\/\/[^/]*gapfilm\.ir\/stream\//i.test(url)) return;
    if (!force && !isDownloadLink(url)) return;
    seen.add(url);
    // labels like "دانلود" from the site are not a quality name
    if (q && (!/\d/.test(q) || /^دانلود/i.test(q))) q = "";
    const obj = { url, quality: q || qualityFromUrl(url), label, dub: dub ? 1 : 0 };
    if (season != null) obj.season = season;
    if (ep != null) obj.episode = ep;
    out.push(obj);
  };

  // version boxes: subtitle / dubbed
  const boxRe = /<section\b([^>]*class="[^"]*\bzdl-box\b[^"]*"[^>]*)>([\s\S]*?)<\/section>/gi;
  let bm;
  while ((bm = boxRe.exec(html)) !== null) {
    const boxAttrs = bm[1];
    const box = bm[2];
    const dub = /zdl-v-dub/i.test(boxAttrs) || /class="[^"]*\bzdl-v-dub\b/i.test(boxAttrs) ? 1 : 0;

    // Preserve explicit version tags even when the file name contains only a quality.
    const label = /\bzdl-v-nosub\b/i.test(boxAttrs) ? "nosub" :
      /\bzdl-v-hardsub\b/i.test(boxAttrs) ? "hardsub" :
      /\bzdl-v-(?:sub|softsub)\b/i.test(boxAttrs) ? "زیرنویس" : "";

    // episodes (series pages)
    if (/class="zdl-ep\b/i.test(box)) {
      const tokenRe = /(<div\b[^>]*class="[^"]*\bzdl-season\b[^"]*"[^>]*>)|(<div\b[^>]*class="[^"]*\bzdl-ep\b[^"]*"[^>]*>([\s\S]*?)<\/div>)/gi;
      let currentSeason = 1;
      let tm;
      while ((tm = tokenRe.exec(box)) !== null) {
        if (tm[1]) {
          const sm = tm[1].match(/data-zdl-season="(\d+)"/i) || tm[1].match(/data-zdl-s="(\d+)"/i);
          if (sm) currentSeason = +sm[1];
          continue;
        }
        const row = tm[3] || "";
        // the row regex stops at the first inner </div>; episode rows contain only spans, so it is complete
        let ep = 0;
        const em =
          row.match(/class="zdl-en"[^>]*>[\s\S]*?<b[^>]*>([^<]+)<\/b>/i) ||
          row.match(/class="zdl-et"[^>]*>[\s\S]*?<b[^>]*>([^<]+)<\/b>/i);
        if (em) {
          const num = toLatinDigits(em[1]).match(/\d+/);
          if (num) ep = +num[0];
        }
        const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        let am;
        while ((am = aRe.exec(row)) !== null) {
          const attrs = am[1];
          if (!/zdl-qs/i.test(attrs)) continue;
          const href = getAttr(attrs, "href");
          const qAttr = getAttr(attrs, "data-zdl-q");
          const inner = am[2];
          const bdi = inner.match(/<bdi[^>]*>([\s\S]*?)<\/bdi>/i);
          let q = bdi ? stripTags(bdi[1]).replace(/\s+HQ$/i, " HQ") : "";
          q = q || qualityFromAttr(qAttr);
          if (/\bhq\b/i.test(q) && !/1080|720|480|4k/i.test(q)) q = "1080p HQ";
          // a zdl-qs button is a download button even when its URL is a stream URL
          add(href, q, ep ? currentSeason : null, ep || null, dub, true, label);
        }
      }
      continue;
    }

    // movie rows: one quality per row
    const rowRe = /<div\b[^>]*class="[^"]*\bzdl-row\b[^"]*"[^>]*>([\s\S]*?)(?=<div\b[^>]*class="[^"]*\bzdl-row\b|<\/section>|$)/gi;
    let rm;
    while ((rm = rowRe.exec(box)) !== null) {
      const row = rm[1];
      const qm = row.match(/class="zdl-q[^"]*"[^>]*>[\s\S]*?<bdi[^>]*>([\s\S]*?)<\/bdi>/i);
      let q = qm ? stripTags(qm[1]) : "";
      const aRe = /<a\b([^>]*)>/gi;
      let am;
      while ((am = aRe.exec(row)) !== null) {
        const attrs = am[1];
        const href = getAttr(attrs, "href");
        if (!href) continue;
        if (/data-zdl-dl/i.test(attrs) || isDownloadLink(href)) {
          const qq = qualityFromUrl(href);
          add(href, q || qq, null, null, dub, /data-zdl-dl/i.test(attrs));
        }
      }
    }
  }

  // fallback: old pages without the new download boxes
  if (!out.length) {
    for (const re of [/href="(https?:\/\/[^"]+)"/gi, /href='(https?:\/\/[^']+)'/gi]) {
      let m;
      while ((m = re.exec(html)) !== null) {
        const u = decodeHtml(m[1]);
        if (isDownloadLink(u)) add(u, qualityFromUrl(u), null, null, 0);
      }
    }
  }
  return out;
}

module.exports = { extractTitle, extractDownloads, qualityFromUrl, decodeHtml, toLatinDigits };
